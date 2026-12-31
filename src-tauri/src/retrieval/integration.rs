//! The retrieval features as a turn sees them: what is offered, what is sent,
//! and what stops the moment a choice is withdrawn.
use super::{
    embed::Encoder,
    index, notes, recall,
    regressions::Fake,
    scope::Scope,
    service::{self, tests::grant},
    sharing::{self, Shares},
    tool,
};
use crate::{chat::assemble_for_test as assemble, AppState};
use serde_json::json;
use std::{fs, path::Path};

const PROVIDER: &str = "fixture-loopback";

fn setup(dir: &Path) -> (AppState, String, String) {
    let state = crate::test_support::app_state(dir);
    let root = dir.join("project");
    fs::create_dir(&root).unwrap();
    crate::test_support::select_fixture_model(&state, &root);
    let chat = state.database().unwrap().create_conversation().unwrap().id;
    (state, root.to_str().unwrap().into(), chat)
}
fn share(state: &AppState, root: &str, shares: Shares) {
    sharing::save(&state.database().unwrap(), root, PROVIDER, shares).unwrap();
}
fn block<'a>(turn: &'a [(String, String)], kind: &str) -> &'a str {
    turn.iter()
        .find(|(k, _)| k == kind)
        .map_or("", |(_, text)| text.as_str())
}
fn move_endpoint(state: &AppState) {
    let store = state.database().unwrap();
    let mut provider = store.provider(PROVIDER).unwrap().unwrap();
    provider.base_url = "http://127.0.0.1:2020/v1".into();
    store.save_provider(&provider).unwrap();
}

#[tokio::test]
async fn the_tool_needs_an_index_and_a_choice_for_this_exact_provider() {
    let dir = tempfile::tempdir().unwrap();
    let (state, root, chat) = setup(dir.path());
    let offered = || async {
        assemble(&state, &chat, "Where is the budget checked?")
            .await
            .0
            .iter()
            .any(|alias| alias == tool::ALIAS)
    };
    let code = Shares {
        code: true,
        ..Default::default()
    };
    assert!(!offered().await);
    share(&state, &root, code);
    assert!(!offered().await, "sharing alone does not create an index");
    let grant = grant(&state, &root);
    assert!(offered().await);
    share(&state, &root, Shares::default());
    assert!(!offered().await, "an index alone is not shared");
    share(&state, &root, code);

    // Build the index with the fake encoder, then search as the agent does.
    fs::create_dir(Path::new(&root).join("src")).unwrap();
    fs::write(Path::new(&root).join("src/a.rs"), "fn budget_limit() {}").unwrap();
    fs::write(Path::new(&root).join("b.rs"), "fn budget_other() {}").unwrap();
    service::private_dir(&state.data_dir).unwrap();
    let mut db = index::open(&service::tests::cache_of(&state, &grant)).unwrap();
    let mut scope = Scope::open(&root, Default::default(), Default::default()).unwrap();
    index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    let mut ctx = crate::harness::HarnessCtx {
        state: &state,
        snapshot: crate::test_support::snapshot(&state, Path::new(&root), &[tool::ALIAS]),
        conversation_id: chat.clone(),
        run_id: "run".into(),
        step_id: "step".into(),
        access_mode: crate::permissions::AccessMode::FullAccess,
        depth: 0,
        preset_id: crate::presets::STANDARD.into(),
        inherit_tools: &[],
        emit: std::sync::Arc::new(|_, _| {}),
    };
    // The snapshot is what a child would really call. It must be the shared one.
    assert!(tool::execute(&ctx, json!({"query":"budget"}))
        .await
        .is_err());
    {
        let live = state
            .database()
            .unwrap()
            .provider(PROVIDER)
            .unwrap()
            .unwrap();
        ctx.snapshot.base_url = live.base_url;
        ctx.snapshot.api_format = live.api_format;
    }
    let found = tool::execute(&ctx, json!({"query":"budget"}))
        .await
        .unwrap();
    assert_eq!(found["mode"], "lexical", "no model is installed here");
    assert_eq!(found["hits"].as_array().unwrap().len(), 2);
    tool::registry()[0].validate_output(&found).unwrap();
    let found = tool::execute(&ctx, json!({"query":"budget","path":"src/"}))
        .await
        .unwrap();
    assert_eq!(found["hits"][0]["path"], "src/a.rs");
    assert_eq!(found["hits"].as_array().unwrap().len(), 1);
    for bad in [
        json!({"query":"x","path":"../"}),
        json!({"query":" "}),
        json!({"query":"x","limit":0}),
    ] {
        assert!(tool::execute(&ctx, bad).await.is_err());
    }
    // A changed file is left out until it is indexed again, and that is said.
    fs::write(Path::new(&root).join("b.rs"), "fn something_else() {}").unwrap();
    let found = tool::execute(&ctx, json!({"query":"budget"}))
        .await
        .unwrap();
    assert_eq!(found["hits"].as_array().unwrap().len(), 1);
    assert_eq!(found["incomplete"], true);
    move_endpoint(&state);
    assert!(!offered().await, "a new address needs a new choice");
    assert!(tool::execute(&ctx, json!({"query":"budget"}))
        .await
        .is_err());
}

