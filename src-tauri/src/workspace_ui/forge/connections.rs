//! Accounts at repository hosts and issue trackers.
//!
//! A token is stored in the vault, never in the settings and never sent to the
//! interface. For a host without a saved account the usual environment variable
//! or the host's own command line tool is asked, and nothing is copied from them.
use super::*;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

const SAVED: &str = "source_connections_v1";
const BINDINGS: &str = "issue_trackers_v1";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Connection {
    pub id: String,
    pub kind: Kind,
    /// Address of the server, without a slash at the end.
    pub url: String,
    /// The account name or, where the service signs in with one, the email address.
    pub login: String,
    #[serde(default)]
    pub name: String,
}

impl Connection {
    /// Only for recognizing addresses of a server that is already known.
    pub fn at(kind: Kind, web: &str) -> Self {
        Self { id: String::new(), kind, url: web.into(), login: String::new(), name: String::new() }
    }
}

/// A team or project whose issues belong to a folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Binding {
    pub id: String,
    pub connection: String,
    pub scope: String,
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub url: String,
}

/// What a request may use: the saved accounts and the vault that holds their tokens.
pub(crate) struct Access {
    pub saved: Vec<Connection>,
    bindings: BTreeMap<String, Vec<Binding>>,
    vault: Arc<crate::vault::Vault>,
}

