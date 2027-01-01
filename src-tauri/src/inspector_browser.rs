//! Embedded inspector browser: a child webview (WebView2/Chromium on Windows)
//! laid over a placeholder rect inside the workspace panel. Each browser tab
//! owns one labeled webview so switching tabs preserves its page state. The
//! DOM owns the toolbar; this module owns the native surface: position, size,
//! visibility, navigation. Main-webview CSP/iframe rules do not apply here.

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url};

const HOME: &str = "about:blank";
const LABEL_PREFIX: &str = "inspector-browser";
const UNSUPPORTED_SCHEME_ERROR: &str = "Only HTTP, HTTPS, and local file addresses can be opened.";
const MAX_TITLE_CHARS: usize = 256;
const MAX_FAVICON_DATA_URL_LEN: usize = 128 * 1024;
const FAVICON_DATA_URL_PREFIX: &str = "data:image/png;base64,";

const PREVIEWABLE_FILE_EXTENSIONS: &[&str] = &[
    // Web / markup / styles / scripts
    "html", "htm", "xhtml", "mhtml", "mht", "svg", "svgz", "xml", "xsl", "xslt", "css", "scss",
    "sass", "less", "js", "mjs", "cjs", "wasm", // Documents / text / data
    "pdf", "txt", "text", "log", "md", "markdown", "mdx", "mkd", "rst", "csv", "tsv", "json",
    "jsonc", "json5", "jsonl", "ndjson", "yaml", "yml", "toml", "ini", // Images
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "tif", "tiff",
    // Audio / video
    "mp4", "webm", "ogv", "ogg", "oga", "mov", "m4v", "mp3", "wav", "flac", "m4a", "aac", "opus",
    // Source code (rendered as plain text by browsers)
    "ts", "tsx", "jsx", "mts", "cts", "py", "rs", "go", "java", "kt", "kts", "swift", "c", "h",
    "cpp", "hpp", "cc", "cxx", "cs", "rb", "php", "sh", "bash", "zsh", "sql", "graphql", "gql",
    "vue", "svelte", "astro", "diff", "patch",
];

#[cfg(target_os = "linux")]
#[path = "inspector_browser_linux.rs"]
mod linux;
#[cfg(target_os = "linux")]
use linux as native;
#[cfg(target_os = "windows")]
#[path = "inspector_browser_windows.rs"]
mod native;
#[cfg(target_os = "macos")]
#[path = "inspector_browser_macos.rs"]
mod native;

/// Cookies and site data of a tab: shared with the app, kept in a folder of their own, or forgotten.
#[derive(Clone, Debug, PartialEq)]
pub enum Jar {
    Shared,
    Private,
    Own { folder: PathBuf, id: [u8; 16] },
}
/// Finds the jar of a profile. The app provides it, so this file knows nothing of its settings.
pub struct Jars(pub Box<JarOf>);
type JarOf = dyn Fn(&str) -> Result<Jar, String> + Send + Sync;
fn jar_of(app: &AppHandle, profile: &str) -> Result<Jar, String> {
    app.try_state::<Jars>().map_or(Ok(Jar::Shared), |jars| (jars.0)(profile))
}