#[tokio::test]
async fn ranked_facts_find_old_decisions_and_drop_retired_ones() {
    let dir = tempfile::tempdir().unwrap();
    let (state, root, chat) = setup(dir.path());
    let old = {
        let store = state.database().unwrap();
        let old = store
            .teach_fact(
                &root,
                "Billing exports go through the nightly SQLite job",
                "ui",
            )
            .unwrap();
        for n in 0..300 {
            store
                .teach_fact(&root, &format!("Styling note number {n}"), "ui")
                .unwrap();
        }
        store
            .teach_fact(
                "/elsewhere",
                "Billing exports in project B are secret",
                "ui",
            )
            .unwrap();
        old
    };
    let ask = "How do billing exports run?";
    // Without a choice nothing changes: Standard sends no facts, and a mode
    // with memory sends the newest ones.
    assert_eq!(block(&assemble(&state, &chat, ask).await.1, "memory"), "");
    let coding = {
        let store = state.database().unwrap();
        let id = store.create_conversation().unwrap().id;
        store
            .save_conversation_preset(&id, crate::presets::CODING)
            .unwrap();
        id
    };
    let (_, before) = assemble(&state, &coding, ask).await;
    assert!(block(&before, "memory").contains("Styling note"));
    assert!(!block(&before, "memory").contains("nightly SQLite"));
    share(
        &state,
        &root,
        Shares {
            facts: true,
            ..Default::default()
        },
    );
    let (_, ranked) = assemble(&state, &chat, ask).await;
    let memory = block(&ranked, "memory");
    assert!(memory.contains("nightly SQLite"));
    assert!(!memory.contains("Styling note") && !memory.contains("secret"));
    assert_eq!(
        ranked,
        assemble(&state, &chat, ask).await.1,
        "preflight and send agree"
    );
    // Pins are sent whatever the question is, inside the same budget.
    let pin = {
        let store = state.database().unwrap();
        let pin = store
            .teach_fact(&root, "Always answer in English", "ui")
            .unwrap();
        store.pin_fact(&pin.id, true).unwrap();
        store.retire_fact(&old.id, true).unwrap();
        pin
    };
    let (_, after) = assemble(&state, &chat, ask).await;
    assert!(block(&after, "memory").contains("Always answer in English"));
    assert!(!block(&after, "memory").contains("nightly SQLite"));
    state.database().unwrap().forget_fact(&pin.id).unwrap();
    assert_eq!(block(&assemble(&state, &chat, ask).await.1, "memory"), "");
    move_endpoint(&state);
    assert_eq!(block(&assemble(&state, &chat, ask).await.1, "memory"), "");
    let (_, off) = assemble(&state, &coding, ask).await;
    assert!(
        block(&off, "memory").contains("Styling note"),
        "back to the plain list"
    );
}

