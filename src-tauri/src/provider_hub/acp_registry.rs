//! Agents from the public ACP registry, added as custom ACP accounts.
//!
//! The registry is a list of commands somebody else wrote, so nothing in it runs
//! until the user picks an agent. A package starts through `npx` or `uvx` with its
//! exact version. A program is downloaded over HTTPS, compared with the checksum
//! in the registry when there is one, and unpacked into a folder of its own.
use super::{
    config::{create_instance_async, upsert_instance_async},
    drivers::acp::{missing_runner, sign_in},
    process::{path_with, resolve_binary},
    types::*,
    *,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    io::{Read, Write},
    path::Component,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Emitter;
use tokio::sync::watch;

const INDEX: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const INDEX_LIMIT: u64 = 8 * 1024 * 1024;
const ARCHIVE_LIMIT: u64 = 1024 * 1024 * 1024;
/// Which registry agent an account came from.
const INSTALLS: &str = "acp_registry_installs_v1";
const CANCELLED: &str = "Cancelled.";
/// Agents LM Code connects to in its own way, which does more than plain ACP.
const BUILT_IN: [(&str, ProviderDriverKind); 10] = [
    ("antigravity-acp", ProviderDriverKind::Antigravity),
    ("claude-acp", ProviderDriverKind::Claude),
    ("codex-acp", ProviderDriverKind::Codex),
    ("cursor", ProviderDriverKind::Cursor),
    ("github-copilot-cli", ProviderDriverKind::Copilot),
    ("grok-build", ProviderDriverKind::Grok),
    ("kiro", ProviderDriverKind::Kiro),
    ("muse-code", ProviderDriverKind::Muse),
    ("opencode", ProviderDriverKind::OpenCode),
    ("pi-acp", ProviderDriverKind::Pi),
];

#[derive(Clone, Debug, Deserialize)]
struct Agent {
    id: String,
    name: String,
    version: String,
    #[serde(default)]
    description: String,
    website: Option<String>,
    repository: Option<String>,
    license: Option<String>,
    #[serde(default)]
    distribution: Distribution,
}

#[derive(Clone, Debug, Default, Deserialize)]
struct Distribution {
    npx: Option<Package>,
    uvx: Option<Package>,
    #[serde(default)]
    binary: BTreeMap<String, Program>,
}

#[derive(Clone, Debug, Deserialize)]
struct Package {
    package: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Deserialize)]
struct Program {
    archive: String,
    cmd: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    sha256: Option<String>,
}

