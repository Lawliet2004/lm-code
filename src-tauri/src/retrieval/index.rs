//! Indexes are disposable. The workspace remains the authority for all snippets.
use super::{
    embed::{Encoder, DIM},
    err,
    scope::Scope,
    Result,
};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub fn digest(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data.as_ref()))
}

/// The file itself is never a link. The folders above it may be, because some
/// people keep their data on another disk.
pub fn connect(path: &Path, flags: rusqlite::OpenFlags) -> Result<Connection> {
    let folder = path.parent().and_then(|folder| std::fs::canonicalize(folder).ok());
    let place = folder.zip(path.file_name()).map_or_else(|| path.to_path_buf(), |(folder, name)| folder.join(name));
    let db = Connection::open_with_flags(place, flags | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW).map_err(err)?;
    db.busy_timeout(std::time::Duration::from_secs(2)).map_err(err)?;
    Ok(db)
}

pub fn open(path: &Path) -> Result<Connection> {
    let db = connect(path, rusqlite::OpenFlags::default())?;
    db.execute_batch("PRAGMA foreign_keys=ON;
        PRAGMA max_page_count=131072;
        PRAGMA cache_size=-4096;
        CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY, sha TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY,path TEXT REFERENCES sources(path),
          start INTEGER,end INTEGER,line INTEGER,last INTEGER,symbol TEXT,hash TEXT,vector BLOB CHECK(length(vector)=3072));
        CREATE INDEX IF NOT EXISTS by_path ON chunks(path);
        CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(tokens, content='', contentless_delete=1);").map_err(err)?;
    Ok(db)
}
fn remove(db: &Connection, path: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM terms WHERE rowid IN (SELECT id FROM chunks WHERE path=?1)",
        [path],
    )?;
    db.execute("DELETE FROM chunks WHERE path=?1", [path])?;
    db.execute("DELETE FROM sources WHERE path=?1", [path])?;
    Ok(())
}

#[derive(Debug)]
struct Chunk {
    start: usize,
    end: usize,
    line: usize,
    last: usize,
    symbol: String,
    text: String,
}

