//! Reaches another computer through SSH: the page of LM Code there, and the
//! ports of programs that run on it. The system's own `ssh` does the work, with
//! the keys, aliases and known hosts the person already has.
use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::Mutex, time::Duration};
use tauri::Emitter;
use tokio::sync::watch;

type R<T> = Result<T, String>;
const KEY: &str = "tunnels_v1";
/// Where LM Code listens on the other computer, unless it was changed there.
const PAGE: u16 = 47832;
const AGAIN: Duration = Duration::from_secs(8);
/// Signing in can need a touch of a security key.
const PATIENCE: Duration = Duration::from_secs(45);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tunnel {
    id: String,
    name: String,
    /// `me@studio`, an address, or a name from the SSH configuration.
    host: String,
    page: u16,
    /// The port here. It stays the same, so the browser stays signed in.
    local: u16,
    /// Reached here under the same numbers.
    ports: Vec<u16>,
    /// Connects when LM Code starts.
    #[serde(default)]
    always: bool,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct State {
    /// `off`, `connecting`, `on` or `waiting`.
    state: &'static str,
    problem: Option<String>,
}
struct Open {
    state: State,
    stop: watch::Sender<bool>,
}
static OPEN: Mutex<Option<HashMap<String, Open>>> = Mutex::new(None);

fn open<T>(f: impl FnOnce(&mut HashMap<String, Open>) -> T) -> T {
    f(OPEN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}
fn tell() {
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        let _ = app.emit("tunnels-changed", ());
    }
}
fn checked_host(text: &str) -> R<String> {
    let host = text.trim();
    // A name that starts with a dash would be an option of ssh.
    let plain = !host.is_empty() && host.len() <= 255 && !host.starts_with('-') && host.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-@:[]%+".contains(&c));
    plain.then(|| host.to_string()).ok_or_else(|| "Write it as you would after ssh, such as me@studio or a name from your SSH configuration.".into())
}
fn arguments(tunnel: &Tunnel) -> Vec<String> {
    let mut list: Vec<String> = ["-N", "-T", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", "-o", "ClearAllForwardings=no"].map(String::from).into();
    for (here, there) in std::iter::once((tunnel.local, tunnel.page)).chain(tunnel.ports.iter().map(|port| (*port, *port))) {
        // Only this computer may use them, and only what listens on the other one itself.
        list.extend(["-L".into(), format!("127.0.0.1:{here}:127.0.0.1:{there}")]);
    }
    let (host, port) = address(&tunnel.host);
    if let Some(port) = port {
        list.extend(["-p".into(), port.to_string()]);
    }
    list.extend(["--".into(), host.to_string()]);
    list
}
/// `me@studio:2222` names a port, `fe80::1` does not.
fn address(host: &str) -> (&str, Option<u16>) {
    match host.rsplit_once(':') {
        Some((name, port)) if !name.is_empty() && (!name.contains(':') || name.ends_with(']')) => match port.parse() {
            Ok(port) => (name, Some(port)),
            Err(_) => (host, None),
        },
        _ => (host, None),
    }
}
/// What ssh said, in words that help.
fn reason(said: &str, host: &str) -> String {
    let line = said.lines().map(str::trim).rfind(|line| !line.is_empty() && !line.starts_with("Warning:")).unwrap_or_default();
    if said.contains("Permission denied") || said.contains("Host key verification failed") || said.contains("Too many authentication failures") {
        let (name, port) = address(host);
        return format!("SSH needs you once. Run in a terminal: ssh {}{name}", port.map(|port| format!("-p {port} ")).unwrap_or_default());
    }
    if said.contains("Address already in use") || said.contains("cannot listen to port") {
        return "A port is used by another program here. Remove it, or stop that program.".into();
    }
    if line.is_empty() { "SSH ended without a reason.".into() } else { line.chars().take(240).collect() }
}

/// Runs until it ends or is told to stop.
async fn connect(program: &Path, tunnel: &Tunnel, stop: &mut watch::Receiver<bool>, ready: impl Fn()) -> R<()> {
    use tokio::io::AsyncReadExt;
    let mut command = tokio::process::Command::new(program);
    command.args(arguments(tunnel)).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    if let Some(path) = crate::provider_hub::process::path_with(program) {
        command.env("PATH", path);
    }
    // It ends with LM Code, also when LM Code is killed.
    let mut child = crate::execution::managed_spawn(command).map_err(|error| format!("SSH could not start: {error}"))?;
    let mut words = child.stderr().take();
    let said = tokio::spawn(async move {
        let mut text = Vec::new();
        if let Some(stream) = words.as_mut() {
            let _ = stream.take(16 * 1024).read_to_end(&mut text).await;
        }
        String::from_utf8_lossy(&text).into_owned()
    });
    let begun = tokio::time::Instant::now();
    let mut there = false;
    loop {
        tokio::select! {
            _ = stop.changed() => {
                let _ = child.start_kill();
                let _ = child.wait().await;
                return Ok(());
            }
            ended = child.wait() => {
                let _ = ended;
                return Err(reason(&said.await.unwrap_or_default(), &tunnel.host));
            }
            () = tokio::time::sleep(Duration::from_millis(250)), if !there => {
                // The port opens once ssh is signed in.
                if tokio::net::TcpStream::connect(("127.0.0.1", tunnel.local)).await.is_ok() {
                    there = true;
                    ready();
                } else if begun.elapsed() > PATIENCE {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                    return Err("The other computer did not answer.".into());
                }
            }
        }
    }
}
fn set(id: &str, state: &'static str, problem: Option<String>) {
    open(|all| if let Some(one) = all.get_mut(id) { one.state = State { state, problem } });
    tell();
}
/// Keeps a tunnel open, also when the network was gone for a while.
fn begin(program: PathBuf, tunnel: Tunnel) {
    let (stop, mut stopped) = watch::channel(false);
    let id = tunnel.id.clone();
    let before = open(|all| all.insert(id.clone(), Open { state: State { state: "connecting", problem: None }, stop }));
    if let Some(before) = before {
        let _ = before.stop.send(true);
    }
    tell();
    tauri::async_runtime::spawn(async move {
        let worked = std::sync::atomic::AtomicBool::new(false);
        while !*stopped.borrow() {
            let result = connect(&program, &tunnel, &mut stopped, || { worked.store(true, std::sync::atomic::Ordering::Release); set(&id, "on", None) }).await;
            if *stopped.borrow() {
                break;
            }
            let problem = result.err();
            // Something that never worked needs the person, not another try.
            if !worked.load(std::sync::atomic::Ordering::Acquire) {
                set(&id, "off", problem);
                return;
            }
            set(&id, "waiting", problem);
            tokio::select! { _ = stopped.changed() => break, () = tokio::time::sleep(AGAIN) => {} }
        }
    });
}
fn end(id: &str) {
    if let Some(one) = open(|all| all.remove(id)) {
        let _ = one.stop.send(true);
    }
    tell();
}
fn free_port() -> R<u16> {
    std::net::TcpListener::bind(("127.0.0.1", 0)).and_then(|listener| listener.local_addr()).map(|at| at.port()).map_err(|error| error.to_string())
}
fn program() -> R<PathBuf> {
    crate::provider_hub::process::resolve_binary(Some("ssh"), "").ok_or_else(|| "Install an SSH client first.".into())
}
fn allowed(state: &AppState) -> R<()> {
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::Terminal)?;
    if state.database()?.setting::<bool>("offline_mode")? { Err("Offline mode is on. Turn it off to reach another computer.".into()) } else { Ok(()) }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Wish {
    host: Option<String>,
    name: Option<String>,
    page: Option<u16>,
    ports: Option<Vec<u16>>,
    always: Option<bool>,
}
fn view(all: &[Tunnel]) -> Value {
    let list: Vec<_> = all.iter().map(|tunnel| {
        let state = open(|open| open.get(&tunnel.id).map(|one| one.state.clone())).unwrap_or(State { state: "off", problem: None });
        let mut row = json!(tunnel);
        row["url"] = json!(format!("http://localhost:{}/", tunnel.local));
        row["state"] = json!(state.state);
        row["problem"] = json!(state.problem);
        row
    }).collect();
    json!(list)
}
fn change(state: &AppState, id: &str, wish: Wish) -> R<Vec<Tunnel>> {
    let db = state.database()?;
    let mut all: Vec<Tunnel> = db.setting(KEY)?;
    if id.is_empty() {
        let host = checked_host(wish.host.as_deref().unwrap_or_default())?;
        if all.len() >= 30 {
            return Err("Remove a computer first.".into());
        }
        let name = host.rsplit('@').next().unwrap_or(&host).to_string();
        all.push(Tunnel { id: uuid::Uuid::new_v4().to_string(), name, host, page: PAGE, local: free_port()?, ports: vec![], always: false });
    } else {
        let one = all.iter_mut().find(|one| one.id == id).ok_or("This computer is no longer in the list.")?;
        if let Some(name) = wish.name.map(|name| name.trim().chars().take(60).collect::<String>()).filter(|name| !name.is_empty()) {
            one.name = name;
        }
        if let Some(host) = wish.host {
            one.host = checked_host(&host)?;
        }
        one.always = wish.always.unwrap_or(one.always);
        one.page = wish.page.filter(|port| *port > 0).unwrap_or(one.page);
        if let Some(mut ports) = wish.ports {
            ports.sort_unstable();
            ports.dedup();
            if ports.len() > 20 || ports.iter().any(|port| *port < 1024 || *port == one.local) {
                return Err("Use up to 20 ports from 1024 to 65535.".into());
            }
            one.ports = ports;
        }
    }
    db.save_setting(KEY, &all)?;
    Ok(all)
}

#[tauri::command]
pub async fn tunnels(state: tauri::State<'_, AppState>, action: String, id: Option<String>, wish: Option<Wish>) -> R<Value> {
    act(&state, &action, id.as_deref().unwrap_or_default(), wish.unwrap_or_default())
}
fn act(state: &AppState, action: &str, id: &str, wish: Wish) -> R<Value> {
    let find = |all: &[Tunnel]| all.iter().find(|one| one.id == id).cloned().ok_or("This computer is no longer in the list.".to_string());
    let all = match action {
        "list" => state.database()?.setting::<Vec<Tunnel>>(KEY)?,
        "save" => {
            let running = !id.is_empty() && open(|all| all.get(id).is_some_and(|one| one.state.state != "off"));
            let anew = wish.ports.is_some() || wish.page.is_some() || wish.host.is_some();
            let all = change(state, id, wish)?;
            // The new ports count from now on.
            if running && anew {
                begin(program()?, find(&all)?);
            }
            all
        }
        "open" => {
            allowed(state)?;
            let all = state.database()?.setting::<Vec<Tunnel>>(KEY)?;
            let program = program()?;
            let (one, all) = with_free_port(state, all, id)?;
            begin(program, one);
            all
        }
        "close" => {
            end(id);
            state.database()?.setting(KEY)?
        }
        "remove" => {
            end(id);
            let db = state.database()?;
            let mut all: Vec<Tunnel> = db.setting(KEY)?;
            all.retain(|one| one.id != id);
            db.save_setting(KEY, &all)?;
            all
        }
        _ => return Err("Unknown action.".into()),
    };
    Ok(view(&all))
}
/// Another program may have taken the port in the meantime.
fn with_free_port(state: &AppState, mut all: Vec<Tunnel>, id: &str) -> R<(Tunnel, Vec<Tunnel>)> {
    let one = all.iter_mut().find(|one| one.id == id).ok_or("This computer is no longer in the list.")?;
    let open_here = open(|open| open.get(id).is_some_and(|open| open.state.state != "off"));
    if !open_here && std::net::TcpListener::bind(("127.0.0.1", one.local)).is_err() {
        one.local = free_port()?;
    }
    let one = one.clone();
    state.database()?.save_setting(KEY, &all)?;
    Ok((one, all))
}
/// Opens the ones that should always be there.
pub fn start(state: &AppState) {
    let Ok(all) = state.database().and_then(|db| db.setting::<Vec<Tunnel>>(KEY)) else { return };
    let wanted: Vec<_> = all.iter().filter(|one| one.always).map(|one| one.id.clone()).collect();
    if wanted.is_empty() || allowed(state).is_err() {
        return;
    }
    let Ok(program) = program() else { return };
    let mut all = all;
    for id in wanted {
        let Ok((one, now)) = with_free_port(state, all.clone(), &id) else { continue };
        all = now;
        begin(program.clone(), one);
    }
}
/// No ssh outlives the app.
pub fn stop() {
    for (_, one) in open(std::mem::take) {
        let _ = one.stop.send(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tunnel(host: &str) -> Tunnel {
        Tunnel { id: "t".into(), name: "Studio".into(), host: host.into(), page: PAGE, local: free_port().unwrap(), ports: vec![3000], always: false }
    }

    #[test]
    fn a_host_is_never_an_option() {
        for good in ["studio", "me@studio.local", "me@[fe80::1%eth0]", "10.0.0.4", "me@host:2222"] {
            assert!(checked_host(good).is_ok(), "{good}");
        }
        for bad in ["", "-oProxyCommand=x", "a b", "a;b", "$(x)", "a\nb"] {
            assert!(checked_host(bad).is_err(), "{bad}");
        }
        let list = arguments(&tunnel("me@studio:2222"));
        assert_eq!(&list[list.len() - 4..], ["-p", "2222", "--", "me@studio"]);
        assert_eq!((address("fe80::1"), address("me@[fe80::1]:22"), address("studio")), (("fe80::1", None), ("me@[fe80::1]", Some(22)), ("studio", None)));
        let list = arguments(&tunnel("me@studio"));
        assert_eq!(&list[list.len() - 2..], ["--", "me@studio"]);
        assert!(list.contains(&"127.0.0.1:3000:127.0.0.1:3000".to_string()) && list.contains(&"BatchMode=yes".to_string()));
        assert_eq!(reason("me@studio: Permission denied (publickey).", "me@studio"), "SSH needs you once. Run in a terminal: ssh me@studio");
        assert_eq!(reason("Host key verification failed.", "studio:2222"), "SSH needs you once. Run in a terminal: ssh -p 2222 studio");
        assert_eq!(reason("Warning: added\nssh: connect to host studio port 22: No route to host\n", "studio"), "ssh: connect to host studio port 22: No route to host");
    }

    #[test]
    fn a_computer_keeps_its_port_and_ports_are_checked() {
        let temp = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(temp.path());
        let list = act(&state, "save", "", Wish { host: Some("me@studio".into()), ..Default::default() }).unwrap();
        let (id, url) = (list[0]["id"].as_str().unwrap().to_string(), list[0]["url"].clone());
        assert_eq!((list[0]["name"].as_str(), list[0]["state"].as_str()), (Some("studio"), Some("off")));
        assert!(act(&state, "save", &id, Wish { ports: Some(vec![80]), ..Default::default() }).is_err());
        let list = act(&state, "save", &id, Wish { ports: Some(vec![5173, 3000, 3000]), name: Some(" Studio ".into()), ..Default::default() }).unwrap();
        assert_eq!((&list[0]["ports"], &list[0]["name"], &list[0]["url"]), (&json!([3000, 5173]), &json!("Studio"), &url));
        assert!(act(&state, "open", "gone", Wish::default()).is_err());
        // A port that something else took is changed for another one, and only then.
        let all: Vec<Tunnel> = state.database().unwrap().setting(KEY).unwrap();
        assert_eq!(with_free_port(&state, all.clone(), &id).unwrap().0, all[0]);
        let _taken = std::net::TcpListener::bind(("127.0.0.1", all[0].local)).unwrap();
        let (one, _) = with_free_port(&state, all.clone(), &id).unwrap();
        assert_ne!(one.local, all[0].local);
        assert_eq!(act(&state, "list", "", Wish::default()).unwrap()[0]["local"], one.local);
        assert_eq!(act(&state, "remove", &id, Wish::default()).unwrap(), json!([]));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn it_is_there_once_the_port_opens_and_says_why_not() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let fake = |text: &str| { let path = temp.path().join("ssh"); std::fs::write(&path, format!("#!/bin/sh\n{text}\n")).unwrap(); std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap(); path };
        let one = tunnel("me@studio");
        let (stop, mut stopped) = watch::channel(false);
        let program = fake("echo 'me@studio: Permission denied (publickey).' >&2; exit 255");
        assert!(connect(&program, &one, &mut stopped, || panic!("not there")).await.unwrap_err().contains("ssh me@studio"));

        // The listener stands for what ssh opens after the sign-in.
        let program = fake("exec sleep 30");
        let later = one.clone();
        let listener = tokio::spawn(async move { tokio::time::sleep(Duration::from_millis(400)).await; tokio::net::TcpListener::bind(("127.0.0.1", later.local)).await.unwrap() });
        let ready = std::sync::atomic::AtomicBool::new(false);
        let begun = std::time::Instant::now();
        tokio::join!(
            async { connect(&program, &one, &mut stopped, || ready.store(true, std::sync::atomic::Ordering::Release)).await.unwrap() },
            async { while !ready.load(std::sync::atomic::Ordering::Acquire) { tokio::time::sleep(Duration::from_millis(20)).await; } stop.send(true).unwrap(); },
        );
        assert!(begun.elapsed() < Duration::from_secs(10), "stopping ends ssh");
        drop(listener.await);
    }
}