/// How an agent would be started on this computer.
#[derive(Clone, Debug)]
enum Source {
    Package(&'static str, Package),
    Program(Program),
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    agent: String,
    version: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryAgent {
    id: String,
    name: String,
    version: String,
    description: String,
    website: Option<String>,
    license: Option<String>,
    /// `"npx"`, `"uvx"`, `"download"`, or empty when nothing fits this computer.
    runner: &'static str,
    /// The package, or the server the program comes from.
    from: String,
    /// Whether the registry says what the download has to contain.
    checked: bool,
    /// Why it cannot be added now.
    problem: Option<String>,
    built_in: Option<ProviderDriverKind>,
    accounts: Vec<RegistryAccount>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryAccount {
    id: String,
    name: String,
    version: String,
}

/// A name that is safe as one folder.
fn plain(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 80
        && !text.starts_with(['.', '-'])
        && !text.ends_with('.')
        && text.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+'))
}

fn https(text: &str) -> Option<reqwest::Url> {
    reqwest::Url::parse(text)
        .ok()
        .filter(|url| url.scheme() == "https" && url.host_str().is_some() && url.username().is_empty() && url.password().is_none())
}

/// Read the list. One entry that is not understood does not hide the others.
fn parse(bytes: &[u8]) -> Result<Vec<Agent>, String> {
    let index: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| "The agent registry sent something unexpected.")?;
    let entries = index["agents"].as_array().ok_or("The agent registry sent something unexpected.")?;
    let mut agents: Vec<Agent> = entries
        .iter()
        .filter_map(|entry| serde_json::from_value::<Agent>(entry.clone()).ok())
        .filter(|agent| plain(&agent.id) && plain(&agent.version) && !agent.name.trim().is_empty())
        .collect();
    agents.sort_by_key(|agent| agent.name.to_lowercase());
    Ok(agents)
}

/// The names the registry has for this computer, best first.
fn platforms() -> Vec<String> {
    let os = if cfg!(target_os = "macos") { "darwin" } else { std::env::consts::OS };
    let base = format!("{os}-{}", std::env::consts::ARCH);
    let musl = cfg!(target_env = "musl")
        || cfg!(target_os = "linux")
            && Path::new(&format!("/lib/ld-musl-{}.so.1", std::env::consts::ARCH)).exists()
            && !Path::new("/lib64/ld-linux-x86-64.so.2").exists()
            && !Path::new("/lib/ld-linux-aarch64.so.1").exists();
    match musl {
        true => vec![format!("{base}-musl"), base],
        false => vec![base],
    }
}

/// A package with one exact version, and nothing the runner could read as an option.
fn pinned(package: &str) -> bool {
    let name = package.strip_prefix('@').unwrap_or(package);
    let version = name.split_once("==").or_else(|| name.split_once('@')).map(|(_, version)| version);
    !package.starts_with('-')
        && package.len() <= 200
        && package.chars().all(|c| c.is_ascii_alphanumeric() || "@/._-+=[],".contains(c))
        && version.is_some_and(|v| v.starts_with(|c: char| c.is_ascii_digit()) && v != "latest")
}

/// Prefer a download that can be checked, then a package, then any download.
fn choose(agent: &Agent, platforms: &[String], has: &dyn Fn(&str) -> bool) -> Option<Source> {
    let program = platforms
        .iter()
        .find_map(|name| agent.distribution.binary.get(name))
        .filter(|program| https(&program.archive).is_some() && inside(&program.cmd).is_some());
    if let Some(program) = program.filter(|p| checksum(p).is_some()) {
        return Some(Source::Program(program.clone()));
    }
    let package = |name: &'static str, package: &Option<Package>| {
        package.as_ref().filter(|p| pinned(&p.package)).map(|p| Source::Package(name, p.clone()))
    };
    let (npx, uvx) = (package("npx", &agent.distribution.npx), package("uvx", &agent.distribution.uvx));
    npx.clone()
        .filter(|_| has("npx"))
        .or_else(|| uvx.clone().filter(|_| has("uvx")))
        .or_else(|| program.map(|p| Source::Program(p.clone())))
        .or(npx)
        .or(uvx)
}

fn checksum(program: &Program) -> Option<String> {
    let text = program.sha256.as_deref()?.trim().to_ascii_lowercase();
    (text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())).then_some(text)
}

/// The path of a command inside its own folder, or nothing when it leaves it.
fn inside(command: &str) -> Option<PathBuf> {
    let command = command.replace('\\', "/");
    let mut path = PathBuf::new();
    for part in Path::new(&command).components() {
        match part {
            Component::CurDir => {}
            Component::Normal(name) if !name.to_string_lossy().contains(':') => path.push(name),
            _ => return None,
        }
    }
    (path.components().next().is_some()).then_some(path)
}

fn describe(agent: &Agent, source: Option<&Source>, config: &ProviderHubConfig, installs: &HashMap<String, Installed>) -> RegistryAgent {
    let clean = |text: &str, limit: usize| text.chars().filter(|c| !c.is_control()).take(limit).collect::<String>();
    let (runner, from, checked, problem) = match source {
        None => ("", String::new(), false, Some("Not available for this computer.".to_string())),
        Some(Source::Package(runner, package)) => {
            let problem = resolve_binary(Some(runner), "").is_none().then(|| missing_runner(runner));
            // npm and PyPI check what they send against their own index.
            (*runner, package.package.clone(), true, problem)
        }
        Some(Source::Program(program)) => (
            "download",
            https(&program.archive).and_then(|url| url.host_str().map(String::from)).unwrap_or_default(),
            checksum(program).is_some(),
            None,
        ),
    };
    let link = agent.website.as_deref().or(agent.repository.as_deref());
    RegistryAgent {
        id: agent.id.clone(),
        name: clean(&agent.name, 80),
        version: agent.version.clone(),
        description: clean(&agent.description, 300),
        website: link.and_then(https).map(String::from),
        license: agent.license.as_deref().map(|l| clean(l, 60)),
        runner,
        from,
        checked,
        problem,
        built_in: BUILT_IN.iter().find(|(id, _)| *id == agent.id).map(|(_, kind)| *kind),
        accounts: config
            .instances
            .iter()
            .filter_map(|instance| {
                let installed = installs.get(&instance.id).filter(|i| i.agent == agent.id)?;
                Some(RegistryAccount {
                    id: instance.id.clone(),
                    name: instance.effective_display_name().into(),
                    version: installed.version.clone(),
                })
            })
            .collect(),
    }
}

