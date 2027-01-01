use super::*;
use std::fs;

struct Fixture {
    _dir: tempfile::TempDir,
    state: AppState,
    root: PathBuf,
}
async fn run(root: &Path, args: &[&str]) -> String {
    git(root.to_str().unwrap(), args).await.unwrap()
}
async fn repository(root: &Path) {
    fs::create_dir_all(root).unwrap();
    run(root, &["init", "-b", "main"]).await;
    for (key, value) in [("user.name", "Fixture"), ("user.email", "fixture@example.invalid"), ("commit.gpgSign", "false"), ("core.hooksPath", ".no-hooks")] {
        run(root, &["config", key, value]).await;
    }
    fs::write(root.join("a.txt"), "one\n").unwrap();
    fs::write(root.join(".gitignore"), ".env*\nnode_modules/\n").unwrap();
    run(root, &["add", "-A"]).await;
    run(root, &["commit", "-m", "Start"]).await;
}
impl Fixture {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap().join("shop");
        repository(&root).await;
        let state = crate::test_support::app_state(dir.path());
        Self { state, root, _dir: dir }
    }
    fn thread(&self, folder: &Path) -> String {
        let store = self.state.database().unwrap();
        let id = store.create_conversation().unwrap().id;
        ws::select_task_workspace(&store, folder.to_str().unwrap(), Some(&id)).unwrap();
        id
    }
    async fn started(&self, message: &str) -> (String, Created) {
        let id = self.thread(&self.root);
        let made = create(&self.state, &id, Start { message: message.into(), ..Default::default() }).await.unwrap();
        (id, made)
    }
    fn rules(&self, change: impl FnOnce(&mut Settings)) {
        let store = self.state.database().unwrap();
        let mut next = settings(&store).unwrap();
        change(&mut next);
        check(&mut next).unwrap();
        store.save_setting(SETTINGS, &next).unwrap();
    }
    fn meta(&self, id: &str, change: impl FnOnce(&mut ws::TaskMeta)) {
        let store = self.state.database().unwrap();
        let mut index = ws::index(&store).unwrap();
        change(index.tasks.get_mut(id).unwrap());
        store.save_setting("workspace_index_v1", &index).unwrap();
    }
    fn age(&self, id: &str, days: i64) {
        let then = now() - days * DAY;
        let store = self.state.database().unwrap();
        store.connection.execute("UPDATE conversations SET updated_at=?1 WHERE id=?2", rusqlite::params![then, id]).unwrap();
        remember(&store, |all| all.values_mut().filter(|item| item.conversation == id).for_each(|item| item.created_at = then)).unwrap();
    }
}

fn made_in(shop: &Fixture, path: &str) -> Made {
    made(&shop.state.database().unwrap()).unwrap().remove(path).unwrap()
}

#[test]
fn names_come_from_the_telling_words() {
    assert_eq!(slug("Please fix the cart total rounding in checkout"), "fix-cart-total-rounding-checkout");
    assert_eq!(slug("Can you look at https://example.com/x and add Apple Pay?"), "look-add-apple-pay");
    assert_eq!(slug("Don't crash on empty input"), "dont-crash-empty-input");
    assert_eq!(slug("Почему не работает?"), "thread");
    assert_eq!(slug(""), "thread");
    assert!(slug(&"supercalifragilistic ".repeat(9)).len() <= 40);
}

#[test]
fn settings_are_checked_before_they_are_saved() {
    let saved = |change: fn(&mut Settings)| {
        let mut next = Settings::default();
        change(&mut next);
        check(&mut next).map(|()| next)
    };
    assert_eq!(saved(|s| s.branch_prefix = " /team/sam/ ".into()).unwrap().branch_prefix, "team/sam");
    assert!(saved(|s| s.branch_prefix = "a b".into()).is_err());
    assert!(saved(|s| s.branch_prefix = "-x".into()).is_err());
    assert!(saved(|s| s.location = "relative/folder".into()).is_err());
    assert!(saved(|s| s.location = "~/trees".into()).is_ok());
    assert!(saved(|s| s.copy_files = vec!["../secret".into()]).is_err());
    assert_eq!(saved(|s| s.copy_files = vec![" .env* ".into(), "".into()]).unwrap().copy_files, [".env*"]);
}