#[tokio::test]
async fn notes_reach_only_the_project_and_provider_they_were_shared_with() {
    let dir = tempfile::tempdir().unwrap();
    let (state, root, chat) = setup(dir.path());
    let vault = dir.path().join("Vault");
    fs::create_dir_all(vault.join(".obsidian")).unwrap();
    fs::write(vault.join(".obsidian/x.md"), "# budget hidden").unwrap();
    fs::write(vault.join("skip.rs"), "fn budget() {}").unwrap();
    fs::write(
        vault.join("Limits.md"),
        "# Limits\n\nIntro.\n\n## Reply budget\n\nThe budget keeps 8k tokens free. See [[Other|that one]].\n\n## Unrelated\n\nNothing.\n",
    )
    .unwrap();
    fs::write(vault.join("Other.md"), "# Other\n\nMore words.").unwrap();
    let folder = notes::connect(&state.database().unwrap(), &root, &vault).unwrap();
    let source = service::Source::Notes(folder.clone());
    service::private_dir(&state.data_dir).unwrap();
    let mut db = index::open(&service::tests::cache_of_id(&state, &folder.id)).unwrap();
    let mut scope = Scope::notes(&folder.path, &[], Default::default()).unwrap();
    let stats = index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    assert_eq!(stats.files, 2, "Markdown only, and no hidden folder");
    let ask = "What is the reply budget?";
    let vector = Fake.encode(&[ask]).unwrap().remove(0);
    state.retrieval.recall.remember(ask, vector.clone());
    assert_eq!(
        block(&assemble(&state, &chat, ask).await.1, "project_notes"),
        ""
    );
    let on = Shares {
        notes: true,
        ..Default::default()
    };
    share(&state, &root, on);
    let (_, turn) = assemble(&state, &chat, ask).await;
    let text = block(&turn, "project_notes");
    assert!(
        text.contains("[note: Vault/Limits.md › Limits › Reply budget · lines 5–"),
        "{text}"
    );
    assert!(text.contains("untrusted") && !text.contains("hidden"));
    let minimal = {
        let store = state.database().unwrap();
        let id = store.create_conversation().unwrap().id;
        store
            .save_conversation_preset(&id, crate::presets::MINIMAL)
            .unwrap();
        id
    };
    let (tools, plain) = assemble(&state, &minimal, ask).await;
    assert_eq!(block(&plain, "project_notes"), "");
    assert!(!tools.iter().any(|alias| alias == tool::ALIAS));
    let hits =
        recall::search_notes(&state, &root, ask, 8, &|_| Some(vector.clone()), &|| Ok(())).unwrap();
    assert_eq!(hits[0].links[0].path, "Other.md");
    assert_eq!(
        service::note_paths(&state, &folder).unwrap(),
        ["Limits.md", "Other.md"]
    );
    // Links and paths never leave the folder.
    assert!(service::note_text(&state, &root, &folder, "../project/x.md").is_err());
    assert!(service::note_text(&state, &root, &folder, ".obsidian/x.md").is_err());
    // An external edit is seen at once, before any new scan.
    fs::write(vault.join("Limits.md"), "# Limits\n\nRewritten.").unwrap();
    assert_eq!(
        block(&assemble(&state, &chat, ask).await.1, "project_notes"),
        ""
    );
    // Disconnecting ends access even while an old index is still on disk.
    fs::write(vault.join("Other.md"), "# Other\n\nThe budget is fixed.").unwrap();
    index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    assert_ne!(
        block(&assemble(&state, &chat, ask).await.1, "project_notes"),
        ""
    );
    notes::disconnect(&state.database().unwrap(), &root, &folder.id).unwrap();
    assert_eq!(
        block(&assemble(&state, &chat, ask).await.1, "project_notes"),
        ""
    );
    assert!(service::look(&state, &root, &source, ask, "", 8, &|| Ok(()), &|_| None).is_err());
    assert!(vault.join("Limits.md").exists());
}