// None is a per-file limit. Propagate runtime failures so a broken model
// stops the scan once instead of reloading it for every remaining file.
fn chunks(cpu: &impl Encoder, path: &str, body: &str, note: bool) -> Result<Option<Vec<Chunk>>> {
    // A note is split at every heading, so a citation names one section.
    let outline = note.then(|| super::notes::outline(body));
    let symbols: Vec<(usize, String)> = match &outline {
        Some(outline) => outline.headings.clone(),
        None => crate::workspace::extract_outline_symbols(path, body, 4096)
            .0
            .iter()
            .filter_map(|s| {
                let (n, s) = s.split_once(": ")?;
                Some((n.parse::<usize>().ok()?, s.to_owned()))
            })
            .collect(),
    };
    let about = outline.as_ref().map_or("", |o| o.about.as_str());
    let symbol_chars = if note { 200 } else { 96 };
    let mut lines = vec![0];
    lines.extend(body.match_indices('\n').map(|(i, _)| i + 1));
    let mut out = vec![];
    let mut start = outline.as_ref().map_or(0, |o| o.start);
    let mut offsets = Vec::<(usize, usize)>::new();
    let mut window_end = 0;
    while start < body.len() {
        if out.len() >= 1024 {
            return Ok(None);
        }
        let line = lines.partition_point(|&i| i <= start);
        let symbol = symbols
            .iter()
            .rev()
            .find(|s| s.0 <= line)
            .map(|s| s.1.as_str())
            .unwrap_or("")
            .chars()
            .take(symbol_chars)
            .collect::<String>();
        let mut prefix = format!(
            "{}\n{about}{symbol}\n",
            path.chars().take(160).collect::<String>()
        );
        if cpu.offsets(&prefix)?.len() > 120 {
            prefix.clear();
        }
        // Tokenize bounded windows once, including for minified or Unicode-heavy files.
        let mut cursor = offsets.partition_point(|v| v.1 <= start);
        if window_end < body.len() && cursor + 320 >= offsets.len() {
            window_end = body.floor_char_boundary((start + 32768).min(body.len()));
            offsets = cpu.offsets(&body[start..window_end])?;
            for v in &mut offsets {
                v.1 += start;
            }
            cursor = 0;
        }
        let mut end = offsets.get(cursor + 319).map_or(window_end, |v| v.1);
        let limit = end.saturating_sub(start);
        let section = note
            .then(|| {
                symbols
                    .iter()
                    .filter_map(|(n, _)| lines.get(n - 1))
                    .copied()
                    .find(|&p| p > start)
            })
            .flatten()
            .filter(|&p| p <= end);
        if let Some(next) = section {
            end = next;
        } else if end < body.len() {
            let min = start + limit / 2;
            // Prefer a declaration boundary, then a full line. A huge line still progresses.
            if let Some(pos) = symbols
                .iter()
                .filter_map(|(n, _)| lines.get(n - 1))
                .copied()
                .rfind(|&p| p >= min && p <= end && p > start)
                .or_else(|| {
                    lines
                        .get(lines.partition_point(|&p| p <= end).saturating_sub(1))
                        .copied()
                        .filter(|&p| p >= min && p > start)
                })
            {
                end = pos;
            }
        }
        if end <= start || !body.is_char_boundary(end) {
            return Err("Invalid tokenizer offsets.".into());
        }
        let part = &body[start..end];
        // A heading directly above another heading is already in its chain.
        let bare = section.is_some()
            && part
                .lines()
                .all(|l| l.trim().is_empty() || l.trim_start().starts_with('#'));
        if !part.trim().is_empty() && !bare {
            let text = format!("{prefix}{part}");
            out.push(Chunk {
                start,
                end,
                line,
                last: lines.partition_point(|&i| i < end),
                symbol,
                text,
            });
        }
        start = end;
    }
    Ok(Some(out))
}

pub fn words(text: &str) -> Vec<String> {
    let mut out = vec![];
    for word in text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty() && s.len() <= 160)
    {
        out.push(word.to_lowercase());
        let mut prev = false;
        let mut start = 0;
        for (i, c) in word.char_indices() {
            if prev && c.is_uppercase() {
                out.push(word[start..i].to_lowercase());
                start = i;
            }
            prev = c.is_lowercase();
        }
        if start > 0 {
            out.push(word[start..].to_lowercase());
        }
    }
    out
}

/// The query words worth matching, without repeats or filler.
pub fn keywords(text: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    words(text)
        .into_iter()
        .filter(|w| {
            !matches!(
                w.as_str(),
                "the"
                    | "a"
                    | "an"
                    | "to"
                    | "where"
                    | "is"
                    | "are"
                    | "i"
                    | "how"
                    | "do"
                    | "does"
                    | "of"
                    | "what"
                    | "in"
            ) && seen.insert(w.clone())
        })
        .take(32)
        .collect()
}

#[derive(Default, Clone, serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub files: usize,
    pub total: usize,
    pub skipped: usize,
    pub embedded: usize,
    pub chunks: usize,
    pub partial: bool,
}

