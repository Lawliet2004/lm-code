//! Reading documents and their permissions from other systems.
//!
//! Confluence and SharePoint report who may read a page, and that is kept.
//! Git hosts and Notion do not report readers in a form that maps to people
//! here, so an administrator states the audience for those sources.

use crate::app::App;
use crate::error::{Error, Result};
use crate::extract;
use base64::Engine;
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;
use uuid::Uuid;

const MAX_DOCUMENTS: usize = 5_000;
const MAX_FILE: usize = 25 * 1024 * 1024;

pub struct Document {
    pub external_id: String,
    pub title: String,
    pub url: Option<String>,
    pub text: String,
    /// Entries of the access list. Empty means nobody.
    pub acl: Vec<String>,
}

pub struct Source {
    pub org: Uuid,
    pub kind: String,
    pub config: Value,
    pub credential: Option<String>,
}

#[derive(Default)]
pub struct Fetched {
    pub documents: Vec<Document>,
    /// Items that exist but could not be read. Their old text is removed.
    pub skipped: Vec<String>,
}

const EVERYONE: &str = "organization";

pub fn reports_permissions(kind: &str) -> bool {
    matches!(kind, "confluence" | "sharepoint")
}

/// Check settings when a source is saved, before anything is fetched.
pub fn validate(app: &App, kind: &str, config: &Value) -> Result<()> {
    let text = |key: &str| config[key].as_str().map(str::trim).filter(|value| !value.is_empty());
    let need = |key: &str, message: &str| text(key).ok_or(Error::bad(message));
    match kind {
        "upload" => {}
        "git" => {
            app.http.check(need("url", "Enter the repository address.")?)?;
            if text("branch").is_some_and(|branch| branch.starts_with('-') || branch.contains("..") || branch.contains(char::is_whitespace)) {
                return Err(Error::bad("The branch name is not valid."));
            }
        }
        "github" | "gitlab" => {
            let repository = need("repository", "Enter the repository, such as acme/handbook.")?;
            if !repository.contains('/') || repository.contains("..") || !repository.chars().all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c)) {
                return Err(Error::bad("Enter the repository, such as acme/handbook."));
            }
            if let Some(url) = text("apiUrl") {
                app.http.check(url)?;
            }
        }
        "confluence" => {
            app.http.check(need("url", "Enter the Confluence address, such as https://acme.atlassian.net/wiki.")?)?;
            need("space", "Enter the space key.")?;
            need("email", "Enter the email address of the API account.")?;
        }
        "notion" => {}
        "sharepoint" => {
            for (key, message) in [("tenantId", "Enter the tenant ID."), ("clientId", "Enter the client ID."), ("driveId", "Enter the drive ID.")] {
                let value = need(key, message)?;
                if !value.chars().all(|c| c.is_ascii_alphanumeric() || "-_!.".contains(c)) {
                    return Err(Error::bad(message));
                }
            }
        }
        _ => return Err(Error::bad("Unknown source type.")),
    }
    Ok(())
}

pub async fn fetch(app: &App, source: &Source) -> Result<Fetched> {
    match source.kind.as_str() {
        "git" => git(app, source).await,
        "github" => github(app, source).await,
        "gitlab" => gitlab(app, source).await,
        "confluence" => confluence(app, source).await,
        "notion" => notion(app, source).await,
        "sharepoint" => sharepoint(app, source).await,
        _ => Err(Error::bad("This source has no automatic updates.")),
    }
}