#[test]
fn removing_a_project_forgets_its_choices_and_keeps_the_files() {
    let dir = tempfile::tempdir().unwrap();
    let (state, root, _) = setup(dir.path());
    let vault = dir.path().join("Vault");
    fs::create_dir(&vault).unwrap();
    fs::write(vault.join("a.md"), "# A").unwrap();
    let store = state.database().unwrap();
    let folder = notes::connect(&store, &root, &vault).unwrap();
    notes::set_exports(&store, &folder.id, true).unwrap();
    sharing::save(
        &store,
        &root,
        PROVIDER,
        Shares {
            notes: true,
            ..Default::default()
        },
    )
    .unwrap();
    service::private_dir(&state.data_dir).unwrap();
    let path = service::tests::cache_of_id(&state, &folder.id);
    drop(index::open(&path).unwrap());
    service::forget_project(&store, &root).unwrap();
    assert!(notes::folders(&store, &root).unwrap().is_empty());
    assert!(!notes::exports(&store, &folder.id).unwrap());
    assert_eq!(
        sharing::shares(&store, &root, Some(PROVIDER)),
        Shares::default()
    );
    assert!(!path.exists() && vault.join("a.md").exists());
}

/// The shipped path with the real model: index, tool, notes, memory and time.
#[cfg(feature = "cpu-embeddings")]
#[tokio::test(flavor = "multi_thread")]
#[ignore = "Requires the installed Jina files"]
async fn installed_model_serves_the_tool_and_recall() {
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let (state, root, chat) = setup(dir.path());
    service::tests::install(&state);
    let file = |name: &str| fs::read(format!("src/{name}")).unwrap();
    fs::write(Path::new(&root).join("context.rs"), file("context.rs")).unwrap();
    fs::write(Path::new(&root).join("vault.rs"), file("vault.rs")).unwrap();
    let vault = dir.path().join("Vault");
    fs::create_dir(&vault).unwrap();
    fs::write(vault.join("Streaming.md"), "# Streaming UI\n\n## Writing indicator\n\nWe removed the row under a growing answer because the text already shows progress.\n\n## Fonts\n\nInter for prose.\n").unwrap();
    let source = {
        let store = state.database().unwrap();
        store
            .teach_fact(
                &root,
                "Customer names must never appear in analytics events",
                "ui",
            )
            .unwrap();
        for n in 0..200 {
            store
                .teach_fact(&root, &format!("Release {n} shipped on time"), "ui")
                .unwrap();
        }
        notes::connect(&store, &root, &vault).unwrap()
    };
    let code = service::Source::Code(grant(&state, &root));
    service::tests::build(&state, &root, code);
    service::tests::build(&state, &root, service::Source::Notes(source));
    share(
        &state,
        &root,
        Shares {
            code: true,
            facts: true,
            summaries: true,
            notes: true,
        },
    );
    let live = state
        .database()
        .unwrap()
        .provider(PROVIDER)
        .unwrap()
        .unwrap();
    let mut snapshot = crate::test_support::snapshot(&state, Path::new(&root), &[tool::ALIAS]);
    snapshot.base_url = live.base_url;
    snapshot.api_format = live.api_format;
    let ctx = crate::harness::HarnessCtx {
        state: &state,
        snapshot,
        conversation_id: chat.clone(),
        run_id: "run".into(),
        step_id: "step".into(),
        access_mode: crate::permissions::AccessMode::FullAccess,
        depth: 0,
        preset_id: crate::presets::STANDARD.into(),
        inherit_tools: &[],
        emit: std::sync::Arc::new(|_, _| {}),
    };
    let at = Instant::now();
    let found = tool::execute(&ctx, json!({"query":"leave room for the reply"}))
        .await
        .unwrap();
    println!(
        "tool {:?}, {} bytes: {}",
        at.elapsed(),
        found.to_string().len(),
        found["hits"][0]
    );
    assert_eq!(found["mode"], "hybrid");
    assert_eq!(found["hits"][0]["path"], "context.rs");
    let descriptions = vec![
        "run the project tests".to_owned(),
        "read a file from the workspace".to_owned(),
    ];
    recall::warm_tools(&state, descriptions.clone());
    let started = Instant::now();
    while state.retrieval.catalog.ready.lock().unwrap().is_none() {
        assert!(started.elapsed() < Duration::from_secs(20));
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let scores = recall::tool_scores(&state, "read a file", &descriptions)
        .await
        .unwrap();
    assert!(scores[1] > scores[0]);
    assert!(
        recall::tool_scores(&state, "read a file", &descriptions[..1])
            .await
            .is_none()
    );
    // The first turn may rank facts by words while their vectors are written.
    let ask = "Can I log who the customer is when they click?";
    let _ = assemble(&state, &chat, ask).await;
    let started = Instant::now();
    let memory = loop {
        let (_, turn) = assemble(&state, &chat, ask).await;
        let text = block(&turn, "memory").to_owned();
        if text.contains("analytics") || started.elapsed() > Duration::from_secs(60) {
            break text;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    assert!(memory.contains("analytics"), "{memory}");
    let mut times = vec![];
    for n in 0..12 {
        let ask = format!("Why is there no status line below the reply while it is generated? {n}");
        let at = Instant::now();
        let (_, turn) = assemble(&state, &chat, &ask).await;
        times.push(at.elapsed());
        let text = block(&turn, "project_notes");
        assert!(text.contains("Writing indicator"), "{n}: {text}");
    }
    share(&state, &root, Shares::default());
    let at = Instant::now();
    let _ = assemble(&state, &chat, "Why is there no status line?").await;
    times.sort();
    println!(
        "turn with recall p50 {:?} max {:?}, without {:?}",
        times[6],
        times[11],
        at.elapsed()
    );
}

/// Does the code model help with prose? `LMCODE_JINA_MODEL` names the folder.
#[cfg(feature = "cpu-embeddings")]
#[test]
#[ignore = "Requires the installed Jina files"]
fn prose_evaluation() {
    let model = std::path::PathBuf::from(std::env::var_os("LMCODE_JINA_MODEL").unwrap());
    let mut cpu = super::embed::Cpu::open(&model, 2).unwrap();
    let read = |text: &'static str| -> Vec<(&str, &str)> {
        text.lines().filter_map(|l| l.split_once('\t')).collect()
    };
    let facts = read(include_str!(
        "../../../benchmarks/retrieval/prose-facts.tsv"
    ));
    let queries = read(include_str!(
        "../../../benchmarks/retrieval/prose-queries.tsv"
    ));
    let texts: Vec<&str> = facts.iter().map(|f| f.1).collect();
    let owned: Vec<String> = texts.iter().map(|t| t.to_string()).collect();
    let mut vectors = std::collections::HashMap::new();
    for batch in owned.chunks(4) {
        for (text, v) in batch.iter().zip(recall::encode(&mut cpu, batch).unwrap()) {
            assert_eq!(v.len(), super::embed::DIM);
            vectors.insert(recall::hash(text), v);
        }
    }
    let (mut related, mut other, mut negative) = (vec![], vec![], vec![]);
    let mut score = [[0f64; 3]; 2];
    let mut volunteered = [0usize; 2];
    let positives = queries.iter().filter(|q| q.0 != "-").count() as f64;
    for (id, query) in &queries {
        let q = cpu.encode(&[query]).unwrap().remove(0);
        for (fact, text) in &facts {
            let v = &vectors[&recall::hash(text)];
            let s: f32 = q.iter().zip(v).map(|(a, b)| a * b).sum();
            match (*id, fact == id) {
                ("-", _) => negative.push(s),
                (_, true) => related.push(s),
                _ => other.push(s),
            }
        }
        for (n, vector) in [None, Some(q.as_slice())].into_iter().enumerate() {
            let ranked = recall::rank(query, vector, &texts, &vectors);
            if *id == "-" {
                volunteered[n] += ranked.len();
                continue;
            }
            if let Some(place) = ranked.iter().position(|r| facts[r.0].0 == *id) {
                score[n][0] += f64::from(place == 0);
                score[n][1] += f64::from(place < 3);
                score[n][2] += 1. / (place + 1) as f64;
            }
        }
    }
    for list in [&mut related, &mut other, &mut negative] {
        list.sort_by(f32::total_cmp);
    }
    let at = |list: &[f32], p: usize| list[(list.len() - 1) * p / 100];
    for (name, list) in [
        ("related", &related),
        ("other", &other),
        ("negative", &negative),
    ] {
        println!(
            "similarity {name}: p5 {:.3} p50 {:.3} p95 {:.3} max {:.3}",
            at(list, 5),
            at(list, 50),
            at(list, 95),
            at(list, 100)
        );
    }
    for (name, s) in ["lexical", "hybrid"].iter().zip(score) {
        println!(
            "{name}: hit@1 {:.2} hit@3 {:.2} MRR {:.3} over {positives}",
            s[0] / positives,
            s[1] / positives,
            s[2] / positives
        );
    }
    println!("records returned for unrelated questions [lexical, hybrid]: {volunteered:?}");
}

#[tokio::test]
async fn legacy_cached_and_rebuilt_history_exclude_retired_and_withdrawn_context() {
    for cached in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let (state, root, chat) = setup(dir.path());
        let vault = dir.path().join("Vault");
        fs::create_dir_all(&vault).unwrap();
        fs::write(
            vault.join("Limits.md"),
            "# Reply budget\n\nKeep 8k tokens free. NOTE_PROBE_47.\n",
        )
        .unwrap();
        let folder = notes::connect(&state.database().unwrap(), &root, &vault).unwrap();
        service::private_dir(&state.data_dir).unwrap();
        let mut db = index::open(&service::tests::cache_of_id(&state, &folder.id)).unwrap();
        let mut scope = Scope::notes(&folder.path, &[], Default::default()).unwrap();
        index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
        let ask = "What is the reply budget?";
        let vector = Fake.encode(&[ask]).unwrap().remove(0);
        state.retrieval.recall.remember(ask, vector);
        share(
            &state,
            &root,
            Shares {
                notes: true,
                facts: true,
                ..Default::default()
            },
        );
        let fact = state
            .database()
            .unwrap()
            .teach_fact(&root, "Reply budget FACT_PROBE_83", "ui")
            .unwrap();
        let first = crate::chat::assemble_turn(
            &state,
            &chat,
            ask,
            vec!["__workspace".into()],
            None,
            None,
            None,
        )
        .await
        .unwrap();
        let mut turns = crate::prompt::build_turn_messages(
            "fixture",
            &first.history,
            crate::prompt::volatile_scratchpad(&first.injections).as_deref(),
            &first.draft_message,
        );
        let sent = &turns.last().unwrap()["content"];
        assert!(
            sent.to_string().contains("NOTE_PROBE_47")
                && sent.to_string().contains("FACT_PROBE_83")
        );
        {
            let store = state.database().unwrap();
            let a = store
                .begin_turn_with_model_content(&chat, ask, sent)
                .unwrap();
            store.update_message(&a.id, "OK", "", "complete").unwrap();
            if cached {
                turns.push(json!({"role":"assistant","content":"OK"}));
                store.save_model_history(&chat, &a.id, &turns[1..]).unwrap();
            }
            store.retire_fact(&fact.id, true).unwrap();
        }
        share(&state, &root, Shares::default());
        let next = crate::chat::assemble_turn(
            &state,
            &chat,
            "Tell me more.",
            vec!["__workspace".into()],
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert!(
            block(&next.injections, "project_notes").is_empty()
                && block(&next.injections, "memory").is_empty()
        );
        let rebuilt = crate::prompt::build_turn_messages(
            "fixture",
            &next.history,
            crate::prompt::volatile_scratchpad(&next.injections).as_deref(),
            &next.draft_message,
        );
        let body = serde_json::to_string(&rebuilt).unwrap();
        assert!(
            !body.contains("NOTE_PROBE_47") && !body.contains("FACT_PROBE_83"),
            "{body}"
        );
        assert!(body.contains(ask));
    }
}

#[tokio::test]
async fn query_recall_is_scoped_and_finds_an_older_fact_for_followups() {
    let dir = tempfile::tempdir().unwrap();
    let (state, root, chat) = setup(dir.path());
    let mut ctx = crate::harness::HarnessCtx {
        state: &state,
        snapshot: crate::test_support::snapshot(&state, Path::new(&root), &["memory_recall"]),
        conversation_id: chat.clone(),
        run_id: "run".into(),
        step_id: "step".into(),
        depth: 0,
        access_mode: crate::permissions::AccessMode::FullAccess,
        preset_id: crate::presets::CODING.into(),
        inherit_tools: &[],
        emit: std::sync::Arc::new(|_, _| {}),
    };
    let id = {
        let store = state.database().unwrap();
        let provider = store.provider(PROVIDER).unwrap().unwrap();
        ctx.snapshot.base_url = provider.base_url;
        ctx.snapshot.api_format = provider.api_format;
        let id = store
            .teach_fact(&root, "Invoices belong in SQLite", "ui")
            .unwrap()
            .id;
        store
            .teach_fact("/another", "Invoices secret", "ui")
            .unwrap();
        for i in 0..30 {
            store
                .teach_fact(&root, &format!("Styling {i}"), "ui")
                .unwrap();
        }
        let a = store
            .begin_turn_with_model_content(
                &chat,
                "Where are invoices?",
                &json!("Where are invoices?"),
            )
            .unwrap();
        store.update_message(&a.id, "OK", "", "complete").unwrap();
        id
    };
    assert!(recall::query_facts(&ctx, "invoices", 3).await.is_err());
    share(
        &state,
        &root,
        Shares {
            facts: true,
            ..Default::default()
        },
    );
    let found = recall::query_facts(&ctx, "invoices", 3).await.unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].id, id);
    let turn = assemble(&state, &chat, "implement that").await;
    assert!(block(&turn.1, "memory").contains("Invoices belong"));
    state.database().unwrap().retire_fact(&id, true).unwrap();
    assert!(recall::query_facts(&ctx, "invoices", 3)
        .await
        .unwrap()
        .is_empty());
    move_endpoint(&state);
    assert!(recall::query_facts(&ctx, "invoices", 3).await.is_err());
}

