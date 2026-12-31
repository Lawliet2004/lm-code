//! Explicit per-project, bounded UTF-8 document retrieval. No embedding service.
use crate::{store::Store, workspace::Workspace, AppState};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentIndex {
    pub enabled: bool,
    pub paths: Vec<String>,
    pub updated_at: i64,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentHit {
    pub path: String,
    pub line: usize,
    pub excerpt: String,
    #[serde(skip)]
    pub(crate) revision: String,
}
fn key(root: &str) -> Result<String, String> {
    let path = std::fs::canonicalize(root).map_err(|e| format!("Cannot open project: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}
fn settings(store: &Store) -> Result<BTreeMap<String, DocumentIndex>, String> {
    store.setting("document_indexes_v1")
}
fn validate_paths(paths: &[String]) -> Result<(), String> {
    if paths.is_empty() || paths.len() > 16 {
        return Err("Choose one to 16 documents.".into());
    }
    for path in paths {
        let extension = std::path::Path::new(path)
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !["md", "txt", "rst", "csv", "tsv"].contains(&extension.as_str()) {
            return Err("Only Markdown, text, RST, CSV and TSV documents are supported.".into());
        }
    }
    Ok(())
}
pub fn load_all_indexes(store: &Store) -> Result<BTreeMap<String, DocumentIndex>, String> {
    settings(store)
}
/// Filter automatic reads before opening any file. Recompute at send time
/// because both project settings and file rules can change during a turn.
pub(crate) fn authorized(
    state: &AppState,
    root: &str,
    mut index: DocumentIndex,
) -> Result<DocumentIndex, String> {
    let rules = crate::retrieval::service::permit(state, root, root)?;
    let alias = "workspace_read_file";
    if !rules.allows_unattended(alias) {
        return Err("Automatic document reads require read access.".into());
    }
    let policy = crate::permission_rules::SearchPermissions::with_canonical_root(
        rules,
        root.into(),
        key(root)?.into(),
        alias,
    );
    index.paths.retain(|path| policy.allows(path));
    Ok(index)
}

pub(crate) fn still_selected(
    state: &AppState,
    root: &str,
    items: &[&crate::retrieval::recall::Item],
) -> bool {
    let live = || -> Result<bool, String> {
        let mut all = settings(&*state.database()?)?;
        let Some(index) = all.remove(&key(root)?).filter(|i| i.enabled) else {
            return Ok(false);
        };
        let index = authorized(state, root, index)?;
        let workspace = Workspace::open(root)?;
        Ok(items.iter().all(|item| {
            index.paths.contains(&item.id)
                && workspace
                    .read_script(&item.id)
                    .is_ok_and(|body| crate::retrieval::recall::hash(&body) == item.revision)
        }))
    };
    live().unwrap_or(false)
}

#[cfg(test)]
fn retrieve(store: &Store, root: &str, query: &str) -> Result<Vec<DocumentHit>, String> {
    let mut indexes = settings(store)?;
    if indexes.is_empty() {
        return Ok(Vec::new());
    }
    retrieve_from_index(indexes.remove(&key(root)?).unwrap_or_default(), root, query)
}
pub fn forget_project(store: &Store, root: &str) -> Result<(), String> {
    let mut indexes = settings(store)?;
    if indexes.remove(root).is_some() {
        store.save_setting("document_indexes_v1", &indexes)?;
    }
    Ok(())
}

pub(crate) fn retrieve_from_index(
    index: DocumentIndex,
    root: &str,
    query: &str,
) -> Result<Vec<DocumentHit>, String> {
    if !index.enabled || index.paths.is_empty() {
        return Ok(Vec::new());
    }
    let workspace = Workspace::open(root)?;
    let mut chunks = Vec::new();
    for path in index.paths {
        let Ok(text) = workspace.read_script(&path) else {
            continue;
        };
        let revision = crate::retrieval::recall::hash(&text);
        for (line, chunk) in text.lines().collect::<Vec<_>>().chunks(12).enumerate() {
            let excerpt = chunk.join("\n").chars().take(1800).collect::<String>();
            if !excerpt.trim().is_empty() {
                chunks.push(DocumentHit {
                    path: path.clone(),
                    line: line * 12 + 1,
                    excerpt,
                    revision: revision.clone(),
                });
            }
        }
    }
    let texts = chunks
        .iter()
        .map(|h| h.excerpt.as_str())
        .collect::<Vec<_>>();
    let scores = crate::retrieval::recall::word_scores(query, &texts);
    let mut hits = scores
        .into_iter()
        .zip(chunks)
        .filter(|(score, _)| *score > 0.)
        .collect::<Vec<_>>();
    hits.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(hits.into_iter().take(3).map(|(_, hit)| hit).collect())
}

#[tauri::command]
pub async fn document_index_status(
    state: tauri::State<'_, AppState>,
    root: String,
) -> Result<DocumentIndex, String> {
    let bound = crate::workspace_ui::bound_root(&state, &root)?;
    let canonical = tokio::task::spawn_blocking(move || key(&bound))
        .await
        .map_err(|e| e.to_string())??;
    Ok(settings(&*state.database()?)?
        .remove(&canonical)
        .unwrap_or_default())
}
#[tauri::command]
pub async fn save_document_index(
    state: tauri::State<'_, AppState>,
    root: String,
    enabled: bool,
    paths: Vec<String>,
) -> Result<DocumentIndex, String> {
    let _guard = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the active operation.")?;
    let bound = crate::workspace_ui::bound_root(&state, &root)?;
    if enabled {
        validate_paths(&paths)?;
    }
    let mut paths = paths;
    paths.sort();
    paths.dedup();
    let (canonical, validated_paths) = tokio::task::spawn_blocking(move || -> Result<(String, Vec<String>), String> {
        let canonical = key(&bound)?;
        if enabled {
            let workspace = Workspace::open(&canonical)?;
            for path in &paths {
                workspace.read_script(path).map_err(|error| format!("{path}: cannot index UTF-8 documents over 32 KiB or inaccessible files ({error})"))?;
            }
        }
        Ok((canonical, paths))
    })
    .await
    .map_err(|e| e.to_string())??;
    let store = state.database()?;
    let mut indexes = settings(&store)?;
    let value = DocumentIndex {
        enabled,
        paths: if enabled { validated_paths } else { Vec::new() },
        updated_at: crate::store::now(),
    };
    indexes.insert(canonical, value.clone());
    store.save_setting("document_indexes_v1", &indexes)?;
    Ok(value)
}
#[tauri::command]
pub async fn search_document_index(
    state: tauri::State<'_, AppState>,
    root: String,
    query: String,
) -> Result<Vec<DocumentHit>, String> {
    if query.len() > 4096 {
        return Err("Search query is too long.".into());
    }
    let bound = crate::workspace_ui::bound_root(&state, &root)?;
    let bound_for_key = bound.clone();
    let canonical = tokio::task::spawn_blocking(move || key(&bound_for_key))
        .await
        .map_err(|e| e.to_string())??;
    // Release AppState.store BEFORE performing filesystem reads.
    let index = {
        let store = state.database()?;
        settings(&store)?.remove(&canonical).unwrap_or_default()
    };
    let index = authorized(&state, &bound, index)?;
    tokio::task::spawn_blocking(move || retrieve_from_index(index, &bound, &query))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_scope_is_off_by_default_and_reads_current_documents() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().to_str().unwrap();
        let store = Store::open_memory().unwrap();
        std::fs::write(
            directory.path().join("guide.md"),
            "The falcon project uses SQLite.",
        )
        .unwrap();
        assert!(retrieve(&store, root, "falcon").unwrap().is_empty());
        let mut indexes = BTreeMap::new();
        indexes.insert(
            key(root).unwrap(),
            DocumentIndex {
                enabled: true,
                paths: vec!["guide.md".into()],
                updated_at: 1,
            },
        );
        store.save_setting("document_indexes_v1", &indexes).unwrap();
        let hits = retrieve(&store, root, "falcon").unwrap();
        assert_eq!(hits[0].path, "guide.md");
        assert_eq!(hits[0].line, 1);
        std::fs::write(
            directory.path().join("guide.md"),
            "The falcon project uses PostgreSQL.",
        )
        .unwrap();
        assert!(retrieve(&store, root, "falcon").unwrap()[0]
            .excerpt
            .contains("PostgreSQL"));
        std::fs::remove_file(directory.path().join("guide.md")).unwrap();
        assert!(retrieve(&store, root, "falcon").unwrap().is_empty());
    }
    #[test]
    fn limits_file_types_and_refuses_outside_links() {
        assert!(validate_paths(&["secret.env".into()]).is_err());
        assert!(validate_paths(&vec!["readme.md".into(); 17]).is_err());
        let directory = tempfile::tempdir().unwrap();
        assert!(Workspace::open(directory.path().to_str().unwrap())
            .unwrap()
            .read_script("../outside.txt")
            .is_err());
    }
}
