//! One HTTP client for every repository host and issue tracker.
//!
//! A credential only ever reaches the origin it was saved for: requests are built
//! from a fixed base, redirects to another origin are refused, and plain HTTP is
//! accepted for this computer only.
use super::*;
use reqwest::{header::HeaderMap, Method, Url};
use std::time::Duration;

const JSON_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Clone, Default)]
pub(crate) enum Auth {
    /// Public repositories can be read without an account.
    #[default]
    None,
    Bearer(String),
    Basic(String, String),
    /// `Authorization: token …`, used by Forgejo and Gitea.
    Token(String),
    /// The bare key, used by Linear.
    Raw(String),
}

#[derive(Clone)]
pub(crate) struct Api {
    pub label: &'static str,
    pub base: String,
    pub auth: Auth,
}

pub(crate) struct Reply {
    pub value: Value,
    pub headers: HeaderMap,
}

impl Reply {
    pub fn number(&self, header: &str) -> Option<u64> {
        self.headers.get(header)?.to_str().ok()?.trim().parse().ok()
    }
}

/// Percent-encode one path segment, including any slash in it.
pub(crate) fn seg(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// Encode each segment of `owner/name`.
pub(crate) fn segs(path: &str) -> String {
    path.split('/').map(seg).collect::<Vec<_>>().join("/")
}

pub(crate) fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(reqwest_host) => {
            let host = reqwest_host.to_string();
            host == "localhost"
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        }
        None => false,
    }
}

fn checked(url: Url) -> Result<Url, String> {
    if url.scheme() == "https" || (url.scheme() == "http" && loopback(&url)) {
        Ok(url)
    } else {
        Err("Use an https:// address.".into())
    }
}

impl Api {
    fn url(&self, path: &str, query: &[(&str, String)]) -> Result<Url, String> {
        let mut url = Url::parse(&format!("{}{path}", self.base))
            .map_err(|_| format!("The {} address is not valid.", self.label))?;
        let base = Url::parse(&self.base).map_err(|_| "The server address is not valid.".to_string())?;
        if url.origin() != base.origin() {
            return Err(format!("The {} address is not valid.", self.label));
        }
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query.iter().map(|(k, v)| (*k, v.as_str())));
        }
        checked(url)
    }

    fn signed(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match &self.auth {
            Auth::None => request,
            Auth::Bearer(token) => request.bearer_auth(token),
            Auth::Basic(user, secret) => request.basic_auth(user, Some(secret)),
            Auth::Token(token) => request.header("Authorization", format!("token {token}")),
            Auth::Raw(key) => request.header("Authorization", key),
        }
    }

    pub fn signed_in(&self) -> bool {
        !matches!(self.auth, Auth::None)
    }

    async fn send(
        &self,
        method: Method,
        url: Url,
        accept: &str,
        body: Option<(&Value, &'static str)>,
        limit: usize,
    ) -> Result<(Vec<u8>, bool, HeaderMap), String> {
        let mut url = url;
        for _ in 0..4 {
            let policy = crate::http_client::Policy::no_redirects(Duration::from_secs(45));
            let policy = if loopback(&url) { policy.no_proxy() } else { policy };
            let client = crate::http_client::client(policy, "Could not start the network client.")?;
            let mut request = self
                .signed(client.request(method.clone(), url.clone()))
                .header("Accept", accept)
                .header("User-Agent", "LM-Code-Desktop/0.1");
            if self.label == BITBUCKET_SERVER_LABEL {
                // Its cross-site check refuses writes from anything but a browser form.
                request = request.header("X-Atlassian-Token", "no-check");
            }
            if let Some((body, content_type)) = body {
                request = request.header("Content-Type", content_type).body(body.to_string());
            }
            let mut response = request.send().await.map_err(|error| {
                if error.is_timeout() {
                    format!("{} did not answer in time.", self.label)
                } else {
                    format!("Could not reach {}. Check the connection and the address.", self.label)
                }
            })?;
            let status = response.status();
            if status.is_redirection() && method == Method::GET {
                let next = response
                    .headers()
                    .get("location")
                    .and_then(|value| value.to_str().ok())
                    .and_then(|value| url.join(value).ok())
                    .filter(|next| next.origin() == url.origin())
                    .ok_or_else(|| {
                        format!("{} redirected to another address. Check the server address and sign in again.", self.label)
                    })?;
                url = checked(next)?;
                continue;
            }
            let headers = response.headers().clone();
            let mut bytes = Vec::new();
            let mut cut = false;
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| format!("{} closed the connection early.", self.label))?
            {
                let room = limit.saturating_sub(bytes.len());
                bytes.extend_from_slice(&chunk[..chunk.len().min(room)]);
                if chunk.len() > room {
                    cut = true;
                    break;
                }
            }
            if !status.is_success() {
                return Err(self.refusal(status.as_u16(), &bytes, &headers));
            }
            return Ok((bytes, cut, headers));
        }
        Err(format!("{} redirected too many times.", self.label))
    }

    fn refusal(&self, status: u16, body: &[u8], headers: &HeaderMap) -> String {
        let detail = serde_json::from_slice::<Value>(body)
            .ok()
            .and_then(|value| message(&value))
            .unwrap_or_default();
        let label = self.label;
        let connect = format!("Connect {label} in Settings → Source control & Git.");
        match status {
            401 if self.signed_in() => {
                format!("{label} did not accept the saved sign-in. Reconnect it in Settings → Source control & Git.")
            }
            401 => connect,
            403 | 404 if !self.signed_in() => {
                format!("{label} did not show this without an account. {connect}")
            }
            403 if detail.is_empty() => format!("This {label} account is not allowed to do that."),
            403 => format!("{label} refused this: {detail}"),
            404 if detail.is_empty() => {
                format!("{label} could not find this, or the account cannot see it.")
            }
            429 => {
                let wait = headers
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok())
                    .map(|s| format!(" Try again in {s} seconds."))
                    .unwrap_or_else(|| " Try again later.".into());
                format!("{label} is limiting requests.{wait}")
            }
            _ if detail.is_empty() => format!("{label} answered with error {status}."),
            _ => format!("{label}: {detail}"),
        }
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<&Value>,
    ) -> Result<Reply, String> {
        let url = self.url(path, query)?;
        let (bytes, cut, headers) = self
            .send(method, url, "application/json", body.map(|body| (body, "application/json")), JSON_LIMIT)
            .await?;
        if cut {
            return Err(format!("The answer from {} is too large.", self.label));
        }
        let value = if bytes.iter().all(u8::is_ascii_whitespace) {
            Value::Null
        } else {
            serde_json::from_slice(&bytes).map_err(|_| {
                // A sign-in page answers with HTML and status 200.
                format!("{} did not answer with data. Check the server address and the sign-in.", self.label)
            })?
        };
        Ok(Reply { value, headers })
    }

    /// A body in one of the special JSON types, such as a list of changes.
    pub async fn call_as(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: &Value,
        content_type: &'static str,
    ) -> Result<Value, String> {
        let url = self.url(path, query)?;
        let (bytes, ..) = self.send(method, url, "application/json", Some((body, content_type)), JSON_LIMIT).await?;
        serde_json::from_slice(&bytes).map_err(|_| format!("{} did not answer with data.", self.label))
    }

    pub async fn reply(&self, path: &str, query: &[(&str, String)]) -> Result<Reply, String> {
        self.call(Method::GET, path, query, None).await
    }

    pub async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, String> {
        Ok(self.reply(path, query).await?.value)
    }

    pub async fn post(&self, path: &str, body: Value) -> Result<Value, String> {
        Ok(self.call(Method::POST, path, &[], Some(&body)).await?.value)
    }

    pub async fn put(&self, path: &str, body: Value) -> Result<Value, String> {
        Ok(self.call(Method::PUT, path, &[], Some(&body)).await?.value)
    }

    pub async fn patch(&self, path: &str, body: Value) -> Result<Value, String> {
        Ok(self.call(Method::PATCH, path, &[], Some(&body)).await?.value)
    }

    /// Plain text such as a patch, cut at a line end when it is too long.
    pub async fn text(&self, path: &str, query: &[(&str, String)], limit: usize) -> Result<(String, bool), String> {
        let url = self.url(path, query)?;
        let (bytes, cut, _) = self.send(Method::GET, url, "text/plain, */*;q=0.5", None, limit).await?;
        let mut text = String::from_utf8_lossy(&bytes).into_owned();
        if cut {
            text.truncate(text.rfind('\n').map_or(0, |end| end + 1));
        }
        Ok((text, cut))
    }
}

