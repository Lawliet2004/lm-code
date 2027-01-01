//! How many tokens does a question about the code cost, with and without
//! `workspace_semantic_search`? A scripted agent answers over loopback, so the
//! requests, schemas and tool results are the real ones and only the choices
//! are scripted. It is not a measurement of a language model.
//!
//! `LMCODE_EVAL` names a folder with a `corpus` directory. The index is built
//! there once and kept.
use super::{
    embed::Cpu,
    index,
    scope::Scope,
    service::{self, tests as fixture},
    sharing::{self, Shares},
    tool,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Instant,
};

const PROVIDER: &str = "fixture-loopback";
const MAX_READS: usize = 6;
const MAX_PAGES: usize = 3;
const WINDOW: u64 = 80;

fn folder() -> PathBuf {
    std::env::var_os("LMCODE_EVAL").unwrap().into()
}
fn model() -> PathBuf {
    std::env::var_os("LMCODE_JINA_MODEL").unwrap().into()
}

#[test]
#[ignore = "Slow once: indexes the evaluation corpus"]
fn evaluation_index() {
    let root = folder().join("corpus");
    let threads = std::env::var("LMCODE_EVAL_THREADS").map_or(2, |n| n.parse().unwrap());
    let limit: usize =
        std::env::var("LMCODE_EVAL_CHUNKS").map_or(usize::MAX, |n| n.parse().unwrap());
    let file = match limit {
        usize::MAX => folder().join("index.sqlite"),
        _ => folder().join(format!("threads-{threads}.sqlite")),
    };
    let mut db = index::open(&file).unwrap();
    let mut scope = Scope::open(
        root.to_str().unwrap(),
        Default::default(),
        Default::default(),
    )
    .unwrap();
    let mut cpu = Cpu::open(&model(), threads).unwrap();
    let start = Instant::now();
    let mut done = 0;
    let result = index::build(&mut db, &mut scope, &mut cpu, |stats| {
        if stats.embedded / 200 > done / 200 {
            println!("{} sections, {:?}", stats.embedded, start.elapsed());
        }
        done = stats.embedded;
        if done >= limit {
            return Err("Enough for a timing.".into());
        }
        Ok(())
    });
    println!(
        "threads={threads} embedded={done} rate={:.2}/s {result:?}",
        done as f64 / start.elapsed().as_secs_f64()
    );
}

