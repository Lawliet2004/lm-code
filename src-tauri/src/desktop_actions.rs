//! Safe local desktop quick-action dispatcher for the Voice Agent.
//!
//! Handles fast, deterministic voice intents (opening YouTube or safe URLs,
//! launching installed desktop apps, switching default external harnesses,
//! showing/hiding LocalLM) without spawning a shell or burning harness tokens.
//! Complex coding/file requests return `None` from [`parse_desktop_intent`] so
//! they route straight to the active external harness (Antigravity / Codex /
//! Claude Code).

use crate::external_harnesses::HarnessKind;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const MAX_ALIAS_COUNT: usize = 64;
const MAX_ALIAS_LEN: usize = 160;
const SHELL_META: &[char] = &[';', '|', '&', '`', '$', '\n', '\r', '\0', '>', '<'];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppAlias {
    pub name: String,
    pub target: String,
}

impl AppAlias {
    pub fn validate(&self) -> Result<(), String> {
        let name = self.name.trim();
        let target = self.target.trim();
        if name.is_empty() || name.len() > MAX_ALIAS_LEN || name.chars().any(char::is_control) {
            return Err("App alias name must be 1-160 non-control characters.".into());
        }
        if target.is_empty()
            || target.len() > MAX_ALIAS_LEN
            || target.chars().any(|c| c.is_control() || SHELL_META.contains(&c))
        {
            return Err(format!(
                "App alias target for '{name}' contains disallowed characters."
            ));
        }
        Ok(())
    }
}

pub fn validate_app_aliases(aliases: &[AppAlias]) -> Result<(), String> {
    if aliases.len() > MAX_ALIAS_COUNT {
        return Err(format!(
            "Too many custom app aliases (maximum {MAX_ALIAS_COUNT})."
        ));
    }
    for alias in aliases {
        alias.validate()?;
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DesktopIntent {
    OpenUrl { label: String, url: String },
    LaunchApp { query: String },
    SwitchHarness { harness: HarnessKind },
    ShowWindow,
    HideWindow,
    CancelActive,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopActionOutcome {
    pub action: String,
    pub spoken_reply: String,
}

/// Strictly validates that a URL uses `http://` or `https://` with a real host
/// and contains no control characters or shell metacharacters.
pub fn validate_safe_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, ';' | '|' | '`' | '<' | '>'))
    {
        return Err("URL contains invalid or unsafe characters.".into());
    }
    let candidate = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.contains("://") || trimmed.starts_with("javascript:") || trimmed.starts_with("file:") {
        return Err("Only http:// and https:// URLs are allowed.".into());
    } else {
        format!("https://{trimmed}")
    };
    let parsed = reqwest::Url::parse(&candidate).map_err(|_| "Invalid URL.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// URLs are allowed.".into());
    }
    if parsed.host_str().is_none_or(|h| h.is_empty()) {
        return Err("URL must include a hostname.".into());
    }
    Ok(parsed.into())
}

fn url_encode_query(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 2);
    for byte in text.trim().bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            b' ' => out.push('+'),
            other => {
                out.push('%');
                out.push_str(&format!("{other:02X}"));
            }
        }
    }
    out
}

fn clean_voice_transcript(raw: &str) -> String {
    let trimmed = raw
        .trim()
        .trim_matches(|c: char| matches!(c, '.' | '!' | '?' | ',' | '"' | '\''))
        .trim();
    let lower = trimmed.to_ascii_lowercase();
    for prefix in [
        "hey lm code ",
        "hey locallm ",
        "ok locallm ",
        "please ",
        "can you ",
        "could you ",
        "would you ",
    ] {
        if lower.starts_with(prefix) {
            return trimmed[prefix.len()..].trim().to_string();
        }
    }
    trimmed.to_string()
}

