//! Repository hosts other than GitHub, and issue trackers that live elsewhere.
//!
//! GitHub goes through its own CLI in `github.rs`. Every other service is read and
//! written here over its web API and answers in the same shape, so one interface
//! shows them all. What a service cannot do is listed in `capabilities`, and the
//! interface hides it.
use super::{reviews::LineComment, *};
use async_trait::async_trait;

mod adf;
mod api;
mod azure;
mod bitbucket;
mod bitbucket_server;
pub(crate) mod connections;
mod forgejo;
mod gitcafe;
mod gitlab;
mod html;
mod jira;
mod linear;
mod origin;
pub(crate) mod publish;
mod shape;
mod source;
#[cfg(test)]
mod tests;

pub(crate) use api::{seg, segs, Api, Auth};
pub(crate) use shape::*;

type R<T = Value> = Result<T, String>;
const BITBUCKET_SERVER_LABEL: &str = "Bitbucket Data Center";
/// A patch longer than this is cut, as the GitHub view does.
const DIFF_LIMIT: usize = 600_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    GitHub,
    GitLab,
    Forgejo,
    Bitbucket,
    BitbucketServer,
    Azure,
    GitCafe,
    Origin,
    TanStack,
    Linear,
    Jira,
}

impl Kind {
    pub const HOSTS: [Kind; 9] = [
        Kind::GitHub,
        Kind::GitLab,
        Kind::Forgejo,
        Kind::Bitbucket,
        Kind::BitbucketServer,
        Kind::Azure,
        Kind::GitCafe,
        Kind::Origin,
        Kind::TanStack,
    ];
    pub const TRACKERS: [Kind; 2] = [Kind::Linear, Kind::Jira];

    pub fn label(self) -> &'static str {
        match self {
            Kind::GitHub => "GitHub",
            Kind::GitLab => "GitLab",
            Kind::Forgejo => "Forgejo or Gitea",
            Kind::Bitbucket => "Bitbucket",
            Kind::BitbucketServer => BITBUCKET_SERVER_LABEL,
            Kind::Azure => "Azure DevOps",
            Kind::GitCafe => "GitCafe",
            Kind::Origin => "Cursor Origin",
            Kind::TanStack => "TanStack Source",
            Kind::Linear => "Linear",
            Kind::Jira => "Jira",
        }
    }

    pub fn id(self) -> String {
        json!(self).as_str().unwrap_or_default().to_string()
    }

    fn known(host: &str) -> Option<Kind> {
        Some(match host {
            "github.com" | "ssh.github.com" => Kind::GitHub,
            "gitlab.com" | "altssh.gitlab.com" => Kind::GitLab,
            "codeberg.org" | "gitea.com" => Kind::Forgejo,
            "bitbucket.org" | "altssh.bitbucket.org" => Kind::Bitbucket,
            "dev.azure.com" | "ssh.dev.azure.com" | "vs-ssh.visualstudio.com" => Kind::Azure,
            "git.cafe" => Kind::GitCafe,
            "origin.cursor.com" => Kind::Origin,
            "source.tanstack.com" => Kind::TanStack,
            _ if host.ends_with(".ghe.com") => Kind::GitHub,
            _ if host.ends_with(".visualstudio.com") => Kind::Azure,
            _ => return None,
        })
    }

    /// A company server usually names its software. Anything else stays with the
    /// GitHub CLI, which knows the Enterprise servers it is signed in to.
    fn hinted(host: &str) -> Option<Kind> {
        if !host.contains('.') {
            return None;
        }
        [
            ("gitlab", Kind::GitLab),
            ("forgejo", Kind::Forgejo),
            ("gitea", Kind::Forgejo),
            ("bitbucket", Kind::BitbucketServer),
        ]
        .into_iter()
        .find(|(word, _)| host.contains(word))
        .map(|(_, kind)| kind)
    }

    fn api_base(self, web: &str) -> String {
        match self {
            Kind::GitLab => format!("{web}/api/v4"),
            Kind::Forgejo => format!("{web}/api/v1"),
            Kind::Bitbucket if web == "https://bitbucket.org" => "https://api.bitbucket.org/2.0".into(),
            Kind::BitbucketServer => format!("{web}/rest"),
            Kind::GitCafe => format!("{web}/api"),
            Kind::Origin if web == "https://origin.cursor.com" => "https://api.cursor.com/v1/origin".into(),
            Kind::TanStack => format!("{web}/api/v1"),
            Kind::Linear if web == "https://linear.app" => "https://api.linear.app".into(),
            Kind::Jira => format!("{web}/rest/api/3"),
            _ => web.to_string(),
        }
    }
}

