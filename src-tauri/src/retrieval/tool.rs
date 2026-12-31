//! `workspace_semantic_search`: read-only, code only, and offered only while
//! the user shares this project's code search with the current provider.
use super::{
    err, index, recall, service,
    sharing::{self, Shares},
    Result,
};
use crate::{harness::HarnessCtx, store::Store};
use serde_json::{json, Value};

pub const ALIAS: &str = "workspace_semantic_search";
/// About 800 tokens of JSON, counted at three bytes a token because paths,
/// hashes and code split into more tokens than prose.
const MAX_BYTES: usize = 2400;

pub fn registry() -> Vec<crate::tool_spec::ToolSpec> {
    vec![crate::tool_spec::ToolSpec::new(
        ALIAS,
        "Find code by what it does when you do not know its name. For a known name or string use workspace_search_content, which is exact and complete. Returns short previews, not file contents: read the range before editing.",
        json!({"type":"object","properties":{
            "query":{"type":"string","minLength":1,"maxLength":1024,"pattern":"\\S","description":"The behavior to find, in a short phrase."},
            "path":{"type":"string","minLength":1,"maxLength":4096,"description":"Only this workspace-relative file or folder."},
            "limit":{"type":"integer","minimum":1,"maximum":8,"default":5}
        },"required":["query"],"additionalProperties":false}),
    )
    .with_output(json!({"type":"object","additionalProperties":false,
        "required":["mode","hits","incomplete","truncated","warnings"],
        "properties":{
            "mode":{"type":"string","enum":["hybrid","lexical"]},
            "incomplete":{"type":"boolean"},
            "truncated":{"type":"boolean"},
            "warnings":{"type":"array","maxItems":4,"items":{"type":"string","maxLength":240}},
            "hits":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":false,
                "required":["path","startLine","endLine","sha256"],
                "properties":{
                    "path":{"type":"string"},"symbol":{"type":"string"},"match":{"type":"string","enum":["both","text","meaning"]},
                    "startLine":{"type":"integer","minimum":1},"endLine":{"type":"integer","minimum":1},
                    "sha256":{"type":"string","pattern":"^[0-9a-f]{64}$"},"excerpt":{"type":"string"}
                }}}
        }}))]
}

/// Whether the catalog includes the tool. This depends on saved choices only,
/// so index progress and model loading never change a conversation's schemas.
pub fn offered(store: &Store, root: &str, provider: Option<&str>) -> bool {
    sharing::shares(store, root, provider).code && service::indexed(store, root).unwrap_or(false)
}

pub(crate) fn shared(ctx: &HarnessCtx<'_>) -> Result<Shares> {
    let store = ctx.state.database()?;
    shared_with(&store, &ctx.conversation_id, &ctx.snapshot)
}

pub(crate) fn shared_with(
    store: &Store,
    conversation: &str,
    snapshot: &crate::subagents::BackendSnapshot,
) -> Result<Shares> {
    let provider = store.conversation_model(conversation)?.0.provider_id;
    let shares = sharing::shares(store, &snapshot.workspace_path, provider.as_deref());
    // A child can run on another model. Its endpoint must be the shared one.
    let same = provider
        .map(|id| store.provider(&id))
        .transpose()?
        .flatten()
        .is_some_and(|p| {
            sharing::endpoint(&p.api_format, &p.base_url)
                == sharing::endpoint(&snapshot.api_format, &snapshot.base_url)
        });
    Ok(if same { shares } else { Shares::default() })
}