pub fn build(
    db: &mut Connection,
    scope: &mut Scope,
    cpu: &mut impl Encoder,
    mut checkpoint: impl FnMut(&Stats) -> Result<()>,
) -> Result<Stats> {
    let (paths, partial) = scope.paths();
    let mut stats = Stats {
        total: paths.len(),
        partial,
        ..Stats::default()
    };
    let mut old: HashMap<String, String> = db
        .prepare("SELECT path,sha FROM sources")
        .map_err(err)?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(err)?;
    stats.chunks = db
        .query_row("SELECT count(*) FROM chunks", [], |r| r.get::<_, u32>(0))
        .map_err(err)? as usize;
    for path in paths {
        checkpoint(&stats)?;
        let body = match scope.read(&path) {
            Ok(Some(body)) => body,
            other => {
                stats.skipped += 1;
                stats.partial |= other.is_err();
                if old.remove(&path).is_some() {
                    let tx = db.transaction().map_err(err)?;
                    remove(&tx, &path).map_err(err)?;
                    tx.commit().map_err(err)?;
                }
                continue;
            }
        };
        let sha = digest(&body);
        if old.remove(&path).as_ref() == Some(&sha) {
            stats.files += 1;
            continue;
        }
        let Some(parts) = chunks(cpu, &path, &body, scope.is_notes())? else {
            stats.skipped += 1;
            stats.partial = true;
            continue;
        };
        let cached: HashMap<String, Vec<u8>> = db
            .prepare("SELECT hash,vector FROM chunks WHERE path=?1")
            .map_err(err)?
            .query_map([&path], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(err)?;
        let previous: usize = db
            .query_row("SELECT count(*) FROM chunks WHERE path=?1", [&path], |r| {
                r.get::<_, u32>(0)
            })
            .map_err(err)? as usize;
        if stats.chunks + parts.len() > 50000 + previous {
            stats.partial = true;
            stats.skipped += 1;
            continue;
        }
        let mut vectors = cached;
        for batch in parts.chunks(2) {
            let missing: Vec<_> = batch
                .iter()
                .filter(|p| !vectors.contains_key(&digest(&p.text)))
                .map(|p| p.text.as_str())
                .collect();
            if !missing.is_empty() {
                checkpoint(&stats)?;
                let encoded = cpu.encode(&missing)?;
                stats.embedded += missing.len();
                for (text, v) in missing.into_iter().zip(encoded) {
                    vectors.insert(
                        digest(text),
                        v.iter().flat_map(|f| f.to_le_bytes()).collect(),
                    );
                }
            }
        }
        checkpoint(&stats)?;
        if !matches!(scope.read(&path),Ok(Some(fresh)) if digest(&fresh)==sha) {
            stats.partial = true;
            stats.skipped += 1;
            continue;
        }
        let tx = db.transaction().map_err(err)?;
        remove(&tx, &path).map_err(err)?;
        tx.execute("INSERT INTO sources VALUES(?1,?2)", params![path, sha])
            .map_err(err)?;
        for part in &parts {
            let key = digest(&part.text);
            tx.execute("INSERT INTO chunks(path,start,end,line,last,symbol,hash,vector) VALUES(?,?,?,?,?,?,?,?)",
                params![path,part.start as i64,part.end as i64,part.line as i64,part.last as i64,part.symbol,key,vectors.get(&key).ok_or("Missing vector")?]).map_err(err)?;
            tx.execute(
                "INSERT INTO terms(rowid,tokens) VALUES(?,?)",
                params![tx.last_insert_rowid(), words(&part.text).join(" ")],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        stats.files += 1;
        stats.chunks = stats.chunks + parts.len() - previous;
    }
    if !partial {
        checkpoint(&stats)?;
        let tx = db.transaction().map_err(err)?;
        for key in old.keys() {
            remove(&tx, key).map_err(err)?;
        }
        tx.commit().map_err(err)?;
    }
    stats.chunks = db
        .query_row("SELECT count(*) FROM chunks", [], |r| r.get::<_, u32>(0))
        .map_err(err)? as usize;
    Ok(stats)
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub symbol: String,
    pub line: usize,
    pub last: usize,
    pub excerpt: String,
    pub source: &'static str,
    pub sha256: String,
    #[serde(skip)]
    pub score: f32,
    /// The complete verified section. Only for callers that fit it to a budget.
    #[serde(skip)]
    pub text: String,
}
#[derive(Debug, serde::Serialize)]
pub struct Results {
    pub hits: Vec<Hit>,
    pub partial: bool,
    pub lexical: bool,
}

/// Rows inside one workspace-relative file or folder. An empty path is everything.
const WITHIN: &str = "(?1='' OR path=?1 OR substr(path,1,length(?1)+1)=?1||'/')";

/// Weakest similarity worth ranking. Prose about anything scores higher than
/// code about anything, so notes need a higher bar.
const RELATED_CODE: f32 = 0.14;

fn dense(db: &Connection, query: &[f32], within: &str, floor: f32) -> Result<Vec<(i64, f32)>> {
    if query.len() != DIM {
        return Err("Unexpected vector dimension".into());
    }
    let mut stmt = db
        .prepare(&format!("SELECT id,vector FROM chunks WHERE {WITHIN}"))
        .map_err(err)?;
    let mut rows = stmt.query([within]).map_err(err)?;
    let mut top = Vec::with_capacity(41);
    while let Some(row) = rows.next().map_err(err)? {
        let v = row.get_ref(1).map_err(err)?.as_blob().map_err(err)?;
        if v.len() != DIM * 4 {
            return Err("Invalid cached vector. Rebuild the index.".into());
        }
        let score = query
            .iter()
            .zip(v.as_chunks::<4>().0)
            .map(|(q, b)| q * f32::from_le_bytes(*b))
            .sum::<f32>();
        if score.is_finite() && score > floor {
            let i = top.partition_point(|&(_, s)| s >= score);
            if i < 40 {
                top.insert(i, (row.get::<_, i64>(0).map_err(err)?, score));
                top.truncate(40);
            }
        }
    }
    Ok(top)
}

#[cfg(test)]
pub fn query(
    db: &Connection,
    scope: &mut Scope,
    text: &str,
    vector: Option<&[f32]>,
) -> Result<Results> {
    query_in(db, scope, text, vector, "", 8)
}

pub fn query_in(
    db: &Connection,
    scope: &mut Scope,
    text: &str,
    vector: Option<&[f32]>,
    within: &str,
    limit: usize,
) -> Result<Results> {
    let text = text.trim();
    if text.is_empty() || text.len() > 2048 {
        return Err("Enter a query up to 2,048 bytes.".into());
    }
    let mut rank = HashMap::<i64, (f32, bool, bool)>::new();
    let terms = keywords(text)
        .into_iter()
        .map(|s| format!("\"{s}\""))
        .collect::<Vec<_>>()
        .join(" OR ");
    if !terms.is_empty() {
        let mut stmt = db
            .prepare(&format!(
                "SELECT rowid FROM terms WHERE terms MATCH ?2 AND (?1='' OR rowid IN
                 (SELECT id FROM chunks WHERE {WITHIN})) ORDER BY rank,rowid LIMIT 40"
            ))
            .map_err(err)?;
        for (i, id) in stmt
            .query_map([within, terms.as_str()], |r| r.get(0))
            .map_err(err)?
            .enumerate()
        {
            rank.insert(id.map_err(err)?, (1. / (61 + i) as f32, true, false));
        }
    }
    if let Some(v) = vector {
        let floor = if scope.is_notes() {
            super::recall::RELATED
        } else {
            RELATED_CODE
        };
        for (i, (id, _)) in dense(db, v, within, floor)?.into_iter().enumerate() {
            let r = rank.entry(id).or_default();
            r.0 += 1. / (61 + i) as f32;
            r.2 = true;
        }
    }
    let mut candidates = vec![];
    let mut details=db.prepare("SELECT path,start,end,line,last,symbol,sha FROM chunks JOIN sources USING(path) WHERE id=?").map_err(err)?;
    for (id, (score, lex, sem)) in rank {
        let row = details
            .query_row([id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, u32>(1)? as usize,
                    r.get::<_, u32>(2)? as usize,
                    r.get::<_, u32>(3)? as usize,
                    r.get::<_, u32>(4)? as usize,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })
            .optional()
            .map_err(err)?;
        if let Some((path, start, end, line, last, symbol, sha)) = row {
            let exact = path.ends_with(text)
                || symbol
                    .split(|c: char| !c.is_alphanumeric() && c != '_')
                    .any(|s| s == text);
            let source = if lex && sem {
                "both"
            } else if lex {
                "text"
            } else {
                "meaning"
            };
            candidates.push((
                score + if exact { 1. } else { 0. },
                path,
                line,
                start,
                end,
                last,
                symbol,
                sha,
                source,
            ));
        }
    }
    candidates.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)).then(a.3.cmp(&b.3)));
    let mut result = Results {
        hits: vec![],
        partial: false,
        lexical: vector.is_none(),
    };
    for (score, path, line, start, end, last, symbol, sha, source) in candidates {
        if result.hits.iter().filter(|h| h.path == path).count() >= 2 {
            continue;
        }
        let Ok(Some(body)) = scope.read(&path) else {
            result.partial = true;
            continue;
        };
        if digest(&body) != sha {
            result.partial = true;
            continue;
        }
        let Some(part) = body.get(start..end) else {
            result.partial = true;
            continue;
        };
        let excerpt = part
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(180)
            .collect();
        result.hits.push(Hit {
            path,
            symbol,
            line,
            last,
            excerpt,
            source,
            sha256: sha,
            score,
            text: part.trim().to_owned(),
        });
        if result.hits.len() >= limit.clamp(1, 8) {
            break;
        }
    }
    Ok(result)
}