/// Follow a redirect only to another server that may be used.
fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .user_agent("lm-code")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let host = https(attempt.url().as_str()).and_then(|url| url.host_str().map(String::from));
            match host {
                Some(host) if attempt.previous().len() < 6 && crate::enterprise::guard::download("agent_install", &host).is_ok() => attempt.follow(),
                _ => attempt.stop(),
            }
        }))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| e.to_string())
}

/// Copy a file from the internet into `out`, and return its SHA-256.
async fn fetch(
    address: &str,
    limit: u64,
    out: &mut (dyn FnMut(&[u8]) -> Result<(), String> + Send),
    cancel: &mut watch::Receiver<bool>,
    report: &(dyn Fn(Option<u64>) + Sync),
) -> Result<String, String> {
    let url = https(address).ok_or("This download has no secure address.")?;
    let host = url.host_str().unwrap_or_default().to_string();
    crate::enterprise::guard::download("agent_install", &host)?;
    let lost = |e: reqwest::Error| match e.is_connect() || e.is_timeout() {
        true => format!("Could not reach {host}. Check your connection and try again."),
        false => format!("Could not download from {host}: {}", e.without_url()),
    };
    let work = async {
        let mut response = client()?.get(url).send().await.map_err(lost)?;
        if !response.status().is_success() {
            return Err(format!("{host} answered with {}.", response.status()));
        }
        let size = response.content_length().filter(|size| *size > 0);
        let too_big = || format!("The file from {host} is larger than LM Code accepts.");
        if size.is_some_and(|size| size > limit) {
            return Err(too_big());
        }
        let (mut hash, mut done, mut shown) = (Sha256::new(), 0u64, None);
        while let Some(chunk) = response.chunk().await.map_err(lost)? {
            done += chunk.len() as u64;
            if done > limit {
                return Err(too_big());
            }
            hash.update(&chunk);
            out(&chunk)?;
            let percent = size.map(|size| (done * 100 / size).min(100));
            if percent != shown {
                shown = percent;
                report(percent);
            }
        }
        if size.is_some_and(|size| size != done) {
            return Err(format!("The download from {host} stopped early. Try again."));
        }
        Ok(format!("{:x}", hash.finalize()))
    };
    tokio::select! {
        result = work => result,
        _ = stopped(cancel) => Err(CANCELLED.into()),
    }
}

async fn stopped(cancel: &mut watch::Receiver<bool>) {
    // A sender that is gone cannot cancel any more.
    if cancel.wait_for(|stop| *stop).await.is_err() {
        std::future::pending::<()>().await
    }
}

/// The registry and when it was read.
type Known = Option<(Instant, Arc<Vec<Agent>>)>;
static LIST: LazyLock<tokio::sync::Mutex<Known>> = LazyLock::new(Default::default);

async fn agents(state: &AppState, cancel: &mut watch::Receiver<bool>) -> Result<Arc<Vec<Agent>>, String> {
    if state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is on. Turn it off to see the agent registry.".into());
    }
    let mut list = LIST.lock().await;
    if let Some((at, agents)) = &*list {
        if at.elapsed() < Duration::from_secs(600) {
            return Ok(agents.clone());
        }
    }
    let mut bytes = Vec::new();
    fetch(INDEX, INDEX_LIMIT, &mut |chunk| { bytes.extend_from_slice(chunk); Ok(()) }, cancel, &|_| {}).await?;
    let agents = Arc::new(parse(&bytes)?);
    *list = Some((Instant::now(), agents.clone()));
    Ok(agents)
}

fn folder(data: &Path) -> PathBuf {
    data.join("acp-agents")
}

