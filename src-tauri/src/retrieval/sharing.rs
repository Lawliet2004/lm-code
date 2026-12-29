//! What an API provider may receive from local search, per project.
//!
//! Indexing never implies sharing. A choice names one provider and the endpoint
//! it had at that moment: editing the endpoint withdraws the choice.
use super::{err, scope::identity, Result};
use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const KEY: &str = "retrieval_sharing_v1";

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Shares {
    /// Offer `workspace_semantic_search` to the model.
    #[serde(default)]
    pub code: bool,
    /// Rank saved facts by relevance instead of taking the newest.
    #[serde(default)]
    pub facts: bool,
    #[serde(default)]
    pub summaries: bool,
    #[serde(default)]
    pub notes: bool,
}
impl Shares {
    pub fn recall(self) -> bool {
        self.facts || self.summaries || self.notes
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    provider: String,
    endpoint: String,
    identity: String,
    shares: Shares,
}
type Table = BTreeMap<String, Vec<Entry>>;

pub fn endpoint(api_format: &str, base_url: &str) -> String {
    super::index::digest(format!("{api_format}\n{}", base_url.trim_end_matches('/')))
}
/// The live choice for this project and provider. Anything that cannot be
/// confirmed shares nothing.
pub fn shares(store: &Store, root: &str, provider: Option<&str>) -> Shares {
    let find = || -> Result<Option<Shares>> {
        let Some(id) = provider.filter(|_| !root.is_empty()) else {
            return Ok(None);
        };
        let table: Table = store.setting(KEY)?;
        let Some(entry) = table
            .get(root)
            .and_then(|list| list.iter().find(|e| e.provider == id))
        else {
            return Ok(None);
        };
        let live = store.provider(id)?.ok_or("Provider removed.")?;
        Ok(
            (entry.endpoint == endpoint(&live.api_format, &live.base_url)
                && entry.identity == identity(root)?)
            .then_some(entry.shares),
        )
    };
    find().ok().flatten().unwrap_or_default()
}
pub fn save(store: &Store, root: &str, provider: &str, shares: Shares) -> Result<()> {
    let live = store.provider(provider)?.ok_or("Choose an API provider.")?;
    let mut table: Table = store.setting(KEY)?;
    let list = table.entry(root.into()).or_default();
    list.retain(|e| e.provider != provider);
    if shares != Shares::default() {
        list.push(Entry {
            provider: provider.into(),
            endpoint: endpoint(&live.api_format, &live.base_url),
            identity: identity(root)?,
            shares,
        });
    }
    if list.is_empty() {
        table.remove(root);
    }
    store.save_setting(KEY, &table)
}
pub fn forget(store: &Store, root: &str) -> Result<()> {
    let mut table: Table = store.setting(KEY)?;
    if table.remove(root).is_some() {
        store.save_setting(KEY, &table)?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn retrieval_sharing(
    state: tauri::State<'_, crate::AppState>,
    root: String,
) -> Result<serde_json::Value> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    let store = state.database()?;
    let list = store
        .providers()?
        .into_iter()
        .filter(|p| p.verified && !crate::providers::is_subscription_format(&p.api_format))
        .map(|p| {
            serde_json::json!({
                "id": p.id, "name": p.name, "baseUrl": p.base_url,
                "local": crate::providers::is_loopback_base_url(&p.base_url),
                "shares": shares(&store, &root, Some(&p.id)),
            })
        })
        .collect::<Vec<_>>();
    serde_json::to_value(list).map_err(err)
}
#[tauri::command(async)]
pub fn retrieval_configure(
    state: tauri::State<'_, crate::AppState>,
    root: String,
    provider: String,
    shares: Shares,
) -> Result<()> {
    let root = crate::workspace_ui::bound_root(&state, &root)?;
    save(&*state.database()?, &root, &provider, shares)
}
