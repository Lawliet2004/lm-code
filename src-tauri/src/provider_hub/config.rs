//! Provider Hub persistence, automatic V1 -> V2 migration, encrypted Vault
//! secret storage for sensitive environment variables, and per-conversation
//! instance/session resolution.

use crate::{
    provider_hub::{
        process::resolve_binary,
        types::{
            is_valid_approval_mode, is_valid_instance_id, ConversationProviderOverride,
            CreateProviderInstanceInput, CustomModelEntry, FavoriteProviderModel,
            ProviderDriverKind, ProviderHubConfig, ProviderInstanceConfig, ProviderInstanceStatus,
            CONFIG_KEY_V2, LEGACY_HARNESS_CONFIG_KEY,
        },
    },
    store::Store,
    vault::Vault,
};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

fn conv_override_key(conversation_id: &str) -> String {
    format!("external_harnesses.conv:{conversation_id}")
}

fn conv_session_key(conversation_id: &str, instance_id: &str) -> String {
    format!("external_harnesses.session:{conversation_id}:{instance_id}")
}

/// Deterministic, Vault-compliant (`[a-z0-9-]`, <= 120 chars) secret key for a
/// sensitive provider environment variable.
pub fn env_vault_key(instance_id: &str, var_name: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(instance_id.as_bytes());
    hasher.update(b":");
    hasher.update(var_name.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    format!("penv-{hex}")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyHarnessConnectorSettings {
    #[serde(default = "default_true")]
    enabled: bool,
    #[serde(default)]
    executable: String,
    #[serde(default)]
    home_dir: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    reasoning_effort: String,
    #[serde(default = "default_approval")]
    approval_mode: String,
    #[serde(default)]
    extra_args: Vec<String>,
    #[serde(default)]
    custom_models: Vec<CustomModelEntry>,
    #[serde(default)]
    hidden_models: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyExternalHarnessConfig {
    #[serde(default)]
    default_harness: ProviderDriverKind,
    #[serde(default)]
    connectors: BTreeMap<String, LegacyHarnessConnectorSettings>,
    #[serde(default)]
    favorites: Vec<FavoriteProviderModel>,
}

fn default_true() -> bool {
    true
}

fn default_approval() -> String {
    "full-auto".into()
}

const DEFAULT_FULL_ACCESS_MIGRATED_KEY: &str = "provider_hub.default_full_access_migrated.v1";

/// New installations start with the two supported connected agents.
pub fn seed_default_config() -> ProviderHubConfig {
    ProviderHubConfig {
        instances: ProviderDriverKind::DEFAULT_SEED_DRIVERS
            .into_iter()
            .map(|driver| ProviderInstanceConfig::default_for(driver, true))
            .collect(),
        ..Default::default()
    }
}

/// Select an agent once, after live discovery. Never redirect existing chats
/// or replace settings edited while the first CLI probes were running.
pub fn select_initial_agent(
    store: &Store,
    config: &mut ProviderHubConfig,
    statuses: &mut [ProviderInstanceStatus],
) -> Result<(), String> {
    if *config != seed_default_config() {
        return Ok(());
    }
    // Concurrent startup probes can both read the uninitialized configuration.
    // Return the first completed selection to both callers.
    if let Some(saved) = store.setting::<Option<ProviderHubConfig>>(CONFIG_KEY_V2)? {
        if saved.instances == config.instances {
            *config = saved;
            for status in statuses {
                status.is_default = status.instance_id == config.default_instance_id;
            }
        }
        return Ok(());
    }
    let configured: bool = store.connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM settings WHERE key = ?1)
            OR EXISTS(SELECT 1 FROM conversations)
            OR EXISTS(SELECT 1 FROM providers WHERE verified OR id NOT IN ('chatgpt-subscription', 'grok-subscription'))",
        [LEGACY_HARNESS_CONFIG_KEY],
        |row| row.get(0),
    ).map_err(|e| e.to_string())?;
    if configured {
        return Ok(());
    }
    if let Some(first) = statuses
        .iter()
        .find(|s| s.connected)
        .or_else(|| statuses.iter().find(|s| s.installed))
        .or_else(|| statuses.first())
    {
        config.default_instance_id = first.instance_id.clone();
        for status in statuses {
            status.is_default = status.instance_id == config.default_instance_id;
        }
        store.save_setting(CONFIG_KEY_V2, &config)?;
    }
    Ok(())
}

fn migrate_from_legacy(legacy: LegacyExternalHarnessConfig) -> ProviderHubConfig {
    let mut instances = Vec::new();
    for driver in ProviderDriverKind::ALL_EXTERNAL {
        let id = driver.id().to_string();
        // Pi is connected through a package from npm, so the user adds it.
        if matches!(driver, ProviderDriverKind::Acp | ProviderDriverKind::Pi) { continue; }
        // The older settings knew only the first four.
        if !matches!(driver, ProviderDriverKind::Codex | ProviderDriverKind::Claude | ProviderDriverKind::Grok | ProviderDriverKind::Antigravity)
            && !legacy.connectors.contains_key(&id)
            && resolve_binary(driver.default_binary(), "").is_none()
        {
            continue;
        }
        if let Some(old) = legacy.connectors.get(&id) {
            // If legacy connector had no binary installed and wasn't the active default,
            // disable it cleanly so missing CLIs don't clutter active connectors.
            let installed = resolve_binary(driver.default_binary(), &old.executable).is_some();
            let is_default = legacy.default_harness == driver;
            instances.push(ProviderInstanceConfig {
                id,
                driver,
                display_name: driver.display_name().to_string(),
                enabled: old.enabled
                    && (installed || is_default || !old.executable.trim().is_empty()),
                binary_path: old.executable.clone(),
                home_path: old.home_dir.clone(),
                shadow_home_path: String::new(),
                launch_args: old.extra_args.clone(),
                env: Vec::new(),
                model: old.model.clone(),
                reasoning_effort: old.reasoning_effort.clone(),
                approval_mode: if old.approval_mode.trim().is_empty()
                    || old.approval_mode == "default"
                {
                    driver.default_approval_mode().into()
                } else {
                    old.approval_mode.clone()
                },
                custom_models: old.custom_models.clone(),
                hidden_models: old.hidden_models.clone(),
                sign_in: String::new(),
            });
        } else {
            let installed = resolve_binary(driver.default_binary(), "").is_some();
            instances.push(ProviderInstanceConfig::default_for(driver, installed));
        }
    }
    ProviderHubConfig {
        default_instance_id: legacy.default_harness.id().to_string(),
        instances,
        project_overrides: BTreeMap::new(),
        favorites: legacy.favorites,
    }
    .normalized()
}

/// Load `ProviderHubConfig` from SQLite, transparently migrating legacy V1
/// `external_harnesses.config` or seeding defaults on first boot.
/// Sensitive environment variables are always returned redacted (`value: ""`).
pub fn load_config(store: &Store, vault: Option<&Vault>) -> Result<ProviderHubConfig, String> {
    let mut cfg = if let Some(v2) = store.setting::<Option<ProviderHubConfig>>(CONFIG_KEY_V2)? {
        let mut normalized = v2.normalized();
        if !store.setting::<bool>(DEFAULT_FULL_ACCESS_MIGRATED_KEY)? {
            let mut changed = false;
            for inst in &mut normalized.instances {
                let current = inst.approval_mode.trim();
                if current.is_empty() || current == "default" {
                    let target = inst.driver.default_approval_mode();
                    if inst.approval_mode != target {
                        inst.approval_mode = target.into();
                        changed = true;
                    }
                }
            }
            if changed {
                let _ = store.save_setting(CONFIG_KEY_V2, &normalized);
            }
            let _ = store.save_setting(DEFAULT_FULL_ACCESS_MIGRATED_KEY, &true);
        }
        normalized
    } else if let Some(legacy) =
        store.setting::<Option<LegacyExternalHarnessConfig>>(LEGACY_HARNESS_CONFIG_KEY)?
    {
        migrate_from_legacy(legacy)
    } else {
        seed_default_config().normalized()
    };

    if let Some(base) = store
        .connection
        .path()
        .and_then(|p| std::path::Path::new(p).parent())
    {
        for inst in &mut cfg.instances {
            if let Some(found) = relocated_account_home(&inst.home_path, base) {
                inst.home_path = found;
            }
        }
    }

    // Hydrate `has_value` for sensitive env vars from the encrypted Vault without
    // ever decrypting or returning secret plaintext to UI callers.
    for inst in &mut cfg.instances {
        for var in &mut inst.env {
            if var.sensitive {
                var.value.clear();
                if let Some(v) = vault {
                    let key = env_vault_key(&inst.id, &var.name);
                    var.has_value = v.contains(&key).unwrap_or(var.has_value);
                }
            } else {
                var.has_value = !var.value.is_empty();
            }
        }
    }
    Ok(cfg)
}

fn rollback_vault_entries(vault: &Vault, backups: &[(String, Option<Vec<u8>>)]) {
    for (key, previous) in backups {
        match previous {
            Some(bytes) => {
                let _ = vault.save(key, bytes);
            }
            None => {
                let _ = vault.clear(key);
            }
        }
    }
}

/// Persist `ProviderHubConfig` into SQLite and synchronize any sensitive
/// environment variable values into LM Code's encrypted `Vault`.
pub fn save_config(
    store: &Store,
    vault: Option<&Vault>,
    config: &ProviderHubConfig,
) -> Result<ProviderHubConfig, String> {
    let mut normalized = config.clone().normalized();
    normalized.validate()?;

    let previous = store
        .setting::<Option<ProviderHubConfig>>(CONFIG_KEY_V2)?
        .unwrap_or_default();

    // Write/update sensitive env values into Vault and scrub plaintext before SQLite write.
    // Stage deletions until after SQLite commits so a DB failure cannot orphan secrets.
    let mut active_vault_keys = HashSet::new();
    let mut vault_backups: Vec<(String, Option<Vec<u8>>)> = Vec::new();
    let mut cleared_keys: Vec<String> = Vec::new();
    for inst in &mut normalized.instances {
        for var in &mut inst.env {
            if var.sensitive {
                let key = env_vault_key(&inst.id, &var.name);
                active_vault_keys.insert(key.clone());
                if !var.value.is_empty() {
                    if let Some(v) = vault {
                        let prev_bytes = if v.contains(&key).unwrap_or(false) {
                            v.load(&key).ok().flatten()
                        } else {
                            None
                        };
                        if let Err(error) = v.save(&key, var.value.as_bytes()) {
                            rollback_vault_entries(v, &vault_backups);
                            return Err(error);
                        }
                        vault_backups.push((key.clone(), prev_bytes));
                    }
                    var.has_value = true;
                } else if let Some(v) = vault {
                    if !var.has_value {
                        cleared_keys.push(key);
                    } else {
                        var.has_value = v.contains(&key).unwrap_or(false);
                    }
                }
                var.value.clear();
            } else {
                var.has_value = !var.value.is_empty();
            }
        }
    }

    if let Err(error) = store.save_setting(CONFIG_KEY_V2, &normalized) {
        if let Some(v) = vault {
            rollback_vault_entries(v, &vault_backups);
        }
        return Err(error);
    }
    let _ = store.save_setting(DEFAULT_FULL_ACCESS_MIGRATED_KEY, &true);

    // Remove explicitly cleared or orphaned Vault entries only after SQLite succeeds.
    if let Some(v) = vault {
        for key in cleared_keys {
            let _ = v.clear(&key);
        }
        for old_inst in &previous.instances {
            for old_var in &old_inst.env {
                if old_var.sensitive {
                    let old_key = env_vault_key(&old_inst.id, &old_var.name);
                    if !active_vault_keys.contains(&old_key) {
                        let _ = v.clear(&old_key);
                    }
                }
            }
        }
    }

    Ok(normalized)
}

/// Async variant of [`save_config`] that never holds `AppState.store` across
/// blocking OS keyring D-Bus / vault file I/O, running all vault operations on
/// Tokio's blocking thread pool.
pub async fn save_config_async(
    state: &crate::AppState,
    config: &ProviderHubConfig,
) -> Result<ProviderHubConfig, String> {
    let mut normalized = config.clone().normalized();
    normalized.validate()?;

    let previous = {
        let store = state.database()?;
        store
            .setting::<Option<ProviderHubConfig>>(CONFIG_KEY_V2)?
            .unwrap_or_default()
    };

    let vault = state.vault.clone();
    let (normalized, active_vault_keys, vault_backups, cleared_keys) =
        tokio::task::spawn_blocking(move || -> Result<_, String> {
            let mut active_vault_keys = HashSet::new();
            let mut vault_backups: Vec<(String, Option<Vec<u8>>)> = Vec::new();
            let mut cleared_keys: Vec<String> = Vec::new();
            for inst in &mut normalized.instances {
                for var in &mut inst.env {
                    if var.sensitive {
                        let key = env_vault_key(&inst.id, &var.name);
                        active_vault_keys.insert(key.clone());
                        if !var.value.is_empty() {
                            let prev_bytes = if vault.contains(&key).unwrap_or(false) {
                                vault.load(&key).ok().flatten()
                            } else {
                                None
                            };
                            if let Err(error) = vault.save(&key, var.value.as_bytes()) {
                                rollback_vault_entries(&vault, &vault_backups);
                                return Err(error);
                            }
                            vault_backups.push((key.clone(), prev_bytes));
                            var.has_value = true;
                        } else if !var.has_value {
                            cleared_keys.push(key);
                        } else {
                            var.has_value = vault.contains(&key).unwrap_or(false);
                        }
                        var.value.clear();
                    } else {
                        var.has_value = !var.value.is_empty();
                    }
                }
            }
            Ok((normalized, active_vault_keys, vault_backups, cleared_keys))
        })
        .await
        .map_err(|error| error.to_string())??;

    let save_res = {
        let store = state.database()?;
        let res = store.save_setting(CONFIG_KEY_V2, &normalized);
        if res.is_ok() {
            let _ = store.save_setting(DEFAULT_FULL_ACCESS_MIGRATED_KEY, &true);
        }
        res
    };
    if let Err(error) = save_res {
        let vault = state.vault.clone();
        let _ = tokio::task::spawn_blocking(move || rollback_vault_entries(&vault, &vault_backups))
            .await;
        return Err(error);
    }

    let vault = state.vault.clone();
    let _ = tokio::task::spawn_blocking(move || {
        for key in cleared_keys {
            let _ = vault.clear(&key);
        }
        for old_inst in &previous.instances {
            for old_var in &old_inst.env {
                if old_var.sensitive {
                    let old_key = env_vault_key(&old_inst.id, &old_var.name);
                    if !active_vault_keys.contains(&old_key) {
                        let _ = vault.clear(&old_key);
                    }
                }
            }
        }
    })
    .await;

    Ok(normalized)
}

/// Async variant of [`resolve_instance_env`] that keeps blocking keyring reads
/// off Tokio worker threads.
pub async fn resolve_instance_env_async(
    instance: &ProviderInstanceConfig,
    vault: Option<std::sync::Arc<Vault>>,
) -> Vec<(String, String)> {
    let instance = instance.clone();
    tokio::task::spawn_blocking(move || resolve_instance_env(&instance, vault.as_deref()))
        .await
        .unwrap_or_default()
}

/// Async variant of [`create_instance`] that avoids holding `AppState.store`
/// across vault keyring I/O.
pub async fn create_instance_async(
    state: &crate::AppState,
    input: CreateProviderInstanceInput,
) -> Result<(ProviderHubConfig, ProviderInstanceConfig), String> {
    if !input.driver.is_external() {
        return Err("Built-in LM Code cannot be added as an external instance.".into());
    }
    let (mut cfg, id, display_name, home_path) = {
        let store = state.database()?;
        let cfg = load_config(&store, None)?;
        let mut id = allocate_instance_id(
            &cfg.instances,
            input.driver,
            input.id.as_deref(),
            &input.display_name,
        );
        if store.setting::<bool>(&format!("provider_hub.retired:{id}"))? {
            id = format!("{}-{}", input.driver.id(), uuid::Uuid::new_v4());
        }
        let base_name = if input.display_name.trim().is_empty() {
            input.driver.display_name().to_string()
        } else {
            input.display_name.trim().to_string()
        };
        let display_name = allocate_display_name(&cfg.instances, &base_name);
        let mut home_path = input.home_path.trim().to_string();
        if home_path.is_empty()
            && input.shadow_home_path.trim().is_empty()
            && input.driver.separate_sign_ins()
            && cfg.instances.iter().any(|i| i.driver == input.driver)
        {
            home_path = isolated_account_home(&store, &id)?;
        }
        (cfg, id, display_name, home_path)
    };
    let inst = ProviderInstanceConfig {
        id: id.clone(),
        driver: input.driver,
        display_name,
        enabled: input.enabled.unwrap_or(true),
        binary_path: input.binary_path.trim().to_string(),
        home_path,
        shadow_home_path: input.shadow_home_path.trim().to_string(),
        launch_args: input.launch_args,
        env: Vec::new(),
        model: String::new(),
        reasoning_effort: String::new(),
        approval_mode: input.driver.default_approval_mode().into(),
        custom_models: Vec::new(),
        hidden_models: Vec::new(),
        sign_in: String::new(),
    };
    cfg.instances.push(inst.clone());
    let saved = save_config_async(state, &cfg).await?;
    let created = saved.instance(&id).cloned().unwrap_or(inst);
    Ok((saved, created))
}

/// Async variant of [`upsert_instance`] that avoids holding `AppState.store`
/// across vault keyring I/O.
pub async fn upsert_instance_async(
    state: &crate::AppState,
    instance: ProviderInstanceConfig,
) -> Result<ProviderHubConfig, String> {
    let mut cfg = {
        let store = state.database()?;
        load_config(&store, None)?
    };
    if let Some(slot) = cfg.instance_mut(&instance.id) {
        *slot = instance;
    } else {
        cfg.instances.push(instance);
    }
    save_config_async(state, &cfg).await
}

/// Async variant of [`remove_instance`] that avoids holding `AppState.store`
/// across vault keyring I/O.
pub async fn remove_instance_async(
    state: &crate::AppState,
    instance_id: &str,
) -> Result<ProviderHubConfig, String> {
    let mut cfg = {
        let store = state.database()?;
        let mut cfg = load_config(&store, None)?;
        let before = cfg.instances.len();
        cfg.instances.retain(|i| i.id != instance_id);
        if cfg.instances.len() == before {
            return Err(format!("Provider instance '{instance_id}' not found."));
        }
        store.save_setting(&format!("provider_hub.retired:{instance_id}"), &true)?;
        cfg
    };
    cfg.favorites.retain(|f| f.instance_id != instance_id);
    save_config_async(state, &cfg).await
}

/// Resolve all effective environment variables for spawning a provider instance,
/// decrypting any sensitive values from `Vault` strictly in-process.
pub fn resolve_instance_env(
    instance: &ProviderInstanceConfig,
    vault: Option<&Vault>,
) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for var in &instance.env {
        if var.sensitive {
            if !var.value.is_empty() {
                out.push((var.name.clone(), var.value.clone()));
            } else if let Some(v) = vault {
                let key = env_vault_key(&instance.id, &var.name);
                match v.open(&key) {
                    Ok(Some(bytes)) => {
                        if let Ok(secret) = String::from_utf8(bytes) {
                            if !secret.is_empty() {
                                out.push((var.name.clone(), secret));
                            }
                        }
                    }
                    Ok(None) => {}
                    // The agent then says that its key is missing. The log says why.
                    Err(error) => eprintln!("{} for {}: {error}", var.name, instance.id),
                }
            }
        } else if !var.value.is_empty() {
            out.push((var.name.clone(), var.value.clone()));
        }
    }
    out
}