fn known_site(name: &str) -> Option<(&'static str, &'static str)> {
    match name {
        "youtube" | "you tube" => Some(("YouTube", "https://www.youtube.com")),
        "youtube music" => Some(("YouTube Music", "https://music.youtube.com")),
        "github" | "git hub" => Some(("GitHub", "https://github.com")),
        "gmail" | "g mail" => Some(("Gmail", "https://mail.google.com")),
        "google" => Some(("Google", "https://www.google.com")),
        "google calendar" | "calendar" => Some(("Google Calendar", "https://calendar.google.com")),
        "google drive" | "drive" => Some(("Google Drive", "https://drive.google.com")),
        "google docs" | "docs" => Some(("Google Docs", "https://docs.google.com")),
        "chatgpt" | "chat gpt" => Some(("ChatGPT", "https://chatgpt.com")),
        "claude" | "claude ai" => Some(("Claude", "https://claude.ai")),
        "gemini" | "google gemini" => Some(("Gemini", "https://gemini.google.com")),
        "reddit" => Some(("Reddit", "https://www.reddit.com")),
        "twitter" | "x" => Some(("X", "https://x.com")),
        "linkedin" => Some(("LinkedIn", "https://www.linkedin.com")),
        "stack overflow" | "stackoverflow" => {
            Some(("Stack Overflow", "https://stackoverflow.com"))
        }
        "hacker news" | "hn" => Some(("Hacker News", "https://news.ycombinator.com")),
        "whatsapp" | "whatsapp web" => Some(("WhatsApp Web", "https://web.whatsapp.com")),
        "notion" => Some(("Notion", "https://www.notion.so")),
        "figma" => Some(("Figma", "https://www.figma.com")),
        "docs.rs" => Some(("docs.rs", "https://docs.rs/")),
        _ => None,
    }
}

fn looks_like_domain(text: &str) -> bool {
    if text.contains(' ') || text.contains('/') || text.chars().any(|c| SHELL_META.contains(&c)) {
        return false;
    }
    let Some((host, tld)) = text.rsplit_once('.') else {
        return false;
    };
    !host.is_empty()
        && matches!(
            tld.to_ascii_lowercase().as_str(),
            "com" | "org" | "net" | "io" | "dev" | "ai" | "app" | "co" | "edu" | "gov" | "in" | "uk"
        )
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}

fn looks_like_code_or_file_request(target: &str) -> bool {
    let lower = target.to_ascii_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    if words.is_empty() || words.len() > 4 {
        return true;
    }
    if target.contains('/') || target.contains('\\') {
        return true;
    }
    if words.iter().any(|w| {
        matches!(
            *w,
            "and" | "then" | "file" | "files" | "folder" | "repo" | "repository" | "project"
                | "pr" | "issue" | "diff" | "commit" | "bug" | "test" | "tests" | "function"
                | "class" | "module" | "readme" | "package" | "config"
        )
    }) {
        // Allow "open files" (the file manager) specifically.
        if lower == "files" || lower == "file manager" {
            return false;
        }
        return true;
    }
    // Reject obvious source file extensions like `App.tsx`, `main.rs`, `Cargo.toml`.
    if let Some((_, ext)) = lower.rsplit_once('.') {
        if matches!(
            ext,
            "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "go" | "java" | "c" | "cpp" | "h"
                | "md" | "json" | "toml" | "yaml" | "yml" | "css" | "html" | "sql" | "sh" | "txt"
        ) {
            return true;
        }
    }
    false
}

