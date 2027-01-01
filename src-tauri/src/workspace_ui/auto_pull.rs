//! Keeps a default branch that nobody works on where its remote is.
use super::{branch_info, git, git_with_env, UNATTENDED};
use serde_json::{json, Value};

/// Moves only a clean default branch, and only straight ahead. Everything else
/// is left for the person, with the reason.
pub(super) async fn run(root: &str) -> Result<Value, String> {
    let stays = |why: &str| Ok(json!({ "pulled": 0, "why": why }));
    let (branch, _, upstream) = branch_info(root).await?;
    let default = crate::worktrees::default_branch(root).await.unwrap_or_default();
    if branch.is_empty() || default.rsplit_once('/').map_or(default.as_str(), |(_, name)| name) != branch {
        return stays("another branch is checked out");
    }
    if upstream.is_none() {
        return stays("the branch has no upstream");
    }
    for state in ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"] {
        if git(root, &["rev-parse", "-q", "--verify", state]).await.is_ok() {
            return stays("a merge or rebase is under way");
        }
    }
    if !git(root, &["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"]).await?.trim().is_empty() {
        return stays("there are uncommitted changes");
    }
    let counts = git(root, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).await?;
    let (ahead, behind) = counts.trim().split_once(char::is_whitespace).unwrap_or(("0", "0"));
    let (ahead, behind): (u64, u64) = (ahead.trim().parse().unwrap_or(1), behind.trim().parse().unwrap_or(0));
    if ahead > 0 || behind == 0 {
        return stays(if ahead > 0 { "it has commits of its own" } else { "nothing is new" });
    }
    // Git refuses by itself when a new file would replace one that is not tracked.
    git_with_env(root, &["merge", "--ff-only", "--quiet", "@{upstream}"], UNATTENDED).await?;
    Ok(json!({ "pulled": behind }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    async fn run_in(folder: &Path, args: &[&str]) {
        git(folder.to_str().unwrap(), args).await.unwrap();
    }
    async fn commit(folder: &Path, file: &str, text: &str) {
        std::fs::write(folder.join(file), text).unwrap();
        run_in(folder, &["add", "-A"]).await;
        run_in(folder, &["commit", "-m", text]).await;
    }

    #[tokio::test]
    async fn only_a_clean_default_branch_moves_and_only_straight_ahead() {
        let temp = tempfile::tempdir().unwrap();
        let (remote, mine, other) = (temp.path().join("remote.git"), temp.path().join("mine"), temp.path().join("other"));
        run_in(temp.path(), &["init", "--bare", "-b", "main", remote.to_str().unwrap()]).await;
        for clone in [&other, &mine] {
            run_in(temp.path(), &["clone", remote.to_str().unwrap(), clone.to_str().unwrap()]).await;
            for (key, value) in [("user.name", "Fixture"), ("user.email", "fixture@example.invalid"), ("commit.gpgsign", "false"), ("core.hooksPath", ".none")] {
                run_in(clone, &["config", key, value]).await;
            }
            if *clone == other {
                run_in(clone, &["switch", "-c", "main"]).await;
                commit(clone, "a.txt", "one").await;
                run_in(clone, &["push", "-u", "origin", "main"]).await;
            }
        }
        let root = mine.to_str().unwrap();
        let pulled = |value: Value| (value["pulled"].as_u64().unwrap(), value["why"].as_str().unwrap_or("").to_string());
        assert_eq!(pulled(run(root).await.unwrap()).1, "nothing is new");
        commit(&other, "b.txt", "two").await;
        run_in(&other, &["push"]).await;
        run_in(&mine, &["fetch"]).await;

        std::fs::write(mine.join("a.txt"), "edited").unwrap();
        assert_eq!(pulled(run(root).await.unwrap()).1, "there are uncommitted changes");
        run_in(&mine, &["checkout", "a.txt"]).await;
        run_in(&mine, &["switch", "-c", "work"]).await;
        assert_eq!(pulled(run(root).await.unwrap()).1, "another branch is checked out");
        run_in(&mine, &["switch", "main"]).await;
        // A file Git does not know yet is not replaced.
        std::fs::write(mine.join("b.txt"), "mine").unwrap();
        assert!(run(root).await.is_err());
        assert_eq!(std::fs::read_to_string(mine.join("b.txt")).unwrap(), "mine");
        std::fs::remove_file(mine.join("b.txt")).unwrap();
        assert_eq!(pulled(run(root).await.unwrap()).0, 1);
        assert!(mine.join("b.txt").exists());

        commit(&mine, "c.txt", "local").await;
        commit(&other, "d.txt", "three").await;
        run_in(&other, &["push"]).await;
        run_in(&mine, &["fetch"]).await;
        assert_eq!(pulled(run(root).await.unwrap()).1, "it has commits of its own");
    }
}