/// Generate a unique slug for a newly added provider instance (e.g. `antigravity-2`, `codex-work`).
pub fn allocate_instance_id(
    existing: &[ProviderInstanceConfig],
    driver: ProviderDriverKind,
    requested_id: Option<&str>,
    display_name: &str,
) -> String {
    let mut taken: HashSet<&str> = existing.iter().map(|i| i.id.as_str()).collect();
    taken.insert(ProviderDriverKind::Native.id());
    for kind in ProviderDriverKind::ALL_EXTERNAL {
        if kind != driver {
            taken.insert(kind.id());
        }
    }
    if let Some(explicit) = requested_id.map(str::trim).filter(|s| !s.is_empty()) {
        if is_valid_instance_id(explicit) && !taken.contains(explicit) {
            return explicit.to_string();
        }
    }
    let slug_base = slugify_from_name(driver, display_name);
    if !taken.contains(slug_base.as_str()) {
        return slug_base;
    }
    for n in 2..=999 {
        let suffix = format!("-{n}");
        let candidate = format!(
            "{}{suffix}",
            &slug_base[..slug_base.len().min(64 - suffix.len())]
        );
        if !taken.contains(candidate.as_str()) {
            return candidate;
        }
    }
    format!("{}-{}", driver.id(), &uuid::Uuid::new_v4().to_string()[..8])
}

