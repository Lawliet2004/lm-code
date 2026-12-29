//! Isolated HTML preview protocol and bounded in-memory registry.
//!
//! Serving previewed HTML from a dedicated custom URI scheme lets each preview
//! enforce its own strict CSP (allowing inline scripts and styles while
//! blocking network access, IPC, nested frames, forms, workers, and parent
//! navigation) without relaxing the main window's CSP. Combined with
//! `sandbox="allow-scripts"` (no `allow-same-origin`), preview scripts run in
//! an opaque origin with no access to the app DOM, storage, or native APIs.

use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use tauri::http::{header, Method, Response, StatusCode, Uri};
use uuid::Uuid;

pub const SCHEME: &str = "lmcode-preview";
pub const MAX_HTML_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 32;
pub const MAX_TOTAL_BYTES: usize = 32 * 1024 * 1024;

/// Strict CSP applied only to isolated HTML preview responses.
/// Inline scripts and styles are enabled so self-contained HTML apps/games
/// run, while external network, IPC, workers, nested frames, forms, plugins,
/// and base-URI overrides remain blocked.
pub const PREVIEW_CSP: &str = concat!(
    "default-src 'none'; ",
    "script-src 'unsafe-inline'; ",
    "style-src 'unsafe-inline'; ",
    "img-src data: blob:; ",
    "font-src data:; ",
    "media-src data: blob:; ",
    "connect-src 'none'; ",
    "worker-src 'none'; ",
    "frame-src 'none'; ",
    "object-src 'none'; ",
    "form-action 'none'; ",
    "base-uri 'none'; ",
    "frame-ancestors tauri: http://tauri.localhost https://tauri.localhost http://localhost:1420 http://127.0.0.1:1420",
);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HtmlPreviewHandle {
    pub id: String,
    pub url: String,
}

#[derive(Default)]
struct Inner {
    order: VecDeque<String>,
    entries: HashMap<String, Vec<u8>>,
    total_bytes: usize,
}

#[derive(Default)]
pub struct HtmlPreviewStore {
    inner: Mutex<Inner>,
}

pub fn preview_url(id: &str) -> String {
    if cfg!(any(target_os = "windows", target_os = "android")) {
        format!("http://{SCHEME}.localhost/{id}")
    } else {
        format!("{SCHEME}://localhost/{id}")
    }
}

fn valid_preview_id(raw: &str) -> bool {
    Uuid::parse_str(raw).is_ok()
}

fn plain_response(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

impl HtmlPreviewStore {
    pub fn register(&self, html: String) -> Result<HtmlPreviewHandle, String> {
        if html.len() > MAX_HTML_BYTES {
            return Err("HTML preview exceeds the 8 MB limit.".into());
        }
        let id = Uuid::new_v4().to_string();
        let bytes = html.into_bytes();
        let incoming = bytes.len();
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "HTML preview store is unavailable.".to_string())?;
        while inner.order.len() >= MAX_ENTRIES
            || (inner.total_bytes.saturating_add(incoming) > MAX_TOTAL_BYTES
                && !inner.order.is_empty())
        {
            if let Some(oldest) = inner.order.pop_front() {
                if let Some(removed) = inner.entries.remove(&oldest) {
                    inner.total_bytes = inner.total_bytes.saturating_sub(removed.len());
                }
            }
        }
        inner.total_bytes = inner.total_bytes.saturating_add(incoming);
        inner.order.push_back(id.clone());
        inner.entries.insert(id.clone(), bytes);
        Ok(HtmlPreviewHandle {
            url: preview_url(&id),
            id,
        })
    }

    pub fn release(&self, id: &str) -> Result<(), String> {
        if !valid_preview_id(id) {
            return Err("Invalid HTML preview identifier.".into());
        }
        let mut inner = self
            .inner
            .lock()
            .map_err(|_| "HTML preview store is unavailable.".to_string())?;
        if let Some(removed) = inner.entries.remove(id) {
            inner.total_bytes = inner.total_bytes.saturating_sub(removed.len());
        }
        inner.order.retain(|item| item != id);
        Ok(())
    }

    pub fn handle_request(&self, method: &Method, uri: &Uri) -> Response<Vec<u8>> {
        if method != Method::GET && method != Method::HEAD {
            return plain_response(StatusCode::METHOD_NOT_ALLOWED);
        }
        let id = uri.path().trim_matches('/');
        if !valid_preview_id(id) {
            return plain_response(StatusCode::NOT_FOUND);
        }
        let body = {
            let Ok(inner) = self.inner.lock() else {
                return plain_response(StatusCode::INTERNAL_SERVER_ERROR);
            };
            match inner.entries.get(id) {
                Some(bytes) => {
                    if method == Method::HEAD {
                        Vec::new()
                    } else {
                        bytes.clone()
                    }
                }
                None => return plain_response(StatusCode::NOT_FOUND),
            }
        };
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CONTENT_SECURITY_POLICY, PREVIEW_CSP)
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::REFERRER_POLICY, "no-referrer")
            .header("X-Content-Type-Options", "nosniff")
            .body(body)
            .unwrap_or_else(|_| plain_response(StatusCode::INTERNAL_SERVER_ERROR))
    }
}