#[test]
fn local_changes_protect_as_chosen() {
    let found = Changes::read("R  new.rs\0old.rs\0 M a.rs\0?? note.md\0!! node_modules/\0!! .env\0");
    assert_eq!((found.edited, found.new, found.ignored), (2, 1, 1));
    assert_eq!(found.files.len(), 3);
    let new_file = Changes { new: 1, ..Default::default() };
    assert_eq!(new_file.protect(Keep::Uncommitted).unwrap(), "has 1 new file");
    assert_eq!(new_file.protect(Keep::Tracked), None);
    let secret = Changes { ignored: 1, ..Default::default() };
    assert_eq!(secret.protect(Keep::Uncommitted), None);
    assert!(secret.protect(Keep::Any).is_some());
}

#[tokio::test]
async fn a_thread_stays_in_its_project_and_works_in_its_own_folder() {
    let f = Fixture::new().await;
    fs::write(f.root.join("a.txt"), "unsaved\n").unwrap();
    let (first, one) = f.started("Fix the cart total").await;
    let (_, two) = f.started("Fix the cart total").await;
    assert_eq!(one.branch, "lmcode/fix-cart-total");
    assert_eq!(two.branch, "lmcode/fix-cart-total-2");
    assert_ne!(one.path, two.path);
    assert_eq!(fs::read_to_string(Path::new(&one.path).join("a.txt")).unwrap(), "one\n");
    assert_eq!(fs::read_to_string(f.root.join("a.txt")).unwrap(), "unsaved\n");
    {
        let store = f.state.database().unwrap();
        let index = ws::index(&store).unwrap();
        assert_eq!(index.projects.len(), 1, "a worktree is not another project");
        assert_eq!(index.tasks[&first].project_id.as_deref(), Some(index.projects[0].id.as_str()));
        assert_eq!(ws::task_workspace(&store, &first).unwrap().unwrap(), one.folder);
    }
    let again = create(&f.state, &first, Start::default()).await;
    assert!(again.err().unwrap().contains("already has"));
}

#[tokio::test]
async fn a_project_inside_a_repository_keeps_its_place() {
    let f = Fixture::new().await;
    fs::create_dir_all(f.root.join("web/src")).unwrap();
    fs::write(f.root.join("web/src/b.txt"), "two\n").unwrap();
    run(&f.root, &["add", "-A"]).await;
    run(&f.root, &["commit", "-m", "Web"]).await;
    let id = f.thread(&f.root.join("web"));
    let made = create(&f.state, &id, Start { branch: Some("web/new-look".into()), ..Default::default() }).await.unwrap();
    assert_eq!(made.branch, "web/new-look");
    assert_eq!(Path::new(&made.folder), Path::new(&made.path).join("web"));
    assert!(Path::new(&made.folder).join("src/b.txt").is_file());
}

#[tokio::test]
async fn it_starts_where_asked_and_brings_ignored_files_along() {
    let f = Fixture::new().await;
    fs::write(f.root.join(".env"), "KEY=1").unwrap();
    fs::write(f.root.join(".env.local"), "KEY=2").unwrap();
    fs::create_dir_all(f.root.join("node_modules/x")).unwrap();
    fs::write(f.root.join("node_modules/x/index.js"), "").unwrap();
    f.rules(|s| s.copy_files = vec![".env".into()]);
    // Someone else pushed after our last fetch.
    let origin = f.root.with_file_name("origin.git");
    run(&f.root, &["init", "--bare", "-b", "main", origin.to_str().unwrap()]).await;
    run(&f.root, &["remote", "add", "origin", origin.to_str().unwrap()]).await;
    run(&f.root, &["push", "-u", "origin", "main"]).await;
    let other = f.root.with_file_name("other");
    run(&f.root, &["clone", origin.to_str().unwrap(), other.to_str().unwrap()]).await;
    for (key, value) in [("user.name", "Other"), ("user.email", "other@example.invalid"), ("commit.gpgSign", "false")] {
        run(&other, &["config", key, value]).await;
    }
    fs::write(other.join("a.txt"), "newer\n").unwrap();
    run(&other, &["commit", "-am", "Newer"]).await;
    run(&other, &["push"]).await;

    let (_, local) = f.started("Local start").await;
    assert_eq!((local.base.as_str(), fs::read_to_string(Path::new(&local.path).join("a.txt")).unwrap().as_str()), ("main", "one\n"));
    assert!(Path::new(&local.path).join(".env").is_file());
    assert!(!Path::new(&local.path).join(".env.local").exists());
    assert!(!Path::new(&local.path).join("node_modules").exists());

    f.rules(|s| s.start_from_remote = true);
    let (_, remote) = f.started("Remote start").await;
    assert_eq!((remote.base.as_str(), fs::read_to_string(Path::new(&remote.path).join("a.txt")).unwrap().as_str()), ("origin/main", "newer\n"));
    // The new branch must not push to main by accident.
    assert!(git(&remote.path, &["rev-parse", "--abbrev-ref", "@{upstream}"]).await.is_err());
}