impl Source {
    fn text(&self, key: &str) -> &str {
        self.config[key].as_str().unwrap_or_default().trim()
    }
    /// Whether a path is inside the folder an administrator chose.
    fn wants(&self, path: &str) -> bool {
        let folder = self.text("folder").trim_matches('/');
        (folder.is_empty() || path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/'))) && extract::is_document_name(path)
    }
}

/// Send a read request, waiting when the service asks for it.
async fn call(build: impl Fn() -> Result<reqwest::RequestBuilder>) -> Result<reqwest::Response> {
    for attempt in 0..4 {
        let response = build()?.send().await.map_err(|error| Error::Upstream(crate::http::describe(error)))?;
        let status = response.status().as_u16();
        if matches!(status, 429 | 502 | 503 | 504) && attempt < 3 {
            let wait = response.headers().get("retry-after").and_then(|value| value.to_str().ok()?.parse::<u64>().ok()).unwrap_or(1 << attempt);
            tokio::time::sleep(Duration::from_secs(wait.min(60))).await;
            continue;
        }
        return match status {
            200..=299 => Ok(response),
            401 | 403 => Err(Error::Upstream("The source refused the credential.".into())),
            404 => Err(Error::NotFound),
            _ => Err(Error::Upstream(format!("The source answered with status {status}."))),
        };
    }
    Err(Error::Upstream("The source is busy.".into()))
}

async fn json(build: impl Fn() -> Result<reqwest::RequestBuilder>) -> Result<Value> {
    let bytes = crate::http::body(call(build).await?, 32 * 1024 * 1024).await?;
    serde_json::from_slice(&bytes).map_err(|_| Error::Upstream("The source returned an unexpected answer.".into()))
}

fn segment(text: &str) -> String {
    text.split('/').map(|part| url::form_urlencoded::byte_serialize(part.as_bytes()).collect::<String>().replace('+', "%20")).collect::<Vec<_>>().join("/")
}

fn add(out: &mut Fetched, id: String, title: &str, url: Option<String>, bytes: &[u8], acl: Vec<String>) {
    match extract::text(title, bytes) {
        Ok(text) => out.documents.push(Document { external_id: id, title: title.to_string(), url, text, acl }),
        Err(_) => out.skipped.push(title.to_string()),
    }
}

/// Clone with the `git` program into a private temporary folder.
async fn git(app: &App, source: &Source) -> Result<Fetched> {
    let url = app.http.check(source.text("url"))?;
    std::fs::create_dir_all(&app.config.data_dir).map_err(Error::internal)?;
    let folder = tempfile::Builder::new().prefix("lmcode-git-").tempdir_in(&app.config.data_dir).map_err(Error::internal)?;
    let target = folder.path().join("repository");
    // Resolve here and pin the address, so git connects to what was checked.
    let host = url.host_str().unwrap_or_default().to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    let address = app.http.resolve(&host, port).await?;
    let mut command = tokio::process::Command::new("git");
    command.env_clear();
    for key in ["PATH", "SSL_CERT_FILE", "SSL_CERT_DIR"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command
        .env("HOME", folder.path())
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "https:http")
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .args(["-c", "core.hooksPath=/dev/null", "-c", "http.followRedirects=false", "-c", "core.symlinks=false", "-c", "protocol.file.allow=never"])
        .args(["-c", &format!("http.curloptResolve={host}:{port}:{address}")]);
    if let Some(token) = &source.credential {
        // Through the environment, because arguments are visible to other users.
        let value = base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{token}"));
        command.env("GIT_CONFIG_COUNT", "1").env("GIT_CONFIG_KEY_0", "http.extraHeader").env("GIT_CONFIG_VALUE_0", format!("Authorization: Basic {value}"));
    }
    command.args(["clone", "--quiet", "--depth", "1", "--single-branch", "--no-tags", "--no-recurse-submodules"]);
    if !source.text("branch").is_empty() {
        command.args(["--branch", source.text("branch")]);
    }
    command.arg("--").arg(url.as_str()).arg(&target).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).kill_on_drop(true);
    let status = tokio::time::timeout(Duration::from_secs(300), command.status()).await.map_err(|_| Error::Upstream("Cloning took longer than 5 minutes.".into()))?.map_err(|_| Error::Unavailable("Git is not installed on the server.".into()))?;
    if !status.success() {
        return Err(Error::Upstream("The repository could not be cloned. Check the address, the branch and the credential.".into()));
    }
    // The index tells regular files from symbolic links, which are checked out
    // as small text files.
    let listed = tokio::process::Command::new("git").env_clear().env("PATH", std::env::var_os("PATH").unwrap_or_default()).env("GIT_CONFIG_NOSYSTEM", "1").env("HOME", folder.path())
        .arg("-C").arg(&target).args(["ls-files", "--stage", "-z"]).stderr(std::process::Stdio::null()).output().await.map_err(Error::internal)?;
    let mut out = Fetched::default();
    for entry in String::from_utf8_lossy(&listed.stdout).split('\0') {
        let Some((mode, path)) = entry.split_once('\t') else { continue };
        if !mode.starts_with("100") || !source.wants(path) || out.documents.len() >= MAX_DOCUMENTS {
            continue;
        }
        let file = target.join(path);
        if std::fs::symlink_metadata(&file).is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_FILE as u64) {
            let bytes = std::fs::read(&file).map_err(Error::internal)?;
            add(&mut out, path.into(), path, None, &bytes, vec![EVERYONE.into()]);
        } else {
            out.skipped.push(path.into());
        }
    }
    Ok(out)
}

