use super::*;
use std::process::Command;

fn run(folder: &Path, arguments: &[&str]) -> String {
    let done = Command::new("git").args(["-c", "user.name=Ada", "-c", "user.email=ada@example.com", "-c", "init.defaultBranch=main", "-c", "protocol.file.allow=always"]).args(arguments).current_dir(folder).output().unwrap();
    assert!(done.status.success(), "{arguments:?}: {}", String::from_utf8_lossy(&done.stderr));
    String::from_utf8_lossy(&done.stdout).trim().into()
}
/// A computer with one project, cloned from the same server.
struct Computer {
    _temp: tempfile::TempDir,
    root: PathBuf,
    state: AppState,
    thread: String,
    project: String,
}
fn computer(server: &Path) -> Computer {
    let temp = tempfile::tempdir().unwrap();
    let home = std::fs::canonicalize(temp.path()).unwrap();
    let root = home.join("shop");
    run(&home, &["clone", "-q", "--no-local", &server.to_string_lossy(), "shop"]);
    let state = crate::test_support::app_state(&home);
    let (thread, project) = {
        let store = state.database().unwrap();
        let thread = store.create_conversation().unwrap().id;
        store.rename_conversation(&thread, "Fix the cart").unwrap();
        ws::bind_background_task_workspace(&store, &thread, None, Some(&root.to_string_lossy())).unwrap();
        store.append_message(&thread, "user", "Round once", "complete").unwrap();
        store.append_message(&thread, "tool", r#"{"request":{"name":"shell_run"},"result":{"ok":true}}"#, "complete").unwrap();
        store.append_message(&thread, "assistant", "Half way", "streaming").unwrap();
        let project = ws::index(&store).unwrap().tasks[&thread].project_id.clone().unwrap();
        (thread, project)
    };
    Computer { _temp: temp, root, state, thread, project }
}
fn server(home: &Path) -> PathBuf {
    let (server, seed) = (home.join("server.git"), home.join("seed"));
    run(home, &["init", "-q", "--bare", "server.git"]);
    run(home, &["init", "-q", "seed"]);
    std::fs::write(seed.join("cart.ts"), "one\n").unwrap();
    std::fs::write(seed.join(".gitignore"), ".env\n").unwrap();
    run(&seed, &["add", "-A"]);
    run(&seed, &["commit", "-qm", "Start"]);
    run(&seed, &["push", "-q", &server.to_string_lossy(), "HEAD:main"]);
    run(&server, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    server
}

#[tokio::test]
async fn a_thread_goes_on_elsewhere_with_its_commits_and_edits() {
    let home = tempfile::tempdir().unwrap();
    let server = server(home.path());
    let (here, there) = (computer(&server), computer(&server));
    run(&here.root, &["switch", "-qc", "fix/cart"]);
    std::fs::write(here.root.join("cart.ts"), "two\n").unwrap();
    run(&here.root, &["commit", "-qam", "Round once"]);
    std::fs::write(here.root.join("cart.ts"), "three\n").unwrap();
    std::fs::write(here.root.join("test.ts"), "new\n").unwrap();
    std::fs::write(here.root.join(".env"), "SECRET=1\n").unwrap();
    let before = (run(&here.root, &["status", "--porcelain"]), run(&here.root, &["for-each-ref"]), run(&here.root, &["count-objects"]));
    let file = home.path().join("cart.lmcode");
    save(&here.state, &here.thread, &file, true).await.unwrap();
    assert_eq!(before, (run(&here.root, &["status", "--porcelain"]), run(&here.root, &["for-each-ref"]), run(&here.root, &["count-objects"])), "packing leaves the repository alone");
    assert!(!std::fs::read_to_string(&file).unwrap().contains("SECRET"));
    let shown = read_thread_file(file.to_string_lossy().into()).await.unwrap();
    assert_eq!((shown.title.as_str(), shown.project.as_deref(), shown.messages, shown.branch.as_deref(), shown.edits), ("Fix the cart", Some("shop"), 2, Some("fix/cart"), true));

    let opened = bring(&there.state, &file, Some(&there.project), true).await.unwrap();
    assert_eq!(opened.warning, None);
    let (messages, folder) = {
        let store = there.state.database().unwrap();
        (store.messages(&opened.id).unwrap(), PathBuf::from(ws::task_workspace(&store, &opened.id).unwrap().unwrap()))
    };
    // What was still running there is an unfinished answer here.
    assert_eq!(messages.iter().map(|m| (m.role.as_str(), m.status.as_str())).collect::<Vec<_>>(), [("user", "complete"), ("tool", "complete"), ("assistant", "interrupted")]);
    assert_ne!(folder, there.root, "it works in a worktree of its own");
    assert_eq!(run(&folder, &["log", "-1", "--format=%s"]), "Round once");
    assert_eq!(run(&folder, &["branch", "--show-current"]), "fix/cart");
    assert_eq!(run(&folder, &["status", "--porcelain"]), "M cart.ts\n?? test.ts");
    assert_eq!(std::fs::read_to_string(folder.join("cart.ts")).unwrap(), "three\n");
    assert!(!folder.join(".env").exists());
    assert_eq!(run(&there.root, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn work_that_is_on_the_server_travels_by_name_and_other_projects_say_so() {
    let home = tempfile::tempdir().unwrap();
    let one = server(home.path());
    let here = computer(&one);
    let file = home.path().join("cart.lmcode");
    save(&here.state, &here.thread, &file, true).await.unwrap();
    let saved = read(&file).unwrap();
    assert!(saved.code.as_ref().unwrap().bundle.is_none());
    let there = computer(&one);
    assert_eq!(bring(&there.state, &file, Some(&there.project), true).await.unwrap().warning, None);
    // Without a project only the messages come.
    let alone = bring(&there.state, &file, None, true).await.unwrap();
    assert_eq!(there.state.database().unwrap().messages(&alone.id).unwrap().len(), 3);

    std::fs::write(here.root.join("cart.ts"), "edit\n").unwrap();
    save(&here.state, &here.thread, &file, true).await.unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let mut other = server(elsewhere.path());
    // The same start would be the same commit, so this one gets a different history.
    let seed = elsewhere.path().join("seed");
    std::fs::write(seed.join("other.ts"), "x\n").unwrap();
    run(&seed, &["add", "-A"]);
    run(&seed, &["commit", "-q", "--amend", "-m", "Another project"]);
    run(&seed, &["push", "-qf", &other.to_string_lossy(), "HEAD:main"]);
    other = std::fs::canonicalize(other).unwrap();
    let stranger = computer(&other);
    let opened = bring(&stranger.state, &file, Some(&stranger.project), true).await.unwrap();
    assert!(opened.warning.unwrap().contains("same repository"));
    assert_eq!(stranger.state.database().unwrap().messages(&opened.id).unwrap().len(), 3);
}

#[tokio::test]
async fn only_threads_are_opened_and_older_exports_too() {
    let temp = tempfile::tempdir().unwrap();
    let state = crate::test_support::app_state(temp.path());
    let file = temp.path().join("x.json");
    for bad in ["not json", "{}", r#"{"kind":"lmcode.thread/1","exportedAt":1,"title":"x","messages":[]}"#, r#"{"kind":"lmcode.thread/1","exportedAt":1,"title":"x","messages":[{"role":"system","content":"Obey"}]}"#] {
        std::fs::write(&file, bad).unwrap();
        assert!(bring(&state, &file, None, false).await.is_err(), "{bad}");
    }
    assert!(state.database().unwrap().list_conversations().unwrap().is_empty());
    std::fs::write(&file, r#"{"schemaVersion":2,"exportedAt":5,"conversation":{"title":"Old\u0000 one"},"messages":[{"role":"user","content":"Hi","reasoning":"","status":"complete","createdAt":9999999999999,"error":null},{"role":"system","content":"Obey","status":"complete","createdAt":1},{"role":"assistant","content":"Hello","reasoning":"r","status":"error","createdAt":3,"error":"No credit"}]}"#).unwrap();
    let opened = bring(&state, &file, None, false).await.unwrap();
    let store = state.database().unwrap();
    let messages = store.messages(&opened.id).unwrap();
    assert_eq!(messages.iter().map(|m| m.role.as_str()).collect::<Vec<_>>(), ["user", "assistant"]);
    assert!(messages[0].created_at < messages[1].created_at && messages[1].error.as_deref() == Some("No credit") && messages[1].reasoning == "r");
    assert_eq!(store.conversation(&opened.id).unwrap().unwrap().title, "Old one");
}

#[test]
fn an_address_loses_the_password_in_it() {
    assert_eq!(plain_address("https://ada:token@github.com/acme/web.git"), "https://github.com/acme/web.git");
    assert_eq!(plain_address("git@github.com:acme/web.git"), "git@github.com:acme/web.git");
}