#[tokio::test]
async fn cleanup_keeps_unsaved_work_and_a_removed_worktree_comes_back() {
    let f = Fixture::new().await;
    let (clean, one) = f.started("Finished work").await;
    let (dirty, two) = f.started("Unsaved work").await;
    fs::write(Path::new(&one.path).join("a.txt"), "committed there\n").unwrap();
    run(Path::new(&one.path), &["commit", "-am", "Done"]).await;
    fs::write(Path::new(&two.path).join("note.md"), "not saved").unwrap();
    for id in [&clean, &dirty] {
        f.age(id, 10);
    }
    assert!(sweep(&f.state, true).await.unwrap().removed.is_empty(), "nothing happens without a rule");
    f.rules(|s| s.cleanup.inactive_days = Some(7));

    let plan = sweep(&f.state, false).await.unwrap();
    assert_eq!(plan.removed.len(), 1);
    assert!(Path::new(&one.path).is_dir(), "a preview removes nothing");
    let done = sweep(&f.state, true).await.unwrap();
    assert_eq!((done.removed.len(), done.kept.len(), done.failed.len()), (1, 1, 0));
    assert_eq!(done.removed[0].reason, "nothing happened for 7 days");
    assert_eq!(done.kept[0].reason, "has 1 new file");
    assert!(!Path::new(&one.path).exists() && Path::new(&two.path).is_dir());

    ensure(&f.state, &clean).await.unwrap();
    assert_eq!(fs::read_to_string(Path::new(&one.path).join("a.txt")).unwrap(), "committed there\n");
    assert_eq!(run(Path::new(&one.path), &["branch", "--show-current"]).await.trim(), "lmcode/finished-work");
}

#[tokio::test]
async fn threads_can_share_a_worktree_and_leave_it_again() {
    let shop = Fixture::new().await;
    let (owner, made) = shop.started("Cart total").await;
    let guest = shop.thread(&shop.root);
    let index = join(&shop.state, &guest, &owner).await.unwrap();
    assert_eq!(index.tasks[&guest].workspace_path.as_deref(), Some(made.folder.as_str()));
    // Joining a guest is joining the same worktree.
    let third = shop.thread(&shop.root);
    join(&shop.state, &third, &guest).await.unwrap();

    // Nobody pulls the folder away from the others.
    assert!(leave(&shop.state, &owner, true, true).await.err().unwrap().contains("Another thread"));
    assert!(leave(&shop.state, &guest, true, true).await.err().unwrap().contains("belongs to another"));
    shop.rules(|s| s.cleanup.deleted_threads = true);
    shop.state.database().unwrap().delete_conversation(&owner).unwrap();
    let report = sweep(&shop.state, true).await.unwrap();
    assert_eq!((report.removed.len(), report.kept[0].reason.as_str()), (0, "another thread works in it"));

    // A guest that wants its own goes on from the shared branch, beside the project.
    fs::write(Path::new(&made.path).join("a.txt"), "two\n").unwrap();
    run(Path::new(&made.path), &["commit", "-am", "Two"]).await;
    let own = create(&shop.state, &guest, Start { message: "Another way".into(), ..Default::default() }).await.unwrap();
    assert_eq!(own.base, made.branch);
    assert_eq!(fs::read_to_string(Path::new(&own.path).join("a.txt")).unwrap(), "two\n");
    assert_eq!(made_in(&shop, &own.path).repository, shop.root.to_string_lossy());

    // The last one goes back, and then the rules may take it.
    let index = leave(&shop.state, &third, false, false).await.unwrap();
    assert_eq!(index.tasks[&third].workspace_path, None);
    shop.rules(|s| s.cleanup.keep = Keep::Uncommitted);
    assert_eq!(sweep(&shop.state, true).await.unwrap().removed.len(), 1);
    assert!(join(&shop.state, &third, &owner).await.is_err());
}