pub(crate) type SignIn = (Auth, Option<String>, Option<&'static str>);

fn vault_id(id: &str) -> String {
    format!("source-{id}")
}

impl Access {
    pub fn new(store: &crate::store::Store, vault: Arc<crate::vault::Vault>) -> R<Self> {
        Ok(Self { saved: store.setting(SAVED)?, bindings: store.setting(BINDINGS)?, vault })
    }

    pub fn connection(&self, id: &str) -> R<&Connection> {
        self.saved.iter().find(|c| c.id == id).ok_or_else(|| "This account is no longer connected.".into())
    }

    pub async fn bindings(&self, root: &str) -> Vec<Binding> {
        self.bindings.get(&project_key(root).await).cloned().unwrap_or_default()
    }

    pub async fn secret(&self, connection: &Connection) -> R<Auth> {
        let bytes = self
            .vault
            .open_blocking(&vault_id(&connection.id))
            .await?
            .ok_or_else(|| format!("The saved {} sign-in is missing. Connect it again.", connection.kind.label()))?;
        let token = String::from_utf8(bytes).map_err(|_| "The saved sign-in cannot be read. Connect it again.")?;
        Ok(auth(connection.kind, &connection.login, token))
    }

    /// The sign-in for a repository: a saved account, then the environment, then the
    /// host's own tool. Without any, public repositories can still be read.
    pub async fn credential(&self, place: &Place) -> R<SignIn> {
        if let Some(saved) = self.saved.iter().find(|c| c.kind == place.kind && same_server(&c.url, &place.web)) {
            let login = if saved.name.is_empty() { &saved.login } else { &saved.name };
            return Ok((self.secret(saved).await?, Some(login.clone()), Some("saved")));
        }
        if let Some(found) = from_environment(place.kind, &place.host(), |name| std::env::var(name).ok()) {
            return Ok((found, None, Some("environment")));
        }
        Ok(match from_tool(place.kind, &place.host()).await {
            Some(found) => (found, None, Some("cli")),
            None => (Auth::None, None, None),
        })
    }
}

/// Azure keeps the organization in the address, so an account covers one organization.
fn same_server(saved: &str, web: &str) -> bool {
    saved.trim_end_matches('/').eq_ignore_ascii_case(web.trim_end_matches('/'))
}

/// All worktrees of a repository share its trackers.
async fn project_key(root: &str) -> String {
    let common = git(root, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).await;
    common
        .ok()
        .and_then(|dir| {
            let dir = std::path::Path::new(dir.trim());
            (dir.file_name()? == ".git").then(|| dir.parent().map(|p| p.to_string_lossy().into_owned()))?
        })
        .unwrap_or_else(|| root.to_string())
}

fn auth(kind: Kind, login: &str, token: String) -> Auth {
    match kind {
        Kind::Forgejo => Auth::Token(token),
        Kind::Azure => Auth::Basic(String::new(), token),
        Kind::Jira => Auth::Basic(login.into(), token),
        // An API token goes with the account's email. An access token stands alone.
        Kind::Bitbucket if login.contains('@') => Auth::Basic(login.into(), token),
        Kind::Linear => Auth::Raw(token),
        _ => Auth::Bearer(token),
    }
}

/// A variable is used only for the server it names, or for the public one.
fn from_environment(kind: Kind, host: &str, read: impl Fn(&str) -> Option<String>) -> Option<Auth> {
    let read = |name: &str| read(name).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let server = |name: &str| {
        read(name).map(|v| {
            let bare = v.split("://").last().unwrap_or(&v).to_ascii_lowercase();
            bare.trim_end_matches('/').to_string()
        })
    };
    match kind {
        Kind::GitLab => (server("GITLAB_HOST").unwrap_or_else(|| "gitlab.com".into()) == host)
            .then(|| read("GITLAB_TOKEN").map(Auth::Bearer))?,
        Kind::Forgejo => ["FORGEJO", "GITEA"].iter().find_map(|name| {
            (server(&format!("{name}_HOST")).or_else(|| server(&format!("{name}_SERVER_URL")))? == host)
                .then(|| read(&format!("{name}_TOKEN")).map(Auth::Token))?
        }),
        Kind::Bitbucket => read("BITBUCKET_API_TOKEN")
            .zip(read("BITBUCKET_EMAIL"))
            .map(|(token, email)| Auth::Basic(email, token))
            .or_else(|| read("BITBUCKET_ACCESS_TOKEN").map(Auth::Bearer)),
        Kind::Azure => read("AZURE_DEVOPS_EXT_PAT").map(|token| Auth::Basic(String::new(), token)),
        Kind::GitCafe => (server("CAFE_HOST").unwrap_or_else(|| "git.cafe".into()) == host)
            .then(|| read("CAFE_TOKEN").map(Auth::Bearer))?,
        Kind::TanStack => (server("SRC_HOST").unwrap_or_else(|| "source.tanstack.com".into()) == host)
            .then(|| read("SRC_TOKEN").map(Auth::Bearer))?,
        _ => None,
    }
}

/// The command line tool that signs in to a service, and how it prints its token.
pub(super) fn tool(kind: Kind) -> Option<(&'static str, &'static str)> {
    Some(match kind {
        Kind::GitHub => ("gh", "gh auth login"),
        Kind::GitLab => ("glab", "glab auth login"),
        Kind::Azure => ("az", "az login"),
        Kind::GitCafe => ("cafe", "cafe auth login"),
        Kind::Origin => ("origin", "origin auth login"),
        Kind::TanStack => ("src", "src auth login --web"),
        _ => return None,
    })
}

/// Also looks where installers put programs: an app started from the desktop
/// often has a shorter search path than a terminal.
pub(super) fn installed(program: &str) -> Option<std::path::PathBuf> {
    crate::provider_hub::process::resolve_binary(Some(program), "")
}

/// What a program answered for a host, and when.
type Answers = HashMap<(Kind, String), (Instant, Option<Auth>)>;
async fn from_tool(kind: Kind, host: &str) -> Option<Auth> {
    static KNOWN: LazyLock<Mutex<Answers>> = LazyLock::new(Default::default);
    let (program, _) = tool(kind)?;
    let key = (kind, host.to_string());
    if let Some((at, found)) = KNOWN.lock().ok()?.get(&key) {
        if at.elapsed() < Duration::from_secs(60) {
            return found.clone();
        }
    }
    let host_url = format!("https://{host}/api");
    let (args, input): (Vec<&str>, String) = match kind {
        Kind::GitLab => (vec!["config", "get", "token", "--host", host], String::new()),
        // The fixed ID is the Azure DevOps service itself.
        Kind::Azure => (
            vec!["account", "get-access-token", "--resource", "499b84ac-1321-427f-aa17-267ca6975798",
                "--query", "accessToken", "--output", "tsv"],
            String::new(),
        ),
        Kind::GitCafe => (
            vec!["auth", "http", "credential", "--host", &host_url, "get"],
            format!("protocol=https\nhost={host}\n\n"),
        ),
        Kind::Origin => (vec!["auth", "token"], String::new()),
        Kind::TanStack => (vec!["auth", "token", "--hostname", host], String::new()),
        _ => return None,
    };
    let found = match installed(program) {
        Some(program) => ask(&program, &args, &input).await,
        None => None,
    };
    let found = found.and_then(|output| {
        let token = match kind {
            Kind::GitCafe => output.lines().find_map(|line| line.strip_prefix("password="))?.trim(),
            _ => output.trim(),
        };
        (!token.is_empty() && token.len() < 16_384 && !token.contains(char::is_whitespace))
            .then(|| Auth::Bearer(token.into()))
    });
    if let Ok(mut known) = KNOWN.lock() {
        known.insert(key, (Instant::now(), found.clone()));
    }
    found
}

async fn ask(program: &std::path::Path, args: &[&str], input: &str) -> Option<String> {
    use tokio::io::AsyncWriteExt;
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .env("SRC_NO_TELEMETRY", "1")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let work = async {
        let mut child = command.spawn().ok()?;
        let mut stdin = child.stdin.take()?;
        let _ = stdin.write_all(input.as_bytes()).await;
        drop(stdin);
        let output = child.wait_with_output().await.ok()?;
        output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    };
    tokio::time::timeout(Duration::from_secs(10), work).await.ok().flatten()
}

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum ConnectionRequest {
    /// Every service with its saved accounts. Makes no network request.
    List,
    Connect {
        kind: String,
        #[serde(default)]
        url: String,
        #[serde(default)]
        login: String,
        token: String,
    },
    Disconnect {
        id: String,
    },
    Check {
        id: String,
    },
    /// The teams or projects a tracker account can see.
    Scopes {
        id: String,
    },
    Bind {
        root: String,
        id: String,
        scope: String,
    },
    Unbind {
        root: String,
        id: String,
    },
    /// The accounts and groups a new repository can belong to.
    Owners {
        kind: String,
        #[serde(default)]
        id: Option<String>,
    },
}

fn kind_named(name: &str) -> R<Kind> {
    serde_json::from_value(json!(name)).map_err(|_| "Choose a service from the list.".into())
}

/// The address of a server as the person typed it, reduced to what requests start from.
fn server_url(kind: Kind, typed: &str) -> R<String> {
    let fixed = match kind {
        Kind::Bitbucket => Some("https://bitbucket.org"),
        Kind::GitCafe => Some("https://git.cafe"),
        Kind::TanStack => Some("https://source.tanstack.com"),
        Kind::Linear => Some("https://linear.app"),
        Kind::GitLab if typed.trim().is_empty() => Some("https://gitlab.com"),
        Kind::Forgejo if typed.trim().is_empty() => Some("https://codeberg.org"),
        _ => None,
    };
    if let Some(fixed) = fixed {
        return Ok(fixed.into());
    }
    let typed = typed.trim();
    let example = match kind {
        Kind::Jira => "https://your-site.atlassian.net",
        Kind::Azure => "https://dev.azure.com/your-organization",
        _ => "https://git.example.com",
    };
    let wrong = || format!("Enter the address of the server, such as {example}.");
    let mut typed = if typed.contains("://") { typed.to_string() } else { format!("https://{typed}") };
    if kind == Kind::Azure && !typed.contains('.') {
        // Only the organization's name was typed.
        typed = format!("https://dev.azure.com/{}", typed.trim_start_matches("https://"));
    }
    let url = reqwest::Url::parse(&typed).map_err(|_| wrong())?;
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err(wrong());
    }
    if url.scheme() != "https" && !(url.scheme() == "http" && api::loopback(&url)) {
        return Err("Use an https:// address. Your token would be readable on the way otherwise.".into());
    }
    if let Some(organization) = url.host_str().and_then(|h| h.strip_suffix(".visualstudio.com")).filter(|_| kind == Kind::Azure) {
        return Ok(format!("https://dev.azure.com/{organization}"));
    }
    let path = url.path().trim_matches('/');
    let path = match kind {
        // `https://your-site.atlassian.net/jira/software/…` was copied from the browser.
        Kind::Jira if url.host_str().is_some_and(|h| h.ends_with(".atlassian.net")) => "",
        Kind::Azure if url.host_str() == Some("dev.azure.com") => path.split('/').next().unwrap_or(""),
        _ => path,
    };
    if kind == Kind::Azure && url.host_str() == Some("dev.azure.com") && path.is_empty() {
        return Err(wrong());
    }
    let origin = url.origin().ascii_serialization();
    Ok(if path.is_empty() { origin } else { format!("{origin}/{path}") })
}