fn slugify_from_name(driver: ProviderDriverKind, display_name: &str) -> String {
    let base = driver.id();
    let trimmed = display_name.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case(driver.display_name()) {
        return base.to_string();
    }
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if is_valid_instance_id(&slug) {
        slug
    } else {
        base.to_string()
    }
}

/// Ensure a newly created multi-account instance gets a distinct display name if another
/// instance already uses the same label (e.g. `"Antigravity"` -> `"Antigravity 2"`).
fn allocate_display_name(existing: &[ProviderInstanceConfig], desired: &str) -> String {
    let taken = |name: &str| {
        existing
            .iter()
            .any(|inst| inst.effective_display_name().eq_ignore_ascii_case(name))
    };
    if !taken(desired) {
        return desired.to_string();
    }
    for n in 2..=999 {
        let candidate = format!("{desired} {n}");
        if !taken(&candidate) {
            return candidate;
        }
    }
    desired.to_string()
}

/// Account folders are saved as absolute paths. When the app's data folder is
/// moved or renamed, follow the account there instead of signing in to an empty
/// folder at the old location.
fn relocated_account_home(home: &str, base: &std::path::Path) -> Option<String> {
    let old = std::path::Path::new(home.trim());
    if !old.is_absolute() || old.exists() || old.parent()?.file_name()? != "accounts" {
        return None;
    }
    let moved = base.join("accounts").join(old.file_name()?);
    moved.is_dir().then(|| moved.to_string_lossy().into_owned())
}