/// `system`, `light` or `dark`, for one tab.
fn checked_scheme(raw: &str) -> Result<&'static str, String> {
    match raw {
        "" | "system" => Ok("system"),
        "light" => Ok("light"),
        "dark" => Ok("dark"),
        _ => Err("Invalid page appearance.".into()),
    }
}
fn scheme_script(scheme: &str) -> String {
    format!("{}(\"{scheme}\");", include_str!("inspector_browser_scheme.js").trim_end())
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserPageMeta {
    pub url: Option<String>,
    pub title: Option<String>,
    pub favicon: Option<String>,
    pub loading: bool,
}

fn sanitize_page_title(raw: &str) -> Option<String> {
    let mut cleaned = String::with_capacity(raw.len().min(MAX_TITLE_CHARS));
    for ch in raw.chars() {
        if ch.is_control() {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
    }
    let normalized = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() || normalized == HOME {
        return None;
    }
    let truncated: String = normalized.chars().take(MAX_TITLE_CHARS).collect();
    Some(truncated)
}

fn safe_favicon_data_url(raw: &str) -> Option<String> {
    if raw.len() > MAX_FAVICON_DATA_URL_LEN || !raw.starts_with(FAVICON_DATA_URL_PREFIX) {
        return None;
    }
    let payload = &raw[FAVICON_DATA_URL_PREFIX.len()..];
    if payload.is_empty()
        || !payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return None;
    }
    Some(raw.to_string())
}

fn origin_key(raw: &str) -> Option<String> {
    if raw.is_empty() || raw == HOME {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    match url.scheme() {
        "http" | "https" => {
            let host = url.host_str()?;
            match url.port() {
                Some(port) => Some(format!("{}://{host}:{port}", url.scheme())),
                None => Some(format!("{}://{host}", url.scheme())),
            }
        }
        "file" => Some(format!("file://{}", url.path())),
        _ => None,
    }
}

/// Tracks per-webview local `file://` navigation scope and latest top-level
/// page metadata (URL, document title, favicon, loading state). Local scopes
/// are added only by explicit `browser_navigate` / `browser_open_window`
/// commands from the main window and cleared on `http(s)` navigation or close.
#[derive(Default)]
pub struct BrowserNavState {
    allowed_file_dirs: Mutex<HashMap<String, PathBuf>>,
    page_meta: Mutex<HashMap<String, BrowserPageMeta>>,
    watched_views: Mutex<HashSet<String>>,
    /// What each open tab was made with.
    profiles: Mutex<HashMap<String, String>>,
    schemes: Mutex<HashMap<String, &'static str>>,
}

impl BrowserNavState {
    fn set_local_scope(&self, label: &str, dir: PathBuf) {
        if let Ok(mut dirs) = self.allowed_file_dirs.lock() {
            dirs.insert(label.to_string(), dir);
        }
    }

    fn clear_local_scope(&self, label: &str) {
        if let Ok(mut dirs) = self.allowed_file_dirs.lock() {
            dirs.remove(label);
        }
    }

    fn clear_view(&self, label: &str) {
        self.clear_local_scope(label);
        if let Ok(mut meta) = self.page_meta.lock() {
            meta.remove(label);
        }
        if let Ok(mut watched) = self.watched_views.lock() {
            watched.remove(label);
        }
        if let Ok(mut profiles) = self.profiles.lock() {
            profiles.remove(label);
        }
        if let Ok(mut schemes) = self.schemes.lock() {
            schemes.remove(label);
        }
    }
    fn profile(&self, label: &str) -> String {
        self.profiles.lock().ok().and_then(|profiles| profiles.get(label).cloned()).unwrap_or_default()
    }
    fn scheme(&self, label: &str) -> &'static str {
        self.schemes.lock().ok().and_then(|schemes| schemes.get(label).copied()).unwrap_or("system")
    }

    #[cfg(target_os = "linux")]
    fn mark_watched(&self, label: &str) -> bool {
        self.watched_views
            .lock()
            .map(|mut watched| watched.insert(label.to_string()))
            .unwrap_or(false)
    }

    fn local_scope(&self, label: &str) -> Option<PathBuf> {
        self.allowed_file_dirs
            .lock()
            .ok()
            .and_then(|dirs| dirs.get(label).cloned())
    }

    fn allow_navigation(&self, label: &str, url: &Url) -> bool {
        if checked_url(url.as_str()).is_ok() {
            if matches!(url.scheme(), "http" | "https") {
                self.clear_local_scope(label);
            }
            return true;
        }
        if url.scheme() != "file" {
            return false;
        }
        let Some(allowed_dir) = self.local_scope(label) else {
            return false;
        };
        checked_local_file_url(url.as_str())
            .map(|local| local.canonical_path.starts_with(&allowed_dir))
            .unwrap_or(false)
    }

    fn update_url(&self, label: &str, url: &str, loading: Option<bool>) -> Option<BrowserPageMeta> {
        let mut map = self.page_meta.lock().ok()?;
        let entry = map.entry(label.to_string()).or_default();
        let before = entry.clone();
        let prev_origin = entry.url.as_deref().and_then(origin_key);
        let next_origin = origin_key(url);
        let origin_changed = prev_origin != next_origin;
        if origin_changed || url == HOME {
            entry.title = None;
            entry.favicon = None;
        }
        entry.url = Some(url.to_string());
        if let Some(next_loading) = loading {
            entry.loading = next_loading;
        } else if url == HOME {
            entry.loading = false;
        }
        (*entry != before).then(|| entry.clone())
    }

    fn update_title(&self, label: &str, raw_title: &str) -> Option<BrowserPageMeta> {
        let next_title = sanitize_page_title(raw_title)?;
        let mut map = self.page_meta.lock().ok()?;
        let entry = map.entry(label.to_string()).or_default();
        if entry.title.as_deref() == Some(next_title.as_str()) {
            return None;
        }
        entry.title = Some(next_title);
        Some(entry.clone())
    }

    fn update_favicon(&self, label: &str, raw_favicon: &str) -> Option<BrowserPageMeta> {
        let safe = safe_favicon_data_url(raw_favicon)?;
        let mut map = self.page_meta.lock().ok()?;
        let entry = map.entry(label.to_string()).or_default();
        if entry.favicon.as_deref() == Some(safe.as_str()) {
            return None;
        }
        entry.favicon = Some(safe);
        Some(entry.clone())
    }

    fn update_loading(&self, label: &str, loading: bool) -> Option<BrowserPageMeta> {
        let mut map = self.page_meta.lock().ok()?;
        let entry = map.entry(label.to_string()).or_default();
        if entry.loading == loading {
            return None;
        }
        entry.loading = loading;
        Some(entry.clone())
    }

    fn current_meta(&self, label: &str, live_url: Option<&str>) -> BrowserPageMeta {
        let Ok(mut map) = self.page_meta.lock() else {
            return BrowserPageMeta {
                url: live_url.map(ToOwned::to_owned),
                ..Default::default()
            };
        };
        let entry = map.entry(label.to_string()).or_default();
        if let Some(url) = live_url {
            if entry.url.as_deref() != Some(url) {
                let prev_origin = entry.url.as_deref().and_then(origin_key);
                let next_origin = origin_key(url);
                if prev_origin != next_origin || url == HOME {
                    entry.title = None;
                    entry.favicon = None;
                }
                entry.url = Some(url.to_string());
                if url == HOME {
                    entry.loading = false;
                }
            }
        }
        entry.clone()
    }
}

fn emit_browser_meta<R: tauri::Runtime>(app: &AppHandle<R>, label: &str, meta: &BrowserPageMeta) {
    let _ = app.emit(
        "browser-navigated",
        serde_json::json!({
            "label": label,
            "url": meta.url,
            "title": meta.title,
            "favicon": meta.favicon,
            "loading": meta.loading,
        }),
    );
}

#[cfg(target_os = "linux")]
pub(crate) fn record_linux_url(app: &AppHandle, label: &str, url: &str, loading: Option<bool>) {
    if let Some(state) = app.try_state::<BrowserNavState>() {
        if let Some(meta) = state.update_url(label, url, loading) {
            emit_browser_meta(app, label, &meta);
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn record_linux_title(app: &AppHandle, label: &str, title: &str) {
    if let Some(state) = app.try_state::<BrowserNavState>() {
        if let Some(meta) = state.update_title(label, title) {
            emit_browser_meta(app, label, &meta);
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn record_linux_favicon(app: &AppHandle, label: &str, favicon: &str) {
    if let Some(state) = app.try_state::<BrowserNavState>() {
        if let Some(meta) = state.update_favicon(label, favicon) {
            emit_browser_meta(app, label, &meta);
        }
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn record_linux_loading(app: &AppHandle, label: &str, loading: bool) {
    if let Some(state) = app.try_state::<BrowserNavState>() {
        if let Some(meta) = state.update_loading(label, loading) {
            emit_browser_meta(app, label, &meta);
        }
    }
}

struct LocalFileTarget {
    url: Url,
    canonical_path: PathBuf,
    allowed_dir: PathBuf,
}

enum NavTarget {
    Remote(Url),
    Blank(Url),
    LocalFile(LocalFileTarget),
}

fn checked_label(raw: &str) -> Result<String, String> {
    let label = raw.trim();
    if label.len() > 64
        || label.is_empty()
        || !label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid browser tab label.".into());
    }
    Ok(format!("{LABEL_PREFIX}-{label}"))
}

fn checked_url(raw: &str) -> Result<Url, String> {
    let url: Url = raw
        .parse()
        .map_err(|_| "Enter a valid address.".to_string())?;
    match url.scheme() {
        "https" | "http"
            if url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            Ok(url)
        }
        "about" if raw == "about:blank" => Ok(url),
        _ => Err(UNSUPPORTED_SCHEME_ERROR.into()),
    }
}

fn is_previewable_file_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            PREVIEWABLE_FILE_EXTENSIONS.contains(&lower.as_str())
        })
        .unwrap_or(false)
}

fn checked_local_file_url(raw: &str) -> Result<LocalFileTarget, String> {
    let url: Url = raw
        .parse()
        .map_err(|_| "Enter a valid local file address.".to_string())?;
    if url.scheme() != "file" {
        return Err(UNSUPPORTED_SCHEME_ERROR.into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Enter an address without embedded credentials.".into());
    }
    if !matches!(url.host_str(), None | Some("") | Some("localhost")) {
        return Err("Only local file addresses can be opened.".into());
    }
    let path = url
        .to_file_path()
        .map_err(|_| "Enter a valid local file path.".to_string())?;
    let canonical_path = std::fs::canonicalize(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "Local file not found.".to_string(),
        _ => format!("Could not open local file: {e}"),
    })?;
    let metadata = std::fs::metadata(&canonical_path)
        .map_err(|e| format!("Could not open local file: {e}"))?;
    if !metadata.is_file() {
        return Err("Choose a local file to preview in the browser.".into());
    }
    if !is_previewable_file_path(&canonical_path) {
        return Err("This file type cannot be previewed in the browser.".into());
    }
    let allowed_dir = canonical_path
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "Enter a valid local file path.".to_string())?;
    Ok(LocalFileTarget {
        url,
        canonical_path,
        allowed_dir,
    })
}

fn checked_browser_url(raw: &str) -> Result<NavTarget, String> {
    let url: Url = raw
        .parse()
        .map_err(|_| "Enter a valid address.".to_string())?;
    match url.scheme() {
        "https" | "http"
            if url.host_str().is_some()
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            Ok(NavTarget::Remote(url))
        }
        "about" if raw == "about:blank" => Ok(NavTarget::Blank(url)),
        "file" => checked_local_file_url(raw).map(NavTarget::LocalFile),
        _ => Err(UNSUPPORTED_SCHEME_ERROR.into()),
    }
}

fn preview_window_title(target: &NavTarget) -> String {
    match target {
        NavTarget::Remote(url) => url.host_str().unwrap_or("Preview").to_string(),
        NavTarget::LocalFile(local) => local
            .canonical_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("Preview")
            .to_string(),
        NavTarget::Blank(_) => "Preview".to_string(),
    }
}

fn attach_navigation_guards<R: tauri::Runtime>(app: &AppHandle<R>, label: &str, url: &Url) -> bool {
    // Strictly enforce the navigation boundary here. Do NOT emit
    // `browser-navigated` from `on_navigation`: on WebKitGTK it fires for
    // subframes (e.g. embedded sign-in iframes), which would overwrite the
    // owning tab's URL and title. Top-level state is emitted from page-load,
    // URI, title, and favicon signals instead.
    app.try_state::<BrowserNavState>()
        .map(|state| state.allow_navigation(label, url))
        .unwrap_or_else(|| checked_url(url.as_str()).is_ok())
}

fn allow_popup_navigation<R: tauri::Runtime>(app: &AppHandle<R>, label: &str, url: Url) {
    let allowed = app
        .try_state::<BrowserNavState>()
        .map(|state| state.allow_navigation(label, &url))
        .unwrap_or_else(|| checked_url(url.as_str()).is_ok());
    if allowed {
        if let Some(view) = app.get_webview(label) {
            let _ = view.navigate(url);
        }
    }
}

/// What a new tab starts with. An open tab keeps what it has.
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Opening {
    profile: String,
    scheme: String,
}

/// Create-or-move the browser surface over the host rect (logical pixels,
/// window-relative — the same space getBoundingClientRect reports).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_show(
    app: AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, BrowserNavState>,
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    opening: Option<Opening>,
) -> Result<(), String> {
    if ![x, y, width, height].iter().all(|value| value.is_finite()) {
        return Err("Invalid browser dimensions.".into());
    }
    let label = checked_label(&label)?;
    let position = LogicalPosition::new(x.max(0.0), y.max(0.0));
    let size = LogicalSize::new(width.max(1.0), height.max(1.0));
    #[cfg(target_os = "linux")]
    linux::prepare(&app, &window).await?;
    let view = if let Some(view) = app.get_webview(&label) {
        view
    } else {
        const MAX_INSPECTOR_TABS: usize = 12;
        let active_inspector_tabs = app
            .webviews()
            .keys()
            .filter(|k| k.starts_with("inspector-browser-"))
            .count();
        if active_inspector_tabs >= MAX_INSPECTOR_TABS {
            return Err(format!(
                "At most {MAX_INSPECTOR_TABS} embedded browser tabs may be open at once. Close an existing browser tab first."
            ));
        }
        let navigator = app.clone();
        let nav_label = label.clone();
        let popup_router = app.clone();
        let popup_label = label.clone();
        let title_app = app.clone();
        let title_label = label.clone();
        let load_app = app.clone();
        let load_label = label.clone();
        let opening = opening.unwrap_or_default();
        let scheme = checked_scheme(&opening.scheme)?;
        let jar = jar_of(&app, &opening.profile)?;
        let mut builder = tauri::webview::WebviewBuilder::new(
            label.clone(),
            tauri::WebviewUrl::External(checked_url(HOME)?),
        )
        // Enforce navigation policy without emitting subframe URLs.
        .on_navigation(move |url| attach_navigation_guards(&navigator, &nav_label, url))
        // Track top-level document title cross-platform (WebView2/WKWebView/WebKitGTK).
        .on_document_title_changed(move |_webview, title| {
            if let Some(state) = title_app.try_state::<BrowserNavState>() {
                if let Some(meta) = state.update_title(&title_label, &title) {
                    emit_browser_meta(&title_app, &title_label, &meta);
                }
            }
        })
        // Track top-level page load events cross-platform.
        .on_page_load(move |webview, payload| {
            if let Some(state) = load_app.try_state::<BrowserNavState>() {
                let loading = matches!(payload.event(), tauri::webview::PageLoadEvent::Started);
                let scheme = state.scheme(&load_label);
                if scheme != "system" {
                    let _ = webview.eval(scheme_script(scheme));
                }
                if let Some(meta) =
                    state.update_url(&load_label, payload.url().as_str(), Some(loading))
                {
                    emit_browser_meta(&load_app, &load_label, &meta);
                }
            }
        })
        // target=_blank / window.open navigates the embedded view instead of
        // spawning an OS window the panel cannot manage.
        .on_new_window(move |url, _features| {
            allow_popup_navigation(&popup_router, &popup_label, url);
            tauri::webview::NewWindowResponse::Deny
        });
        // Also for `system`, so a page that is already open can follow a later choice.
        builder = builder.initialization_script(scheme_script(scheme));
        builder = match &jar {
            Jar::Shared => builder,
            Jar::Private => builder.incognito(true),
            Jar::Own { folder, id } => builder.data_directory(folder.clone()).data_store_identifier(*id),
        };
        if let Ok(mut profiles) = state.profiles.lock() {
            profiles.insert(label.clone(), if jar == Jar::Shared { String::new() } else { opening.profile });
        }
        if let Ok(mut schemes) = state.schemes.lock() {
            schemes.insert(label.clone(), scheme);
        }
        window
            .add_child(builder, position, size)
            .map_err(|e| e.to_string())?
    };
    #[cfg(target_os = "linux")]
    {
        let should_watch = app
            .try_state::<BrowserNavState>()
            .map(|state| state.mark_watched(&label))
            .unwrap_or(false);
        if should_watch {
            let _ = linux::watch_metadata(&app, &view, &label).await;
        }
        linux::place(
            &view,
            &window,
            position.x,
            position.y,
            size.width,
            size.height,
        )
        .await
    }
    #[cfg(not(target_os = "linux"))]
    {
        view.set_bounds(tauri::Rect {
            position: position.into(),
            size: size.into(),
        })
        .map_err(|e| e.to_string())?;
        view.show().map_err(|e| e.to_string())
    }
}

fn checked_zoom(raw: f64) -> Result<f64, String> {
    if !raw.is_finite() {
        return Err("Invalid zoom level.".into());
    }
    // A wide device shown in a narrow panel is drawn smaller than a person would choose.
    Ok(raw.clamp(0.1, 3.0))
}

fn checked_find_direction(raw: &str) -> Result<&'static str, String> {
    match raw {
        "next" => Ok("next"),
        "prev" => Ok("prev"),
        "clear" => Ok("clear"),
        _ => Err("Invalid find direction.".into()),
    }
}

