//! Commands for connected Markdown folders. Every grant and every write starts
//! with an action in the app; no model input reaches this file.
use super::{
    embed::Encoder,
    err, notes, recall,
    service::{self, Source},
    Result,
};
use crate::AppState;
use serde_json::{json, Value};
use tauri::Manager as _;
use tauri_plugin_opener::OpenerExt as _;

fn view(
    app: &tauri::AppHandle,
    state: &AppState,
    root: &str,
    folder: &notes::Folder,
) -> Result<Value> {
    let mut value = serde_json::to_value(folder).map_err(err)?;
    value["progress"] = service::progress(app, state, root, &Source::Notes(folder.clone()))?;
    value["exports"] = notes::exports(&*state.database()?, &folder.id)?.into();
    Ok(value)
}
#[tauri::command(async)]
pub fn retrieval_folders(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    root: String,
) -> Result<Vec<Value>> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let list = notes::folders(&*state.database()?, &root)?;
    list.iter().map(|f| view(&app, &state, &root, f)).collect()
}
#[tauri::command]
pub async fn retrieval_pick_folder(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    root: String,
) -> Result<bool> {
    use tauri_plugin_dialog::DialogExt;
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let handle = app.clone();
    let picked = tokio::task::spawn_blocking(move || {
        handle
            .dialog()
            .file()
            .set_title("Connect a Markdown folder")
            .blocking_pick_folder()
    })
    .await
    .map_err(err)?;
    let Some(picked) = picked else {
        return Ok(false);
    };
    let path = picked.into_path().map_err(err)?;
    let folder = notes::connect(&*state.database()?, &root, &path)?;
    service::activate(&app, &state, &root, &Source::Notes(folder))?;
    Ok(true)
}
#[tauri::command(async)]
pub fn retrieval_folder_action(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    root: String,
    id: String,
    action: String,
    exclude: Option<Vec<String>>,
) -> Result<()> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let old = notes::find(&*state.database()?, &root, &id)?;
    let mut next = old.clone();
    match action.as_str() {
        "refresh" if service::refresh(&state, &root, &Source::Notes(old.clone()))? => return Ok(()),
        "refresh" => {}
        "pause" | "resume" => next.paused = action == "pause",
        "allowExports" | "blockExports" => {
            return notes::set_exports(&*state.database()?, &id, action == "allowExports");
        }
        "exclude" => {
            let exclude = exclude.unwrap_or_default();
            if exclude.len() > 64 {
                return Err("Choose up to 64 exclusions.".into());
            }
            for path in &exclude {
                crate::workspace::valid_path(path, false)?;
            }
            next.exclude = exclude;
            next.id = uuid::Uuid::new_v4().to_string();
        }
        _ => return Err("Unknown folder action.".into()),
    }
    if next != old {
        notes::update(&*state.database()?, &root, &old, next.clone())?;
        state.retrieval.stop(&format!("notes:{}", old.id));
    }
    if next.id != old.id {
        service::forget_cache(&state.data_dir, &old.id)?;
    }
    service::activate(&app, &state, &root, &Source::Notes(next))
}
#[tauri::command(async)]
pub fn retrieval_disconnect_folder(
    state: tauri::State<'_, AppState>,
    root: String,
    id: String,
) -> Result<()> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    // The grant goes first, so a running search loses access at once.
    let result = service::forget_folder(&*state.database()?, &root, &id);
    state.retrieval.stop(&format!("notes:{id}"));
    result
}
#[tauri::command]
pub async fn retrieval_search_notes(
    app: tauri::AppHandle,
    root: String,
    query: String,
) -> Result<Vec<Value>> {
    tokio::task::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let root = crate::workspace_ui::bound_root(&state, &root)?;
        let worker = service::worker(&state);
        let vector = worker.and_then(|w| {
            w.run(|cpu| {
                let end = cpu.offsets(&query)?.get(125).map_or(query.len(), |o| o.1);
                Ok(cpu.encode(&[&query[..end]])?.pop())
            })
            .ok()
            .flatten()
        });
        let hits = recall::search_notes(&state, &root, &query, 8, &|_| vector.clone(), &|| Ok(()))?;
        Ok(hits
            .into_iter()
            .map(|h| {
                json!({"folder":h.folder,"label":h.label,"path":h.hit.path,"heading":h.hit.symbol,
                    "line":h.hit.line,"last":h.hit.last,"excerpt":h.hit.excerpt,"source":h.hit.source,
                    "links":h.links,"partial":h.partial,"lexical":h.lexical})
            })
            .collect())
    })
    .await
    .map_err(err)?
}
#[tauri::command(async)]
pub fn retrieval_read_note(
    state: tauri::State<'_, AppState>,
    root: String,
    id: String,
    path: String,
) -> Result<Value> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let folder = notes::find(&*state.database()?, &root, &id)?;
    let text = service::note_text(&state, &root, &folder, &path)?;
    let paths = service::note_paths(&state, &folder).unwrap_or_default();
    Ok(
        json!({"path":path,"label":folder.label,"links":notes::links(&path, &text, &paths),"text":text}),
    )
}
#[tauri::command(async)]
pub fn retrieval_open_note(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    root: String,
    id: String,
    path: String,
    obsidian: bool,
) -> Result<()> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let folder = notes::find(&*state.database()?, &root, &id)?;
    // Reading it first applies the same permission checks as a search.
    service::note_text(&state, &root, &folder, &path)?;
    let file = std::path::Path::new(&folder.path).join(&path);
    let file = file.to_string_lossy();
    if obsidian {
        let mut url = reqwest::Url::parse("obsidian://open").map_err(err)?;
        url.query_pairs_mut().append_pair("path", &file);
        // Obsidian expects %20 rather than + for a space.
        app.opener()
            .open_url(url.as_str().replace('+', "%20"), None::<&str>)
            .map_err(err)
    } else {
        app.opener().open_path(file, None::<&str>).map_err(err)
    }
}
/// Preview, or with `confirmed` write, one new note from saved memory.
#[tauri::command(async)]
pub fn retrieval_export_note(
    state: tauri::State<'_, AppState>,
    root: String,
    folder: String,
    source: String,
    title: String,
    confirmed: Option<String>,
) -> Result<Value> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let (folder, body) = {
        let store = state.database()?;
        let folder = notes::find(&store, &root, &folder)?;
        if !notes::exports(&store, &folder.id)? {
            return Err("Allow exports for this folder first.".into());
        }
        let body = match store.summary(&root, &source) {
            Ok(summary) => summary.body,
            Err(_) => {
                let fact = store.fact(&source)?;
                if fact.state != "active"
                    || ![root.as_str(), "global"].contains(&fact.fact.scope.as_str())
                {
                    return Err("This memory cannot be exported from here.".into());
                }
                fact.fact.fact
            }
        };
        (folder, body)
    };
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let content = notes::render(&title, &body, &source, &day);
    let Some(file) = confirmed else {
        let file = notes::free_name(&folder, &notes::file_name(&title)?)?;
        return Ok(json!({"file":file,"content":content}));
    };
    notes::create(&folder, &file, &content)?;
    service::refresh(&state, &root, &Source::Notes(folder))?;
    Ok(json!({"file":file,"content":content}))
}