/// Boxed here, in its own frame: the turn loop nests many futures, and one
/// more held inline can exhaust a worker's stack.
pub fn execute<'a>(
    ctx: &'a HarnessCtx<'_>,
    args: Value,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value>> + Send + 'a>> {
    Box::pin(run(ctx, args))
}
async fn run(ctx: &HarnessCtx<'_>, args: Value) -> Result<Value> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        query: String,
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        limit: Option<usize>,
    }
    let args: Args = serde_json::from_value(args).map_err(err)?;
    let query = args.query.trim().to_owned();
    if query.is_empty() || query.chars().count() > 1024 {
        return Err("Enter a query of 1 to 1,024 characters.".into());
    }
    let limit = args.limit.unwrap_or(5);
    if !(1..=8).contains(&limit) {
        return Err("Choose a limit from 1 to 8.".into());
    }
    let within = args.path.as_deref().unwrap_or("").trim_end_matches('/');
    let within = if within == "." { "" } else { within };
    if !within.is_empty() {
        crate::workspace::valid_path(within, false)?;
    }
    let allowed = |ctx: &HarnessCtx<'_>| -> Result<()> {
        if shared(ctx)?.code {
            return Ok(());
        }
        Err(
            "Search by meaning is not shared with this provider. Use workspace_search_content."
                .into(),
        )
    };
    allowed(ctx)?;
    let mut cancel = ctx.state.cancel_signal().subscribe();
    if *cancel.borrow() {
        return Err("Search cancelled.".into());
    }
    // Load and encode off the executor: a cold model takes seconds.
    let vector = match service::worker(ctx.state) {
        None => None,
        Some(worker) => {
            let text = query.clone();
            let work = tokio::task::spawn_blocking(move || {
                worker.run(|cpu| {
                    use super::embed::Encoder;
                    let end = cpu.offsets(&text)?.get(125).map_or(text.len(), |o| o.1);
                    Ok(cpu.encode(&[&text[..end]])?.pop())
                })
            });
            tokio::select! {
                _ = cancel.changed() => return Err("Search cancelled.".into()),
                found = work => found.ok().and_then(|v| v.ok()).flatten(),
            }
        }
    };
    let found = recall::blocking(|| {
        service::code_with(
            ctx.state,
            &ctx.snapshot.workspace_path,
            &query,
            within,
            limit,
            &|| {
                if *cancel.borrow() {
                    return Err("Search cancelled.".into());
                }
                Ok(())
            },
            &|_| vector.clone(),
        )
    })
    .map_err(|e| format!("{e} Use workspace_search_content instead."))?;
    allowed(ctx)?;
    Ok(pack(found))
}

/// Location first, then as much preview as fits.
fn pack(found: index::Results) -> Value {
    let mut warnings = vec![];
    if found.lexical {
        warnings.push("Matched by words only: the local model did not answer.");
    }
    if found.partial {
        warnings.push("Index incomplete. Recent edits may match only by text. Confirm with workspace_search_content.");
    }
    let render = |excerpt: usize, count: usize, truncated: bool| {
        let hits: Vec<Value> = found
            .hits
            .iter()
            .take(count)
            .map(|h| {
                let mut hit =
                    json!({"path":h.path,"match":h.source,"startLine":h.line,"endLine":h.last,"sha256":h.sha256});
                if !h.symbol.is_empty() {
                    hit["symbol"] = json!(h.symbol);
                }
                if excerpt > 0 {
                    hit["excerpt"] = json!(h.excerpt.chars().take(excerpt).collect::<String>());
                }
                hit
            })
            .collect();
        json!({"mode": if found.lexical {"lexical"} else {"hybrid"}, "hits":hits,
            "incomplete":found.partial, "truncated":truncated, "warnings":warnings})
    };
    let all = found.hits.len();
    for (excerpt, truncated) in [(180, false), (90, true), (40, true), (0, true)] {
        let value = render(excerpt, all, truncated);
        if value.to_string().len() <= MAX_BYTES {
            return value;
        }
    }
    (0..all)
        .rev()
        .map(|count| render(0, count, true))
        .find(|v| v.to_string().len() <= MAX_BYTES)
        .unwrap_or_else(|| render(0, 0, true))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hits(count: usize, path: usize) -> index::Results {
        index::Results {
            hits: (0..count)
                .map(|n| index::Hit {
                    path: format!("src/{}{n}.rs", "a".repeat(path)),
                    symbol: "fn example()".into(),
                    line: 1,
                    last: 9,
                    excerpt: "let value = compute();".repeat(8),
                    source: "both",
                    sha256: "ab".repeat(32),
                    score: 1.,
                    text: "body that must not be returned".into(),
                })
                .collect(),
            partial: true,
            lexical: false,
        }
    }
    #[test]
    fn results_fit_the_budget_and_the_contract() {
        let spec = registry().remove(0);
        for (count, path) in [(0, 0), (1, 5), (5, 20), (8, 20), (8, 200), (8, 3000)] {
            let value = pack(hits(count, path));
            assert!(value.to_string().len() <= MAX_BYTES, "{count} {path}");
            spec.validate_output(&value).unwrap();
            assert!(!value.to_string().contains("must not be returned"));
            let kept = value["hits"].as_array().unwrap().len();
            assert_eq!(
                value["truncated"] == false,
                kept == count
                    && (count == 0 || value["hits"][0]["excerpt"].as_str().unwrap().len() > 90)
            );
            // A preview is not a read: it must not satisfy an edit's hash check.
            let mut reads = crate::workspace::FileReadTracker::new();
            reads.observe_result(&value);
            assert!(count == 0 || reads.get(&hits(count, path).hits[0].path).is_none());
        }
        assert!(crate::tool_validation::validate(&spec.input, &json!({"query":"  "})).is_err());
        assert!(
            crate::tool_validation::validate(&spec.input, &json!({"query":"a","root":"/"}))
                .is_err()
        );
        assert!(
            crate::tool_validation::validate(&spec.input, &json!({"query":"a","limit":9})).is_err()
        );
    }
}