fn preview_window_label(label: &str) -> String {
    format!("preview-{label}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_navigation_rejects_local_files_scripts_and_credentials() {
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hello",
            "about:config",
            "https://user:secret@example.com",
        ] {
            assert!(checked_url(url).is_err(), "{url}");
        }
        for url in [
            "https://example.com",
            "http://localhost:1420",
            "about:blank",
        ] {
            assert!(checked_url(url).is_ok(), "{url}");
        }
        for label in ["", "../main", "space name", "<script>"] {
            assert!(checked_label(label).is_err());
        }
    }

    #[test]
    fn browser_zoom_direction_and_preview_label_are_validated() {
        assert_eq!(checked_zoom(1.0).unwrap(), 1.0);
        assert_eq!(checked_zoom(0.05).unwrap(), 0.1);
        assert_eq!(checked_zoom(9.0).unwrap(), 3.0);
        assert!(checked_zoom(f64::NAN).is_err());
        assert!(checked_zoom(f64::INFINITY).is_err());
        assert_eq!(checked_find_direction("next").unwrap(), "next");
        assert_eq!(checked_find_direction("prev").unwrap(), "prev");
        assert_eq!(checked_find_direction("clear").unwrap(), "clear");
        assert!(checked_find_direction("eval").is_err());
        assert_eq!(
            preview_window_label("inspector-browser-browser-1"),
            "preview-inspector-browser-browser-1"
        );
    }

    #[test]
    fn browser_local_file_preview_validates_files_and_scopes_navigation() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("dir");
        let other = root.path().join("other");
        let sibling_prefix = root.path().join("dir-sibling");
        for folder in [&dir, &other, &sibling_prefix] {
            std::fs::create_dir_all(folder).unwrap();
        }

        let html = dir.join("snake game.html");
        let sibling = dir.join("LEVEL2.HTML");
        let svg = dir.join("diagram.svg");
        let pdf = dir.join("report.pdf");
        let png = dir.join("shot.png");
        let txt = dir.join("notes.txt");
        let json = dir.join("data.json");
        let secret_ext = dir.join("server.pem");
        let extensionless = dir.join("passwd");
        let outside_html = other.join("other.html");
        let prefix_html = sibling_prefix.join("escape.html");

        for file in [
            &html,
            &sibling,
            &svg,
            &pdf,
            &png,
            &txt,
            &json,
            &secret_ext,
            &extensionless,
            &outside_html,
            &prefix_html,
        ] {
            std::fs::write(file, "fixture").unwrap();
        }

        // Valid previewable file types, including spaces (%20), uppercase extensions,
        // localhost authority, and query/fragment suffixes.
        for file in [&html, &sibling, &svg, &pdf, &png, &txt, &json] {
            let url = Url::from_file_path(file).unwrap();
            assert!(
                matches!(
                    checked_browser_url(url.as_str()),
                    Ok(NavTarget::LocalFile(_))
                ),
                "expected allowed: {}",
                url
            );
        }
        let html_url = Url::from_file_path(&html).unwrap();
        let with_query = format!("{html_url}?level=2#start");
        let local = match checked_browser_url(&with_query).unwrap() {
            NavTarget::LocalFile(local) => local,
            _ => panic!("expected local file target"),
        };
        assert_eq!(
            preview_window_title(&NavTarget::LocalFile(local)),
            "snake game.html"
        );

        let localhost_url = html_url
            .as_str()
            .replacen("file:///", "file://localhost/", 1);
        assert!(matches!(
            checked_browser_url(&localhost_url),
            Ok(NavTarget::LocalFile(_))
        ));

        // Reject remote file hosts, credentials, directories, missing files, and
        // non-previewable file extensions.
        let dir_url = Url::from_directory_path(&dir).unwrap();
        let missing_url = Url::from_file_path(dir.join("missing.html")).unwrap();
        let pem_url = Url::from_file_path(&secret_ext).unwrap();
        let extless_url = Url::from_file_path(&extensionless).unwrap();
        let remote_file = "file://evil.example/tmp/snake.html";
        let cred_file = "file://user:pass@localhost/tmp/snake.html";
        for bad in [
            dir_url.as_str(),
            missing_url.as_str(),
            pem_url.as_str(),
            extless_url.as_str(),
            remote_file,
            cred_file,
        ] {
            assert!(
                checked_browser_url(bad).is_err(),
                "expected rejected: {bad}"
            );
        }

        // Symlinks targeting non-previewable files or outside allowed_dir are rejected.
        #[cfg(unix)]
        let symlink_checks = {
            let link_bad = dir.join("sneaky.html");
            std::os::unix::fs::symlink(&extensionless, &link_bad).unwrap();
            let link_bad_url = Url::from_file_path(&link_bad).unwrap();
            assert!(checked_browser_url(link_bad_url.as_str()).is_err());

            let link_out = dir.join("out.html");
            std::os::unix::fs::symlink(&outside_html, &link_out).unwrap();
            Some(Url::from_file_path(&link_out).unwrap())
        };
        #[cfg(not(unix))]
        let symlink_checks: Option<Url> = None;

        // Per-tab navigation scope rules.
        let state = BrowserNavState::default();
        let label = "inspector-browser-t1";

        // Remote tab without local scope cannot navigate to local files.
        assert!(!state.allow_navigation(label, &html_url));

        // Granting local scope allows the opened file and sibling previewable files only.
        let target = checked_local_file_url(html_url.as_str()).unwrap();
        state.set_local_scope(label, target.allowed_dir);
        assert!(state.allow_navigation(label, &html_url));
        assert!(state.allow_navigation(label, &Url::from_file_path(&sibling).unwrap()));
        assert!(!state.allow_navigation(label, &pem_url));
        assert!(!state.allow_navigation(label, &Url::from_file_path(&outside_html).unwrap()));
        assert!(!state.allow_navigation(label, &Url::from_file_path(&prefix_html).unwrap()));
        if let Some(link_out_url) = symlink_checks {
            assert!(!state.allow_navigation(label, &link_out_url));
        }

        // Navigating to http(s) clears local file scope so the remote page cannot bounce back.
        let remote_url = Url::parse("https://example.com").unwrap();
        assert!(state.allow_navigation(label, &remote_url));
        assert!(!state.allow_navigation(label, &html_url));
    }

    #[test]
    fn browser_page_meta_tracks_origin_title_and_favicon_safely() {
        assert_eq!(
            sanitize_page_title("  ChatGPT\n\t— OpenAI  ").as_deref(),
            Some("ChatGPT — OpenAI")
        );
        assert_eq!(sanitize_page_title(""), None);
        assert_eq!(sanitize_page_title("   "), None);
        assert_eq!(sanitize_page_title("about:blank"), None);
        assert_eq!(
            sanitize_page_title(&"a".repeat(400))
                .unwrap()
                .chars()
                .count(),
            MAX_TITLE_CHARS
        );

        assert_eq!(
            origin_key("https://chatgpt.com/c/123").as_deref(),
            Some("https://chatgpt.com")
        );
        assert_eq!(
            origin_key("http://localhost:5173/app").as_deref(),
            Some("http://localhost:5173")
        );
        assert_ne!(
            origin_key("https://chatgpt.com/"),
            origin_key("https://accounts.google.com/o/oauth2")
        );
        assert_ne!(
            origin_key("file:///tmp/a.html"),
            origin_key("file:///tmp/b.html")
        );
        assert_eq!(origin_key("about:blank"), None);

        let png = "data:image/png;base64,iVBORw0KGgo=";
        assert_eq!(safe_favicon_data_url(png).as_deref(), Some(png));
        assert_eq!(safe_favicon_data_url("data:image/svg+xml,<svg/>"), None);
        assert_eq!(
            safe_favicon_data_url("https://example.com/favicon.ico"),
            None
        );
        assert_eq!(
            safe_favicon_data_url(&format!(
                "data:image/png;base64,{}",
                "A".repeat(MAX_FAVICON_DATA_URL_LEN)
            )),
            None
        );

        let state = BrowserNavState::default();
        let label = "inspector-browser-b1";

        let m = state
            .update_url(label, "https://chatgpt.com/", Some(true))
            .unwrap();
        assert_eq!(m.url.as_deref(), Some("https://chatgpt.com/"));
        assert!(m.loading);
        assert_eq!(m.title, None);
        assert_eq!(m.favicon, None);

        // Allowing an embedded iframe URL does not mutate top-level metadata.
        let iframe_url = Url::parse("https://accounts.google.com/gsi/iframe").unwrap();
        assert!(state.allow_navigation(label, &iframe_url));
        let cur = state.current_meta(label, Some("https://chatgpt.com/"));
        assert_eq!(cur.url.as_deref(), Some("https://chatgpt.com/"));

        let m = state.update_title(label, "ChatGPT").unwrap();
        assert_eq!(m.title.as_deref(), Some("ChatGPT"));
        // Duplicate title emits nothing.
        assert!(state.update_title(label, "ChatGPT").is_none());

        let m = state.update_favicon(label, png).unwrap();
        assert_eq!(m.favicon.as_deref(), Some(png));
        assert!(state.update_favicon(label, png).is_none());

        // Same-origin SPA navigation retains the site favicon.
        let m = state
            .update_url(label, "https://chatgpt.com/c/abc", Some(false))
            .unwrap();
        assert_eq!(m.favicon.as_deref(), Some(png));
        assert_eq!(m.title.as_deref(), Some("ChatGPT"));
        assert!(!m.loading);

        // Cross-origin navigation clears stale title and favicon immediately.
        let m = state
            .update_url(label, "https://github.com/org/repo", Some(true))
            .unwrap();
        assert_eq!(m.title, None);
        assert_eq!(m.favicon, None);
        assert!(m.loading);

        state.clear_view(label);
        let reset = state.current_meta(label, None);
        assert_eq!(reset, BrowserPageMeta::default());
    }
}