#[derive(Clone, Copy, PartialEq)]
enum Search {
    Meaning,
    Exact,
    /// Lists every file and guesses the right one from its name, every time.
    Names,
}
struct Agent {
    question: String,
    expected: String,
    pattern: String,
    /// Matches to ask for, without context lines. None uses the defaults.
    limit: Option<u64>,
    /// Opens the right file as soon as a search lists it.
    picks: bool,
    stage: Search,
    cursor: Value,
    pages: usize,
    queue: Vec<(String, u64)>,
    reads: usize,
    found: bool,
    tokens: Vec<u64>,
    calls: usize,
}
impl Agent {
    fn search(&mut self) -> (&'static str, Value) {
        match self.stage {
            Search::Meaning => (tool::ALIAS, json!({"query": self.question})),
            Search::Names => (
                "workspace_glob_files",
                json!({"pattern": "**/*", "limit": 200}),
            ),
            Search::Exact => {
                let mut args =
                    json!({"query": self.pattern, "regex": true, "case_sensitive": false});
                if let Some(limit) = self.limit {
                    args["context_lines"] = 0.into();
                    args["limit"] = limit.into();
                }
                if !self.cursor.is_null() {
                    args["cursor"] = self.cursor.clone();
                }
                self.pages += 1;
                ("workspace_search_content", args)
            }
        }
    }
    /// The next tool call, or none when the agent answers.
    fn next(&mut self, body: &Value) -> Option<(&'static str, Value)> {
        self.tokens
            .push(crate::context::estimate_remote_tokens(body));
        let last = body["messages"].as_array().unwrap().last().unwrap();
        if last["role"] != "tool" {
            return Some(self.search());
        }
        let text = last["content"].as_str().unwrap();
        let result: Value = serde_json::from_str(text).unwrap_or_else(|_| panic!("{text}"));
        let data = if result["data"].is_object() {
            &result["data"]
        } else {
            &result
        };
        if self.stage == Search::Names {
            let read = json!({"path": self.expected, "start_line": 1, "line_count": WINDOW});
            self.found = self.calls >= 3;
            return match self.calls {
                1 => Some(("workspace_outline", json!({"paths": [self.expected]}))),
                2 => Some(("workspace_read_file", read)),
                _ => None,
            };
        }
        if self.stage == Search::Exact && !data["path"].is_string() && !data["matches"].is_array() {
            // The result was too large to show. Ask again for less.
            self.limit = Some(self.limit.map_or(20, |n| n / 2));
            self.pages -= 1;
            return Some(self.search());
        }
        if let Some(path) = data["path"].as_str() {
            self.found = path == self.expected;
        } else {
            let mut files: Vec<(String, u64, Vec<String>, usize)> = vec![];
            for hit in data["hits"]
                .as_array()
                .filter(|_| self.stage == Search::Meaning)
                .into_iter()
                .flatten()
            {
                files.push((
                    hit["path"].as_str().unwrap().into(),
                    hit["startLine"].as_u64().unwrap(),
                    vec![],
                    0,
                ));
            }
            for hit in data["matches"].as_array().into_iter().flatten() {
                let path = hit["path"].as_str().unwrap();
                let line = hit["line"].as_u64().unwrap();
                if !files.iter().any(|f| f.0 == path) {
                    files.push((path.into(), line.saturating_sub(20).max(1), vec![], 0));
                }
                let file = files.iter_mut().find(|f| f.0 == path).unwrap();
                let text = hit["text"].as_str().unwrap_or("").to_lowercase();
                for word in index::keywords(&self.question) {
                    if text.contains(&word) && !file.2.contains(&word) {
                        file.2.push(word);
                    }
                }
                file.3 += 1;
            }
            // Files that match more of the question first, then more often.
            files.sort_by(|a, b| b.2.len().cmp(&a.2.len()).then(b.3.cmp(&a.3)));
            if self.picks {
                files.retain(|f| f.0 == self.expected);
                files.truncate(1);
            }
            self.queue = files.into_iter().map(|f| (f.0, f.1)).collect();
            self.cursor = data["nextCursor"].clone();
        }
        if self.found {
            return None;
        }
        if self.reads < MAX_READS && !self.queue.is_empty() {
            let (path, line) = self.queue.remove(0);
            self.reads += 1;
            return Some((
                "workspace_read_file",
                json!({"path": path, "start_line": line, "line_count": WINDOW}),
            ));
        }
        if self.stage == Search::Meaning {
            self.stage = Search::Exact;
            self.cursor = Value::Null;
            self.reads = 0;
            return Some(self.search());
        }
        if self.reads < MAX_READS && !self.cursor.is_null() && self.pages < MAX_PAGES {
            return Some(self.search());
        }
        None
    }
}

async fn serve(agent: Arc<Mutex<Option<Agent>>>) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut bytes = vec![];
            let body: Value = loop {
                let mut buffer = vec![0; 65536];
                let n = stream.read(&mut buffer).await.unwrap();
                if n == 0 {
                    break Value::Null;
                }
                bytes.extend_from_slice(&buffer[..n]);
                let Some(end) = bytes.windows(4).position(|w| w == b"\r\n\r\n") else {
                    continue;
                };
                let head = String::from_utf8_lossy(&bytes[..end]).to_lowercase();
                let length: usize = head
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .map_or(0, |n| n.trim().parse().unwrap());
                if bytes.len() >= end + 4 + length {
                    break serde_json::from_slice(&bytes[end + 4..end + 4 + length])
                        .unwrap_or(Value::Null);
                }
            };
            if body.is_null() {
                continue;
            }
            let delta = {
                let mut slot = agent.lock().unwrap();
                let agent = slot.as_mut().unwrap();
                match agent.next(&body) {
                    Some((name, args)) => {
                        agent.calls += 1;
                        json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":format!("call-{}", agent.calls),"type":"function","function":{"name":name,"arguments":args.to_string()}}]},"finish_reason":"tool_calls"}]})
                    }
                    None => {
                        json!({"choices":[{"delta":{"content":format!("It is in {}.", agent.expected)},"finish_reason":"stop"}]})
                    }
                }
            };
            let body = format!("data: {delta}\r\n\r\ndata: [DONE]\r\n\r\n");
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = stream.write_all(reply.as_bytes()).await;
        }
    });
    base
}