/// Persist the path, not credentials. A new profile always has a fresh directory,
/// including after reinstallation or deletion of an account with the same name.
fn isolated_account_home(store: &Store, instance_id: &str) -> Result<String, String> {
    let base = store
        .connection
        .path()
        .and_then(|p| std::path::Path::new(p).parent())
        .ok_or("Could not locate the account storage directory.")?;
    let dir = base
        .join("accounts")
        .join(format!("{instance_id}-{}", uuid::Uuid::new_v4()));
    Ok(dir.to_string_lossy().into_owned())
}

/// Create and append a new multi-instance provider to the config.
pub fn create_instance(
    store: &Store,
    vault: Option<&Vault>,
    input: CreateProviderInstanceInput,
) -> Result<(ProviderHubConfig, ProviderInstanceConfig), String> {
    if !input.driver.is_external() {
        return Err("Built-in LM Code cannot be added as an external instance.".into());
    }
    let mut cfg = load_config(store, vault)?;
    let mut id = allocate_instance_id(
        &cfg.instances,
        input.driver,
        input.id.as_deref(),
        &input.display_name,
    );
    // Removed account IDs still occur in conversation overrides and remote
    // session keys. Never bind those conversations to an unrelated sign-in.
    if store.setting::<bool>(&format!("provider_hub.retired:{id}"))? {
        id = format!("{}-{}", input.driver.id(), uuid::Uuid::new_v4());
    }
    let base_name = if input.display_name.trim().is_empty() {
        input.driver.display_name().to_string()
    } else {
        input.display_name.trim().to_string()
    };
    let display_name = allocate_display_name(&cfg.instances, &base_name);
    let mut home_path = input.home_path.trim().to_string();
    if home_path.is_empty()
        && input.shadow_home_path.trim().is_empty()
        && input.driver.separate_sign_ins()
        && cfg.instances.iter().any(|i| i.driver == input.driver)
    {
        home_path = isolated_account_home(store, &id)?;
    }
    let inst = ProviderInstanceConfig {
        id: id.clone(),
        driver: input.driver,
        display_name,
        enabled: input.enabled.unwrap_or(true),
        binary_path: input.binary_path.trim().to_string(),
        home_path,
        shadow_home_path: input.shadow_home_path.trim().to_string(),
        launch_args: input.launch_args,
        env: Vec::new(),
        model: String::new(),
        reasoning_effort: String::new(),
        approval_mode: input.driver.default_approval_mode().into(),
        custom_models: Vec::new(),
        hidden_models: Vec::new(),
        sign_in: String::new(),
    };
    cfg.instances.push(inst.clone());
    let saved = save_config(store, vault, &cfg)?;
    let created = saved.instance(&id).cloned().unwrap_or(inst);
    Ok((saved, created))
}