/// Parse a spoken transcript into a safe local desktop action, or `None` if it
/// should be handled by the active external harness.
pub fn parse_desktop_intent(transcript: &str, custom_apps: &[AppAlias]) -> Option<DesktopIntent> {
    let cleaned = clean_voice_transcript(transcript);
    if cleaned.is_empty() || cleaned.chars().any(|c| SHELL_META.contains(&c)) {
        return None;
    }
    let lower = cleaned.to_ascii_lowercase();

    // Cancel / stop active speech or turn
    if matches!(
        lower.as_str(),
        "stop" | "cancel" | "never mind" | "nevermind" | "stop talking" | "be quiet" | "quiet"
    ) {
        return Some(DesktopIntent::CancelActive);
    }

    // Window visibility
    if matches!(
        lower.as_str(),
        "show lm code" | "open lm code" | "show locallm"
            | "open locallm"
            | "show local lm"
            | "open local lm"
            | "bring up locallm"
            | "show window"
    ) {
        return Some(DesktopIntent::ShowWindow);
    }
    if matches!(
        lower.as_str(),
        "hide lm code" | "hide locallm" | "hide local lm" | "minimize locallm" | "hide window"
    ) {
        return Some(DesktopIntent::HideWindow);
    }

    // Harness switching by voice
    for prefix in [
        "switch harness to ",
        "use harness ",
        "switch default harness to ",
        "set default harness to ",
        "switch to ",
        "use ",
    ] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let target = rest.trim().trim_end_matches(" harness").trim();
            if let Some(harness) = match target {
                "antigravity" | "anti-gravity" | "anti gravity" | "agy" | "gemini"
                | "google gemini" => Some(HarnessKind::Antigravity),
                "claude" | "claude code" | "claude-code" => Some(HarnessKind::Claude),
                "codex" | "openai codex" | "chatgpt" | "chat gpt" => Some(HarnessKind::Codex),
                "grok" | "grok build" | "grok-build" => Some(HarnessKind::Grok),
                "opencode" | "open code" | "open-code" => Some(HarnessKind::OpenCode),
                "lm code" | "locallm" | "local lm" | "locallm native" | "native" => Some(HarnessKind::Native),
                _ => None,
            } {
                // Avoid hijacking "use claude to fix my bug" — only switch on exact harness name.
                return Some(DesktopIntent::SwitchHarness { harness });
            }
        }
    }

    // YouTube search intents
    for prefix in ["search youtube for ", "youtube search ", "search on youtube for "] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let query = cleaned[prefix.len()..].trim();
            if !query.is_empty() && !rest.is_empty() {
                let url = format!(
                    "https://www.youtube.com/results?search_query={}",
                    url_encode_query(query)
                );
                return Some(DesktopIntent::OpenUrl {
                    label: format!("YouTube search for {query}"),
                    url,
                });
            }
        }
    }
    if let Some(rest) = lower.strip_prefix("play ") {
        if let Some(idx) = rest.rfind(" on youtube") {
            let query = cleaned["play ".len().."play ".len() + idx].trim();
            if !query.is_empty() {
                let url = format!(
                    "https://www.youtube.com/results?search_query={}",
                    url_encode_query(query)
                );
                return Some(DesktopIntent::OpenUrl {
                    label: format!("YouTube: {query}"),
                    url,
                });
            }
        }
    }

    // Web search intents
    for prefix in ["search google for ", "search web for ", "search the web for ", "google "] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            let query = cleaned[prefix.len()..].trim();
            if !query.is_empty() && !rest.is_empty() {
                let url = format!(
                    "https://www.google.com/search?q={}",
                    url_encode_query(query)
                );
                return Some(DesktopIntent::OpenUrl {
                    label: format!("Google search for {query}"),
                    url,
                });
            }
        }
    }

    // Open URL / known site / launch app
    for prefix in ["open ", "launch ", "start ", "go to "] {
        if let Some(rest_lower) = lower.strip_prefix(prefix) {
            let target_raw = cleaned[prefix.len()..].trim();
            let target_lower = rest_lower
                .trim()
                .trim_start_matches("the ")
                .trim_end_matches(" app")
                .trim_end_matches(" application")
                .trim();

            if target_lower.is_empty() {
                return None;
            }

            // Custom user aliases take priority over heuristics
            if custom_apps
                .iter()
                .any(|alias| alias.name.trim().eq_ignore_ascii_case(target_lower))
            {
                return Some(DesktopIntent::LaunchApp {
                    query: target_lower.to_string(),
                });
            }

            // Explicit URL (http:// or https://)
            if target_raw.starts_with("http://") || target_raw.starts_with("https://") {
                if let Ok(url) = validate_safe_url(target_raw) {
                    return Some(DesktopIntent::OpenUrl {
                        label: target_raw.to_string(),
                        url,
                    });
                }
                return None;
            }
            if target_raw.contains("://")
                || target_lower.starts_with("javascript:")
                || target_lower.starts_with("file:")
            {
                // Unsafe scheme — refuse to match as desktop action.
                return None;
            }

            // Curated popular sites (e.g. "open YouTube", "open GitHub")
            if let Some((label, url)) = known_site(target_lower) {
                return Some(DesktopIntent::OpenUrl {
                    label: label.to_string(),
                    url: url.to_string(),
                });
            }

            // Bare domain name (e.g. "open example.com")
            if looks_like_domain(target_raw) {
                if let Ok(url) = validate_safe_url(target_raw) {
                    return Some(DesktopIntent::OpenUrl {
                        label: target_raw.to_string(),
                        url,
                    });
                }
            }

            // "go to" is URL-only; "open" / "launch" / "start" can launch apps
            if prefix != "go to " && !looks_like_code_or_file_request(target_lower) {
                return Some(DesktopIntent::LaunchApp {
                    query: target_lower.to_string(),
                });
            }
        }
    }

    None
}