/// One Git address, whatever form it was written in.
#[derive(Debug, PartialEq)]
struct Address {
    host: String,
    /// `https://host:port` when Git itself uses the web server.
    web: Option<String>,
    path: String,
}

fn parse_address(url: &str) -> Option<Address> {
    let url = url.trim();
    let clean = |path: &str| {
        let path = path.trim_matches('/');
        let path = path.strip_suffix(".git").unwrap_or(path).trim_end_matches('/');
        let decoded = decode(path);
        (!decoded.is_empty() && !decoded.chars().any(char::is_control)
            && decoded.split('/').all(|part| !matches!(part, "" | "." | "..")))
        .then_some(decoded)
    };
    if url.contains("://") {
        let parsed = reqwest::Url::parse(url).ok()?;
        let host = parsed.host_str()?.to_ascii_lowercase();
        let web = matches!(parsed.scheme(), "http" | "https").then(|| {
            let port = parsed.port().map(|port| format!(":{port}")).unwrap_or_default();
            format!("{}://{host}{port}", parsed.scheme())
        });
        if web.is_none() && !matches!(parsed.scheme(), "ssh" | "git" | "git+ssh") {
            return None;
        }
        return Some(Address { host, web, path: clean(parsed.path())? });
    }
    // `git@host:owner/name.git`. A Windows path has one letter before the colon.
    let (left, path) = url.split_once(':')?;
    let host = left.rsplit('@').next()?.to_ascii_lowercase();
    (host.len() > 1 && !host.contains(['/', '\\'])).then_some(())?;
    Some(Address { host, web: None, path: clean(path)? })
}

fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = (bytes[at] == b'%')
            .then(|| text.get(at + 1..at + 3))
            .flatten()
            .and_then(|pair| u8::from_str_radix(pair, 16).ok());
        out.push(hex.unwrap_or(bytes[at]));
        at += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Where a repository lives: the service, the address of its server and its name there.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Place {
    pub kind: Kind,
    /// Address of the server, without the repository.
    pub web: String,
    pub path: String,
}

impl Place {
    pub fn host(&self) -> String {
        self.web.split("://").nth(1).unwrap_or(&self.web).to_string()
    }
    /// What people call this server. Forgejo runs under many names.
    fn title(&self) -> String {
        match (self.kind, self.host().as_str()) {
            (Kind::Forgejo, "codeberg.org") => "Codeberg".into(),
            (Kind::Forgejo, host) => host.into(),
            _ => self.kind.label().into(),
        }
    }
    pub fn url(&self) -> String {
        match self.kind {
            Kind::BitbucketServer => {
                let (project, name) = self.path.split_once('/').unwrap_or((&self.path, ""));
                let area = match project.strip_prefix('~') {
                    Some(user) => format!("users/{}", seg(user)),
                    None => format!("projects/{}", seg(project)),
                };
                format!("{}/{area}/repos/{}", self.web, seg(name))
            }
            Kind::Azure => {
                let (project, name) = self.path.split_once('/').unwrap_or((&self.path, ""));
                format!("{}/{}/_git/{}", self.web, seg(project), seg(name))
            }
            Kind::Origin => format!("https://cursor.com/codebase/{}", segs(&self.path)),
            Kind::TanStack => format!("{}/@{}", self.web, segs(&self.path)),
            _ => format!("{}/{}", self.web, segs(&self.path)),
        }
    }
}