/// Unpack a download into `dir` and return the program in it.
fn unpack(file: &Path, dir: &Path, command: &str) -> Result<PathBuf, String> {
    let broken = |what: &dyn std::fmt::Display| format!("The download could not be unpacked: {what}");
    let command = inside(command).ok_or("The registry names no usable program for this agent.")?;
    let mut head = [0u8; 6];
    let read = std::fs::File::open(file).and_then(|mut f| f.read(&mut head)).map_err(|e| broken(&e))?;
    let head = &head[..read];
    if head.starts_with(b"PK\x03\x04") {
        let file = std::fs::File::open(file).map_err(|e| broken(&e))?;
        zip::ZipArchive::new(file).and_then(|mut zip| zip.extract(dir)).map_err(|e| broken(&e))?;
    } else if [&b"\x1f\x8b"[..], b"BZh", b"\xfd7zXZ", b"\x28\xb5\x2f\xfd"].iter().any(|magic| head.starts_with(magic)) {
        // Windows has its own tar. Another one on the path reads `C:` as a server.
        let tar = std::env::var_os("SystemRoot").filter(|_| cfg!(windows)).map(|root| PathBuf::from(root).join("System32").join("tar.exe"));
        let tar = tar.filter(|p| p.is_file()).or_else(|| resolve_binary(Some("tar"), "")).ok_or("Install `tar` to add this agent.")?;
        let mut unpack = std::process::Command::new(tar);
        unpack.arg("-xf").arg(file).arg("-C").arg(dir).arg("--no-same-owner").stdin(std::process::Stdio::null());
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut unpack, 0x0800_0000);
        let output = unpack.output().map_err(|e| broken(&e))?;
        if !output.status.success() {
            return Err(broken(&String::from_utf8_lossy(&output.stderr).lines().next().unwrap_or("tar failed").to_string()));
        }
    } else {
        let to = dir.join(&command);
        std::fs::create_dir_all(to.parent().unwrap_or(dir)).and_then(|_| std::fs::rename(file, &to)).map_err(|e| broken(&e))?;
    }
    program(dir, &command)?;
    Ok(command)
}