#[tauri::command]
pub fn browser_hide(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(view) = app.get_webview(&checked_label(&label)?) {
        view.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_close(
    app: AppHandle,
    state: tauri::State<'_, BrowserNavState>,
    label: String,
) -> Result<(), String> {
    let label = checked_label(&label)?;
    state.clear_view(&label);
    if let Some(view) = app.get_webview(&label) {
        view.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_navigate(
    app: AppHandle,
    state: tauri::State<'_, BrowserNavState>,
    label: String,
    url: String,
) -> Result<(), String> {
    let label = checked_label(&label)?;
    let target = checked_browser_url(&url)?;
    let view = app.get_webview(&label).ok_or("The browser is closed.")?;
    let next_url = match target {
        NavTarget::LocalFile(local) => {
            state.set_local_scope(&label, local.allowed_dir);
            local.url
        }
        NavTarget::Remote(remote) | NavTarget::Blank(remote) => {
            state.clear_local_scope(&label);
            remote
        }
    };
    let url_str = next_url.to_string();
    if let Err(err) = view.navigate(next_url) {
        state.clear_local_scope(&label);
        return Err(err.to_string());
    }
    if let Some(meta) = state.update_url(&label, &url_str, Some(url_str != HOME)) {
        emit_browser_meta(&app, &label, &meta);
    }
    Ok(())
}

#[tauri::command]
pub fn browser_reload(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(view) = app.get_webview(&checked_label(&label)?) {
        view.reload().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_go_back(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(view) = app.get_webview(&checked_label(&label)?) {
        view.eval("history.back()").map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_go_forward(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(view) = app.get_webview(&checked_label(&label)?) {
        view.eval("history.forward()").map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn browser_url(
    app: AppHandle,
    state: tauri::State<'_, BrowserNavState>,
    label: String,
) -> Result<Value, String> {
    let label = checked_label(&label)?;
    match app.get_webview(&label) {
        Some(view) => {
            let url = view.url().map_err(|e| e.to_string())?;
            let meta = state.current_meta(&label, Some(url.as_str()));
            Ok(serde_json::json!({
                "profile": state.profile(&label),
                "url": meta.url,
                "title": meta.title,
                "favicon": meta.favicon,
                "loading": meta.loading,
            }))
        }
        None => Ok(serde_json::json!({
            "url": null,
            "title": null,
            "favicon": null,
            "loading": false,
        })),
    }
}

/// One picture of a page, four bytes a pixel, without gaps between the rows.
pub(crate) struct Frame {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
}
/// The order of the four bytes, as FFmpeg names it.
#[allow(dead_code)]
pub(crate) const PIXELS: &str = if cfg!(target_os = "linux") { "bgra" } else { "rgba" };
#[cfg(not(target_os = "linux"))]
async fn pixels(png: Vec<u8>) -> Result<Frame, String> {
    tokio::task::spawn_blocking(move || {
        let picture = image::load_from_memory_with_format(&png, image::ImageFormat::Png).map_err(|e| e.to_string())?.into_rgba8();
        Ok(Frame { width: picture.width() as usize, height: picture.height() as usize, pixels: picture.into_raw() })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[allow(dead_code)]
pub(crate) fn view_of(app: &AppHandle, label: &str) -> Option<tauri::Webview> {
    app.get_webview(&checked_label(label).ok()?)
}
/// What a page shows now. `None` when its tab is gone.
#[allow(dead_code)]
pub(crate) async fn frame(app: &AppHandle, label: &str) -> Result<Option<Frame>, String> {
    match view_of(app, label) {
        Some(view) => native::frame(&view).await.map(Some),
        None => Ok(None),
    }
}
/// Runs a script in a page. Its result comes back as JSON.
#[allow(dead_code)]
pub(crate) async fn ask_page(app: &AppHandle, label: &str, script: &str) -> Result<Value, String> {
    let view = open_view(app, label)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = Mutex::new(Some(tx));
    view.eval_with_callback(script, move |answer| {
        if let Some(tx) = tx.lock().ok().and_then(|mut tx| tx.take()) {
            let _ = tx.send(answer);
        }
    })
    .map_err(|e| e.to_string())?;
    let answer = tokio::time::timeout(std::time::Duration::from_secs(4), rx).await.map_err(|_| "The page did not answer.")?.map_err(|_| "The page was closed.")?;
    Ok(serde_json::from_str(&answer).unwrap_or(Value::Null))
}

fn open_view(app: &AppHandle, label: &str) -> Result<tauri::Webview, String> {
    app.get_webview(&checked_label(label)?).ok_or_else(|| "The browser is closed.".into())
}

#[tauri::command]
pub async fn browser_hard_reload(app: AppHandle, label: String) -> Result<(), String> {
    native::hard_reload(&open_view(&app, &label)?).await
}

#[tauri::command]
pub async fn browser_open_devtools(app: AppHandle, label: String) -> Result<(), String> {
    native::open_devtools(&open_view(&app, &label)?).await
}

/// Shows the page as in a light or a dark system.
#[tauri::command]
pub fn browser_set_scheme(app: AppHandle, state: tauri::State<'_, BrowserNavState>, label: String, scheme: String) -> Result<(), String> {
    let scheme = checked_scheme(&scheme)?;
    let label = checked_label(&label)?;
    let Some(view) = app.get_webview(&label) else { return Ok(()) };
    if let Ok(mut schemes) = state.schemes.lock() {
        schemes.insert(label, scheme);
    }
    view.eval(scheme_script(scheme)).map_err(|e| e.to_string())
}

/// Closes the tabs of a profile and tells the window to open them again.
pub(crate) fn close_tabs_of(app: &AppHandle, nav: &BrowserNavState, id: &str) {
    let open: Vec<_> = nav.profiles.lock().map(|open| open.iter().filter(|(_, profile)| **profile == id).map(|(label, _)| label.clone()).collect()).unwrap_or_default();
    for label in &open {
        nav.clear_view(label);
        if let Some(view) = app.get_webview(label) {
            let _ = view.close();
        }
        let _ = app.emit("browser-reset", label);
    }
}

/// Cookies or stored files of websites in the shared profile. It works without an open tab.
#[tauri::command]
pub async fn browser_clear_shared(app: AppHandle, cookies: bool, cache: bool) -> Result<(), String> {
    // The app's own view uses the same store. Its settings are neither cookies nor cached files.
    let view = app.get_webview("main").ok_or("The application view is closed.")?;
    native::clear_data(&view, cookies, cache).await
}

#[tauri::command]
pub async fn browser_find(
    app: AppHandle,
    label: String,
    query: String,
    direction: String,
) -> Result<(), String> {
    let direction = checked_find_direction(&direction)?;
    let view = app
        .get_webview(&checked_label(&label)?)
        .ok_or("The browser is closed.")?;
    #[cfg(target_os = "linux")]
    {
        return linux::find(&view, query, direction.to_string()).await;
    }
    #[cfg(not(target_os = "linux"))]
    {
        if direction == "clear" || query.is_empty() {
            return view
                .eval("window.getSelection?.()?.removeAllRanges?.()")
                .map_err(|e| e.to_string());
        }
        let escaped = serde_json::to_string(&query).map_err(|e| e.to_string())?;
        let backwards = if direction == "prev" { "true" } else { "false" };
        view.eval(&format!("window.find({escaped}, false, {backwards}, true)"))
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub fn browser_set_zoom(app: AppHandle, label: String, zoom: f64) -> Result<f64, String> {
    let zoom = checked_zoom(zoom)?;
    let view = app
        .get_webview(&checked_label(&label)?)
        .ok_or("The browser is closed.")?;
    view.set_zoom(zoom).map_err(|e| e.to_string())?;
    Ok(zoom)
}

#[tauri::command]
pub async fn browser_clear_cookies(app: AppHandle, label: String) -> Result<(), String> {
    native::clear_data(&open_view(&app, &label)?, true, false).await
}

#[tauri::command]
pub async fn browser_clear_cache(app: AppHandle, label: String) -> Result<(), String> {
    native::clear_data(&open_view(&app, &label)?, false, true).await
}

#[tauri::command]
pub async fn browser_open_window(
    app: AppHandle,
    state: tauri::State<'_, BrowserNavState>,
    label: String,
    url: String,
) -> Result<(), String> {
    let base_label = checked_label(&label)?;
    let target = checked_browser_url(&url)?;
    if matches!(target, NavTarget::Blank(_)) {
        return Err(
            "Open a website or local file first before popping out a preview window.".into(),
        );
    }
    let window_label = preview_window_label(&base_label);
    let title = preview_window_title(&target);
    let nav_url = match target {
        NavTarget::LocalFile(local) => {
            state.set_local_scope(&window_label, local.allowed_dir);
            local.url
        }
        NavTarget::Remote(remote) | NavTarget::Blank(remote) => {
            state.clear_local_scope(&window_label);
            remote
        }
    };
    if let Some(existing) = app.get_webview_window(&window_label) {
        if let Err(err) = existing.navigate(nav_url) {
            state.clear_local_scope(&window_label);
            return Err(err.to_string());
        }
        let _ = existing.set_focus();
        return Ok(());
    }
    let nav_app = app.clone();
    let nav_label = window_label.clone();
    let popup_app = app.clone();
    let popup_label = window_label.clone();
    let cleanup_app = app.clone();
    let cleanup_label = window_label.clone();
    let fallback_title = title.clone();
    let jar = jar_of(&app, &state.profile(&base_label))?;
    let mut builder = tauri::WebviewWindowBuilder::new(
        &app,
        window_label.clone(),
        tauri::WebviewUrl::External(nav_url),
    )
    .title(format!("{title} — Preview"))
    .inner_size(1100.0, 760.0)
    .min_inner_size(420.0, 360.0)
    .on_navigation(move |url| attach_navigation_guards(&nav_app, &nav_label, url))
    .on_document_title_changed(move |win, page_title| {
        let display = sanitize_page_title(&page_title).unwrap_or_else(|| fallback_title.clone());
        let _ = win.set_title(&format!("{display} — Preview"));
    })
    .on_new_window(move |url, _features| {
        allow_popup_navigation(&popup_app, &popup_label, url);
        tauri::webview::NewWindowResponse::Deny
    });
    builder = match jar {
        Jar::Shared => builder,
        Jar::Private => builder.incognito(true),
        Jar::Own { folder, id } => builder.data_directory(folder).data_store_identifier(id),
    };
    let window = builder.build().map_err(|e| {
        state.clear_view(&window_label);
        e.to_string()
    })?;
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(state) = cleanup_app.try_state::<BrowserNavState>() {
                state.clear_view(&cleanup_label);
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn browser_screenshot(app: AppHandle, label: String) -> Result<Value, String> {
    let data_url = native::screenshot(&open_view(&app, &label)?).await?;
    Ok(serde_json::json!({ "dataUrl": data_url }))
}