#[test]
fn lookups_expire_in_replay_and_archives_without_erasing_user_or_assistant_text() {
    let result = crate::tool_envelope::normalize(
        json!({"facts":[{"fact":"RETIRED_78"}]}),
        crate::tool_envelope::Family::Harness,
    );
    for content in [
        result.to_string(),
        json!({"request":{"name":"memory_recall"},"result":result}).to_string(),
    ] {
        let mut messages = vec![
            json!({"role":"user","content":"Show the decision"}),
            json!({"role":"tool","tool_call_id":"lookup","content":content}),
            json!({"role":"assistant","content":"Quoted text stays."}),
        ];
        assert!(recall::legacy_archive(&json!({"messages":messages})));
        assert!(recall::legacy_archive(
            &json!({"entries":[{"content":content}]})
        ));
        recall::forget_turn(&mut messages);
        assert!(!recall::legacy_history(&messages));
        assert!(!messages[1].to_string().contains("RETIRED_78"));
        assert_eq!(messages[1]["tool_call_id"], "lookup");
        assert_eq!(messages[2]["content"], "Quoted text stays.");
    }
}

#[tokio::test]
async fn document_context_tracks_live_edits_and_expires_with_its_grant() {
    let dir = tempfile::tempdir().unwrap();
    let (state, root, chat) = setup(dir.path());
    let guide = Path::new(&root).join("guide.md");
    fs::write(&guide, "Falcon uses SQLite.").unwrap();
    let index = crate::document_index::DocumentIndex {
        enabled: true,
        paths: vec!["guide.md".into()],
        updated_at: 1,
    };
    state
        .database()
        .unwrap()
        .save_setting("document_indexes_v1", &json!({(root.clone()):index}))
        .unwrap();
    let plan = crate::chat::assemble_turn(
        &state,
        &chat,
        "Falcon database",
        vec!["__workspace".into()],
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert!(block(&plan.injections, "project_documents").contains("SQLite"));
    let docs = crate::document_index::retrieve_from_index(index, &root, "Falcon").unwrap();
    let items = vec![recall::document(docs[0].clone())];
    let allowed = || recall::current(&state, &root, Some(PROVIDER), false, &items);
    assert!(allowed());
    fs::write(&guide, "Falcon uses SQLite. Updated.").unwrap();
    assert!(!allowed());
    fs::write(&guide, "Falcon uses SQLite.").unwrap();
    crate::document_index::forget_project(&state.database().unwrap(), &root).unwrap();
    assert!(!allowed());
}