/// The readable part of an error body. Every host has its own form.
fn message(value: &Value) -> Option<String> {
    fn read(value: &Value) -> Option<String> {
        match value {
            Value::String(text) => Some(text.trim().to_string()).filter(|text| !text.is_empty()),
            Value::Array(items) => {
                let parts: Vec<String> = items.iter().take(4).filter_map(read).collect();
                (!parts.is_empty()).then(|| parts.join("; "))
            }
            Value::Object(map) => {
                for key in ["message", "detail", "error_description", "title", "errorMessages", "errors", "error"] {
                    if let Some(text) = map.get(key).and_then(read) {
                        return Some(text);
                    }
                }
                // `{"title": ["can't be blank"]}`
                let parts: Vec<String> = map
                    .iter()
                    .filter(|(_, v)| v.is_array() || v.is_string())
                    .take(3)
                    .filter_map(|(k, v)| read(v).map(|text| format!("{k} {text}")))
                    .collect();
                (!parts.is_empty()).then(|| parts.join("; "))
            }
            _ => None,
        }
    }
    read(value).map(|text| {
        let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
        flat.chars().take(400).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_message_of_each_host() {
        for (body, text) in [
            (json!({"message": "Not allowed"}), "Not allowed"),
            (json!({"message": {"title": ["can't be blank"]}}), "can't be blank"),
            (json!({"error": {"message": "Bad branch"}}), "Bad branch"),
            (json!({"errors": [{"message": "One"}, {"message": "Two"}]}), "One; Two"),
            (json!({"errorMessages": ["No issue"], "errors": {}}), "No issue"),
            (json!({"errorMessages": [], "errors": {"summary": "required"}}), "summary required"),
        ] {
            assert_eq!(message(&body).as_deref(), Some(text), "{body}");
        }
        assert_eq!(message(&json!({"errors": []})), None);
    }

    #[test]
    fn a_request_stays_on_its_own_server() {
        let api = Api { label: "GitLab", base: "https://gitlab.example/api/v4".into(), auth: Auth::None };
        assert!(api.url("/projects/a%2Fb", &[]).is_ok());
        for base in ["http://gitlab.example/api/v4", "ftp://x", "https://gitlab.example"] {
            let api = Api { label: "GitLab", base: base.into(), auth: Auth::None };
            // The last one is fine until a path tries to change the host.
            assert!(api.url("@evil.example/x", &[]).is_err(), "{base}");
        }
        assert!(Api { label: "GitLab", base: "http://127.0.0.1:9".into(), auth: Auth::None }.url("/x", &[]).is_ok());
        assert_eq!(seg("group/a b"), "group%2Fa%20b");
        assert_eq!(segs("group/a b"), "group/a%20b");
    }
}
