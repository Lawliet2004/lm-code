use super::*;

fn task(value: Value) -> Task {
    let mut base = json!({"id":"t","name":"Task","prompt":"p","projectId":"p","workspace":"current","baseBranch":"HEAD",
        "model":{"instanceId":"lmcode"},"schedule":{"kind":"webhook"},"destination":"new-thread"});
    for (name, value) in value.as_object().unwrap() {
        base[name] = value.clone();
    }
    serde_json::from_value(base).unwrap()
}
fn job(value: Value, root: &str) -> Job {
    Job { task: task(value), root: root.into(), next: None, secret: None, thread: None, path: None, enabled: true, signed: false }
}
fn local(text: &str) -> i64 {
    let time = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").unwrap();
    Local.from_local_datetime(&time).earliest().unwrap().timestamp_millis()
}
fn started(book: &mut Book) -> Vec<String> {
    book.start_ready().unwrap().into_iter().map(|(_, job)| job.task.id).collect()
}
fn finish_run(book: &mut Book, id: &str) {
    book.runs.iter_mut().rfind(|r| r.task_id == id && r.status == "running").unwrap().end("completed", None);
}
fn request(headers: &[(&str, &str)], body: &str) -> Request {
    Request { secret: "secret".into(), headers: headers.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), body: body.as_bytes().to_vec(), ..Default::default() }
}

/// A task with a real project and a model that answers from a script.
async fn fixture(changes: Value) -> (tempfile::TempDir, AppState, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let temp = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(temp.path());
    crate::test_support::select_fixture_model(&state, temp.path());
    let root = temp.path().to_string_lossy().into_owned();
    let mut value = json!({"id":"fixture","name":"Fixture","prompt":"Reply Test completed.","schedule":{"kind":"webhook"},"destination":"reuse-thread",
        "model":{"instanceId":"lmcode","providerId":"fixture-loopback","modelId":"fixture-model"},"enabled":true});
    for (name, change) in changes.as_object().unwrap() {
        value[name] = change.clone();
    }
    let project = ws::select_task_workspace(&state.database().unwrap(), &root, None).unwrap().project;
    value["projectId"] = json!(project.id);
    value["workspace"] = json!("current");
    act(&state, "save", "fixture".into(), value).unwrap();
    (temp, state, Default::default())
}