fn median(list: &mut [u64]) -> u64 {
    list.sort_unstable();
    list.get(list.len() / 2).copied().unwrap_or(0)
}

/// `LMCODE_EVAL_CASE` is `names`, or `naive` or `expert` with `order` or `pick`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "Requires the installed Jina files and the evaluation index"]
async fn token_comparison() {
    let case = std::env::var("LMCODE_EVAL_CASE").unwrap_or("naive-order".into());
    let (expert, picks) = (!case.contains("naive"), !case.contains("order"));
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    fixture::install(&state);
    let root = dunce::canonicalize(folder().join("corpus")).unwrap();
    crate::test_support::select_fixture_model(&state, &root);
    let root = root.to_str().unwrap().to_owned();
    let slot: Arc<Mutex<Option<Agent>>> = Default::default();
    let base = serve(slot.clone()).await;
    {
        let store = state.database().unwrap();
        let mut provider = store.provider(PROVIDER).unwrap().unwrap();
        provider.base_url = base;
        provider.models[0].context_length = Some(131_072);
        store.save_provider(&provider).unwrap();
    }
    let grant = fixture::grant(&state, &root);
    service::private_dir(&state.data_dir).unwrap();
    fs::copy(
        folder().join("index.sqlite"),
        fixture::cache_of(&state, &grant),
    )
    .unwrap();
    let mut rows = vec![];
    for line in include_str!("../../../benchmarks/retrieval/exploration.tsv").lines() {
        let [set, file, question, pattern] =
            line.split('\t').collect::<Vec<_>>().try_into().unwrap();
        let expected = if file.starts_with(char::is_uppercase) {
            format!("src/components/{file}.tsx")
        } else {
            format!("src-tauri/src/{file}.rs")
        };
        assert!(Path::new(&root).join(&expected).is_file(), "{expected}");
        let mut pair = vec![];
        for shared in [false, true] {
            let shares = Shares {
                code: shared,
                ..Default::default()
            };
            sharing::save(&state.database().unwrap(), &root, PROVIDER, shares).unwrap();
            *slot.lock().unwrap() = Some(Agent {
                question: question.into(),
                expected: expected.clone(),
                pattern: if expert {
                    pattern.into()
                } else {
                    index::keywords(question).join("|")
                },
                // An expert knows good patterns and keeps results small.
                limit: expert.then_some(30),
                picks,
                stage: if shared {
                    Search::Meaning
                } else if case == "names" {
                    Search::Names
                } else {
                    Search::Exact
                },
                cursor: Value::Null,
                pages: 0,
                queue: vec![],
                reads: 0,
                found: false,
                tokens: vec![],
                calls: 0,
            });
            let chat = {
                let store = state.database().unwrap();
                let id = store.create_conversation().unwrap().id;
                store
                    .save_conversation_tools(
                        &id,
                        &crate::store::ConversationTools {
                            access_mode: crate::permissions::AccessMode::FullAccess,
                            sources: vec!["__workspace".into()],
                            tools: vec![],
                        },
                    )
                    .unwrap();
                id
            };
            crate::chat::send_registered_message(
                &state,
                chat,
                format!("{question} Name the file. Do not change anything."),
                Some(vec!["__workspace".into()]),
                Some(vec![]),
                None,
                None,
                tauri::ipc::Channel::new(|_| Ok(())),
                None,
            )
            .await
            .unwrap();
            pair.push(slot.lock().unwrap().take().unwrap());
        }
        println!(
            "row\t{case}\t{set}\t{file}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}",
            pair[0].found,
            pair[1].found,
            pair[0].tokens.iter().sum::<u64>(),
            pair[1].tokens.iter().sum::<u64>(),
            pair[0].tokens.last().unwrap(),
            pair[1].tokens.last().unwrap(),
            pair[0].calls,
            pair[1].calls,
        );
        rows.push((set, pair));
    }
    println!(
        "{case}: first request {} without, {} with the tool",
        rows[0].1[0].tokens[0], rows[0].1[1].tokens[0]
    );
    for set in ["development", "held-out", "all"] {
        let rows: Vec<_> = rows.iter().filter(|r| set == "all" || r.0 == set).collect();
        let found = |n: usize| rows.iter().filter(|r| r.1[n].found).count();
        let both: Vec<_> = rows
            .iter()
            .filter(|r| r.1.iter().all(|a| a.found))
            .collect();
        let total = |n: usize| {
            both.iter()
                .map(|r| r.1[n].tokens.iter().sum())
                .collect::<Vec<u64>>()
        };
        let last = |n: usize| {
            both.iter()
                .map(|r| *r.1[n].tokens.last().unwrap())
                .collect::<Vec<u64>>()
        };
        let less = both
            .iter()
            .filter(|r| r.1[1].tokens.iter().sum::<u64>() < r.1[0].tokens.iter().sum::<u64>())
            .count();
        println!(
            "{case} {set}: found {}/{} and {}/{}; median total {} and {}; median last request {} and {}; sum {} and {}; cheaper with the tool {less} of {}",
            found(0), rows.len(), found(1), rows.len(),
            median(&mut total(0)), median(&mut total(1)),
            median(&mut last(0)), median(&mut last(1)),
            total(0).iter().sum::<u64>(), total(1).iter().sum::<u64>(), both.len()
        );
    }
}