/// Open an already-validated `http://` or `https://` URL using the OS handler.
pub fn open_url(url: &str) -> Result<(), String> {
    let safe = validate_safe_url(url)?;
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&safe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Could not open URL with xdg-open: {error}"))?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&safe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Could not open URL with open: {error}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &safe])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Could not open URL: {error}"))?;
        Ok(())
    }
}

/// Scan XDG `.desktop` directories and return a desktop entry ID matching `query`.
pub fn resolve_linux_desktop_entry(query: &str, dirs: &[PathBuf]) -> Option<String> {
    let needle = query.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return None;
    }
    let mut partial: Option<String> = None;

    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("desktop") {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let mut in_entry = false;
            let mut no_display = false;
            let mut app_name: Option<String> = None;
            for line in text.lines() {
                let line = line.trim();
                if line.starts_with('[') {
                    in_entry = line == "[Desktop Entry]";
                    continue;
                }
                if !in_entry {
                    continue;
                }
                if let Some(val) = line.strip_prefix("NoDisplay=") {
                    if val.trim().eq_ignore_ascii_case("true") {
                        no_display = true;
                    }
                } else if let Some(val) = line.strip_prefix("Name=") {
                    app_name = Some(val.trim().to_ascii_lowercase());
                }
            }
            if no_display {
                continue;
            }
            if app_name.as_deref() == Some(needle.as_str()) || stem == needle {
                return Some(file_name.to_string());
            }
            if partial.is_none()
                && (app_name
                    .as_deref()
                    .is_some_and(|n| n.contains(&needle))
                    || stem.contains(&needle))
            {
                partial = Some(file_name.to_string());
            }
        }
    }
    partial
}

fn linux_desktop_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        dirs.push(home.join(".local/share/applications"));
    }
    dirs.push(PathBuf::from("/usr/local/share/applications"));
    dirs.push(PathBuf::from("/usr/share/applications"));
    dirs.push(PathBuf::from("/var/lib/flatpak/exports/share/applications"));
    dirs
}

fn builtin_app_candidates(query: &str) -> &'static [&'static str] {
    match query.trim().to_ascii_lowercase().as_str() {
        "firefox" | "browser" => &["firefox", "chromium", "google-chrome", "brave-browser"],
        "chrome" | "google chrome" => &["google-chrome", "google-chrome-stable", "chromium"],
        "chromium" => &["chromium", "chromium-browser"],
        "brave" => &["brave-browser", "brave"],
        "vs code" | "vscode" | "visual studio code" | "code" => &["code", "codium"],
        "cursor" => &["cursor"],
        "terminal" | "console" => &["konsole", "gnome-terminal", "kitty", "alacritty", "wezterm", "xterm"],
        "files" | "file manager" | "explorer" => &["dolphin", "nautilus", "thunar", "nemo"],
        "calculator" | "calc" => &["kcalc", "gnome-calculator", "galculator"],
        "spotify" => &["spotify"],
        "discord" => &["discord"],
        "slack" => &["slack"],
        "obsidian" => &["obsidian"],
        "vlc" => &["vlc"],
        "settings" | "system settings" => &["systemsettings", "gnome-control-center"],
        "steam" => &["steam"],
        "gimp" => &["gimp"],
        "libreoffice" => &["libreoffice"],
        _ => &[],
    }
}