#[tauri::command]
pub fn register_html_preview(
    store: tauri::State<'_, HtmlPreviewStore>,
    html: String,
) -> Result<HtmlPreviewHandle, String> {
    store.register(html)
}

#[tauri::command]
pub fn release_html_preview(
    store: tauri::State<'_, HtmlPreviewStore>,
    id: String,
) -> Result<(), String> {
    store.release(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_registered_html_with_isolated_csp_headers() {
        let store = HtmlPreviewStore::default();
        let html = "<!doctype html><html><body><script>1+1</script></body></html>";
        let handle = store.register(html.into()).expect("register preview");
        assert!(valid_preview_id(&handle.id));
        assert!(handle.url.ends_with(&handle.id));

        let uri: Uri = handle.url.parse().expect("valid uri");
        let resp = store.handle_request(&Method::GET, &uri);
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("text/html; charset=utf-8"),
        );
        let csp = resp
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .and_then(|v| v.to_str().ok())
            .expect("csp header");
        assert!(csp.contains("default-src 'none'"));
        assert!(csp.contains("script-src 'unsafe-inline'"));
        assert!(csp.contains("style-src 'unsafe-inline'"));
        assert!(csp.contains("connect-src 'none'"));
        assert!(csp.contains("frame-src 'none'"));
        assert!(csp.contains("form-action 'none'"));
        assert_eq!(
            resp.headers()
                .get("X-Content-Type-Options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff"),
        );
        assert_eq!(resp.body().as_slice(), html.as_bytes());

        let head = store.handle_request(&Method::HEAD, &uri);
        assert_eq!(head.status(), StatusCode::OK);
        assert!(head.body().is_empty());

        store.release(&handle.id).expect("release preview");
        store.release(&handle.id).expect("idempotent release");
        assert_eq!(
            store.handle_request(&Method::GET, &uri).status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn rejects_invalid_methods_paths_and_oversized_documents() {
        let store = HtmlPreviewStore::default();
        let bad_uri: Uri = "lmcode-preview://localhost/../etc/passwd".parse().unwrap();
        assert_eq!(
            store.handle_request(&Method::GET, &bad_uri).status(),
            StatusCode::NOT_FOUND
        );
        let handle = store.register("<p>ok</p>".into()).unwrap();
        let uri: Uri = handle.url.parse().unwrap();
        assert_eq!(
            store.handle_request(&Method::POST, &uri).status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        assert!(store.release("../bad").is_err());
        assert!(store.register("x".repeat(MAX_HTML_BYTES + 1)).is_err());
    }

    #[test]
    fn evicts_oldest_entries_beyond_capacity() {
        let store = HtmlPreviewStore::default();
        let first = store.register("first".into()).unwrap();
        for i in 0..MAX_ENTRIES {
            store.register(format!("entry-{i}")).unwrap();
        }
        let first_uri: Uri = first.url.parse().unwrap();
        assert_eq!(
            store.handle_request(&Method::GET, &first_uri).status(),
            StatusCode::NOT_FOUND
        );
    }
}
