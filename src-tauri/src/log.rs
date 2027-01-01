//! What LM Code says about its own problems, in one file people can open and send.
//!
//! `eprintln!` in this crate writes here as well (see `lib.rs`), so a problem that
//! was only visible in a terminal can be read afterwards in Settings → Diagnostics.
use std::{
    collections::VecDeque,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

/// One older file of the same size is kept next to it.
const LIMIT: u64 = 2 * 1024 * 1024;
const LINE: usize = 4000;
const NAME: &str = "lm-code.log";

#[derive(Default)]
struct Log {
    folder: Option<PathBuf>,
    file: Option<fs::File>,
    size: u64,
    /// Lines from before the data folder was known.
    early: VecDeque<String>,
}
static LOG: Mutex<Option<Log>> = Mutex::new(None);

/// Opens the log of this run. Earlier lines are written first.
pub fn start(folder: &Path) {
    let Ok(mut guard) = LOG.lock() else { return };
    let log = guard.get_or_insert_with(Log::default);
    if fs::create_dir_all(folder).is_err() {
        return;
    }
    log.folder = Some(folder.to_path_buf());
    log.open();
    for line in std::mem::take(&mut log.early) {
        log.write(&line);
    }
}
impl Log {
    fn open(&mut self) {
        let Some(path) = self.folder.as_ref().map(|folder| folder.join(NAME)) else { return };
        self.size = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
        if self.size > LIMIT {
            let _ = fs::rename(&path, path.with_extension("log.1"));
            self.size = 0;
        }
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        self.file = options.open(path).ok();
    }
    fn write(&mut self, line: &str) {
        if self.size > LIMIT {
            self.file = None;
            self.open();
        }
        if let Some(file) = &mut self.file {
            if file.write_all(line.as_bytes()).is_ok() {
                self.size += line.len() as u64;
            }
        }
    }
}

fn line(level: &str, text: &str) {
    let text = clean(text.trim_end());
    let short: String = text.chars().take(LINE).collect();
    // One entry can have several lines. The next ones are indented, so entries stay apart.
    let entry = format!("{} {level:<5} {}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"), short.replace('\n', "\n    "));
    // Never wait here: a panic can hold the lock.
    let Ok(mut guard) = LOG.try_lock() else { return };
    let log = guard.get_or_insert_with(Log::default);
    if log.file.is_some() {
        log.write(&entry);
    } else if log.early.len() < 200 {
        log.early.push_back(entry);
    }
}
pub fn info(text: &str) {
    line("INFO", text);
}
pub fn error(text: &str) {
    std::eprintln!("{text}");
    line("ERROR", text);
}

/// Hides what looks like a credential. Messages quote commands, addresses and headers.
pub fn clean(text: &str) -> String {
    static RULES: OnceLock<Vec<(regex::Regex, &str)>> = OnceLock::new();
    let rules = RULES.get_or_init(|| {
        [
            (r"\b(sk|pk|rk|ghp|gho|ghu|ghs|glpat|github_pat|xox[abprs]|AIza|ya29|npm|hf|lin_api|ATATT)[-_.]?[A-Za-z0-9_\-.]{12,}", "[hidden]"),
            (r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]+)?", "[hidden]"),
            (r"(?i)\b(bearer|basic)\s+[A-Za-z0-9+/=_\-.]{8,}", "$1 [hidden]"),
            (r#"(?i)((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|secret|password|passwd|authorization|cookie)["']?\s*[=:]\s*["']?)[^\s"',;&]{6,}"#, "$1[hidden]"),
            (r"(?i)(--?(?:api-?key|token|password|secret)[= ])\S+", "$1[hidden]"),
            (r"(?i)(https?://)[^\s/@:]+:[^\s/@]+@", "$1[hidden]@"),
        ]
        .into_iter()
        .filter_map(|(rule, with)| Some((regex::Regex::new(rule).ok()?, with)))
        .collect()
    });
    rules.iter().fold(text.to_owned(), |text, (rule, with)| rule.replace_all(&text, *with).into_owned())
}

/// The end of the log, oldest line first.
pub fn tail(folder: &Path, bytes: u64) -> String {
    let read = |path: PathBuf, bytes: u64| -> Option<String> {
        let mut file = fs::File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        file.seek(SeekFrom::Start(size.saturating_sub(bytes))).ok()?;
        let mut data = Vec::new();
        file.read_to_end(&mut data).ok()?;
        let text = String::from_utf8_lossy(&data).into_owned();
        // The first line is cut in the middle.
        Some(if size > bytes { text.split_once('\n').map(|(_, rest)| rest.to_owned()).unwrap_or_default() } else { text })
    };
    let now = read(folder.join(NAME), bytes).unwrap_or_default();
    if (now.len() as u64) < bytes / 2 {
        let before = read(folder.join(format!("{NAME}.1")), bytes - now.len() as u64).unwrap_or_default();
        return before + &now;
    }
    now
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_do_not_reach_the_log() {
        for secret in [
            "failed: Authorization: Bearer abcdef1234567890",
            "sk-proj-abcdefghijklmnop1234 was refused",
            "GET https://ada:hunter22@example.com/x",
            "npx server --api-key hunter2222",
            r#"{"access_token":"hunter2222xyz"}"#,
            "token=hunter2222xyz&next=1",
        ] {
            let shown = clean(secret);
            assert!(shown.contains("[hidden]"), "{shown}");
            assert!(!shown.contains("hunter2") && !shown.contains("abcdef"), "{shown}");
        }
        let plain = "Could not clean snapshots: No such file or directory (os error 2)";
        assert_eq!(clean(plain), plain);
    }

    #[test]
    fn the_end_of_the_log_starts_at_a_whole_line() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join(format!("{NAME}.1")), "older one\nolder two\n").unwrap();
        fs::write(folder.path().join(NAME), "first\nsecond\n").unwrap();
        assert_eq!(tail(folder.path(), 10_000), "older one\nolder two\nfirst\nsecond\n");
        assert_eq!(tail(folder.path(), 10), "second\n");
        assert_eq!(tail(&folder.path().join("missing"), 10), "");
    }
}