fn context(kind: Kind, web: &str, auth: Auth) -> Cx {
    Cx {
        root: String::new(),
        remote: String::new(),
        api: Api { label: kind.label(), base: kind.api_base(web), auth },
        place: Place { kind, web: web.into(), path: String::new() },
        login: None,
        binding: None,
    }
}

/// Sign in once with what was typed. Nothing is saved when the service refuses it.
async fn verify(kind: Kind, url: &str, login: &str, token: &str) -> R<Connection> {
    let web = server_url(kind, url)?;
    let token = token.trim();
    if token.is_empty() || token.len() > 8192 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Enter the token exactly as the service shows it.".into());
    }
    let login = login.trim();
    if kind == Kind::Jira && !login.contains('@') {
        return Err("Enter the email address of your Atlassian account.".into());
    }
    if login.len() > 254 || login.contains(|c: char| c.is_control() || c == ':') {
        return Err("Enter a valid account name or email address.".into());
    }
    let cx = context(kind, &web, auth(kind, login, token.into()));
    let (account, name) = forge(kind).viewer(&cx).await.map_err(|error| {
        if error.contains("did not accept") {
            format!("{} did not accept this token. Check it, its permissions and the address.", kind.label())
        } else {
            error
        }
    })?;
    Ok(Connection {
        id: uuid::Uuid::new_v4().simple().to_string(),
        kind,
        url: web,
        login: if login.contains('@') { login.into() } else { account },
        name,
    })
}