/// Saved facts: the newest 20, as modes with memory send them, against ranked.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "Requires the installed Jina files"]
async fn memory_comparison() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(dir.path());
    fixture::install(&state);
    let root = dir.path().join("project");
    fs::create_dir(&root).unwrap();
    crate::test_support::select_fixture_model(&state, &root);
    let root = root.to_str().unwrap().to_owned();
    let read = |text: &'static str| -> Vec<(&str, &str)> {
        text.lines().filter_map(|l| l.split_once('\t')).collect()
    };
    let facts = read(include_str!(
        "../../../benchmarks/retrieval/prose-facts.tsv"
    ));
    let queries = read(include_str!(
        "../../../benchmarks/retrieval/prose-queries.tsv"
    ));
    let chat = {
        let store = state.database().unwrap();
        for (_, text) in &facts {
            store.teach_fact(&root, text, "ui").unwrap();
        }
        let id = store.create_conversation().unwrap().id;
        store
            .save_conversation_preset(&id, crate::presets::CODING)
            .unwrap();
        id
    };
    for ranked in [false, true] {
        let shares = Shares {
            facts: ranked,
            ..Default::default()
        };
        sharing::save(&state.database().unwrap(), &root, PROVIDER, shares).unwrap();
        if ranked {
            // Load the model and let every fact get its vector.
            for _ in 0..40 {
                let _ = crate::chat::assemble_for_test(&state, &chat, "warm up").await;
                tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            }
        }
        let (mut tokens, mut found, mut unrelated) = (vec![], 0, vec![]);
        for (id, query) in &queries {
            let (_, blocks) = crate::chat::assemble_for_test(&state, &chat, query).await;
            let block = blocks
                .iter()
                .find(|b| b.0 == "memory")
                .map_or("", |b| b.1.as_str());
            let cost = if block.is_empty() {
                0
            } else {
                crate::context::estimate_remote_tokens(&json!(block))
            };
            match facts.iter().find(|f| f.0 == *id) {
                Some(fact) => {
                    tokens.push(cost);
                    found += usize::from(block.contains(fact.1));
                }
                None => unrelated.push(cost),
            }
        }
        println!(
            "ranked={ranked}: needed fact sent {found}/{}; tokens a message, median {} mean {}; unrelated questions mean {}",
            tokens.len(), median(&mut tokens.clone()),
            tokens.iter().sum::<u64>() / tokens.len() as u64,
            unrelated.iter().sum::<u64>() / unrelated.len() as u64
        );
    }
}