/// Name the service behind a Git address. A saved connection decides before any guess.
pub(crate) fn place(url: &str, saved: &[connections::Connection]) -> Option<Place> {
    let address = parse_address(url)?;
    let host = address.host.as_str();
    let by_connection = saved.iter().filter(|c| c.kind != Kind::Linear && c.kind != Kind::Jira).find(|c| {
        reqwest::Url::parse(&c.url).is_ok_and(|base| {
            base.host_str() == Some(host)
                && address.web.as_deref().is_none_or(|web| {
                    reqwest::Url::parse(web).is_ok_and(|web| web.port_or_known_default() == base.port_or_known_default())
                })
        })
    });
    let kind = Kind::known(host).or(by_connection.map(|c| c.kind)).or_else(|| Kind::hinted(host))?;
    let base = by_connection.map(|c| c.url.trim_end_matches('/').to_string());
    let parts: Vec<&str> = address.path.split('/').collect();
    let web = || address.web.clone().unwrap_or_else(|| format!("https://{host}"));
    let (web, path) = match kind {
        Kind::GitHub => (web(), address.path.clone()),
        Kind::Azure => azure::place(host, &address.path)?,
        Kind::Bitbucket => ("https://bitbucket.org".into(), address.path.clone()),
        Kind::GitLab if Kind::known(host).is_some() => ("https://gitlab.com".into(), address.path.clone()),
        Kind::TanStack => (web(), address.path.trim_start_matches('@').to_string()),
        Kind::GitLab => {
            let base = base.unwrap_or_else(web);
            // A server below a path repeats that path in its HTTP addresses.
            let prefix = reqwest::Url::parse(&base).ok()?.path().trim_matches('/').to_string();
            let path = match address.path.strip_prefix(&format!("{prefix}/")) {
                Some(rest) if !prefix.is_empty() && address.web.is_some() => rest.to_string(),
                _ => address.path.clone(),
            };
            (base, path)
        }
        Kind::Forgejo | Kind::BitbucketServer => {
            if parts.len() < 2 {
                return None;
            }
            let (prefix, name) = parts.split_at(parts.len() - 2);
            let prefix: Vec<&str> = prefix
                .iter()
                .copied()
                .filter(|part| kind == Kind::Forgejo || *part != "scm")
                .collect();
            let below = if prefix.is_empty() { String::new() } else { format!("/{}", prefix.join("/")) };
            (base.unwrap_or_else(|| format!("{}{below}", web())), name.join("/"))
        }
        _ => (web(), address.path.clone()),
    };
    let depth = path.split('/').count();
    let fits = match kind {
        Kind::GitLab => depth >= 2,
        _ => depth == 2,
    };
    fits.then_some(Place { kind, web, path })
}

/// Which remote a page of issues and pull requests is about: the original of a fork first.
fn main_remote(remotes: &str) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = parse_remotes(remotes)
        .into_iter()
        .filter_map(|r| Some((r["name"].as_str()?.to_string(), r["url"].as_str()?.to_string())))
        .collect();
    found.sort_by_key(|(name, _)| match name.as_str() {
        "upstream" => 0,
        "origin" => 1,
        _ => 2,
    });
    found
}

/// Everything one request needs: where to ask, as whom, and the checkout it is for.
#[derive(Clone)]
pub(crate) struct Cx {
    pub root: String,
    pub place: Place,
    pub remote: String,
    pub api: Api,
    /// The account's name, when the connection told it.
    pub login: Option<String>,
    /// The team or project of a tracker.
    pub binding: Option<connections::Binding>,
}