/// Watcher hints are untrusted paths. Only scoped live reads can contribute
/// text while the indexer yields to generation. Never reuse a stale vector.
pub(super) fn include_changes(
    db: &Connection,
    scope: &mut Scope,
    result: &mut Results,
    paths: &[String],
    query: &str,
    within: &str,
    limit: usize,
) -> Result<()> {
    if scope.is_notes() || paths.is_empty() {
        return Ok(());
    }
    let terms = keywords(query);
    if terms.is_empty() {
        return Ok(());
    }
    let mut remaining = 1024 * 1024usize;
    for path in paths.iter().take(8) {
        if !within.is_empty()
            && path != within
            && !path
                .strip_prefix(within)
                .is_some_and(|s| s.starts_with('/'))
        {
            continue;
        }
        let Ok(Some(body)) = scope.read(path) else {
            continue;
        };
        let sha = digest(&body);
        let old: Option<String> = db
            .query_row("SELECT sha FROM sources WHERE path=?1", [path], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        if old.as_deref() == Some(&sha) {
            continue;
        }
        result.partial = true;
        result.hits.retain(|h| h.path != *path);
        if body.len() > remaining {
            break;
        }
        remaining -= body.len();
        let Some((score, n, line)) = body
            .lines()
            .enumerate()
            .filter_map(|(n, line)| {
                let words = words(line);
                let hits = terms.iter().filter(|term| words.contains(term)).count();
                let score = if line.contains(query) {
                    1.
                } else {
                    0.032 * hits as f32 / terms.len() as f32
                };
                (score > 0.).then_some((score, n, line))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0).then(b.1.cmp(&a.1)))
        else {
            continue;
        };
        let excerpt: String = line.trim().chars().take(180).collect();
        result.hits.push(Hit {
            path: path.clone(),
            sha256: sha,
            line: n + 1,
            last: n + 1,
            symbol: String::new(),
            text: excerpt.clone(),
            excerpt,
            source: "text",
            score,
        });
    }
    result.hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    result.hits.truncate(limit.clamp(1, 8));
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn data_may_live_behind_a_link_but_the_file_may_not_be_one() {
        let dir = tempfile::tempdir().unwrap();
        let (real, link) = (dir.path().join("disk"), dir.path().join("data"));
        std::fs::create_dir(&real).unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        drop(open(&link.join("index.sqlite")).unwrap());
        assert!(real.join("index.sqlite").is_file());
        std::os::unix::fs::symlink(real.join("index.sqlite"), real.join("other.sqlite")).unwrap();
        assert!(open(&real.join("other.sqlite")).is_err());
    }
}