/// How a service is connected: the fields to ask for and where its tokens are made.
fn form(kind: Kind) -> Value {
    let (address, email, page, scopes) = match kind {
        Kind::GitLab => ("https://gitlab.com", false, "https://gitlab.com/-/user_settings/personal_access_tokens", "api"),
        Kind::Forgejo => ("https://codeberg.org", false, "https://codeberg.org/user/settings/applications",
            "Read and write for repository, issue and user"),
        Kind::Bitbucket => ("", true, "https://id.atlassian.com/manage-profile/security/api-tokens",
            "Read and write for repositories and pull requests, and read for the account"),
        Kind::BitbucketServer => ("https://bitbucket.example.com", false, "", "Repository write"),
        Kind::Azure => ("https://dev.azure.com/your-organization", false, "https://learn.microsoft.com/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate",
            "Code (read & write) and Work items (read & write)"),
        Kind::GitCafe | Kind::TanStack => ("", false, "", "Repository read and write"),
        Kind::Linear => ("", false, "https://linear.app/settings/account/security", "Read and write"),
        Kind::Jira => ("https://your-site.atlassian.net", true, "https://id.atlassian.com/manage-profile/security/api-tokens", ""),
        Kind::GitHub | Kind::Origin => return Value::Null,
    };
    json!({ "address": address, "email": email, "tokenPage": page, "permissions": scopes })
}

fn services(access: &Access) -> Value {
    let row = |kind: &Kind| {
        let kind = *kind;
        json!({
            "kind": kind, "label": kind.label(), "tracker": Kind::TRACKERS.contains(&kind),
            "form": form(kind), "can": capabilities(kind),
            "tool": tool(kind).map(|(name, login)| json!({ "name": name, "login": login, "installed": installed(name).is_some() })),
            "environment": from_environment(kind, match kind {
                Kind::GitLab => "gitlab.com", Kind::GitCafe => "git.cafe", Kind::TanStack => "source.tanstack.com", _ => "",
            }, |name| std::env::var(name).ok()).is_some(),
        })
    };
    json!({
        "services": Kind::HOSTS.iter().chain(&Kind::TRACKERS).map(row).collect::<Vec<_>>(),
        "connections": access.saved,
    })
}