fn executable_exists_on_path(binary: &str) -> bool {
    if binary.is_empty() || binary.chars().any(|c| c.is_control() || SHELL_META.contains(&c)) {
        return false;
    }
    let candidate = Path::new(binary);
    if candidate.is_absolute() {
        return candidate.is_file();
    }
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&path_var).any(|dir| dir.join(binary).is_file())
}

/// Launch a desktop application cleanly detached without using a shell.
pub fn launch_app(query: &str, custom_apps: &[AppAlias]) -> Result<String, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || SHELL_META.contains(&c)) {
        return Err("Invalid application name.".into());
    }

    // 1. Custom user alias
    if let Some(alias) = custom_apps
        .iter()
        .find(|item| item.name.trim().eq_ignore_ascii_case(trimmed))
    {
        alias.validate()?;
        let target = alias.target.trim();
        if target.starts_with("http://") || target.starts_with("https://") {
            open_url(target)?;
            return Ok(alias.name.clone());
        }
        spawn_detached(target, &[])?;
        return Ok(alias.name.clone());
    }

    // 2. Linux XDG .desktop entry via `gtk-launch`
    #[cfg(target_os = "linux")]
    {
        if let Some(desktop_id) = resolve_linux_desktop_entry(trimmed, &linux_desktop_dirs()) {
            if executable_exists_on_path("gtk-launch") {
                spawn_detached("gtk-launch", &[&desktop_id])?;
                return Ok(trimmed.to_string());
            }
        }
    }

    // 3. Built-in known app candidates
    for candidate in builtin_app_candidates(trimmed) {
        if executable_exists_on_path(candidate) {
            spawn_detached(candidate, &[])?;
            return Ok(trimmed.to_string());
        }
    }

    // 4. Direct bare executable name on PATH (strict alphanumeric / dash / dot / underscore)
    let bare = trimmed.to_ascii_lowercase().replace(' ', "-");
    if bare
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && executable_exists_on_path(&bare)
    {
        spawn_detached(&bare, &[])?;
        return Ok(trimmed.to_string());
    }

    #[cfg(target_os = "macos")]
    {
        spawn_detached("open", &["-a", trimmed])?;
        return Ok(trimmed.to_string());
    }

    #[cfg(not(target_os = "macos"))]
    Err(format!(
        "Could not find an installed application matching '{trimmed}'. Add a custom app alias in Settings → Voice Agent if it uses a different executable name."
    ))
}