async fn github(app: &App, source: &Source) -> Result<Fetched> {
    let api = Some(source.text("apiUrl")).filter(|url| !url.is_empty()).unwrap_or("https://api.github.com").trim_end_matches('/').to_string();
    let repository = source.text("repository");
    let get = |url: String, accept: &'static str| {
        move || {
            let request = app.http.get(&url)?.header("accept", accept).header("x-github-api-version", "2022-11-28");
            Ok(match &source.credential { Some(token) => request.bearer_auth(token), None => request })
        }
    };
    let info = json(get(format!("{api}/repos/{repository}"), "application/vnd.github+json")).await?;
    let branch = Some(source.text("branch")).filter(|b| !b.is_empty()).or(info["default_branch"].as_str()).unwrap_or("main").to_string();
    let tree = json(get(format!("{api}/repos/{repository}/git/trees/{}?recursive=1", segment(&branch).replace('/', "%2F")), "application/vnd.github+json")).await?;
    if tree["truncated"] == true {
        return Err(Error::Upstream("This repository is too large to list. Use the Git source type.".into()));
    }
    let web = info["html_url"].as_str().unwrap_or_default().to_string();
    let mut out = Fetched::default();
    for item in tree["tree"].as_array().into_iter().flatten().filter(|item| item["type"] == "blob") {
        let path = item["path"].as_str().unwrap_or_default();
        // 120000 is a symbolic link.
        if !source.wants(path) || item["mode"] == "120000" || out.documents.len() >= MAX_DOCUMENTS {
            continue;
        }
        if item["size"].as_u64().unwrap_or(0) > MAX_FILE as u64 {
            out.skipped.push(path.into());
            continue;
        }
        let blob = call(get(format!("{api}/repos/{repository}/git/blobs/{}", item["sha"].as_str().unwrap_or_default()), "application/vnd.github.raw+json")).await?;
        let bytes = crate::http::body(blob, MAX_FILE).await?;
        add(&mut out, path.into(), path, Some(format!("{web}/blob/{}/{}", segment(&branch), segment(path))), &bytes, vec![EVERYONE.into()]);
    }
    Ok(out)
}

async fn gitlab(app: &App, source: &Source) -> Result<Fetched> {
    let api = Some(source.text("apiUrl")).filter(|url| !url.is_empty()).unwrap_or("https://gitlab.com/api/v4").trim_end_matches('/').to_string();
    let project = source.text("repository").replace('/', "%2F");
    let get = |url: String| {
        move || {
            let request = app.http.get(&url)?;
            Ok(match &source.credential { Some(token) => request.header("private-token", token), None => request })
        }
    };
    let info = json(get(format!("{api}/projects/{project}"))).await?;
    let branch = Some(source.text("branch")).filter(|b| !b.is_empty()).or(info["default_branch"].as_str()).unwrap_or("main").to_string();
    let reference: String = url::form_urlencoded::byte_serialize(branch.as_bytes()).collect();
    let web = info["web_url"].as_str().unwrap_or_default().to_string();
    let mut out = Fetched::default();
    for page in 1..=100 {
        let items = json(get(format!("{api}/projects/{project}/repository/tree?recursive=true&per_page=100&page={page}&ref={reference}"))).await?;
        let items = items.as_array().cloned().unwrap_or_default();
        for item in &items {
            let path = item["path"].as_str().unwrap_or_default();
            if item["type"] != "blob" || item["mode"] == "120000" || !source.wants(path) || out.documents.len() >= MAX_DOCUMENTS {
                continue;
            }
            let file = segment(path).replace('/', "%2F");
            match crate::http::body(call(get(format!("{api}/projects/{project}/repository/files/{file}/raw?ref={reference}"))).await?, MAX_FILE).await {
                Ok(bytes) => add(&mut out, path.into(), path, Some(format!("{web}/-/blob/{}/{}", segment(&branch), segment(path))), &bytes, vec![EVERYONE.into()]),
                Err(_) => out.skipped.push(path.into()),
            }
        }
        if items.len() < 100 {
            break;
        }
    }
    Ok(out)
}