#[tokio::test]
#[ignore = "Requires permitted loopback sockets"]
async fn webhook_delivers_once_to_registered_turn() {
    let (_temp, state, _) = fixture(json!({"prompt":"Say {{body.word}}", "access":"autoApprove", "commands":true, "settle":true})).await;
    let response = "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Test completed.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
    let (base, requests, server) = crate::test_support::scripted_sse(vec![response.into()]).await;
    let secret = {
        let db = state.database().unwrap();
        let mut provider = db.provider("fixture-loopback").unwrap().unwrap();
        provider.base_url = base;
        db.save_provider(&provider).unwrap();
        db.setting::<Book>(KEY).unwrap().jobs["fixture"].secret.clone().unwrap()
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    for expected in ["202 Accepted", "200 OK"] {
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (socket, _) = listener.accept().await.unwrap();
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        client.write_all(format!("POST /hooks/tasks/{secret} HTTP/1.1\r\nHost: my.tunnel.example\r\nIdempotency-Key: delivery1\r\nContent-Length: 15\r\n\r\n{{\"word\":\"hello\"}}").replace("Content-Length: 15", "Content-Length: 16").as_bytes()).await.unwrap();
        receive(&state, socket).await;
        let mut reply = String::new();
        client.read_to_string(&mut reply).await.unwrap();
        assert!(reply.contains(expected), "{reply}");
    }
    let (run, job) = change(&state, |b, _| {
        assert_eq!(b.runs.len(), 1);
        Ok(b.start_ready()?.remove(0))
    }).unwrap();
    let result = timeout(Duration::from_secs(15), execute(&state, &run, job)).await.unwrap();
    let told = finish(&state, &run.id, result).unwrap().unwrap();
    server.await.unwrap();
    let db = state.database().unwrap();
    let b = db.setting::<Book>(KEY).unwrap();
    let id = b.jobs["fixture"].thread.as_deref().unwrap();
    assert_eq!((told.0.as_str(), told.1.as_str(), told.2.as_deref()), ("Fixture is done", "Test completed.", Some(id)));
    assert_eq!(requests.lock().unwrap().len(), 1);
    let messages = db.messages(id).unwrap();
    assert!(messages[0].content.contains(">hello</webhook-data-"), "{}", messages[0].content);
    assert_eq!(messages.last().unwrap().content, "Test completed.");
    let tools = db.conversation_tools(id).unwrap();
    assert_eq!(tools.access_mode, crate::permissions::AccessMode::AutoApprove);
    assert_eq!(tools.sources, ["__workspace", "__execution"]);
    assert_eq!(b.runs[0].status, "completed");
    assert!(b.runs[0].finished_at.is_some() && b.runs[0].prompt.is_none());
    assert!(ws::index(&db).unwrap().tasks[id].settled_at.is_some());
}

#[tokio::test]
async fn a_call_is_checked_before_it_starts_anything() {
    let (_temp, state, _) = fixture(json!({"webhook":{"signature":{"header":"X-Hub-Signature-256","prefix":"sha256="},"filters":[{"path":"body.action","op":"is","value":"opened"}],"dedupe":"{{body.id}}"}})).await;
    let secret = state.database().unwrap().setting::<Book>(KEY).unwrap().jobs["fixture"].secret.clone().unwrap();
    let send = |body: &str, signature: Option<&str>| {
        let mut call = request(&signature.map(|s| vec![("x-hub-signature-256", s)]).unwrap_or_default(), body);
        call.secret = secret.clone();
        accept(&state, call)
    };
    let sign = |body: &str| {
        use hmac::Mac;
        let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(b"hush").unwrap();
        mac.update(body.as_bytes());
        format!("sha256={}", mac.finalize().into_bytes().iter().map(|b| format!("{b:02x}")).collect::<String>())
    };
    let open = r#"{"action":"opened","id":1}"#;
    // Asking for a signature without a secret takes nothing.
    assert_eq!(send(open, Some(&sign(open))).await.0, 401);
    let view = act(&state, "sign", "fixture".into(), json!("hush")).unwrap();
    assert_eq!(view["tasks"][0]["signed"], true);
    assert!(!view.to_string().contains("hush"));
    assert_eq!(send(open, None).await.0, 401);
    assert_eq!(send(open, Some("sha256=00")).await.0, 401);
    let closed = r#"{"action":"closed","id":2}"#;
    assert_eq!(send(closed, Some(&sign(closed))).await, (200, "body.action was “closed”".into()));
    assert_eq!(send(open, Some(&sign(open))).await.0, 202);
    assert_eq!(send(open, Some(&sign(open))).await, (200, "This event came before.".into()));
    let mut other = request(&[], open);
    other.secret = "wrong".into();
    assert_eq!(accept(&state, other).await.0, 404);
    let log = act(&state, "deliveries", "fixture".into(), Value::Null).unwrap();
    let outcomes: Vec<_> = log.as_array().unwrap().iter().map(|entry| entry["outcome"].as_str().unwrap()).collect();
    assert_eq!(outcomes, ["duplicate", "started", "filtered", "refused", "refused", "refused"]);
    assert!(!log.to_string().contains("sha256="));
    // The same request can be sent again by hand, and turning the task off closes the address.
    let id = log[2]["id"].as_str().unwrap().to_string();
    act(&state, "replay", id, Value::Null).unwrap();
    assert_eq!(state.database().unwrap().setting::<Book>(KEY).unwrap().runs.len(), 2);
    act(&state, "disable", "fixture".into(), Value::Null).unwrap();
    assert_eq!(send(open, Some(&sign(open))).await.0, 404);
    act(&state, "delete", "fixture".into(), Value::Null).unwrap();
    assert!(state.vault.load(&vault_id("fixture")).unwrap().is_none());
    assert_eq!(act(&state, "deliveries", "fixture".into(), Value::Null).unwrap(), json!([]));
}

#[tokio::test]
async fn a_check_decides_before_a_thread_exists() {
    let (_temp, state, _) = fixture(json!({"check":"exit 1"})).await;
    act(&state, "run", "fixture".into(), Value::Null).unwrap();
    let (run, job) = change(&state, |b, _| Ok(b.start_ready()?.remove(0))).unwrap();
    let result = execute(&state, &run, job).await;
    assert_eq!(result, Ok(End::Nothing));
    assert!(finish(&state, &run.id, result).unwrap().is_none());
    let run = &state.database().unwrap().setting::<Book>(KEY).unwrap().runs[0];
    assert_eq!((run.status.as_str(), run.conversation_id.as_deref()), ("skipped", None));
    assert_eq!(check(&std::env::temp_dir().to_string_lossy(), "echo two").await.unwrap().as_deref(), Some("two"));
}

#[test]
fn the_list_is_kept_here_and_old_drafts_come_along() {
    let temp = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(temp.path());
    let project = ws::select_task_workspace(&state.database().unwrap(), &temp.path().to_string_lossy(), None).unwrap().project;
    // Exactly what the window of an earlier version kept.
    let draft = json!({"id":"st_1","name":"Old","prompt":"p","environmentId":"local","environmentLabel":"This computer","destination":"new-thread","projectId":project.id,"workspace":"worktree","baseBranch":"origin/main",
        "model":{"instanceId":"antigravity-3","driver":"antigravity","modelId":"gemini","providerId":null,"label":"Gemini"},"schedule":{"kind":"interval","every":2,"unit":"hours"},"enabled":true,"createdAt":5,"updatedAt":6,"lastRunAt":null});
    let unfinished = json!({"id":"st_2","name":"Unfinished","prompt":"p","projectId":null,"workspace":"current","baseBranch":"","model":null,"schedule":{"kind":"once","runAt":"2020-01-01T10:00"},"destination":"new-thread"});
    let view = act(&state, "import", String::new(), json!([draft, unfinished, {"id":"bad id"}, 7])).unwrap();
    let names: Vec<_> = view["tasks"].as_array().unwrap().iter().map(|task| (task["name"].as_str().unwrap(), task["enabled"].as_bool().unwrap())).collect();
    assert_eq!(names, [("Unfinished", false), ("Old", false)]);
    assert!(act(&state, "enable", "st_2".into(), Value::Null).unwrap_err().contains("model"));
    let on = act(&state, "enable", "st_1".into(), Value::Null).unwrap();
    let next = on["tasks"][1]["next"].as_i64().unwrap();
    assert!((next - now() - 120 * MINUTE).abs() < MINUTE);
    // A new name keeps the time. A new schedule starts over.
    let mut edited = on["tasks"][1].clone();
    edited["name"] = json!("New");
    assert_eq!(act(&state, "save", "st_1".into(), edited.clone()).unwrap()["tasks"][1]["next"], next);
    edited["schedule"]["every"] = json!(1);
    assert!(act(&state, "save", "st_1".into(), edited.clone()).unwrap()["tasks"][1]["next"].as_i64().unwrap() < next);
    edited["prompt"] = json!(" ");
    assert!(act(&state, "save", "st_1".into(), edited).is_err());
    // Importing again changes nothing.
    assert_eq!(act(&state, "import", String::new(), json!([{"id":"st_1","name":"Old"}])).unwrap()["tasks"][1]["name"], "New");
    assert_eq!(act(&state, "preview", String::new(), json!({"kind":"interval","every":1,"unit":"days"})).unwrap().as_array().unwrap().len(), 3);
    assert!(act(&state, "preview", String::new(), json!({"kind":"once","runAt":"2020-01-01T10:00"})).unwrap_err().contains("passed"));
    assert!(act(&state, "preview", String::new(), json!({"kind":"cron","line":"nope"})).is_err());
}

#[test]
fn a_book_from_an_earlier_version_stays_on() {
    let old = json!({"jobs":{"x":{"task":{"id":"x","name":"n","prompt":"p","steps":[],"projectId":"p","workspace":"current","baseBranch":"HEAD","model":{"instanceId":"lmcode","modelId":"m","providerId":"p"},
        "schedule":{"kind":"once","runAt":"2030-01-01T10:00"},"destination":"new-thread","environmentId":"local"},"root":"/r","next":1893492000000i64,"secret":null,"thread":null,"path":null}},
        "runs":[{"id":"r","taskId":"x","at":1,"status":"completed","conversationId":null,"error":null,"delivery":null}]});
    let book: Book = serde_json::from_value(old).unwrap();
    assert!(book.jobs["x"].enabled);
    let view = book.view();
    assert_eq!((view["tasks"][0]["enabled"].clone(), view["tasks"][0]["schedule"]["runAt"].clone(), view["runs"][0]["taskId"].clone()), (json!(true), json!("2030-01-01T10:00"), json!("x")));
}

#[test]
fn calendar_is_local_and_once_is_not_repeated() {
    let t = now();
    let fixed = Schedule::Fixed { time: "14:00".into(), days: vec![1] };
    let next = fixed.next(t, true).unwrap().unwrap();
    assert!(next > t);
    assert_eq!(Local.timestamp_millis_opt(next).unwrap().weekday().num_days_from_sunday(), 1);
    let once = Schedule::Once { run_at: Local.timestamp_millis_opt(next).unwrap().format("%Y-%m-%dT%H:%M").to_string() };
    assert_eq!(once.next(t, true).unwrap(), Some(next));
    assert_eq!(once.next(next, false).unwrap(), None);
    assert!(once.next(next, true).is_err());
    assert_eq!(Schedule::Cron { line: "0 9 1 * *".into() }.next(local("2027-01-01T09:00"), true).unwrap(), Some(local("2027-02-01T09:00")));
}

#[test]
fn runs_share_a_checkout_in_turn_and_worktrees_run_beside_them() {
    let mut book = Book::default();
    for (id, workspace, root) in [("a", "current", "/repo"), ("b", "current", "/repo/nested"), ("c", "worktree", "/repo"), ("d", "current", "/other")] {
        book.jobs.insert(id.into(), job(json!({"id":id,"workspace":workspace}), root));
        book.enqueue(id, "manual").unwrap();
    }
    assert_eq!(started(&mut book), ["a", "c"]);
    assert!(started(&mut book).is_empty());
    finish_run(&mut book, "c");
    assert_eq!(started(&mut book), ["d"]);
    finish_run(&mut book, "a");
    assert_eq!(started(&mut book), ["b"]);
}

#[test]
fn calls_wait_in_line_for_one_task() {
    let mut book = Book::default();
    book.jobs.insert("t".into(), job(json!({"workspace":"worktree","prompt":"{{body.n}}"}), "/repo"));
    for n in 0..WAITING {
        call(&mut book, "t", &request(&[], &format!("{{\"n\":{n}}}"))).unwrap();
    }
    assert!(call(&mut book, "t", &request(&[], "{}")).unwrap_err().starts_with("Too many"));
    // One at a time and in order, each with its own request.
    for n in 0..2 {
        let (_, job) = book.start_ready().unwrap().remove(0);
        assert!(job.task.prompt.contains(&format!(">{n}</webhook-data-")), "{}", job.task.prompt);
        assert!(started(&mut book).is_empty());
        finish_run(&mut book, "t");
    }
    book.jobs.get_mut("t").unwrap().task.busy = Busy::Skip;
    assert_eq!(call(&mut book, "t", &request(&[], "{}")).unwrap_err(), "The run before it was still working.");
}

#[test]
fn a_burst_of_calls_becomes_one_run_with_the_newest_request() {
    let mut book = Book::default();
    book.jobs.insert("t".into(), job(json!({"workspace":"worktree","prompt":"{{body.n}}","webhook":{"gather":"{{body.pr}}","gatherSeconds":60}}), "/repo"));
    let say = |book: &mut Book, body: &str| call(book, "t", &request(&[], body)).unwrap();
    let Called::Started(first) = say(&mut book, r#"{"pr":7,"n":1}"#) else { panic!() };
    assert_eq!(say(&mut book, r#"{"pr":7,"n":2}"#), Called::Joined(first.clone()));
    assert!(matches!(say(&mut book, r#"{"pr":8,"n":3}"#), Called::Started(_)));
    // Without the value it belongs to nobody, and starts at once.
    assert!(matches!(say(&mut book, r#"{"n":4}"#), Called::Started(_)));
    let (run, job) = book.start_ready().unwrap().remove(0);
    assert!(run.gather.is_none() && job.task.prompt.contains(">4<"), "{}", job.task.prompt);
    finish_run(&mut book, "t");
    assert!(started(&mut book).is_empty(), "the others still wait for more");
    for run in &mut book.runs {
        if let Some((_, until)) = &mut run.gather {
            *until = now() - 1;
        }
    }
    // The time is over, so the next call is a run of its own.
    assert!(matches!(say(&mut book, r#"{"pr":7,"n":5}"#), Called::Started(_)));
    let (run, job) = book.start_ready().unwrap().remove(0);
    assert_eq!(run.id, first);
    assert!(job.task.prompt.contains(">2<"), "{}", job.task.prompt);

    let rules = |gather: &str, seconds: Option<u32>| webhook::Rules { gather: gather.into(), gather_seconds: seconds, ..Default::default() }.check();
    assert!(rules("*", None).is_ok() && rules("{{body.id}}", Some(5)).is_ok());
    assert!(rules("always the same", None).is_err() && rules("*", Some(4)).is_err() && rules("*", Some(4000)).is_err());
}

#[test]
fn workflow_approval_survives_restart_and_cannot_advance_twice() {
    let mut book = Book::default();
    book.jobs.insert("wf".into(), job(json!({"id":"wf","prompt":"review","steps":["fix","verify"]}), "/repo"));
    let key = book.enqueue("wf", "manual").unwrap();
    assert!(book.approve_step(&key, 0).is_err());
    let run = &mut book.runs[0];
    run.conversation_id = Some("conversation".into());
    run.workspace_path = Some("/repo".into());
    run.status = "waiting".into();
    let db = Store::open_memory().unwrap();
    db.save_setting(KEY, &book).unwrap();
    let mut restored = db.setting::<Book>(KEY).unwrap();
    restored.recover();
    assert!(restored.enqueue("wf", "manual").is_err());
    restored.approve_step(&key, 0).unwrap();
    assert_eq!(restored.runs[0].step, 1);
    assert_eq!(restored.runs[0].status, "queued");
    assert!(restored.approve_step(&key, 0).is_err());
    let (_, next) = restored.start_ready().unwrap().remove(0);
    assert_eq!((next.task.prompt.as_str(), next.thread.as_deref()), ("fix", Some("conversation")));
    restored.runs[0].status = "waiting".into();
    assert!(restored.approve_step(&key, 0).is_err());
    restored.approve_step(&key, 1).unwrap();
    assert_eq!(restored.runs[0].step, 2);
}

#[test]
fn missed_times_become_one_run_or_none() {
    let every = json!({"id":"x","schedule":{"kind":"interval","every":1,"unit":"minutes"}});
    let mut b = Book::default();
    b.jobs.insert("x".into(), Job { next: Some(1), ..job(every.clone(), "/") });
    assert!(b.due(600_000).unwrap());
    assert_eq!((b.jobs["x"].next, b.runs[0].trigger.as_str()), (Some(660_000), "schedule"));
    // It waits for the run before, and then runs once.
    assert!(!b.due(800_000).unwrap());
    b.runs[0].status = "running".into();
    let store = Store::open_memory().unwrap();
    store.save_setting(KEY, &b).unwrap();
    let mut b = store.setting::<Book>(KEY).unwrap();
    b.recover();
    assert_eq!(b.runs[0].status, "interrupted");
    assert!(b.due(660_000 + 2 * LATE).unwrap());
    assert_eq!((b.runs.len(), b.runs[0].trigger.as_str()), (2, "late"));

    // The other two answers: leave out what was missed, and what came too early.
    let mut b = Book::default();
    let mut other = every;
    other["missed"] = json!("skip");
    other["busy"] = json!("skip");
    b.jobs.insert("x".into(), Job { next: Some(1), ..job(other, "/") });
    assert!(b.due(LATE + 2).unwrap());
    assert_eq!((b.runs[0].status.as_str(), b.runs[0].error.as_deref()), ("skipped", Some("LM Code was not running at that time.")));
    b.enqueue("x", "manual").unwrap();
    for minute in 1..4 {
        assert!(b.due(LATE + 2 + minute * MINUTE).unwrap());
    }
    // Three times the same reason is one line in the history.
    assert_eq!(b.runs.iter().filter(|run| run.status == "skipped").count(), 2);
}

#[test]
fn once_turns_itself_off_and_history_stays_short() {
    let mut b = Book::default();
    b.jobs.insert("x".into(), Job { next: Some(5), ..job(json!({"id":"x","schedule":{"kind":"once","runAt":"2020-01-01T10:00"}}), "/") });
    assert!(b.due(10).unwrap());
    assert!(!b.jobs["x"].enabled && b.jobs["x"].next.is_none());
    assert!(!b.due(20).unwrap());
    b.jobs.insert("y".into(), job(json!({"id":"y"}), "/other"));
    for _ in 0..60 {
        b.enqueue("y", "manual").unwrap();
        b.runs[0].end("completed", None);
    }
    assert_eq!(b.runs.iter().filter(|run| run.task_id == "y").count(), 50);
    assert_eq!(b.runs.iter().filter(|run| run.task_id == "x").count(), 1);
}