/// The program, when it is a file in this folder and not a link out of it.
fn program(dir: &Path, command: &Path) -> Result<PathBuf, String> {
    let wrong = "The download does not contain the program the registry names.";
    let root = dunce::canonicalize(dir).map_err(|_| wrong)?;
    let real = dunce::canonicalize(dir.join(command)).map_err(|_| wrong)?;
    if !real.starts_with(&root) || !real.is_file() {
        return Err(wrong.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(dir.join(command))
}

async fn install_program(
    data: &Path,
    agent: &Agent,
    program_: &Program,
    cancel: &mut watch::Receiver<bool>,
    report: &(dyn Fn(&str, Option<u64>) + Sync),
) -> Result<PathBuf, String> {
    let command = inside(&program_.cmd).ok_or("The registry names no usable program for this agent.")?;
    let base = folder(data).join(&agent.id);
    let home = base.join(&agent.version);
    if let Ok(ready) = program(&home, &command) {
        return Ok(ready);
    }
    std::fs::create_dir_all(&base).map_err(|e| format!("Cannot save the agent: {e}"))?;
    // In the same folder, so the finished agent only has to be renamed.
    let stage = tempfile::Builder::new().prefix(".new-").tempdir_in(&base).map_err(|e| format!("Cannot save the agent: {e}"))?;
    let archive = stage.path().join("download");
    let mut file = std::fs::File::create_new(&archive).map_err(|e| format!("Cannot save the agent: {e}"))?;
    let actual = fetch(
        &program_.archive,
        ARCHIVE_LIMIT,
        &mut |chunk| file.write_all(chunk).map_err(|e| format!("Cannot save the agent: {e}")),
        cancel,
        &|percent| report("download", percent),
    )
    .await?;
    drop(file);
    if checksum(program_).is_some_and(|wanted| wanted != actual) {
        return Err(format!("The download of {} does not match its checksum in the registry, so it was deleted.", agent.name));
    }
    report("unpack", None);
    let (unpacked, wanted) = (stage.path().join("agent"), program_.cmd.clone());
    std::fs::create_dir(&unpacked).map_err(|e| format!("Cannot save the agent: {e}"))?;
    let target = unpacked.clone();
    tokio::task::spawn_blocking(move || unpack(&archive, &target, &wanted)).await.map_err(|e| e.to_string())??;
    if *cancel.borrow() {
        return Err(CANCELLED.into());
    }
    // Left over from an attempt that did not finish.
    let _ = std::fs::remove_dir_all(&home);
    std::fs::rename(&unpacked, &home).map_err(|e| format!("Cannot save the agent: {e}"))?;
    program(&home, &command)
}

/// Let the runner fetch the package now, where the wait can be shown, by running a
/// harmless command in its environment.
async fn fetch_package(runner: &'static str, package: &str, cancel: &mut watch::Receiver<bool>) -> Result<(), String> {
    let program = resolve_binary(Some(runner), "").ok_or_else(|| missing_runner(runner))?;
    crate::enterprise::guard::download("agent_install", if runner == "npx" { "registry.npmjs.org" } else { "pypi.org" })?;
    let mut command = tokio::process::Command::new(&program);
    match runner {
        "npx" => command.args(["--yes", "--package", package, "--", "node", "--version"]),
        _ => command.args(["--from", package, "python", "--version"]),
    };
    if let Some(path) = path_with(&program) {
        command.env("PATH", path);
    }
    command.stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::select! {
        output = tokio::time::timeout(Duration::from_secs(600), command.output()) => output
            .map_err(|_| format!("{runner} took too long to download {package}."))?
            .map_err(|e| format!("Could not start {runner}: {e}"))?,
        _ = stopped(cancel) => return Err(CANCELLED.into()),
    };
    if output.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&output.stderr);
    let line = text.lines().map(str::trim).find(|l| !l.is_empty() && !l.contains("npm warn")).unwrap_or("no details");
    Err(format!("{runner} could not download {package}: {}", line.chars().take(300).collect::<String>()))
}

/// Delete downloaded agents that no account uses.
pub(super) fn sweep(data: &Path, config: &ProviderHubConfig) {
    let used = |dir: &Path| config.instances.iter().any(|i| Path::new(&i.binary_path).starts_with(dir));
    for agent in std::fs::read_dir(folder(data)).into_iter().flatten().flatten() {
        for version in std::fs::read_dir(agent.path()).into_iter().flatten().flatten() {
            if !version.file_name().to_string_lossy().starts_with('.') && !used(&version.path()) {
                let _ = std::fs::remove_dir_all(version.path());
            }
        }
        // Only goes when it is empty.
        let _ = std::fs::remove_dir(agent.path());
    }
}

static RUNNING: LazyLock<Mutex<HashMap<String, watch::Sender<bool>>>> = LazyLock::new(Default::default);

/// Something the user can cancel, by the ID the window gave it.
struct Task(String);

impl Task {
    fn start(id: &str) -> Result<(Self, watch::Receiver<bool>), String> {
        let (stop, stopped) = watch::channel(false);
        let mut running = RUNNING.lock().map_err(|e| e.to_string())?;
        if id.is_empty() || id.len() > 80 || running.contains_key(id) {
            return Err("This is already running.".into());
        }
        running.insert(id.into(), stop);
        Ok((Self(id.into()), stopped))
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        if let Ok(mut running) = RUNNING.lock() {
            running.remove(&self.0);
        }
    }
}

#[tauri::command]
pub fn acp_registry_cancel(id: String) -> Result<(), String> {
    if let Some(stop) = RUNNING.lock().map_err(|e| e.to_string())?.get(&id) {
        let _ = stop.send(true);
    }
    Ok(())
}

#[tauri::command]
pub async fn acp_registry_agents(state: State<'_, AppState>) -> Result<Vec<RegistryAgent>, String> {
    let (_stop, mut cancel) = watch::channel(false);
    let agents = agents(&state, &mut cancel).await?;
    let (config, installs) = {
        let store = state.database()?;
        (load_config(&store, Some(&state.vault))?, store.setting::<HashMap<String, Installed>>(INSTALLS)?)
    };
    let platforms = platforms();
    let has = |name: &str| resolve_binary(Some(name), "").is_some();
    Ok(agents.iter().map(|agent| describe(agent, choose(agent, &platforms, &has).as_ref(), &config, &installs)).collect())
}

/// Get an agent and add an account for it, or give an account the current version.
#[tauri::command]
pub async fn acp_registry_install(
    app: AppHandle,
    state: State<'_, AppState>,
    task: String,
    agent_id: String,
    instance_id: Option<String>,
) -> Result<ProviderHubSnapshot, String> {
    let (_task, mut cancel) = Task::start(&task)?;
    let report = |phase: &str, percent: Option<u64>| {
        let _ = app.emit("acp-registry", json!({ "id": task, "phase": phase, "percent": percent }));
    };
    let agents = agents(&state, &mut cancel).await?;
    let agent = agents.iter().find(|a| a.id == agent_id).ok_or("The registry no longer lists this agent.")?;
    let config = load_config(&*state.database()?, Some(&state.vault))?;
    let current = match &instance_id {
        Some(id) => Some(config.instance(id).filter(|i| i.driver == ProviderDriverKind::Acp).cloned().ok_or("This account no longer exists.")?),
        None => None,
    };
    let has = |name: &str| resolve_binary(Some(name), "").is_some();
    let source = choose(agent, &platforms(), &has).ok_or("This agent is not available for this computer.")?;
    // An organization that does not allow custom agents gets no download either.
    let probe = current.clone().unwrap_or_else(|| ProviderInstanceConfig::default_for(ProviderDriverKind::Acp, true));
    crate::enterprise::agent::acp_discovery(&probe, &[], &resolve_probe_cwd(&state))?;
    // The version before the current one can go now that nothing starts it.
    sweep(&state.data_dir, &config);
    let (binary, args, env) = match &source {
        Source::Package(runner, package) => {
            report("package", None);
            fetch_package(runner, &package.package, &mut cancel).await?;
            let start = (*runner == "npx").then(|| "--yes".to_string()).into_iter().chain([package.package.clone()]);
            (runner.to_string(), start.chain(package.args.iter().cloned()).collect::<Vec<_>>(), &package.env)
        }
        Source::Program(program) => {
            let path = install_program(&state.data_dir, agent, program, &mut cancel, &report).await?;
            (path.to_string_lossy().into_owned(), program.args.clone(), &program.env)
        }
    };
    report("connect", None);
    let mut instance = match current {
        Some(instance) => instance,
        None => {
            let input = CreateProviderInstanceInput {
                launch_args: args.clone(),
                driver: ProviderDriverKind::Acp,
                id: None,
                display_name: agent.name.clone(),
                binary_path: binary.clone(),
                home_path: String::new(),
                shadow_home_path: String::new(),
                enabled: Some(true),
            };
            create_instance_async(&state, input).await?.1
        }
    };
    instance.binary_path = binary;
    instance.launch_args = args;
    for (name, value) in env {
        match instance.env.iter_mut().find(|v| &v.name == name) {
            Some(own) if own.sensitive => {}
            Some(own) => own.value = value.clone(),
            None => instance.env.push(ProviderEnvVar { name: name.clone(), value: value.clone(), sensitive: false, has_value: true }),
        }
    }
    let id = instance.id.clone();
    let saved = upsert_instance_async(&state, instance).await?;
    {
        let store = state.database()?;
        let mut installs = store.setting::<HashMap<String, Installed>>(INSTALLS)?;
        installs.retain(|id, _| saved.instance(id).is_some());
        installs.insert(id.clone(), Installed { agent: agent.id.clone(), version: agent.version.clone() });
        store.save_setting(INSTALLS, &installs)?;
    }
    changed_account(&state, &app, saved, &id).await
}

/// Sign in to an ACP agent in one of the ways it offers. The answer says what to do
/// next, and is empty when the agent has signed in.
#[tauri::command]
pub async fn acp_sign_in(state: State<'_, AppState>, task: String, instance_id: String, method: String) -> Result<String, String> {
    let (_task, cancel) = Task::start(&task)?;
    let find = |state: &AppState| {
        load_config(&*state.database()?, Some(&state.vault))?
            .instance(&instance_id)
            .filter(|i| i.driver == ProviderDriverKind::Acp)
            .cloned()
            .ok_or_else(|| "This account no longer exists.".to_string())
    };
    let instance = find(&state)?;
    let env = resolve_instance_env_async(&instance, Some(state.vault.clone())).await;
    match sign_in(&instance, &env, &resolve_probe_cwd(&state), &method, cancel).await? {
        Some(mut command) => {
            // Values from the vault never go into the arguments of a terminal.
            let shown = resolve_instance_env_async(&instance, None).await;
            command.env_vars = shown.into_iter().chain(command.env_vars).collect();
            launch_in_terminal(&command)
        }
        None => {
            // Read again: the account may have been edited in the meantime.
            let mut instance = find(&state)?;
            instance.sign_in = method;
            upsert_instance_async(&state, instance).await?;
            Ok(String::new())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(distribution: serde_json::Value) -> Agent {
        serde_json::from_value(json!({"id":"a","name":"A","version":"1.0.0","distribution":distribution})).unwrap()
    }

    fn picks(agent: &Agent, runners: &[&str]) -> String {
        match choose(agent, &["linux-x86_64".into()], &|name| runners.contains(&name)) {
            Some(Source::Package(runner, _)) => runner.into(),
            Some(Source::Program(_)) => "download".into(),
            None => "nothing".into(),
        }
    }

    #[test]
    fn one_unreadable_entry_does_not_hide_the_others() {
        let list = parse(json!({"agents":[
            {"id":"z","name":"Zed agent","version":"1.0.0","distribution":{}},
            {"id":"../up","name":"Bad","version":"1"},
            {"id":"b","name":"Bad","version":"../1"},
            {"id":"c","version":7},
            {"id":"amp-acp","name":"amp","version":"0.1.0+build.2","distribution":{"npx":{"package":"amp@1.0.0"}},"new":{"field":1}},
        ]}).to_string().as_bytes()).unwrap();
        assert_eq!(list.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["amp-acp", "z"]);
        assert!(parse(b"<html>").is_err() && parse(b"{}").is_err());
    }

    #[test]
    fn a_checked_download_comes_before_a_package() {
        let hash = "a".repeat(64);
        let program = |sum: Option<&str>| json!({"linux-x86_64":{"archive":"https://example.com/a.tar.gz","cmd":"./a","sha256":sum}});
        let npx = json!({"package":"a@1.0.0"});
        let both = agent(json!({"binary":program(Some(&hash)),"npx":npx}));
        assert_eq!(picks(&both, &["npx"]), "download");
        let unchecked = agent(json!({"binary":program(None),"npx":npx}));
        assert_eq!(picks(&unchecked, &["npx"]), "npx");
        assert_eq!(picks(&unchecked, &[]), "download");
        let uvx = agent(json!({"npx":npx,"uvx":{"package":"a==1.0.0"}}));
        assert_eq!(picks(&uvx, &["uvx"]), "uvx");
        // Still listed, so the page can say what to install.
        assert_eq!(picks(&uvx, &[]), "npx");
        assert_eq!(picks(&agent(json!({"binary":{"darwin-aarch64":{"archive":"https://e.com/a","cmd":"a"}}})), &["npx"]), "nothing");
    }

    #[test]
    fn unsafe_entries_are_never_offered() {
        for package in ["--call=sh", "a", "a@latest", "a@^1.0.0", "a@1.0.0 && x", "git+https://e.com/a", "@scope/a"] {
            assert!(!pinned(package), "{package}");
        }
        for package in ["a@1.0.0", "@scope/a@2.18.0-beta.1", "fast-agent-acp==0.10.66", "a[extra]==1.0"] {
            assert!(pinned(package), "{package}");
        }
        for (archive, cmd) in [("http://e.com/a", "a"), ("https://user:x@e.com/a", "a"), ("https://e.com/a", "../a"), ("https://e.com/a", "/bin/sh"), ("https://e.com/a", "C:\\a.exe"), ("https://e.com/a", ".")] {
            let entry = agent(json!({"binary":{"linux-x86_64":{"archive":archive,"cmd":cmd}}}));
            assert_eq!(picks(&entry, &[]), "nothing", "{archive} {cmd}");
        }
        assert_eq!(inside("./dist\\bin/a.exe"), Some(PathBuf::from("dist/bin/a.exe")));
    }

    #[cfg(unix)]
    #[test]
    fn archives_and_plain_programs_become_one_runnable_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source/bin");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("a"), "#!/bin/sh\n").unwrap();
        std::os::unix::fs::symlink("/bin/sh", source.join("out")).unwrap();
        let tar = dir.path().join("download.any");
        let done = std::process::Command::new("tar").arg("-czf").arg(&tar).arg("-C").arg(dir.path().join("source")).arg("bin").status().unwrap();
        assert!(done.success());
        let into = |name: &str| { let to = dir.path().join(name); std::fs::create_dir(&to).unwrap(); to };
        let to = into("tar");
        let found = unpack(&tar, &to, "./bin/a").unwrap();
        assert_eq!(std::fs::metadata(to.join(found)).unwrap().permissions().mode() & 0o111, 0o111);
        assert!(unpack(&tar, &into("missing"), "./bin/b").is_err());
        assert!(unpack(&tar, &into("link"), "./bin/out").unwrap_err().contains("does not contain"));

        let zip = dir.path().join("download.zip");
        let mut writer = zip::ZipWriter::new(std::fs::File::create(&zip).unwrap());
        writer.start_file("bin/a", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(b"#!/bin/sh\n").unwrap();
        writer.finish().unwrap();
        assert!(unpack(&zip, &into("zip"), "bin/a").is_ok());

        let raw = dir.path().join("raw");
        std::fs::write(&raw, b"\x7fELF program").unwrap();
        let to = into("raw-dir");
        assert_eq!(unpack(&raw, &to, "./tool").unwrap(), PathBuf::from("tool"));
        assert!(to.join("tool").is_file());
    }

    #[test]
    fn only_unused_downloads_are_deleted() {
        let dir = tempfile::tempdir().unwrap();
        for path in ["goose/1.0.0", "goose/2.0.0", "amp/1.0.0"] {
            std::fs::create_dir_all(folder(dir.path()).join(path)).unwrap();
        }
        let mut instance = ProviderInstanceConfig::default_for(ProviderDriverKind::Acp, true);
        instance.binary_path = folder(dir.path()).join("goose/2.0.0/goose").to_string_lossy().into_owned();
        let config = ProviderHubConfig { instances: vec![instance], ..Default::default() };
        sweep(dir.path(), &config);
        let left = |path: &str| folder(dir.path()).join(path).exists();
        assert!(left("goose/2.0.0") && !left("goose/1.0.0") && !left("amp"));
    }

    #[test]
    fn a_task_can_be_cancelled_once_and_runs_once() {
        let (task, stopped) = Task::start("acp-registry-test").unwrap();
        assert!(Task::start("acp-registry-test").is_err());
        acp_registry_cancel("acp-registry-test".into()).unwrap();
        assert!(*stopped.borrow());
        drop(task);
        assert!(Task::start("acp-registry-test").is_ok());
    }

    #[tokio::test]
    async fn an_organization_decides_where_agents_come_from() {
        let _policy = crate::enterprise::testing::Managed::with(json!({
            "schema":"lmcode.policy/1","tools":{"blockedHosts":["agents.example"]}
        }));
        let (_stop, mut cancel) = watch::channel(false);
        let error = fetch("https://agents.example/a.tar.gz", 10, &mut |_| Ok(()), &mut cancel, &|_| {}).await.unwrap_err();
        assert!(error.contains("organization"), "{error}");
    }

    /// Reads the real list and downloads one small agent. It starts nothing.
    #[tokio::test]
    #[ignore = "uses the internet"]
    async fn the_live_registry_can_be_read_and_downloaded() {
        let (_stop, mut cancel) = watch::channel(false);
        let mut bytes = Vec::new();
        fetch(INDEX, INDEX_LIMIT, &mut |c| { bytes.extend_from_slice(c); Ok(()) }, &mut cancel, &|_| {}).await.unwrap();
        let list = parse(&bytes).unwrap();
        assert!(list.len() > 20, "{}", list.len());
        for (id, _) in BUILT_IN {
            assert!(list.iter().any(|a| a.id == id), "{id}");
        }
        let usable = list.iter().filter(|a| choose(a, &platforms(), &|_| true).is_some()).count();
        assert!(usable > 20, "{usable} of {}", list.len());
        // The smallest one with a checksum.
        let small = list.iter().find(|a| a.id == "poolside").unwrap();
        let Some(Source::Program(program)) = choose(small, &platforms(), &|_| false) else { panic!("no download") };
        let dir = tempfile::tempdir().unwrap();
        let path = install_program(dir.path(), small, &program, &mut cancel, &|_, _| {}).await.unwrap();
        assert!(path.is_file());
        let mut wrong = program.clone();
        wrong.sha256 = Some("0".repeat(64));
        let mut other = small.clone();
        other.version = "0.0.0".into();
        let error = install_program(dir.path(), &other, &wrong, &mut cancel, &|_, _| {}).await.unwrap_err();
        assert!(error.contains("checksum"), "{error}");
        assert!(!folder(dir.path()).join("poolside/0.0.0").exists());
    }
}