/// Read restrictions of a page and of every page above it.
/// `None` means the page has no restriction of its own.
fn restriction(value: &Value) -> Option<HashSet<String>> {
    let read = &value["read"]["restrictions"];
    let users = read["user"]["results"].as_array().cloned().unwrap_or_default();
    let groups = read["group"]["results"].as_array().cloned().unwrap_or_default();
    if users.is_empty() && groups.is_empty() {
        return None;
    }
    // Groups cannot be resolved to people, and hidden email addresses cannot
    // be matched. Both add nobody, which keeps the page closed.
    Some(users.iter().filter_map(|user| user["email"].as_str()).filter(|email| email.contains('@')).map(|email| format!("email:{}", email.to_lowercase())).collect())
}

async fn confluence(app: &App, source: &Source) -> Result<Fetched> {
    let base = source.text("url").trim_end_matches('/').to_string();
    let email = source.text("email").to_string();
    let token = source.credential.clone().ok_or(Error::bad("Enter an API token."))?;
    let get = |url: String| {
        let (email, token) = (&email, &token);
        move || Ok(app.http.get(&url)?.basic_auth(email, Some(token)))
    };
    let space: String = url::form_urlencoded::byte_serialize(source.text("space").as_bytes()).collect();
    let mut out = Fetched::default();
    let mut known: std::collections::HashMap<String, Option<HashSet<String>>> = Default::default();
    let mut start = 0;
    loop {
        let page = json(get(format!("{base}/rest/api/content?spaceKey={space}&type=page&status=current&expand=body.storage,ancestors&limit=50&start={start}"))).await?;
        let items = page["results"].as_array().cloned().unwrap_or_default();
        for item in &items {
            let id = item["id"].as_str().unwrap_or_default().to_string();
            let mut chain: Vec<String> = item["ancestors"].as_array().into_iter().flatten().filter_map(|a| a["id"].as_str().map(str::to_string)).collect();
            chain.push(id.clone());
            // A page is readable by the people allowed at every level.
            let mut allowed: Option<HashSet<String>> = None;
            for link in chain {
                if !known.contains_key(&link) {
                    let found = restriction(&json(get(format!("{base}/rest/api/content/{}/restriction/byOperation?expand=read.restrictions.user,read.restrictions.group", segment(&link)))).await?);
                    known.insert(link.clone(), found);
                }
                if let Some(Some(level)) = known.get(&link) {
                    allowed = Some(allowed.map_or_else(|| level.clone(), |set| set.intersection(level).cloned().collect()));
                }
            }
            let mut acl: Vec<String> = allowed.map_or_else(|| vec![EVERYONE.to_string()], |set| set.into_iter().collect());
            acl.sort();
            let title = item["title"].as_str().unwrap_or("Untitled").to_string();
            let body = extract::html(item["body"]["storage"]["value"].as_str().unwrap_or_default());
            if !body.trim().is_empty() && out.documents.len() < MAX_DOCUMENTS {
                out.documents.push(Document { url: item["_links"]["webui"].as_str().map(|path| format!("{base}{path}")), external_id: id, title, text: body, acl });
            }
        }
        if items.len() < 50 || out.documents.len() >= MAX_DOCUMENTS {
            return Ok(out);
        }
        start += items.len();
    }
}