#[tauri::command]
pub async fn source_connections(state: tauri::State<'_, crate::AppState>, request: ConnectionRequest) -> Result<Value, String> {
    let (access, offline) = {
        let store = state.database()?;
        (Access::new(&store, state.vault.clone())?, store.setting::<bool>("offline_mode")?)
    };
    let online = || if offline { Err("Offline mode is on. Turn it off to reach this service.".to_string()) } else { Ok(()) };
    match request {
        ConnectionRequest::List => return Ok(services(&access)),
        ConnectionRequest::Connect { kind, url, login, token } => {
            online()?;
            let kind = kind_named(&kind)?;
            if form(kind).is_null() {
                return Err("This service signs in with its own command line tool.".into());
            }
            let connection = verify(kind, &url, &login, &crate::secret_refs::open_typed(token.trim()).await?).await?;
            // The same account at the same server is replaced, so its projects stay connected.
            let mut connection = connection;
            if let Some(old) = access.saved.iter().find(|c| c.kind == kind && c.url == connection.url
                && (!Kind::TRACKERS.contains(&kind) || c.login == connection.login)) {
                connection.id = old.id.clone();
            }
            state.vault.save_blocking(&vault_id(&connection.id), token.trim().as_bytes().to_vec()).await?;
            let store = state.database()?;
            let mut saved: Vec<Connection> = store.setting(SAVED)?;
            saved.retain(|c| c.id != connection.id);
            saved.push(connection);
            store.save_setting(SAVED, &saved)?;
        }
        ConnectionRequest::Disconnect { id } => {
            access.connection(&id)?;
            {
                let store = state.database()?;
                let mut saved: Vec<Connection> = store.setting(SAVED)?;
                saved.retain(|c| c.id != id);
                store.save_setting(SAVED, &saved)?;
                let mut bindings: BTreeMap<String, Vec<Binding>> = store.setting(BINDINGS)?;
                bindings.values_mut().for_each(|list| list.retain(|b| b.connection != id));
                bindings.retain(|_, list| !list.is_empty());
                store.save_setting(BINDINGS, &bindings)?;
            }
            state.vault.clear_blocking(&vault_id(&id)).await?;
        }
        ConnectionRequest::Check { id } => {
            online()?;
            let connection = access.connection(&id)?;
            let cx = context(connection.kind, &connection.url, access.secret(connection).await?);
            let (login, name) = forge(connection.kind).viewer(&cx).await?;
            return Ok(json!({ "login": login, "name": name }));
        }
        ConnectionRequest::Scopes { id } => {
            online()?;
            let connection = access.connection(&id)?;
            let cx = context(connection.kind, &connection.url, access.secret(connection).await?);
            let scopes = forge(connection.kind).scopes(&cx).await?;
            let scopes: Vec<Value> = scopes
                .into_iter()
                .map(|(id, key, name, url)| json!({ "id": id, "key": key, "name": name, "url": url }))
                .collect();
            return Ok(json!({ "scopes": scopes }));
        }
        ConnectionRequest::Bind { root, id, scope } => {
            online()?;
            let root = bound_root(&state, &root)?;
            let connection = access.connection(&id)?;
            let cx = context(connection.kind, &connection.url, access.secret(connection).await?);
            let (scope, key, name, url) = forge(connection.kind)
                .scopes(&cx)
                .await?
                .into_iter()
                .find(|(found, ..)| *found == scope)
                .ok_or("This account can no longer see that project.")?;
            let binding = Binding { id: format!("{}-{scope}", connection.id), connection: connection.id.clone(), scope, key, name, url };
            let project = project_key(&root).await;
            let store = state.database()?;
            let mut bindings: BTreeMap<String, Vec<Binding>> = store.setting(BINDINGS)?;
            let list = bindings.entry(project).or_default();
            list.retain(|b| b.id != binding.id);
            list.push(binding.clone());
            store.save_setting(BINDINGS, &bindings)?;
            return Ok(json!({ "id": binding.id }));
        }
        ConnectionRequest::Unbind { root, id } => {
            let project = project_key(&bound_root(&state, &root)?).await;
            let store = state.database()?;
            let mut bindings: BTreeMap<String, Vec<Binding>> = store.setting(BINDINGS)?;
            if let Some(list) = bindings.get_mut(&project) {
                list.retain(|b| b.id != id);
            }
            bindings.retain(|_, list| !list.is_empty());
            store.save_setting(BINDINGS, &bindings)?;
            return Ok(json!({ "ok": true }));
        }
        ConnectionRequest::Owners { kind, id } => {
            online()?;
            let kind = kind_named(&kind)?;
            let owners = if kind == Kind::GitHub {
                publish::github_owners().await?
            } else {
                let id = id.ok_or("Connect this service first.")?;
                let connection = access.connection(&id)?;
                let cx = context(connection.kind, &connection.url, access.secret(connection).await?);
                forge(connection.kind).owners(&cx).await?
            };
            return Ok(json!({ "owners": owners }));
        }
    }
    let access = Access::new(&*state.database()?, state.vault.clone())?;
    Ok(services(&access))
}

