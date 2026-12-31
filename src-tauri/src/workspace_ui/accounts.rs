//! Which GitHub CLI account acts for a repository. The choice applies to `gh`
//! requests from this app only. It never changes the CLI's active account and
//! never reaches Git, which pushes with its own credentials.
use super::*;
use std::collections::BTreeMap;

const KEY: &str = "github_accounts_v1";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Account {
    pub(super) host: String,
    pub(super) login: String,
}

tokio::task_local! {
    static CHOSEN: Option<Account>;
}

/// Run a GitHub action as the account chosen for this folder, if any.
pub(super) async fn scope<F: std::future::Future>(account: Option<Account>, work: F) -> F::Output {
    CHOSEN.scope(account, work).await
}

pub(super) fn chosen(store: &crate::store::Store, root: &str) -> Result<Option<Account>, String> {
    Ok(store
        .setting::<BTreeMap<String, Account>>(KEY)?
        .remove(root))
}

pub(super) fn choose(
    store: &crate::store::Store,
    root: &str,
    account: Option<Account>,
) -> Result<(), String> {
    let mut saved = store.setting::<BTreeMap<String, Account>>(KEY)?;
    match account {
        Some(account) => {
            if !valid(&account.login, "-_") || !valid(&account.host, "-.:") {
                return Err("Choose an account from the list.".into());
            }
            saved.insert(root.into(), account);
        }
        None => {
            saved.remove(root);
        }
    }
    store.save_setting(KEY, &saved)
}

fn valid(text: &str, extra: &str) -> bool {
    !text.is_empty()
        && text.len() <= 253
        && !text.starts_with('-')
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

/// The token goes to one child process. It is never stored or logged here.
pub(super) async fn environment() -> Result<Option<(&'static str, String)>, String> {
    let Some(account) = CHOSEN.try_with(Clone::clone).ok().flatten() else {
        return Ok(None);
    };
    let missing = || {
        format!(
            "GitHub CLI is not signed in as {} on {}. Choose another account or run gh auth login.",
            account.login, account.host
        )
    };
    let mut command = tokio::process::Command::new(super::gh_program().unwrap_or_else(|| "gh".into()));
    command
        .args(["auth", "token", "--hostname", &account.host])
        .args(["--user", &account.login])
        .env("GH_PROMPT_DISABLED", "1")
        // An inherited token would answer for every account.
        .env_remove("GH_TOKEN")
        .env_remove("GITHUB_TOKEN")
        .env_remove("GH_ENTERPRISE_TOKEN")
        .env_remove("GITHUB_ENTERPRISE_TOKEN")
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output = tokio::time::timeout(std::time::Duration::from_secs(10), command.output())
        .await
        .map_err(|_| missing())?
        .map_err(|_| missing())?;
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    // Falling back to the active account would act as the wrong person.
    if !output.status.success() || token.is_empty() {
        return Err(missing());
    }
    let hosted = account.host == "github.com" || account.host.ends_with(".ghe.com");
    let name = if hosted { "GH_TOKEN" } else { "GH_ENTERPRISE_TOKEN" };
    Ok(Some((name, token)))
}

/// `gh auth status` has no JSON form in the versions still in use.
pub(super) fn parse(status: &str) -> Vec<Value> {
    let mut accounts: Vec<Value> = Vec::new();
    for line in status.lines() {
        if let Some((_, rest)) = line.split_once("Logged in to ") {
            let words: Vec<&str> = rest.split_whitespace().collect();
            if let [host, "account" | "as", login, ..] = words[..] {
                accounts.push(json!({"host": host, "login": login, "active": false}));
            }
        } else if line.contains("Failed to log in") {
            // Its "Active account" line must not mark the entry above it.
            accounts.push(Value::Null);
        } else if line.trim() == "- Active account: true" {
            if let Some(last) = accounts.last_mut().filter(|last| last.is_object()) {
                last["active"] = json!(true);
            }
        }
    }
    accounts.retain(Value::is_object);
    accounts
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATUS: &str = "github.com
  ✓ Logged in to github.com account work-user (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token: gho_************************************

  ✓ Logged in to github.com account home (/home/u/.config/gh/hosts.yml)
  - Active account: false

  X Failed to log in to github.com account expired (default)
  - Active account: true
";

    #[test]
    fn lists_only_accounts_that_can_sign_in() {
        assert_eq!(
            parse(STATUS),
            [
                json!({"host":"github.com","login":"work-user","active":true}),
                json!({"host":"github.com","login":"home","active":false}),
            ]
        );
    }

    #[test]
    fn a_choice_belongs_to_one_folder_and_rejects_arguments() {
        let store = crate::store::Store::open_memory().unwrap();
        let account = |login: &str| Account {
            host: "github.com".into(),
            login: login.into(),
        };
        choose(&store, "/a", Some(account("home"))).unwrap();
        assert_eq!(chosen(&store, "/a").unwrap(), Some(account("home")));
        assert_eq!(chosen(&store, "/b").unwrap(), None);
        assert!(choose(&store, "/a", Some(account("--show-token"))).is_err());
        choose(&store, "/a", None).unwrap();
        assert_eq!(chosen(&store, "/a").unwrap(), None);
    }
}