async fn notion(app: &App, source: &Source) -> Result<Fetched> {
    let api = Some(source.text("apiUrl")).filter(|url| !url.is_empty()).unwrap_or("https://api.notion.com").to_string();
    let token = source.credential.clone().ok_or(Error::bad("Enter an integration token."))?;
    let headers = |request: reqwest::RequestBuilder| request.bearer_auth(&token).header("notion-version", "2022-06-28");
    let mut out = Fetched::default();
    let mut cursor: Option<String> = None;
    loop {
        // Only pages shared with the integration are returned.
        let mut body = serde_json::json!({"filter": {"property": "object", "value": "page"}, "page_size": 100});
        if let Some(cursor) = &cursor {
            body["start_cursor"] = serde_json::json!(cursor);
        }
        let page = json(|| Ok(headers(app.http.post(&format!("{api}/v1/search"))?.timeout(Duration::from_secs(60)).json(&body)))).await?;
        for item in page["results"].as_array().into_iter().flatten() {
            if out.documents.len() >= MAX_DOCUMENTS || item["archived"] == true || item["in_trash"] == true {
                continue;
            }
            let id = item["id"].as_str().unwrap_or_default().to_string();
            let title = item["properties"].as_object().into_iter().flatten().find(|(_, property)| property["type"] == "title").map(|(_, property)| rich(&property["title"])).filter(|title| !title.is_empty()).unwrap_or("Untitled".into());
            let mut text = String::new();
            let mut pending = vec![(id.clone(), 0)];
            let mut requests = 0;
            while let Some((block, depth)) = pending.pop() {
                let mut next: Option<String> = None;
                loop {
                    requests += 1;
                    let suffix = next.as_ref().map(|cursor| format!("&start_cursor={cursor}")).unwrap_or_default();
                    let list = json(|| Ok(headers(app.http.get(&format!("{api}/v1/blocks/{}/children?page_size=100{suffix}", segment(&block)))?))).await?;
                    for child in list["results"].as_array().into_iter().flatten() {
                        let kind = child["type"].as_str().unwrap_or_default();
                        let prefix = match kind { "heading_1" => "\n# ", "heading_2" => "\n## ", "heading_3" => "\n### ", "bulleted_list_item" | "numbered_list_item" | "to_do" => "- ", _ => "" };
                        let line = rich(&child[kind]["rich_text"]);
                        if !line.is_empty() {
                            text.push_str(&format!("{prefix}{line}\n"));
                        }
                        if child["has_children"] == true && depth < 4 && kind != "child_page" && kind != "child_database" {
                            pending.push((child["id"].as_str().unwrap_or_default().into(), depth + 1));
                        }
                    }
                    next = list["next_cursor"].as_str().map(str::to_string);
                    if next.is_none() || requests > 200 {
                        break;
                    }
                }
            }
            if text.trim().is_empty() {
                out.skipped.push(title);
            } else {
                out.documents.push(Document { external_id: id, title, url: item["url"].as_str().map(str::to_string), text, acl: vec![EVERYONE.into()] });
            }
        }
        cursor = page["next_cursor"].as_str().map(str::to_string);
        if cursor.is_none() || out.documents.len() >= MAX_DOCUMENTS {
            return Ok(out);
        }
    }
}

fn rich(value: &Value) -> String {
    value.as_array().into_iter().flatten().filter_map(|part| part["plain_text"].as_str()).collect()
}

/// Readers of a SharePoint file from its Microsoft Graph permissions.
fn graph_acl(permissions: &Value) -> Vec<String> {
    let mut out: HashSet<String> = HashSet::new();
    for item in permissions["value"].as_array().into_iter().flatten() {
        if item["link"]["scope"] == "organization" || item["link"]["scope"] == "anonymous" {
            out.insert(EVERYONE.into());
        }
        let single = [&item["grantedToV2"], &item["grantedTo"]];
        let many = item["grantedToIdentitiesV2"].as_array().into_iter().flatten();
        for who in single.into_iter().chain(many) {
            if let Some(email) = who["user"]["email"].as_str().filter(|email| email.contains('@')) {
                out.insert(format!("email:{}", email.to_lowercase()));
            }
            // Resolved later against groups that SCIM created.
            if let Some(group) = who["group"]["id"].as_str() {
                out.insert(format!("group:{group}"));
            }
        }
    }
    let mut out: Vec<String> = out.into_iter().collect();
    out.sort();
    out
}