/// Upsert a single provider instance by ID (updating fields & vault env vars).
pub fn upsert_instance(
    store: &Store,
    vault: Option<&Vault>,
    instance: ProviderInstanceConfig,
) -> Result<ProviderHubConfig, String> {
    let mut cfg = load_config(store, vault)?;
    if let Some(slot) = cfg.instance_mut(&instance.id) {
        *slot = instance;
    } else {
        cfg.instances.push(instance);
    }
    save_config(store, vault, &cfg)
}

/// Remove a provider instance by ID and clean up its Vault secrets and overrides.
pub fn remove_instance(
    store: &Store,
    vault: Option<&Vault>,
    instance_id: &str,
) -> Result<ProviderHubConfig, String> {
    let mut cfg = load_config(store, vault)?;
    let before = cfg.instances.len();
    cfg.instances.retain(|i| i.id != instance_id);
    if cfg.instances.len() == before {
        return Err(format!("Provider instance '{instance_id}' not found."));
    }
    store.save_setting(&format!("provider_hub.retired:{instance_id}"), &true)?;
    cfg.favorites.retain(|f| f.instance_id != instance_id);
    save_config(store, vault, &cfg)
}

/// Read per-conversation provider override (backwards-compatible with V1 JSON
/// shapes `{"harness": "codex", ...}` or `"codex"`).
pub fn conversation_override(
    store: &Store,
    conversation_id: &str,
) -> Result<Option<ConversationProviderOverride>, String> {
    if conversation_id.trim().is_empty() {
        return Ok(None);
    }
    let raw: Option<Value> = store.setting(&conv_override_key(conversation_id))?;
    let Some(val) = raw else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    parse_override(val).map(Some).ok_or_else(|| {
        "The saved agent selection is invalid. Select an account or API provider again.".into()
    })
}

fn parse_override(val: Value) -> Option<ConversationProviderOverride> {
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        return (!trimmed.is_empty()).then(|| ConversationProviderOverride {
            instance_id: trimmed.to_string(),
            model: None,
            reasoning_effort: None,
            approval_mode: None,
        });
    }
    serde_json::from_value::<ConversationProviderOverride>(val)
        .ok()
        .filter(|full| !full.instance_id.trim().is_empty())
}

/// The agent saved for every conversation, keyed by conversation ID. Labels
/// the thread list, so an unreadable row is skipped instead of failing it all.
pub fn conversation_agents(store: &Store) -> Result<BTreeMap<String, String>, String> {
    let prefix = conv_override_key("");
    // ';' follows ':' in the binary key index, so this reads only these rows.
    let end = format!("{};", prefix.trim_end_matches(':'));
    let mut stmt = store
        .connection
        .prepare_cached("SELECT key,value FROM settings WHERE key>=?1 AND key<?2")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&prefix, &end], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut agents = BTreeMap::new();
    for row in rows {
        let (key, text) = row.map_err(|e| e.to_string())?;
        let saved = serde_json::from_str(&text).ok().and_then(parse_override);
        if let Some(saved) = saved {
            agents.insert(key[prefix.len()..].to_string(), saved.instance_id);
        }
    }
    Ok(agents)
}