/// The service of one saved account, for work that is not about an existing repository.
pub(super) async fn connected(access: &Access, id: &str) -> R<Cx> {
    let connection = access.connection(id)?;
    Ok(context(connection.kind, &connection.url, access.secret(connection).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_addresses_are_reduced_to_the_server() {
        for (kind, typed, expected) in [
            (Kind::GitLab, "", "https://gitlab.com"),
            (Kind::GitLab, "git.example.com/gitlab/", "https://git.example.com/gitlab"),
            (Kind::Jira, "https://team.atlassian.net/jira/software/projects/A", "https://team.atlassian.net"),
            (Kind::Azure, "acme", "https://dev.azure.com/acme"),
            (Kind::Azure, "https://dev.azure.com/acme/project/_git/app", "https://dev.azure.com/acme"),
            (Kind::Azure, "acme.visualstudio.com/project", "https://dev.azure.com/acme"),
            (Kind::BitbucketServer, "http://127.0.0.1:7990", "http://127.0.0.1:7990"),
        ] {
            assert_eq!(server_url(kind, typed).as_deref(), Ok(expected), "{typed}");
        }
        for (kind, typed) in [
            (Kind::BitbucketServer, ""),
            (Kind::GitLab, "http://git.example.com"),
            (Kind::GitLab, "https://me:secret@git.example.com"),
            (Kind::Azure, "https://dev.azure.com/"),
        ] {
            assert!(server_url(kind, typed).is_err(), "{typed}");
        }
    }

    #[test]
    fn an_environment_token_is_used_only_for_its_server() {
        let set = |pairs: &'static [(&str, &str)]| {
            move |name: &str| pairs.iter().find(|(key, _)| *key == name).map(|(_, value)| value.to_string())
        };
        let plain = set(&[("GITLAB_TOKEN", "t"), ("GITEA_TOKEN", "t")]);
        assert!(from_environment(Kind::GitLab, "gitlab.com", plain).is_some());
        assert!(from_environment(Kind::GitLab, "gitlab.other.com", plain).is_none());
        // Without a named server there is no telling whose token this is.
        assert!(from_environment(Kind::Forgejo, "codeberg.org", plain).is_none());
        let named = set(&[("GITLAB_TOKEN", "t"), ("GITLAB_HOST", "https://git.corp.com/")]);
        assert!(from_environment(Kind::GitLab, "git.corp.com", named).is_some());
        assert!(from_environment(Kind::GitLab, "gitlab.com", named).is_none());
        assert!(from_environment(Kind::Bitbucket, "bitbucket.org", set(&[("BITBUCKET_API_TOKEN", "t")])).is_none());
    }

    #[test]
    fn tokens_are_sent_the_way_each_service_expects() {
        assert!(matches!(auth(Kind::Forgejo, "", "t".into()), Auth::Token(_)));
        assert!(matches!(auth(Kind::Linear, "", "t".into()), Auth::Raw(_)));
        assert!(matches!(auth(Kind::Bitbucket, "a@b.co", "t".into()), Auth::Basic(..)));
        assert!(matches!(auth(Kind::Bitbucket, "", "t".into()), Auth::Bearer(_)));
        assert!(matches!(auth(Kind::GitLab, "me", "t".into()), Auth::Bearer(_)));
    }
}