#[tokio::test]
async fn each_rule_takes_only_what_it_names() {
    let f = Fixture::new().await;
    let by_hand = f.root.with_file_name("by-hand");
    run(&f.root, &["worktree", "add", "-b", "mine", by_hand.to_str().unwrap()]).await;
    let (merged, one) = f.started("Merged work").await;
    fs::write(Path::new(&one.path).join("b.txt"), "b\n").unwrap();
    run(Path::new(&one.path), &["add", "-A"]).await;
    run(Path::new(&one.path), &["commit", "-m", "B"]).await;
    run(&f.root, &["merge", "--no-ff", "-m", "Merge", "lmcode/merged-work"]).await;
    let (untouched, _) = f.started("Never started").await;
    let (gone, three) = f.started("Deleted thread").await;
    let (settled, _) = f.started("Settled thread").await;
    let removed = |report: Report| report.removed.into_iter().map(|item| item.branch).collect::<Vec<_>>();

    f.rules(|s| s.cleanup.merged = true);
    assert_eq!(removed(sweep(&f.state, false).await.unwrap()), ["lmcode/merged-work"]);
    f.rules(|s| s.cleanup = Cleanup { unchanged: true, ..Default::default() });
    assert!(removed(sweep(&f.state, false).await.unwrap()).is_empty(), "a new thread has no commits yet either");
    f.age(&untouched, 2);
    assert_eq!(removed(sweep(&f.state, false).await.unwrap()), ["lmcode/never-started"]);
    f.rules(|s| s.cleanup = Cleanup { settled_days: Some(0), ..Default::default() });
    f.age(&settled, 1);
    f.meta(&settled, |meta| meta.settled_at = Some(now() - 1000));
    assert_eq!(removed(sweep(&f.state, false).await.unwrap()), ["lmcode/settled-thread"]);
    f.rules(|s| s.cleanup = Cleanup { deleted_threads: true, ..Default::default() });
    f.state.database().unwrap().delete_conversation(&gone).unwrap();
    assert_eq!(removed(sweep(&f.state, true).await.unwrap()), ["lmcode/deleted-thread"]);
    assert!(!Path::new(&three.path).exists());
    assert!(by_hand.is_dir() && Path::new(&one.path).is_dir());
    assert!(ws::index(&f.state.database().unwrap()).unwrap().tasks.contains_key(&merged));
}

#[tokio::test]
async fn the_overview_names_threads_and_owners_once() {
    let f = Fixture::new().await;
    let (id, made) = f.started("Show me").await;
    let main = f.thread(&f.root);
    // A worktree that is also a project of its own must not list the repository twice.
    f.thread(Path::new(&made.path));
    let all = overview(&f.state).await.unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].name, "shop");
    let [first, second] = all[0].worktrees.as_slice() else { panic!("two worktrees") };
    assert!(first.main && first.made.is_none() && first.threads.iter().any(|t| t.id == main));
    assert_eq!(second.branch, "lmcode/show");
    assert!(second.made.is_some() && second.threads.iter().any(|t| t.id == id));
    let look = details(&made.path).await.unwrap();
    assert_eq!((look.edited, look.new, look.ahead, look.subject.as_str()), (0, 0, Some(0), "Start"));
    assert!(look.bytes > 0);
}

#[tokio::test]
#[cfg(unix)]
async fn setup_runs_first_and_a_failure_is_only_reported() {
    let f = Fixture::new().await;
    let id = f.thread(&f.root);
    let made = create(&f.state, &id, Start { setup: Some("echo ready > done.txt".into()), ..Default::default() }).await.unwrap();
    assert!(made.warning.is_none() && Path::new(&made.folder).join("done.txt").is_file());
    let id = f.thread(&f.root);
    let made = create(&f.state, &id, Start { setup: Some("echo no network >&2; exit 3".into()), ..Default::default() }).await.unwrap();
    assert_eq!(made.warning.as_deref(), Some("Setup failed: no network"));
    assert!(Path::new(&made.path).is_dir());
}