fn spawn_detached(executable: &str, args: &[&str]) -> Result<(), String> {
    Command::new(executable)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not launch `{executable}`: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_youtube_and_known_sites() {
        assert_eq!(
            parse_desktop_intent("Open YouTube.", &[]),
            Some(DesktopIntent::OpenUrl {
                label: "YouTube".into(),
                url: "https://www.youtube.com".into()
            })
        );
        assert_eq!(
            parse_desktop_intent("Please search YouTube for Rust async tutorial", &[]),
            Some(DesktopIntent::OpenUrl {
                label: "YouTube search for Rust async tutorial".into(),
                url: "https://www.youtube.com/results?search_query=Rust+async+tutorial".into()
            })
        );
        assert_eq!(
            parse_desktop_intent("Hey LocalLM open GitHub", &[]),
            Some(DesktopIntent::OpenUrl {
                label: "GitHub".into(),
                url: "https://github.com".into()
            })
        );
        assert_eq!(
            parse_desktop_intent("open docs.rs", &[]),
            Some(DesktopIntent::OpenUrl {
                label: "docs.rs".into(),
                url: "https://docs.rs/".into()
            })
        );
        assert_eq!(
            parse_desktop_intent("open example.com", &[]),
            Some(DesktopIntent::OpenUrl {
                label: "example.com".into(),
                url: "https://example.com/".into()
            })
        );
        // Rust source files must NOT open a browser!
        assert_eq!(parse_desktop_intent("open main.rs", &[]), None);
    }

    #[test]
    fn parses_app_launches_and_skips_coding_prompts() {
        assert_eq!(
            parse_desktop_intent("launch Firefox", &[]),
            Some(DesktopIntent::LaunchApp {
                query: "firefox".into()
            })
        );
        assert_eq!(
            parse_desktop_intent("open VS Code", &[]),
            Some(DesktopIntent::LaunchApp {
                query: "vs code".into()
            })
        );
        // Coding/file instructions must NOT be treated as desktop app launches.
        assert_eq!(
            parse_desktop_intent("open src/App.tsx and fix the sidebar bug", &[]),
            None
        );
        assert_eq!(
            parse_desktop_intent("open Cargo.toml", &[]),
            None
        );
        assert_eq!(
            parse_desktop_intent("open the README file and summarize it", &[]),
            None
        );
    }

    #[test]
    fn parses_harness_switching_and_window_controls() {
        assert_eq!(
            parse_desktop_intent("switch harness to antigravity", &[]),
            Some(DesktopIntent::SwitchHarness {
                harness: HarnessKind::Antigravity
            })
        );
        assert_eq!(
            parse_desktop_intent("switch harness to codex", &[]),
            Some(DesktopIntent::SwitchHarness {
                harness: HarnessKind::Codex
            })
        );
        assert_eq!(
            parse_desktop_intent("switch to claude code", &[]),
            Some(DesktopIntent::SwitchHarness {
                harness: HarnessKind::Claude
            })
        );
        assert_eq!(
            parse_desktop_intent("switch to grok", &[]),
            Some(DesktopIntent::SwitchHarness {
                harness: HarnessKind::Grok
            })
        );
        assert_eq!(
            parse_desktop_intent("use gemini", &[]),
            Some(DesktopIntent::SwitchHarness {
                harness: HarnessKind::Antigravity
            })
        );
        assert_eq!(
            parse_desktop_intent("show LocalLM", &[]),
            Some(DesktopIntent::ShowWindow)
        );
        assert_eq!(parse_desktop_intent("stop", &[]), Some(DesktopIntent::CancelActive));
    }

    #[test]
    fn rejects_unsafe_urls_and_shell_metacharacters() {
        assert!(validate_safe_url("javascript:alert(1)").is_err());
        assert!(validate_safe_url("file:///etc/passwd").is_err());
        assert!(validate_safe_url("https://youtube.com; rm -rf /").is_err());
        assert_eq!(
            parse_desktop_intent("open https://youtube.com; rm -rf /", &[]),
            None
        );
        assert_eq!(
            parse_desktop_intent("launch firefox && touch /tmp/pwn", &[]),
            None
        );
        assert_eq!(
            parse_desktop_intent("open javascript:alert(1)", &[]),
            None
        );
        let bad_alias = AppAlias {
            name: "bad".into(),
            target: "firefox; rm -rf /".into(),
        };
        assert!(bad_alias.validate().is_err());
    }

    #[test]
    fn resolves_linux_desktop_entries_and_skips_nodisplay() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("org.mozilla.firefox.desktop"),
            "[Desktop Entry]\nType=Application\nName=Firefox Web Browser\nExec=firefox %u\n",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("hidden.desktop"),
            "[Desktop Entry]\nType=Application\nName=Hidden Tool\nNoDisplay=true\nExec=hidden\n",
        )
        .unwrap();

        let found = resolve_linux_desktop_entry("firefox", &[dir.path().to_path_buf()]);
        assert_eq!(found.as_deref(), Some("org.mozilla.firefox.desktop"));

        let hidden = resolve_linux_desktop_entry("hidden tool", &[dir.path().to_path_buf()]);
        assert_eq!(hidden, None);
    }
}