async fn sharepoint(app: &App, source: &Source) -> Result<Fetched> {
    let graph = Some(source.text("apiUrl")).filter(|url| !url.is_empty()).unwrap_or("https://graph.microsoft.com/v1.0").trim_end_matches('/').to_string();
    let login = Some(source.text("loginUrl")).filter(|url| !url.is_empty()).unwrap_or("https://login.microsoftonline.com").trim_end_matches('/').to_string();
    let secret = source.credential.clone().ok_or(Error::bad("Enter the client secret."))?;
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", source.text("clientId")).append_pair("client_secret", &secret).append_pair("grant_type", "client_credentials").append_pair("scope", "https://graph.microsoft.com/.default").finish();
    let answer = json(|| Ok(app.http.post(&format!("{login}/{}/oauth2/v2.0/token", source.text("tenantId")))?.timeout(Duration::from_secs(30)).header("content-type", "application/x-www-form-urlencoded").body(form.clone()))).await?;
    let token = answer["access_token"].as_str().ok_or(Error::Upstream("Microsoft did not return a token.".into()))?.to_string();
    let get = |url: String| {
        let token = &token;
        move || Ok(app.http.get(&url)?.bearer_auth(token))
    };
    let drive = source.text("driveId");
    let mut out = Fetched::default();
    let folder = source.text("folder").trim_matches('/');
    let mut pending = vec![if folder.is_empty() { format!("{graph}/drives/{drive}/root/children?$top=200") } else { format!("{graph}/drives/{drive}/root:/{}:/children?$top=200", segment(folder)) }];
    while let Some(url) = pending.pop() {
        let page = json(get(url)).await?;
        for item in page["value"].as_array().into_iter().flatten() {
            let (id, title) = (item["id"].as_str().unwrap_or_default(), item["name"].as_str().unwrap_or_default());
            if item["folder"].is_object() {
                pending.push(format!("{graph}/drives/{drive}/items/{}/children?$top=200", segment(id)));
                continue;
            }
            if !extract::is_document_name(title) || out.documents.len() >= MAX_DOCUMENTS {
                continue;
            }
            if item["size"].as_u64().unwrap_or(0) > MAX_FILE as u64 {
                out.skipped.push(title.into());
                continue;
            }
            let acl = graph_acl(&json(get(format!("{graph}/drives/{drive}/items/{}/permissions", segment(id)))).await?);
            // The download address is pre-authorized, so no token is sent to it.
            let Some(download) = item["@microsoft.graph.downloadUrl"].as_str() else {
                out.skipped.push(title.into());
                continue;
            };
            let bytes = crate::http::body(call(|| app.http.get(download)).await?, MAX_FILE).await?;
            add(&mut out, id.into(), title, item["webUrl"].as_str().map(str::to_string), &bytes, acl);
        }
        if let Some(next) = page["@odata.nextLink"].as_str().filter(|next| next.starts_with(&graph)) {
            pending.push(next.into());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unknown_readers_close_a_document_instead_of_opening_it() {
        assert_eq!(restriction(&json!({"read": {"restrictions": {"user": {"results": []}, "group": {"results": []}}}})), None);
        let hidden = restriction(&json!({"read": {"restrictions": {"user": {"results": [{"accountId": "x"}]}, "group": {"results": [{"name": "legal"}]}}}}));
        assert_eq!(hidden, Some(HashSet::new()));
        let known = restriction(&json!({"read": {"restrictions": {"user": {"results": [{"email": "A@acme.test"}]}}}}));
        assert_eq!(known, Some(HashSet::from(["email:a@acme.test".to_string()])));
        assert!(graph_acl(&json!({"value": []})).is_empty());
        assert_eq!(graph_acl(&json!({"value": [{"link": {"scope": "users"}, "grantedToIdentitiesV2": [{"user": {"email": "B@acme.test"}}]}, {"grantedToV2": {"group": {"id": "g1"}}}]})), ["email:b@acme.test", "group:g1"]);
        assert_eq!(graph_acl(&json!({"value": [{"link": {"scope": "organization"}}]})), ["organization"]);
    }
}