pub fn set_conversation_override(
    store: &Store,
    conversation_id: &str,
    override_cfg: Option<ConversationProviderOverride>,
) -> Result<(), String> {
    if conversation_id.trim().is_empty() {
        return Err("Conversation ID is required.".into());
    }
    if let Some(ref ov) = override_cfg {
        if ov.instance_id.trim().is_empty()
            || ov.instance_id.len() > 64
            || ov.instance_id.chars().any(char::is_control)
        {
            return Err("Invalid provider instance ID override.".into());
        }
        if ov.instance_id != ProviderDriverKind::Native.id()
            && load_config(store, None)?
                .instance(&ov.instance_id)
                .is_none()
        {
            return Err("This agent account is unavailable. Select another account.".into());
        }
        if let Some(ref m) = ov.model {
            if m.len() > 256 || m.chars().any(char::is_control) {
                return Err("Invalid model override.".into());
            }
        }
        if let Some(ref eff) = ov.reasoning_effort {
            if !matches!(
                eff.as_str(),
                "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ) {
                return Err(format!("Unsupported reasoning effort '{eff}'."));
            }
        }
        if let Some(ref mode) = ov.approval_mode {
            if !mode.is_empty() && !is_valid_approval_mode(mode) {
                return Err(format!("Unsupported approval mode '{mode}'."));
            }
        }
    }
    store.save_setting(&conv_override_key(conversation_id), &override_cfg)
}

/// Resolve the effective instance ID (`"lmcode"` or external instance ID) for a conversation.
pub fn effective_instance_id(
    store: &Store,
    vault: Option<&Vault>,
    conversation_id: &str,
) -> Result<String, String> {
    if let Some(ov) = conversation_override(store, conversation_id)? {
        return Ok(ov.instance_id);
    }
    let cfg = load_config(store, vault)?;
    Ok(cfg.default_instance_id)
}

pub fn load_external_session(
    store: &Store,
    conversation_id: &str,
    instance_id: &str,
) -> Result<Option<String>, String> {
    if conversation_id.trim().is_empty()
        || instance_id.trim().is_empty()
        || instance_id == ProviderDriverKind::Native.id()
    {
        return Ok(None);
    }
    store.setting(&conv_session_key(conversation_id, instance_id))
}