impl Cx {
    fn repo(&self) -> Value {
        json!({ "nameWithOwner": self.name(), "url": self.url(), "host": self.place.host() })
    }
    fn name(&self) -> String {
        self.binding.as_ref().map_or_else(|| self.place.path.clone(), |b| b.name.clone())
    }
    fn url(&self) -> String {
        self.binding.as_ref().map_or_else(|| self.place.url(), |b| b.url.clone())
    }
    fn page(&self, field: &str, items: Vec<Value>, next: Option<String>, counts: Value) -> Value {
        json!({ field: items, "next": next, "counts": counts, "repo": self.repo() })
    }
    fn cannot<T>(&self, what: &str) -> R<T> {
        Err(format!("{} does not support {what} here.", self.place.kind.label()))
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Sort {
    Updated,
    Newest,
    Oldest,
}

pub(crate) struct Filter {
    pub state: &'static str,
    pub search: Option<String>,
    /// Taken out of the search text, where the interface writes it as GitHub does.
    pub label: Option<String>,
    pub sort: Sort,
    pub after: Option<String>,
}

impl Filter {
    fn new(state: &'static str, search: Option<String>, sort: Option<String>, after: Option<String>) -> R<Self> {
        let sort = match sort.as_deref().unwrap_or("updated") {
            "updated" => Sort::Updated,
            "newest" => Sort::Newest,
            "oldest" => Sort::Oldest,
            _ => return Err("Invalid sort order.".into()),
        };
        let mut label = None;
        let mut search = search.unwrap_or_default();
        if let Some((name, rest)) = search.strip_prefix("label:\"").and_then(|s| s.split_once('"')) {
            label = Some(name.trim().to_string()).filter(|l| !l.is_empty());
            search = rest.to_string();
        }
        let search = Some(search.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|s| !s.is_empty());
        if search.iter().chain(&label).any(|s| s.len() > 200 || s.chars().any(char::is_control)) {
            return Err("Use a shorter search.".into());
        }
        if after.as_ref().is_some_and(|a| a.is_empty() || a.len() > 4096 || a.chars().any(char::is_control)) {
            return Err("Invalid page cursor.".into());
        }
        Ok(Self { state, search, label, sort, after })
    }
    /// Not every service filters by label, so the page it sent is narrowed here too.
    fn narrow(&self, mut page: Value, rows: &str) -> Value {
        if let (Some(label), Some(rows)) = (&self.label, page[rows].as_array_mut()) {
            rows.retain(|row| list(&row["labels"]).any(|l| l["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(label))));
        }
        page
    }
    /// The page number, for services that count pages.
    fn page(&self) -> R<u64> {
        self.after.as_deref().map_or(Ok(1), |a| a.parse().map_err(|_| "Invalid page cursor.".to_string()))
    }
    fn descending(&self) -> bool {
        self.sort != Sort::Oldest
    }
}

pub(crate) struct NewPull {
    pub title: String,
    pub body: String,
    pub head: String,
    /// The repository the branch was pushed to, when it is a fork.
    pub fork: Option<String>,
    pub base: Option<String>,
    pub draft: bool,
}

/// The commits of a pull request, for a local checkout or comparison.
pub(crate) struct Head {
    pub branch: String,
    /// The branch is in the repository itself, not in a fork.
    pub same_repository: bool,
    /// A ref the server keeps for every pull request.
    pub reference: Option<String>,
    /// Address of the fork, when there is no such ref.
    pub fork_url: Option<String>,
}

#[async_trait]
pub(crate) trait Forge: Send + Sync {
    /// The signed-in account: a login and a name to show.
    async fn viewer(&self, cx: &Cx) -> R<(String, String)>;

    async fn issues(&self, cx: &Cx, _: &Filter) -> R { cx.cannot("issues") }
    async fn issue(&self, cx: &Cx, _: u64) -> R { cx.cannot("issues") }
    async fn issue_meta(&self, cx: &Cx) -> R { cx.cannot("issues") }
    async fn issue_create(&self, cx: &Cx, _title: &str, _body: &str, _labels: &[String]) -> R<String> { cx.cannot("new issues") }
    async fn issue_edit(&self, cx: &Cx, _: u64, _title: &str, _body: &str) -> R<()> { cx.cannot("editing issues") }
    async fn issue_state(&self, cx: &Cx, _: u64, _state: &str) -> R<()> { cx.cannot("changing the state of issues") }
    async fn issue_comment(&self, cx: &Cx, _: u64, _body: &str) -> R<()> { cx.cannot("comments on issues") }
    async fn issue_labels(&self, cx: &Cx, _: u64, _add: &[String], _remove: &[String]) -> R<()> { cx.cannot("labels") }
    async fn issue_assignees(&self, cx: &Cx, _: u64, _add: &[String], _remove: &[String]) -> R<()> { cx.cannot("assignees") }
    async fn reaction(&self, cx: &Cx, _subject: &str, _content: &str, _remove: bool) -> R<()> { cx.cannot("reactions") }

    async fn pulls(&self, cx: &Cx, _: &Filter) -> R { cx.cannot("pull requests") }
    async fn pull(&self, cx: &Cx, _: u64) -> R { cx.cannot("pull requests") }
    /// The patch, whether it was cut, and the commit it ends at.
    async fn diff(&self, cx: &Cx, _: u64) -> R<(String, bool, Value, Value)> { cx.cannot("pull requests") }
    async fn pull_comment(&self, cx: &Cx, _: u64, _body: &str) -> R<()> { cx.cannot("comments on pull requests") }
    async fn review(&self, cx: &Cx, _: u64, _approve: bool, _body: &str) -> R<()> { cx.cannot("reviews") }
    /// Conversations about lines, in the shape `reviews.rs` gives GitHub's.
    async fn threads(&self, cx: &Cx, _: u64) -> R { cx.cannot("comments on lines") }
    async fn thread_reply(&self, cx: &Cx, _id: &str, _body: &str) -> R<()> { cx.cannot("comments on lines") }
    async fn thread_resolve(&self, cx: &Cx, _id: &str, _resolved: bool) -> R<()> { cx.cannot("resolving comments") }
    /// Line comments and what is said about the whole, sent together or not at all.
    async fn line_review(&self, cx: &Cx, _: u64, _body: &str, _comments: &[LineComment]) -> R<()> { cx.cannot("comments on lines") }
    async fn pull_state(&self, cx: &Cx, _: u64, _state: &str) -> R<()> { cx.cannot("changing the state of pull requests") }
    async fn pull_base(&self, cx: &Cx, _: u64, _base: &str) -> R<()> { cx.cannot("another base branch") }
    async fn merge(&self, cx: &Cx, _: u64, _method: &str, _head: &str) -> R<()> { cx.cannot("merging") }
    async fn pull_create(&self, cx: &Cx, _: &NewPull) -> R<String> { cx.cannot("new pull requests") }
    async fn head(&self, cx: &Cx, _: u64) -> R<Head> { cx.cannot("checking out pull requests") }
    /// Create an empty repository and answer with its Git addresses (HTTPS, SSH) and its page.
    async fn create_repository(&self, cx: &Cx, _owner: &str, _name: &str, _private: bool) -> R<Created> { cx.cannot("new repositories") }
    /// The accounts and groups a repository can be created in.
    async fn owners(&self, _: &Cx) -> R<Vec<String>> { Ok(vec![]) }
    /// The teams or projects of a tracker: `(id, key, name, url)`.
    async fn scopes(&self, _: &Cx) -> R<Vec<(String, String, String, String)>> { Ok(vec![]) }
}

pub(crate) struct Created {
    pub https: String,
    pub ssh: Option<String>,
    pub url: String,
}

pub(crate) fn forge(kind: Kind) -> &'static dyn Forge {
    match kind {
        Kind::GitLab => &gitlab::GitLab,
        Kind::Forgejo => &forgejo::Forgejo,
        Kind::Bitbucket => &bitbucket::Bitbucket,
        Kind::BitbucketServer => &bitbucket_server::BitbucketServer,
        Kind::Azure => &azure::Azure,
        Kind::GitCafe => &gitcafe::GitCafe,
        Kind::Origin => &origin::Origin,
        Kind::TanStack => &source::TanStack,
        Kind::Linear => &linear::Linear,
        Kind::Jira => &jira::Jira,
        Kind::GitHub => unreachable!("GitHub is reached through its own CLI"),
    }
}

/// What the interface may offer for a service.
pub(crate) fn capabilities(kind: Kind) -> Value {
    use Kind::*;
    let is = |kinds: &[Kind]| kinds.contains(&kind);
    let merge: &[&str] = match kind {
        GitHub | Forgejo | BitbucketServer | Azure => &["squash", "merge", "rebase"],
        GitLab | Bitbucket | Origin | TanStack | GitCafe => &["squash", "merge"],
        Linear | Jira => &[],
    };
    let tracker = is(&[Linear, Jira]);
    json!({
        "issues": is(&[GitHub, GitLab, Forgejo, Azure, GitCafe, TanStack, Linear, Jira]),
        "issueWrite": is(&[GitHub, GitLab, Forgejo, Azure, TanStack, Linear, Jira]),
        "issueReactions": is(&[GitHub, GitLab, Forgejo]),
        "commentReactions": is(&[GitHub, Forgejo]),
        "notPlanned": is(&[GitHub, Linear]),
        "statuses": is(&[Linear, Jira, Azure]),
        "labels": is(&[GitHub, GitLab, Forgejo, Azure, TanStack, Linear, Jira]),
        "assignees": is(&[GitHub, GitLab, Forgejo, Azure, TanStack, Linear, Jira]),
        "singleAssignee": is(&[Azure, Linear, Jira]),
        "pulls": !tracker,
        "requestChanges": !is(&[GitLab, Linear, Jira]),
        "draft": !tracker,
        "lineComments": is(&[GitHub, GitLab]),
        "checkRuns": is(&[GitHub]),
        "changeBase": is(&[GitHub, GitLab, Forgejo]),
        "reopen": !is(&[Bitbucket, Linear, Jira]),
        "mergeMethods": merge,
        "publish": !is(&[Origin, Linear, Jira]),
    })
}

/// Open the right service for a folder. `None` means the GitHub CLI answers.
pub(crate) async fn open(access: &connections::Access, root: &str, tracker: Option<&str>) -> R<Option<Cx>> {
    if let Some(id) = tracker {
        let binding = access
            .bindings(root)
            .await
            .into_iter()
            .find(|b| b.id == id)
            .ok_or("This project is no longer connected. Choose another source of issues.")?;
        let connection = access.connection(&binding.connection)?;
        let place = Place { kind: connection.kind, web: connection.url.clone(), path: binding.scope.clone() };
        return Ok(Some(Cx {
            root: root.into(),
            remote: String::new(),
            api: Api {
                label: place.kind.label(),
                base: place.kind.api_base(&place.web),
                auth: access.secret(connection).await?,
            },
            place,
            login: Some(connection.login.clone()),
            binding: Some(binding),
        }));
    }
    let Some((remote, place)) = locate(root, &access.saved).await else {
        return Ok(None);
    };
    if place.kind == Kind::GitHub {
        return Ok(None);
    }
    let (auth, login, _) = access.credential(&place).await?;
    Ok(Some(Cx {
        root: root.into(),
        remote,
        api: Api { label: place.kind.label(), base: place.kind.api_base(&place.web), auth },
        place,
        login,
        binding: None,
    }))
}

pub(crate) async fn locate(root: &str, saved: &[connections::Connection]) -> Option<(String, Place)> {
    let remotes = git(root, &["remote", "-v"]).await.ok()?;
    main_remote(&remotes).into_iter().find_map(|(name, url)| Some((name, place(&url, saved)?)))
}

/// Which service this folder uses, without a request to it.
pub(crate) async fn info(access: &connections::Access, root: &str) -> R {
    let trackers: Vec<Value> = access
        .bindings(root)
        .await
        .iter()
        .filter_map(|b| {
            let kind = access.connection(&b.connection).ok()?.kind;
            Some(json!({
                "id": b.id, "kind": kind, "label": kind.label(), "key": b.key, "name": b.name,
                "url": b.url, "can": capabilities(kind),
            }))
        })
        .collect();
    let remotes = git(root, &["remote", "-v"]).await.unwrap_or_default();
    let host = match locate(root, &access.saved).await {
        Some((_, place)) => {
            let (login, source) = if place.kind == Kind::GitHub {
                (None, None)
            } else {
                // A command line tool that fails must not hide the repository.
                access.credential(&place).await.map(|(_, login, source)| (login, source)).unwrap_or_default()
            };
            json!({
                "kind": place.kind, "label": place.title(), "host": place.host(), "repo": place.path,
                "url": place.url(), "login": login, "signIn": source, "can": capabilities(place.kind),
            })
        }
        // An unknown server may be a GitHub Enterprise one, which `gh` recognizes.
        None if !remotes.trim().is_empty() => json!({
            "kind": Kind::GitHub, "label": "GitHub", "host": null, "repo": null, "url": null,
            "login": null, "signIn": null, "can": capabilities(Kind::GitHub),
        }),
        None => Value::Null,
    };
    Ok(json!({ "host": host, "trackers": trackers }))
}

fn title(text: &str, what: &str) -> R<String> {
    let text = text.trim();
    if text.is_empty() || text.len() > 256 || text.contains(['\0', '\n']) {
        return Err(format!("Enter {what} title of at most 256 characters."));
    }
    Ok(text.into())
}

/// Names go into request bodies here, not command lines, so any printable text is fine.
fn names(list: &[String]) -> R<Vec<String>> {
    list.iter()
        .map(|name| {
            let name = name.trim();
            (!name.is_empty() && name.len() <= 200 && !name.chars().any(char::is_control))
                .then(|| name.to_string())
                .ok_or_else(|| "Choose a name from the list.".to_string())
        })
        .collect()
}

pub(crate) async fn run(cx: &Cx, request: GitAction) -> R {
    let host = forge(cx.place.kind);
    let done = |()| json!({ "ok": true });
    match request {
        GitAction::GhIssues { state, search, sort, after } => {
            let state = validate_issue_state_filter(state.as_deref())?;
            let filter = Filter::new(state, search, sort, after)?;
            Ok(filter.narrow(host.issues(cx, &filter).await?, "issues"))
        }
        GitAction::GhIssueDetail { number } => {
            validate_issue_number(number)?;
            let mut issue = host.issue(cx, number).await?;
            issue["repo"] = json!(cx.name());
            issue["repoUrl"] = json!(cx.url());
            Ok(json!({ "issue": issue }))
        }
        GitAction::GhIssueMeta => {
            let mut meta = host.issue_meta(cx).await?;
            meta["repo"] = cx.repo();
            Ok(meta)
        }
        GitAction::GhIssueCreate { title: name, body, labels } => {
            validate_gh_body(&body, false)?;
            let url = host.issue_create(cx, &title(&name, "an issue")?, &body, &names(&labels)?).await?;
            Ok(json!({ "ok": true, "url": url }))
        }
        GitAction::GhIssueEdit { number, title: name, body } => {
            validate_issue_number(number)?;
            validate_gh_body(&body, false)?;
            host.issue_edit(cx, number, &title(&name, "an issue")?, &body).await.map(done)
        }
        GitAction::GhIssueState { number, state } => {
            validate_issue_number(number)?;
            let state = match state.trim() {
                "open" => "open".to_string(),
                "closed" | "completed" => "closed".into(),
                "not_planned" | "not-planned" => "not_planned".into(),
                // One of the states the tracker itself listed.
                other if other.strip_prefix("status:").is_some_and(|id| !id.is_empty() && id.len() <= 200) => other.into(),
                _ => return Err("Invalid target issue state.".into()),
            };
            host.issue_state(cx, number, &state).await.map(done)
        }
        GitAction::GhIssueComment { number, body } => {
            validate_issue_number(number)?;
            validate_gh_body(&body, true)?;
            host.issue_comment(cx, number, &body).await.map(done)
        }
        GitAction::GhIssueLabels { number, add, remove } => {
            validate_issue_number(number)?;
            let (add, remove) = (names(&add)?, names(&remove)?);
            if add.is_empty() && remove.is_empty() {
                return Ok(done(()));
            }
            host.issue_labels(cx, number, &add, &remove).await.map(done)
        }
        GitAction::GhIssueAssignees { number, add, remove } => {
            validate_issue_number(number)?;
            let (add, remove) = (names(&add)?, names(&remove)?);
            if add.is_empty() && remove.is_empty() {
                return Ok(done(()));
            }
            host.issue_assignees(cx, number, &add, &remove).await.map(done)
        }
        GitAction::GhIssueReaction { subject_id, content, remove } => {
            let content = validate_reaction_content(&content)?;
            host.reaction(cx, &subject_id, content, remove).await.map(done)
        }
        GitAction::GhPullRequests { state, search, sort, after } => {
            let state = match state.as_deref().unwrap_or("open") {
                "open" => "open",
                "closed" => "closed",
                "merged" => "merged",
                "all" => "all",
                _ => return Err("Invalid pull request state filter.".into()),
            };
            let filter = Filter::new(state, search, sort, after)?;
            Ok(filter.narrow(host.pulls(cx, &filter).await?, "pullRequests"))
        }
        GitAction::GhPullRequestDetail { number } => {
            validate_pull_number(number)?;
            Ok(json!({ "pullRequest": host.pull(cx, number).await? }))
        }
        GitAction::GhPullRequestDiff { number } => {
            validate_pull_number(number)?;
            let (diff, truncated, url, head) = host.diff(cx, number).await?;
            Ok(json!({ "diff": diff, "truncated": truncated, "url": url, "headRefOid": head }))
        }
        GitAction::GhPullRequestComment { number, body } => {
            validate_pull_number(number)?;
            validate_gh_body(&body, true)?;
            host.pull_comment(cx, number, &body).await.map(done)
        }
        GitAction::GhPullRequestThreads { number } => {
            validate_pull_number(number)?;
            host.threads(cx, number).await
        }
        GitAction::GhPullRequestThreadReply { thread_id, body } => {
            validate_gh_body(&body, true)?;
            host.thread_reply(cx, &thread_id, &body).await.map(done)
        }
        GitAction::GhPullRequestThreadResolve { thread_id, resolved } => host.thread_resolve(cx, &thread_id, resolved).await.map(done),
        GitAction::GhPullRequestReview { number, event, body, comments, .. } if !comments.is_empty() || event == "comment" => {
            validate_pull_number(number)?;
            validate_gh_body(&body, comments.is_empty())?;
            if !matches!(event.as_str(), "approve" | "requestChanges" | "comment") || comments.len() > 100 {
                return Err("Invalid review decision.".into());
            }
            for comment in &comments {
                comment.check()?;
            }
            if event == "requestChanges" && capabilities(cx.place.kind)["requestChanges"] != true {
                return cx.cannot("requesting changes");
            }
            host.line_review(cx, number, body.trim(), &comments).await?;
            match event.as_str() {
                "comment" => Ok(done(())),
                verdict => host.review(cx, number, verdict == "approve", "").await.map(done).map_err(|e| format!("The comments were sent, but not the verdict. {e}")),
            }
        }
        GitAction::GhPullRequestReview { number, event, body, .. } => {
            validate_pull_number(number)?;
            let approve = match event.as_str() {
                "approve" => true,
                "requestChanges" => false,
                _ => return Err("Invalid review decision.".into()),
            };
            validate_gh_body(&body, !approve)?;
            host.review(cx, number, approve, body.trim()).await.map(done)
        }
        GitAction::GhPullRequestState { number, state } => {
            validate_pull_number(number)?;
            if !matches!(state.as_str(), "open" | "closed" | "ready") {
                return Err("Invalid target pull request state.".into());
            }
            host.pull_state(cx, number, &state).await.map(done)
        }
        GitAction::GhPullRequestBase { number, base } => {
            validate_pull_number(number)?;
            validate_branch_name(base.trim())?;
            host.pull_base(cx, number, base.trim()).await.map(done)
        }
        GitAction::GhPullRequestMerge { number, method, head_oid, confirmed, .. } => {
            if !confirmed {
                return Err("Confirm the merge first.".into());
            }
            validate_pull_number(number)?;
            validate_commit_id(&head_oid)?;
            let allowed = capabilities(cx.place.kind);
            if !allowed["mergeMethods"].as_array().is_some_and(|all| all.iter().any(|m| m == method.as_str())) {
                return Err("Invalid merge method.".into());
            }
            host.merge(cx, number, &method, &head_oid).await.map(done)
        }
        GitAction::GhPullRequestCreate { title: name, body, base, draft } => {
            validate_gh_body(&body, false)?;
            let url = create_pull(cx, title(&name, "a pull request")?, body, base, draft).await?;
            Ok(json!({ "ok": true, "url": url }))
        }
        GitAction::GhPullRequestCheckout { number } => {
            validate_pull_number(number)?;
            checkout(cx, number).await?;
            inspect_git(&cx.root, None).await
        }
        _ => Err("Expected a repository host action.".into()),
    }
}

/// Publish the current branch and open a pull request for it.
async fn create_pull(cx: &Cx, title: String, body: String, base: Option<String>, draft: bool) -> R<String> {
    if !cx.api.signed_in() {
        return Err(format!("Connect {} in Settings → Source control & Git.", cx.place.kind.label()));
    }
    let root = cx.root.as_str();
    let branch = git(root, &["branch", "--show-current"]).await?.trim().to_string();
    if branch.is_empty() {
        return Err("Switch to a branch before creating a pull request.".into());
    }
    let base = base.map(|b| b.trim().to_string()).filter(|b| !b.is_empty());
    if let Some(base) = &base {
        validate_branch_name(base)?;
        if *base == branch {
            return Err("The base must differ from the current branch.".into());
        }
    }
    let remotes = git(root, &["remote", "-v"]).await?;
    let exists = |name: &str| main_remote(&remotes).into_iter().find(|(remote, _)| remote == name);
    let chosen = git(root, &["config", "--get", &format!("branch.{branch}.remote")]).await.ok();
    let (remote, url) = chosen
        .as_deref()
        .and_then(|name| exists(name.trim()))
        .or_else(|| exists("origin"))
        .or_else(|| exists(&cx.remote))
        .ok_or("This repository has no remote to publish to.")?;
    validate_remote_name(&remote)?;
    // The same spelling of the server is assumed for the fork.
    let fork = parse_address(&url)
        .and_then(|_| place(&url, &[connections::Connection::at(cx.place.kind, &cx.place.web)]))
        .ok_or("The branch is published to a different service than this repository.")?;
    if fork.web != cx.place.web || fork.kind != cx.place.kind {
        return Err("The branch is published to a different service than this repository.".into());
    }
    git(root, &["push", "-u", &remote, "HEAD"]).await?;
    let new = NewPull {
        title,
        body,
        head: branch,
        fork: (!fork.path.eq_ignore_ascii_case(&cx.place.path)).then_some(fork.path),
        base,
        draft,
    };
    forge(cx.place.kind).pull_create(cx, &new).await
}

/// Switch to a pull request without ever discarding local work: an existing
/// branch only moves forward.
async fn checkout(cx: &Cx, number: u64) -> R<()> {
    let root = cx.root.as_str();
    let head = forge(cx.place.kind).head(cx, number).await?;
    validate_remote_name(&cx.remote)?;
    let (branch, tip) = if head.same_repository {
        validate_branch_name(&head.branch)?;
        git(root, &["check-ref-format", "--branch", &head.branch]).await?;
        let tip = format!("refs/remotes/{}/{}", cx.remote, head.branch);
        git(root, &["fetch", &cx.remote, &format!("+refs/heads/{}:{tip}", head.branch)]).await?;
        (head.branch.clone(), tip)
    } else {
        let tip = format!("refs/lmcode/pull/{number}");
        let (from, reference) = match (&head.reference, &head.fork_url) {
            (Some(reference), _) => (cx.remote.clone(), reference.clone()),
            (None, Some(url)) => {
                validate_branch_name(&head.branch)?;
                (url.clone(), format!("refs/heads/{}", head.branch))
            }
            _ => return cx.cannot("checking out pull requests from forks"),
        };
        git(root, &["fetch", "--no-tags", &from, &format!("+{reference}:{tip}")]).await?;
        (format!("pr-{number}"), tip)
    };
    if git(root, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{branch}")]).await.is_ok() {
        git(root, &["switch", &branch]).await?;
        git(root, &["merge", "--ff-only", &tip]).await.map_err(|error| {
            format!("Switched to {branch}, but it has its own commits and was not updated. {error}")
        })?;
    } else if head.same_repository {
        // `--track` needs the remote to fetch every branch, which a small clone does not.
        git(root, &["switch", "-c", &branch, "--no-track", &tip]).await?;
        git(root, &["config", &format!("branch.{branch}.remote"), &cx.remote]).await?;
        git(root, &["config", &format!("branch.{branch}.merge"), &format!("refs/heads/{branch}")]).await?;
    } else {
        git(root, &["switch", "-c", &branch, "--no-track", &tip]).await?;
    }
    Ok(())
}