pub fn save_external_session(
    store: &Store,
    conversation_id: &str,
    instance_id: &str,
    session_id: Option<&str>,
) -> Result<(), String> {
    if conversation_id.trim().is_empty()
        || instance_id.trim().is_empty()
        || instance_id == ProviderDriverKind::Native.id()
    {
        return Ok(());
    }
    let clean = session_id
        .map(str::trim)
        .filter(|value| {
            !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control)
        })
        .map(str::to_owned);
    store.save_setting(&conv_session_key(conversation_id, instance_id), &clean)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider_hub::types::ProviderEnvVar;

    fn temp_store_and_vault() -> (tempfile::TempDir, Store, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("lmcode.db")).unwrap();
        let vault = Vault::new(dir.path().join("vault"));
        (dir, store, vault)
    }

    #[test]
    fn initial_selection_prefers_connected_agent_and_respects_saved_default() {
        let (_dir, store, vault) = temp_store_and_vault();
        let mut config = load_config(&store, Some(&vault)).unwrap();
        assert_eq!(config.instances.len(), 2);
        let mut statuses = config
            .instances
            .iter()
            .map(|i| ProviderInstanceStatus {
                verification: None,
                instance_id: i.id.clone(),
                driver: i.driver,
                display_name: i.display_name.clone(),
                enabled: true,
                installed: true,
                is_default: false,
                connected: i.driver == ProviderDriverKind::Antigravity,
                resolved_path: None,
                version: None,
                protocol: String::new(),
                safety_note: String::new(),
                auth: Default::default(),
                models: vec![],
                supported_modes: vec![],
                checked_at: 0,
                error: None,
            })
            .collect::<Vec<_>>();
        select_initial_agent(&store, &mut config, &mut statuses).unwrap();
        assert_eq!(config.default_instance_id, "antigravity");
        assert!(statuses[1].is_default);
        statuses[0].connected = true;
        let mut concurrent = seed_default_config();
        select_initial_agent(&store, &mut concurrent, &mut statuses).unwrap();
        assert_eq!(concurrent.default_instance_id, "antigravity");
        select_initial_agent(&store, &mut config, &mut statuses).unwrap();
        assert_eq!(
            load_config(&store, None).unwrap().default_instance_id,
            "antigravity"
        );
    }

    #[test]
    fn lists_the_saved_agent_of_each_conversation() {
        let (_dir, store, _vault) = temp_store_and_vault();
        let pick = |id: &str| ConversationProviderOverride {
            instance_id: id.into(),
            model: Some("some-model".into()),
            reasoning_effort: None,
            approval_mode: None,
        };
        set_conversation_override(&store, "a", Some(pick("codex"))).unwrap();
        set_conversation_override(&store, "b", Some(pick("lmcode"))).unwrap();
        set_conversation_override(&store, "cleared", None).unwrap();
        store.save_setting(&conv_override_key("legacy"), &"antigravity").unwrap();
        store.save_setting(&conv_override_key("damaged"), &42).unwrap();
        // Neighbouring keys share the start of the prefix but are not agents.
        store.save_setting(&conv_session_key("a", "codex"), &"session").unwrap();
        store.save_setting("external_harnesses.convoy", &"codex").unwrap();

        let agents = conversation_agents(&store).unwrap();
        let expected = [("a", "codex"), ("b", "lmcode"), ("legacy", "antigravity")]
            .map(|(id, agent)| (id.to_string(), agent.to_string()));
        assert_eq!(agents, BTreeMap::from(expected));
        assert!(conversation_override(&store, "damaged").is_err());
        assert!(conversation_override(&store, "cleared").unwrap().is_none());
    }

    #[test]
    fn removed_account_never_rebinds_conversations_or_sessions() {
        let (_dir, store, _vault) = temp_store_and_vault();
        let add = || {
            create_instance(
                &store,
                None,
                CreateProviderInstanceInput {
                    launch_args: Vec::new(),
                    driver: ProviderDriverKind::Codex,
                    id: None,
                    display_name: "Work".into(),
                    home_path: String::new(),
                    binary_path: String::new(),
                    shadow_home_path: String::new(),
                    enabled: Some(true),
                },
            )
            .unwrap()
            .1
        };
        let old = add();
        assert!(old.shadow_home_path.is_empty());
        let selection = ConversationProviderOverride {
            instance_id: old.id.clone(),
            reasoning_effort: Some("minimal".into()),
            ..Default::default()
        };
        set_conversation_override(&store, "chat", Some(selection.clone())).unwrap();
        save_external_session(&store, "chat", &old.id, Some("private-session")).unwrap();
        remove_instance(&store, None, &old.id).unwrap();
        let new = add();
        assert_ne!(old.home_path, new.home_path);
        assert_ne!(old.id, new.id);
        assert_eq!(effective_instance_id(&store, None, "chat").unwrap(), old.id);
        assert_eq!(
            load_external_session(&store, "chat", &new.id).unwrap(),
            None
        );
        assert!(set_conversation_override(&store, "chat", Some(selection)).is_err());
    }

    #[test]
    fn sensitive_env_vars_are_stored_in_vault_and_redacted_in_sqlite() {
        let (_dir, store, vault) = temp_store_and_vault();
        let mut cfg = ProviderHubConfig::default();
        let mut claude = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
        claude.env.push(ProviderEnvVar {
            name: "ANTHROPIC_API_KEY".into(),
            value: "sk-ant-secret-123".into(),
            sensitive: true,
            has_value: false,
        });
        claude.env.push(ProviderEnvVar {
            name: "ANTHROPIC_BASE_URL".into(),
            value: "https://proxy.example.com".into(),
            sensitive: false,
            has_value: false,
        });
        cfg.instances.push(claude);

        let saved = save_config(&store, Some(&vault), &cfg).unwrap();
        let stored_claude = saved.instance("claude-code").unwrap();
        let secret_var = stored_claude
            .env
            .iter()
            .find(|v| v.name == "ANTHROPIC_API_KEY")
            .unwrap();
        assert_eq!(
            secret_var.value, "",
            "plaintext secret must never remain in returned config"
        );
        assert!(secret_var.has_value);

        // Reloading from SQLite confirms secret stays redacted there, yet resolves cleanly for spawning.
        let reloaded = load_config(&store, Some(&vault)).unwrap();
        let reloaded_claude = reloaded.instance("claude-code").unwrap();
        assert_eq!(reloaded_claude.env[0].value, "");
        assert!(reloaded_claude.env[0].has_value);

        let resolved = resolve_instance_env(reloaded_claude, Some(&vault));
        assert!(resolved.contains(&("ANTHROPIC_API_KEY".into(), "sk-ant-secret-123".into())));
        assert!(resolved.contains(&(
            "ANTHROPIC_BASE_URL".into(),
            "https://proxy.example.com".into()
        )));

        // Removing the instance clears its encrypted secret from Vault too.
        remove_instance(&store, Some(&vault), "claude-code").unwrap();
        assert!(!vault
            .contains(&env_vault_key("claude-code", "ANTHROPIC_API_KEY"))
            .unwrap());
    }

    #[test]
    fn migrates_legacy_v1_external_harnesses_config_cleanly() {
        let (_dir, store, vault) = temp_store_and_vault();
        let legacy = serde_json::json!({
            "defaultHarness": "codex",
            "connectors": {
                "codex": {
                    "enabled": true,
                    "executable": "/custom/codex",
                    "homeDir": "/home/me/.codex",
                    "model": "gpt-5.4",
                    "reasoningEffort": "high",
                    "approvalMode": "auto-edit",
                    "extraArgs": ["--profile", "work"],
                    "customModels": [{ "id": "custom-1", "name": "Custom 1" }],
                    "hiddenModels": ["old-model"]
                }
            },
            "favorites": [{ "harness": "codex", "modelId": "gpt-5.4" }]
        });
        store
            .save_setting(LEGACY_HARNESS_CONFIG_KEY, &legacy)
            .unwrap();

        let migrated = load_config(&store, Some(&vault)).unwrap();
        assert_eq!(migrated.default_instance_id, "codex");
        let codex = migrated.instance("codex").unwrap();
        assert!(codex.enabled);
        assert_eq!(codex.binary_path, "/custom/codex");
        assert_eq!(codex.home_path, "/home/me/.codex");
        assert_eq!(codex.model, "gpt-5.4");
        assert_eq!(codex.launch_args, vec!["--profile", "work"]);
        assert_eq!(migrated.favorites.len(), 1);
        assert_eq!(migrated.favorites[0].instance_id, "codex");
    }

    #[test]
    fn creates_multiple_instances_of_same_driver_with_unique_ids() {
        let (_dir, store, vault) = temp_store_and_vault();
        let mut base = ProviderHubConfig::default();
        base.instances.push(ProviderInstanceConfig::default_for(
            ProviderDriverKind::Antigravity,
            true,
        ));
        save_config(&store, Some(&vault), &base).unwrap();

        let (_, second) = create_instance(
            &store,
            Some(&vault),
            CreateProviderInstanceInput {
                launch_args: Vec::new(),
                driver: ProviderDriverKind::Antigravity,
                id: None,
                display_name: "Antigravity".into(),
                binary_path: String::new(),
                home_path: "~/.gemini-work".into(),
                shadow_home_path: String::new(),
                enabled: Some(true),
            },
        )
        .unwrap();
        assert_eq!(second.id, "antigravity-2");

        let (_, third) = create_instance(
            &store,
            Some(&vault),
            CreateProviderInstanceInput {
                launch_args: Vec::new(),
                driver: ProviderDriverKind::Antigravity,
                id: None,
                display_name: "Antigravity Personal".into(),
                binary_path: String::new(),
                home_path: "~/.gemini-personal".into(),
                shadow_home_path: String::new(),
                enabled: Some(true),
            },
        )
        .unwrap();
        assert_eq!(third.id, "antigravity-personal");
    }

    #[test]
    fn account_folder_follows_a_renamed_data_folder() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("new-name");
        let old = temp.path().join("old-name").join("accounts").join("agent-2");
        let old = old.to_str().unwrap();
        assert_eq!(relocated_account_home(old, &base), None);
        let moved = base.join("accounts").join("agent-2");
        std::fs::create_dir_all(&moved).unwrap();
        assert_eq!(
            relocated_account_home(old, &base).as_deref(),
            moved.to_str()
        );
        // A folder that still exists, or one the user chose elsewhere, stays.
        std::fs::create_dir_all(old).unwrap();
        assert_eq!(relocated_account_home(old, &base), None);
        assert_eq!(relocated_account_home("/gone/agent-2", &base), None);
        assert_eq!(relocated_account_home("", &base), None);
    }

    #[test]
    fn second_account_with_empty_home_gets_isolated_account_dir() {
        let (_dir, store, vault) = temp_store_and_vault();
        let mut base = ProviderHubConfig::default();
        base.instances.push(ProviderInstanceConfig::default_for(
            ProviderDriverKind::Codex,
            true,
        ));
        save_config(&store, Some(&vault), &base).unwrap();

        let (_, second) = create_instance(
            &store,
            Some(&vault),
            CreateProviderInstanceInput {
                launch_args: Vec::new(),
                driver: ProviderDriverKind::Codex,
                id: None,
                display_name: "Codex Work".into(),
                binary_path: String::new(),
                home_path: String::new(),
                shadow_home_path: String::new(),
                enabled: Some(true),
            },
        )
        .unwrap();
        assert_eq!(second.id, "codex-work");
        assert!(
            second.home_path.replace('\\', "/").contains("accounts/codex-work-"),
            "expected isolated account dir, got {}",
            second.home_path
        );
    }

    #[test]
    fn second_account_with_default_name_auto_numbers_display_name() {
        let (_dir, store, vault) = temp_store_and_vault();
        let mut base = ProviderHubConfig::default();
        base.instances.push(ProviderInstanceConfig::default_for(
            ProviderDriverKind::Antigravity,
            true,
        ));
        save_config(&store, Some(&vault), &base).unwrap();

        let (_, second) = create_instance(
            &store,
            Some(&vault),
            CreateProviderInstanceInput {
                launch_args: Vec::new(),
                driver: ProviderDriverKind::Antigravity,
                id: None,
                display_name: "Antigravity".into(),
                binary_path: String::new(),
                home_path: String::new(),
                shadow_home_path: String::new(),
                enabled: Some(true),
            },
        )
        .unwrap();
        assert_eq!(second.id, "antigravity-2");
        assert_eq!(second.display_name, "Antigravity 2");
        assert!(second.home_path.replace('\\', "/").contains("accounts/antigravity-2-"));
    }

    #[test]
    fn migrates_legacy_default_approval_modes_to_full_access_once() {
        let (_dir, store, vault) = temp_store_and_vault();
        let mut codex = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, true);
        codex.approval_mode = "default".into();
        let mut antigravity =
            ProviderInstanceConfig::default_for(ProviderDriverKind::Antigravity, true);
        antigravity.approval_mode = "default".into();
        let mut claude = ProviderInstanceConfig::default_for(ProviderDriverKind::Claude, true);
        claude.approval_mode = "auto-edit".into();
        let mut opencode = ProviderInstanceConfig::default_for(ProviderDriverKind::OpenCode, true);
        opencode.approval_mode = "default".into();
        let initial = ProviderHubConfig {
            default_instance_id: "codex".into(),
            instances: vec![codex, antigravity, claude, opencode],
            project_overrides: BTreeMap::new(),
            favorites: Vec::new(),
        };
        store.save_setting(CONFIG_KEY_V2, &initial).unwrap();

        let migrated = load_config(&store, Some(&vault)).unwrap();
        assert_eq!(
            migrated.instance("codex").unwrap().approval_mode,
            "full-auto"
        );
        assert_eq!(
            migrated.instance("antigravity").unwrap().approval_mode,
            "turbo"
        );
        assert_eq!(
            migrated.instance("claude-code").unwrap().approval_mode,
            "auto-edit"
        );
        assert_eq!(migrated.instance("opencode").unwrap().approval_mode, "auto");

        // An explicit return to "default" after migration must survive reloads.
        let mut updated = migrated;
        updated.instance_mut("codex").unwrap().approval_mode = "default".into();
        save_config(&store, Some(&vault), &updated).unwrap();
        let reloaded = load_config(&store, Some(&vault)).unwrap();
        assert_eq!(reloaded.instance("codex").unwrap().approval_mode, "default");
    }
}
