//! LM Code for a phone or another browser: a small page with the threads. It is
//! off until the user turns it on, and a device gets in only with a link made
//! here, once. Files, settings and terminals are not reachable through it.
use crate::{
    small_http::{self, Bad, Raw},
    store::{now, Store},
    workspace_ui as ws, AppState,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    LazyLock, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

mod apps;
pub mod push;
mod tailnet;

type R<T> = Result<T, String>;
const KEY: &str = "sharing_v1";
const COOKIE: &str = "lmcode_session";
const PORT: u16 = 47832;
const DAY: i64 = 24 * 60 * 60 * 1000;
/// A device that stays away longer has to be paired again.
const IDLE: i64 = 30 * DAY;
const INVITE: i64 = 10 * 60 * 1000;
const BODY: usize = 256 * 1024;
const ICON: &[u8] = include_bytes!("../icons/128x128.png");

/// What a device may do. Each one includes the ones before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Read threads.
    Read,
    /// Also suggest messages. The person here decides whether one is sent.
    Suggest,
    /// Also write in them, start new ones and stop them.
    Write,
    /// Also allow what an agent asks for.
    Approve,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    id: String,
    /// Only a hash is kept, so a copy of the database opens nothing.
    hash: String,
    name: String,
    scope: Scope,
    created_at: i64,
    last_seen: i64,
    /// A guest: the only thread it sees, and when that ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    only: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    until: Option<i64>,
    /// Nothing is answered until the person says yes on this computer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    waiting: bool,
    /// A program with a key, which opens `/mcp` and nothing else.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    app: bool,
}
impl Session {
    fn reaches(&self, thread: &str) -> bool {
        self.only.as_deref().is_none_or(|only| only == thread)
    }
}
/// A message a guest would like to see sent.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Suggestion {
    id: String,
    thread: String,
    from: String,
    text: String,
    at: i64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Book {
    on: bool,
    /// Also for other devices, not only for browsers on this computer.
    network: bool,
    port: u16,
    /// A link alone is not enough. Each new device is allowed by hand.
    confirm: bool,
    sessions: Vec<Session>,
    suggestions: Vec<Suggestion>,
}
impl Default for Book {
    fn default() -> Self {
        Self { on: false, network: true, port: PORT, confirm: false, sessions: Vec::new(), suggestions: Vec::new() }
    }
}
impl Book {
    fn expire(&mut self, time: i64) {
        self.sessions.retain(|session| time - session.last_seen < IDLE && session.until.is_none_or(|until| time < until));
    }
}
struct Invite {
    hash: String,
    scope: Scope,
    until: i64,
    guest: Option<Guest>,
}
#[derive(Clone)]
struct Guest {
    thread: String,
    name: String,
    /// How long they stay once they opened the link.
    lasts: i64,
}
/// Links live only as long as the app. They are gone after a restart.
static INVITES: Mutex<Vec<Invite>> = Mutex::new(Vec::new());
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();
/// Grows whenever a device loses access or sharing stops, so open connections end.
static AGE: AtomicU64 = AtomicU64::new(0);
static STATE: Mutex<(Option<SocketAddr>, Option<String>)> = Mutex::new((None, None));
/// Messages from a device that were not sent, and why, by thread.
static PROBLEMS: Mutex<Option<HashMap<String, Value>>> = Mutex::new(None);
static CHANGES: LazyLock<tokio::sync::broadcast::Sender<()>> = LazyLock::new(|| tokio::sync::broadcast::channel(32).0);

/// Something in a thread or a run changed. Costs nothing while nobody listens.
pub fn changed() {
    if CHANGES.receiver_count() > 0 {
        let _ = CHANGES.send(());
    }
}
fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}
fn token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}
fn hash(token: &str) -> String {
    sha2::Sha256::digest(token.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}
fn change<T>(state: &AppState, f: impl FnOnce(&mut Book) -> R<T>) -> R<T> {
    let db = state.database()?;
    let mut book = db.setting::<Book>(KEY)?;
    let out = f(&mut book)?;
    db.save_setting(KEY, &book)?;
    Ok(out)
}

/* The settings page ------------------------------------------------------ */

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Address {
    url: String,
    /// `https`, `network`, `here`, or `tailscale`, which encrypts by itself.
    kind: &'static str,
}
/// Only devices nearby, or in the same private network, may connect at all.
fn private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local() || tailscale(ip),
        IpAddr::V6(ip) => ip.to_ipv4_mapped().map_or_else(|| ip.is_loopback() || (ip.segments()[0] & 0xfe00) == 0xfc00 || (ip.segments()[0] & 0xffc0) == 0xfe80, |ip| private(IpAddr::V4(ip))),
    }
}
fn tailscale(ip: std::net::Ipv4Addr) -> bool {
    ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1])
}
fn addresses(book: &Book, listening: Option<SocketAddr>) -> Vec<Address> {
    let Some(at) = listening else { return Vec::new() };
    let mut found = Vec::new();
    if book.network {
        let networks = sysinfo::Networks::new_with_refreshed_list();
        for (name, data) in networks.iter().flat_map(|networks| networks.iter()) {
            // Bridges of containers and virtual machines lead nowhere from a phone.
            let name = name.to_string_lossy().to_ascii_lowercase();
            if name == "lo" || ["docker", "br-", "veth", "virbr", "vbox", "virtualbox", "vmnet", "vmware", "podman", "cni", "wsl"].iter().any(|word| name.starts_with(word) || name.contains(&format!("({word}"))) {
                continue;
            }
            for network in data.ip_networks() {
                if let IpAddr::V4(ip) = network.addr {
                    if private(network.addr) && !ip.is_loopback() && !ip.is_link_local() {
                        found.push(Address { url: format!("http://{ip}:{}", at.port()), kind: if tailscale(ip) { "tailscale" } else { "network" } });
                    }
                }
            }
        }
        found.sort_by(|a, b| a.kind.cmp(b.kind).then(a.url.cmp(&b.url)));
        found.dedup();
    }
    found.push(Address { url: format!("http://localhost:{}", at.port()), kind: "here" });
    if let Some(url) = tailnet::address() {
        found.insert(0, Address { url, kind: "https" });
    }
    found
}
fn view(book: &Book) -> Value {
    let (listening, error) = lock(&STATE).clone();
    let sessions: Vec<_> = book.sessions.iter().map(|session| json!({"id": session.id, "name": session.name, "scope": session.scope, "createdAt": session.created_at, "lastSeen": session.last_seen, "only": session.only, "until": session.until, "waiting": session.waiting, "app": session.app})).collect();
    json!({"on": book.on, "network": book.network, "port": book.port, "confirm": book.confirm, "sessions": sessions, "addresses": addresses(book, listening), "error": error, "listening": listening.is_some(), "suggestions": book.suggestions})
}

#[tauri::command(async)]
pub fn sharing(state: tauri::State<'_, AppState>, action: String, input: Option<Value>) -> R<Value> {
    act(&state, &action, &input.unwrap_or_default())
}
fn act(state: &AppState, action: &str, input: &Value) -> R<Value> {
    let id = input["id"].as_str().unwrap_or_default();
    match action {
        "status" => {}
        // The window asks for these alone, because a thread shows them.
        "suggestions" => return Ok(json!(state.database()?.setting::<Book>(KEY)?.suggestions)),
        "set" => {
            let (on, network, port) = (input["on"].as_bool(), input["network"].as_bool(), input["port"].as_u64());
            if on == Some(true) {
                allowed()?;
            }
            if port.is_some_and(|port| !(1024..=65535).contains(&port)) {
                return Err("Choose a port from 1024 to 65535.".into());
            }
            change(state, |book| {
                book.on = on.unwrap_or(book.on);
                book.network = network.unwrap_or(book.network);
                book.port = port.map_or(book.port, |port| port as u16);
                Ok(())
            })?;
            *lock(&STATE) = (None, None);
            AGE.fetch_add(1, Ordering::AcqRel);
            WAKE.notify_one();
        }
        // The code is shown once, inside the link. Only its hash stays.
        "invite" => {
            allowed()?;
            let scope: Scope = serde_json::from_value(input["scope"].clone()).map_err(|_| "Choose what the device may do.")?;
            if !state.database()?.setting::<Book>(KEY)?.on {
                return Err("Turn sharing on first.".into());
            }
            let guest = match input["thread"].as_str() {
                Some(thread) => {
                    if !visible(&*state.database()?, thread)? {
                        return Err("This thread is no longer there.".into());
                    }
                    if scope > Scope::Suggest {
                        return Err("A guest may read and suggest.".into());
                    }
                    let hours = input["hours"].as_i64().filter(|hours| (1..=24 * 30).contains(hours)).ok_or("Choose how long the guest may stay.")?;
                    let name: String = input["name"].as_str().unwrap_or_default().trim().chars().take(60).collect();
                    Some(Guest { thread: thread.into(), name, lasts: hours * 60 * 60 * 1000 })
                }
                // Suggesting is meant for somebody else, and not for a device of one's own.
                None if scope == Scope::Suggest => return Err("Choose what the device may do.".into()),
                None => None,
            };
            let code = token();
            let mut invites = lock(&INVITES);
            invites.retain(|invite| invite.until > now());
            if invites.len() >= 10 {
                invites.remove(0);
            }
            invites.push(Invite { hash: hash(&code), scope, until: now() + INVITE, guest });
            return Ok(json!({"code": code, "until": now() + INVITE}));
        }
        "connectApp" => return apps::connect(state, input),
        "withdraw" => lock(&INVITES).clear(),
        "push" => push::set(&*state.database()?, input)?,
        "confirm" => {
            let confirm = input["on"].as_bool().ok_or("Say on or off.")?;
            change(state, |book| {
                book.confirm = confirm;
                Ok(())
            })?;
        }
        "allow" => {
            change(state, |book| {
                book.sessions.iter_mut().find(|session| session.id == id).ok_or("This device is gone.")?.waiting = false;
                Ok(())
            })?;
            changed();
        }
        "rename" => {
            let name: String = input["name"].as_str().unwrap_or_default().trim().chars().take(60).collect();
            if name.is_empty() {
                return Err("Give the device a name.".into());
            }
            change(state, |book| {
                book.sessions.iter_mut().find(|session| session.id == id).ok_or("This device is gone.")?.name = name;
                Ok(())
            })?;
        }
        "scope" => {
            let scope: Scope = serde_json::from_value(input["scope"].clone()).map_err(|_| "Choose what the device may do.")?;
            change(state, |book| {
                let session = book.sessions.iter_mut().find(|session| session.id == id).ok_or("This device is gone.")?;
                if session.only.is_some() && scope > Scope::Suggest {
                    return Err("A guest may read and suggest.".into());
                }
                if session.app {
                    apps::check(scope)?;
                }
                session.scope = scope;
                Ok(())
            })?;
            changed();
        }
        "revoke" => {
            change(state, |book| {
                book.sessions.retain(|session| session.id != id);
                Ok(())
            })?;
            AGE.fetch_add(1, Ordering::AcqRel);
        }
        // Used or not, the person has decided about it.
        "dropSuggestion" => change(state, |book| {
            book.suggestions.retain(|one| one.id != id);
            Ok(())
        })?,
        "revokeAll" => {
            lock(&INVITES).clear();
            change(state, |book| {
                book.sessions.clear();
                Ok(())
            })?;
            AGE.fetch_add(1, Ordering::AcqRel);
        }
        _ => return Err("Unknown action.".into()),
    }
    let book = change(state, |book| {
        book.expire(now());
        Ok(book.clone())
    })?;
    let db = state.database()?;
    push::keep_only(&db, &book.sessions)?;
    let mut seen = view(&book);
    for session in seen["sessions"].as_array_mut().into_iter().flatten() {
        if let Some(thread) = session["only"].as_str() {
            session["title"] = json!(db.conversation(thread)?.map(|thread| title(&thread.title).to_string()));
        }
    }
    seen["push"] = push::view(&db)?;
    Ok(seen)
}
/// What only Tailscale and the message services can answer. It may take seconds.
#[tauri::command]
pub async fn sharing_outside(state: tauri::State<'_, AppState>, action: String) -> R<Value> {
    let port = state.database()?.setting::<Book>(KEY)?.port;
    match action.as_str() {
        "tailscale" => Ok(tailnet::status(port).await),
        "tailscaleOn" => {
            allowed()?;
            tailnet::set(port, true).await
        }
        "tailscaleOff" => tailnet::set(port, false).await,
        "testMessage" => push::test(&state).await.map(|()| Value::Null),
        _ => Err("Unknown action.".into()),
    }
}
/// Reading threads from elsewhere counts as an export.
fn allowed() -> R<()> {
    crate::enterprise::guard::feature(lmcode_enterprise_core::policy::ToolCategory::WorkspaceExport)
}
fn tell_window() {
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        let _ = app.emit("sharing-changed", ());
    }
}

/* The server ------------------------------------------------------------- */

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let places = std::sync::Arc::new(tokio::sync::Semaphore::new(64));
        loop {
            let book = app.state::<AppState>().database().and_then(|db| db.setting::<Book>(KEY)).unwrap_or_default();
            if !book.on {
                *lock(&STATE) = (None, None);
                tell_window();
                WAKE.notified().await;
                continue;
            }
            let ip: IpAddr = if book.network { [0, 0, 0, 0].into() } else { [127, 0, 0, 1].into() };
            let listener = match TcpListener::bind((ip, book.port)).await {
                Ok(listener) => listener,
                Err(error) => {
                    *lock(&STATE) = (None, Some(if error.kind() == std::io::ErrorKind::AddrInUse { format!("Port {} is used by another program. Choose another one.", book.port) } else { format!("Could not open port {}: {error}", book.port) }));
                    tell_window();
                    tokio::select! { () = WAKE.notified() => {}, () = tokio::time::sleep(Duration::from_secs(30)) => {} }
                    continue;
                }
            };
            *lock(&STATE) = (listener.local_addr().ok(), None);
            tell_window();
            // Links in messages lead through HTTPS when it is there.
            tauri::async_runtime::spawn(async move { tailnet::status(book.port).await });
            loop {
                tokio::select! {
                    () = WAKE.notified() => break,
                    Ok((socket, from)) = listener.accept() => {
                        if !private(from.ip()) {
                            continue;
                        }
                        let Ok(place) = places.clone().try_acquire_owned() else { continue };
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            serve(&app, socket).await;
                            drop(place);
                        });
                    }
                }
            }
        }
    });
}

/// The page only ever talks to this server and runs nothing but its own file.
const PAGE: &str = "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n";
const COMMON: &str = "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: DENY\r\n";

async fn serve(app: &AppHandle, mut socket: TcpStream) {
    let raw = tokio::time::timeout(Duration::from_secs(10), small_http::read(&mut socket, BODY, |raw| match raw.method.as_str() {
        "GET" | "POST" => Ok(()),
        _ => Err(Bad(405, "Method not allowed")),
    }));
    let raw = match raw.await {
        Ok(Ok(raw)) => raw,
        Ok(Err(bad)) => return small_http::answer(&mut socket, bad.0, "text/plain; charset=utf-8", COMMON, bad.1.as_bytes()).await,
        Err(_) => return,
    };
    let state = app.state::<AppState>();
    if raw.method == "GET" && raw.path == "/api/events" {
        return match entry(&state, &raw) {
            Ok(session) => events(&state, &session, &mut socket).await,
            Err(reply) => reply.send(&mut socket).await,
        };
    }
    if let Some(name) = file(&raw) {
        let found = app.asset_resolver().get(name.clone()).filter(|asset| asset.mime_type.starts_with("text/html") == name.ends_with(".html"));
        return match found {
            // The names of these files change with their contents.
            Some(asset) if name.contains("/assets/") => Reply::file(asset.mime_type, "Cache-Control: public, max-age=31536000, immutable\r\nX-Content-Type-Options: nosniff\r\n", asset.bytes),
            Some(asset) => Reply::file(asset.mime_type, &format!("{PAGE}{COMMON}"), asset.bytes),
            None => Reply { code: 404, ..Reply::file("text/plain; charset=utf-8".into(), COMMON, b"This build of LM Code has no page for other devices. Run: npm run build".to_vec()) },
        }
        .send(&mut socket)
        .await;
    }
    let mut reply = route(&state, &raw).await.unwrap_or_else(|reply| reply);
    if let Some(message) = reply.message.take() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { deliver(&app, *message).await });
    }
    reply.send(&mut socket).await;
}

/// The file of the page a request is for, in what `npm run build` made.
fn file(raw: &Raw) -> Option<String> {
    let name = match raw.path.as_str() {
        _ if raw.method != "GET" => return None,
        "/" | "/index.html" => return Some("device/index.html".into()),
        // It receives messages while the page is closed, so it has to be at the top.
        "/messages.js" => return Some("device/messages.js".into()),
        path => path.strip_prefix("/assets/")?,
    };
    let plain = !name.starts_with('.') && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'));
    plain.then(|| format!("device/assets/{name}"))
}

struct Message {
    thread: String,
    text: String,
}
struct Reply {
    code: u16,
    kind: String,
    extra: String,
    body: Vec<u8>,
    /// Goes to the thread after the answer to the device.
    message: Option<Box<Message>>,
}
impl Reply {
    fn json(code: u16, value: Value) -> Self {
        Self { code, kind: "application/json; charset=utf-8".into(), extra: COMMON.into(), body: value.to_string().into_bytes(), message: None }
    }
    fn file(kind: String, extra: &str, body: Vec<u8>) -> Self {
        Self { code: 200, kind, extra: extra.into(), body, message: None }
    }
    async fn send<S: AsyncWrite + Unpin>(self, socket: &mut S) {
        let _ = tokio::time::timeout(Duration::from_secs(20), small_http::answer(socket, self.code, &self.kind, &self.extra, &self.body)).await;
    }
}
/// `pair` tells the page that this device has to be paired.
fn refuse(code: u16, text: &str) -> Reply {
    Reply::json(code, json!({"error": text, "pair": code == 401}))
}
fn broken(error: String) -> Reply {
    eprintln!("Sharing: {error}");
    refuse(500, "Something went wrong on the computer.")
}

/// Cookies do not care about ports. Through SSH several computers are all called
/// `localhost`, and each one needs a sign-in of its own.
fn cookie(raw: &Raw) -> String {
    match raw.header("host").rsplit_once(':') {
        Some(("localhost" | "127.0.0.1", port)) if !port.is_empty() && port.bytes().all(|c| c.is_ascii_digit()) => format!("{COOKIE}_{port}"),
        _ => COOKIE.into(),
    }
}

/// Who is asking. Every call apart from pairing goes through here.
fn entry(state: &AppState, raw: &Raw) -> Result<Session, Reply> {
    let unknown = || refuse(401, "This device is not paired.");
    let own = cookie(raw);
    let given = raw.header("cookie").split(';').find_map(|part| part.trim().strip_prefix(own.as_str())?.strip_prefix('=')).filter(|token| token.len() == 64).ok_or_else(unknown)?;
    // Another site cannot add this header without being asked first, and it never is.
    if raw.method == "POST" && raw.header("x-lmcode") != "1" {
        return Err(refuse(403, "This call has to come from the LM Code page."));
    }
    admit(state, given, false)
}
/// The device or app a secret belongs to. Neither can use the way of the other.
fn admit(state: &AppState, given: &str, app: bool) -> Result<Session, Reply> {
    let unknown = || refuse(401, if app { "This key is not valid any more." } else { "This device is not paired." });
    allowed().map_err(|error| refuse(403, &error))?;
    let wanted = hash(given);
    let time = now();
    let db = state.database().map_err(broken)?;
    let mut book = db.setting::<Book>(KEY).map_err(broken)?;
    if !book.on {
        return Err(refuse(403, "Sharing was turned off on the computer."));
    }
    book.expire(time);
    let session = book.sessions.iter_mut().find(|session| session.hash == wanted && session.app == app).ok_or_else(unknown)?;
    if session.waiting {
        return Err(refuse(403, "Almost there. Allow this device on the computer: Settings, Sharing & access."));
    }
    let quiet = time - session.last_seen;
    session.last_seen = time;
    let session = session.clone();
    // Not every request has to be written down.
    if quiet > 60_000 {
        db.save_setting(KEY, &book).map_err(broken)?;
    }
    Ok(session)
}
fn may(session: &Session, scope: Scope) -> Result<(), Reply> {
    if session.scope >= scope { Ok(()) } else { Err(refuse(403, "This device may not do that. Pair it again with more access.")) }
}

async fn route(state: &AppState, raw: &Raw) -> Result<Reply, Reply> {
    match (raw.method.as_str(), raw.path.as_str()) {
        ("GET", "/icon.png") => return Ok(Reply::file("image/png".into(), COMMON, ICON.to_vec())),
        ("GET", "/manifest.webmanifest") => {
            let name = computer();
            let manifest = json!({"name": format!("LM Code on {name}"), "short_name": "LM Code", "start_url": "/", "display": "standalone", "background_color": "#ffffff", "theme_color": "#ffffff", "icons": [{"src": "/icon.png", "sizes": "128x128", "type": "image/png"}]});
            return Ok(Reply::file("application/manifest+json".into(), COMMON, manifest.to_string().into_bytes()));
        }
        ("POST", "/api/pair") => return pair(state, raw),
        (_, "/mcp") => return apps::answer(state, raw).await,
        _ if !raw.path.starts_with("/api/") => return Err(refuse(404, "Not found")),
        _ => {}
    }
    let session = entry(state, raw)?;
    let body: Value = if raw.method == "POST" { serde_json::from_slice(&raw.body).map_err(|_| refuse(400, "Bad request"))? } else { Value::Null };
    match (raw.method.as_str(), raw.path.as_str()) {
        ("GET", "/api/state") => threads(state, &session).map(|value| Reply::json(200, value)).map_err(broken),
        ("GET", "/api/thread") => {
            let id = raw.query.get("id").map(String::as_str).unwrap_or_default();
            if !session.reaches(id) {
                return Err(refuse(404, "This thread is no longer there."));
            }
            thread(state, id, session.only.is_some()).map_err(broken)?.map(|value| Reply::json(200, value)).ok_or_else(|| refuse(404, "This thread is no longer there."))
        }
        ("POST", "/api/send") => {
            may(&session, Scope::Suggest)?;
            if session.scope == Scope::Suggest { suggest(state, &session, &body) } else { send(state, &session, &body) }
        }
        ("POST", "/api/stop") => {
            may(&session, Scope::Write)?;
            let id = body["id"].as_str().unwrap_or_default();
            if !session.reaches(id) {
                return Err(refuse(404, "This thread is no longer there."));
            }
            // An answer that just ended needs no stopping.
            if let Ok(Some(run)) = state.session_runs.target(Some(id)) {
                run.request_cancel().map_err(broken)?;
            }
            Ok(Reply::json(200, json!({})))
        }
        ("POST", "/api/answer") => {
            may(&session, Scope::Approve)?;
            decide(state, &body)
        }
        // A guest is not told about anything beyond its thread, and that page is open.
        ("GET", "/api/push") if session.only.is_none() => push::key(state).map(|key| Reply::json(200, json!({"key": key}))).map_err(broken),
        ("POST", "/api/push") if session.only.is_none() => push::subscribe(state, &session, &body),
        ("POST", "/api/leave") => {
            change(state, |book| {
                book.sessions.retain(|other| other.id != session.id);
                Ok(())
            })
            .map_err(broken)?;
            AGE.fetch_add(1, Ordering::AcqRel);
            tell_window();
            Ok(Reply { extra: format!("Set-Cookie: {}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict\r\n{COMMON}", cookie(raw)), ..Reply::json(200, json!({})) })
        }
        _ => Err(refuse(404, "Not found")),
    }
}

/// `Safari on iPhone` from what a browser says about itself.
fn device(agent: &str) -> String {
    let find = |list: &[(&str, &'static str)]| list.iter().find(|(word, _)| agent.contains(word)).map(|(_, name)| *name);
    let system = find(&[("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Windows", "Windows"), ("Mac OS X", "Mac"), ("CrOS", "Chromebook"), ("Linux", "Linux")]);
    let browser = find(&[("Edg", "Edge"), ("OPR", "Opera"), ("Firefox", "Firefox"), ("FxiOS", "Firefox"), ("CriOS", "Chrome"), ("Chrome", "Chrome"), ("Safari", "Safari")]);
    match (browser, system) {
        (Some(browser), Some(system)) => format!("{browser} on {system}"),
        (Some(one), None) | (None, Some(one)) => one.into(),
        _ => "Unknown device".into(),
    }
}
fn computer() -> String {
    sysinfo::System::host_name().unwrap_or_else(|_| "this computer".into())
}

fn pair(state: &AppState, raw: &Raw) -> Result<Reply, Reply> {
    /// Guessing is hopeless anyway, and this keeps it quiet.
    static WRONG: Mutex<Vec<std::time::Instant>> = Mutex::new(Vec::new());
    if raw.header("x-lmcode") != "1" {
        return Err(refuse(403, "This call has to come from the LM Code page."));
    }
    allowed().map_err(|error| refuse(403, &error))?;
    {
        let mut wrong = lock(&WRONG);
        wrong.retain(|at| at.elapsed() < Duration::from_secs(60));
        if wrong.len() >= 20 {
            return Err(refuse(429, "Too many tries. Wait a minute."));
        }
    }
    let body: Value = serde_json::from_slice(&raw.body).map_err(|_| refuse(400, "Bad request"))?;
    let given = hash(body["code"].as_str().unwrap_or_default());
    let scope = {
        let mut invites = lock(&INVITES);
        invites.retain(|invite| invite.until > now());
        // Taken out at once: a link works a single time.
        invites.iter().position(|invite| invite.hash == given).map(|at| invites.remove(at)).map(|invite| (invite.scope, invite.guest))
    };
    let Some((scope, guest)) = scope else {
        lock(&WRONG).push(std::time::Instant::now());
        return Err(refuse(401, "This link was used before or is too old. Make a new one on the computer."));
    };
    let token = token();
    let name = guest.as_ref().map(|guest| guest.name.clone()).filter(|name| !name.is_empty()).unwrap_or_else(|| device(raw.header("user-agent")));
    let title = match &guest { Some(guest) => state.database().map_err(broken)?.conversation(&guest.thread).map_err(broken)?.map(|thread| thread.title), None => None };
    let waits = change(state, |book| {
        if !book.on {
            return Err("Sharing is off.".into());
        }
        book.expire(now());
        if book.sessions.len() >= 50 {
            return Err("Too many devices are paired. Remove one first.".into());
        }
        book.sessions.push(Session { id: uuid::Uuid::new_v4().to_string(), hash: hash(&token), name: name.clone(), scope, created_at: now(), last_seen: now(), only: guest.as_ref().map(|guest| guest.thread.clone()), until: guest.as_ref().map(|guest| now() + guest.lasts), waiting: book.confirm, app: false });
        Ok(book.confirm)
    })
    .map_err(|error| refuse(409, &error))?;
    tell_window();
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        // If it was not the user, they learn about it here.
        let (what, text) = match &title {
            _ if waits => ("A device wants to be paired", format!("Allow {name} in Settings, Sharing & access, if it is yours.")),
            Some(title) => ("A guest opened your link", format!("{name} can now read “{}”.", self::title(title))),
            None => ("A device was paired", format!("{name} can now open your threads. Settings, Sharing & access.")),
        };
        crate::voice_agent::notify::send_notification(app, what.into(), text, None, crate::voice_agent::notify::NotifyUrgency::Normal);
    }
    // Behind a proxy that adds HTTPS, the cookie must not travel without it.
    let secure = if raw.header("x-forwarded-proto") == "https" { "; Secure" } else { "" };
    Ok(Reply { extra: format!("Set-Cookie: {}={token}; Max-Age={}; Path=/; HttpOnly; SameSite=Strict{secure}\r\n{COMMON}", cookie(raw), IDLE / 1000), ..Reply::json(200, json!({"computer": computer(), "scope": scope})) })
}

/* What a device sees ----------------------------------------------------- */

/// Threads of the sidebar. Trash, archive, side chats and tasks of other threads stay out.
fn listed(meta: Option<&ws::TaskMeta>) -> bool {
    meta.is_none_or(|meta| !meta.archived && meta.trashed_at.is_none() && !meta.side_chat && meta.parent_thread.is_none())
}
fn title(text: &str) -> &str {
    if text == "New conversation" { "New thread" } else { text }
}
/// The words of a message. Files that came with it are only named.
fn words(content: &str) -> String {
    let short = |text: &str| {
        let mut out: String = text.chars().take(40_000).collect();
        if out.len() < text.len() {
            out.push_str("\n\n… (the rest is on the computer)");
        }
        out
    };
    if !content.starts_with(r#"{"kind":"lmcode-attachments-v1""#) {
        return short(content);
    }
    let Ok(value) = serde_json::from_str::<Value>(content) else { return short(content) };
    let files: Vec<_> = value["attachments"].as_array().into_iter().flatten().filter_map(|file| file["name"].as_str()).collect();
    let text = short(value["text"].as_str().unwrap_or_default());
    if files.is_empty() { text } else { format!("{text}\n\n[{}]", files.join(", ")) }
}

fn threads(state: &AppState, session: &Session) -> R<Value> {
    let runs: HashMap<String, Value> = runs(state)?;
    let db = state.database()?;
    let index = ws::index(&db)?;
    let list: Vec<_> = db
        .list_conversations()?
        .into_iter()
        .filter(|thread| session.reaches(&thread.id) && listed(index.tasks.get(&thread.id)))
        .take(80)
        .map(|thread| {
            let meta = index.tasks.get(&thread.id);
            let project = meta.and_then(|meta| meta.project_id.as_ref()).and_then(|id| index.projects.iter().find(|project| &project.id == id));
            let run = runs.get(&thread.id);
            let done = meta.and_then(|meta| meta.settled_at).is_some_and(|at| thread.updated_at <= at);
            json!({"id": thread.id, "title": title(&thread.title), "project": project.map(|project| &project.name), "updatedAt": thread.updated_at, "done": done, "pinned": meta.is_some_and(|meta| meta.pinned),
                "state": match run { Some(run) if run["approvals"].as_array().is_some_and(|list| !list.is_empty()) => "asks", Some(_) => "works", None => "idle" }})
        })
        .collect();
    // A guest has no use for the names of other projects.
    let projects: Vec<_> = index.projects.iter().filter(|_| session.only.is_none()).map(|project| json!({"id": project.id, "name": project.name})).collect();
    Ok(json!({"computer": computer(), "scope": session.scope, "threads": list, "projects": projects, "guest": session.only.as_ref().map(|thread| json!({"thread": thread, "until": session.until}))}))
}
fn runs(state: &AppState) -> R<HashMap<String, Value>> {
    let list = serde_json::to_value(state.session_runs.snapshots()?).map_err(|e| e.to_string())?;
    Ok(list.as_array().into_iter().flatten().filter_map(|run| Some((run["conversationId"].as_str()?.to_string(), run.clone()))).collect())
}
fn visible(db: &Store, id: &str) -> R<bool> {
    Ok(!id.is_empty() && db.conversation_exists(id)? && listed(ws::index(db)?.tasks.get(id)))
}
fn thread(state: &AppState, id: &str, guest: bool) -> R<Option<Value>> {
    let run = runs(state)?.remove(id);
    let db = state.database()?;
    if !visible(&db, id)? {
        return Ok(None);
    }
    let Some(found) = db.list_conversations()?.into_iter().find(|thread| thread.id == id) else { return Ok(None) };
    let index = ws::index(&db)?;
    let project = index.tasks.get(id).and_then(|meta| meta.project_id.as_ref()).and_then(|id| index.projects.iter().find(|project| &project.id == id)).map(|project| project.name.clone());
    let (last, earlier) = db.last_words(id, 60)?;
    let messages: Vec<_> = last
        .iter()
        .map(|message| json!({"id": message.id, "role": message.role, "text": words(&message.content), "at": message.created_at, "status": message.status, "error": message.error}))
        .filter(|message| message["text"] != "" || !message["error"].is_null())
        .collect();
    // What an agent asks, and where it works, is between it and the person here.
    let root = if guest { None } else { ws::task_workspace(&db, id)? };
    let problem = lock(&PROBLEMS).as_ref().and_then(|list| list.get(id).cloned()).filter(|_| !guest);
    let question = |approval: &Value| if guest { json!({"id": approval["id"], "kind": "tool", "guest": true, "name": "", "connector": "", "arguments": {}}) } else { question(approval) };
    Ok(Some(json!({"id": id, "title": title(&found.title), "project": project, "messages": messages, "earlier": earlier, "problem": problem,
        "run": run.map(|run| json!({"activity": run["activity"], "stopping": run["cancellationRequested"], "agent": run["instanceId"] != "lmcode", "root": root,
            "approvals": run["approvals"].as_array().into_iter().flatten().map(question).collect::<Vec<_>>()}))})))
}
/// What an agent asks, with everything a person has to know to answer.
fn question(approval: &Value) -> Value {
    ["id", "kind", "name", "connector", "localServerName", "purpose", "installCommand", "arguments"].iter().map(|key| ((*key).to_string(), approval[*key].clone())).collect::<serde_json::Map<_, _>>().into()
}

/// Keeps what a guest wrote for the person here, who may send it.
fn suggest(state: &AppState, session: &Session, body: &Value) -> Result<Reply, Reply> {
    let text = body["text"].as_str().unwrap_or_default().trim();
    let id = body["id"].as_str().unwrap_or_default();
    if text.is_empty() || text.len() > 8_000 {
        return Err(refuse(400, "Write a message of up to 8,000 characters."));
    }
    if !session.reaches(id) || !visible(&*state.database().map_err(broken)?, id).map_err(broken)? {
        return Err(refuse(404, "This thread is no longer there."));
    }
    change(state, |book| {
        if book.suggestions.iter().filter(|one| one.thread == id).count() >= 20 {
            return Err("There are enough suggestions waiting. Try again later.".into());
        }
        book.suggestions.push(Suggestion { id: uuid::Uuid::new_v4().to_string(), thread: id.into(), from: session.name.clone(), text: text.into(), at: now() });
        Ok(())
    })
    .map_err(|error| refuse(429, &error))?;
    tell_window();
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        crate::voice_agent::notify::send_notification(app, format!("{} suggests a message", session.name), text.chars().take(140).collect(), Some(id.into()), crate::voice_agent::notify::NotifyUrgency::Normal);
    }
    Ok(Reply::json(202, json!({"suggested": true})))
}

fn send(state: &AppState, session: &Session, body: &Value) -> Result<Reply, Reply> {
    let text = body["text"].as_str().unwrap_or_default().trim();
    if text.is_empty() || text.len() > 32_000 {
        return Err(refuse(400, "Write a message of up to 32,000 characters."));
    }
    let id = match body["id"].as_str() {
        Some(id) => {
            if !session.reaches(id) {
                return Err(refuse(404, "This thread is no longer there."));
            }
            if state.session_runs.is_active(id).map_err(broken)? {
                return Err(refuse(409, "Wait for the answer, or stop it first."));
            }
            if !visible(&*state.database().map_err(broken)?, id).map_err(broken)? {
                return Err(refuse(404, "This thread is no longer there."));
            }
            id.to_string()
        }
        None if session.only.is_some() => return Err(refuse(403, "This link is for one thread.")),
        None => create(state, body["project"].as_str(), text).map_err(|error| refuse(409, &error))?,
    };
    if let Some(list) = lock(&PROBLEMS).as_mut() {
        list.remove(&id);
    }
    Ok(Reply { message: Some(Box::new(Message { thread: id.clone(), text: text.into() })), ..Reply::json(202, json!({"id": id})) })
}
/// A new thread, with the model and tools new threads usually get.
fn create(state: &AppState, project: Option<&str>, text: &str) -> R<String> {
    let db = state.database()?;
    if let Some(project) = project {
        ws::project_workspace(&db, Some(project))?.ok_or("This project is no longer there.")?;
    }
    let id = db.create_conversation()?.id;
    ws::bind_background_task_workspace(&db, &id, project, None)?;
    let line: String = text.lines().next().unwrap_or_default().chars().take(60).collect();
    db.rename_conversation_if_title(&id, "New conversation", line.trim())?;
    db.save_conversation_tools(&id, &db.new_thread_tools(project.is_some())?)?;
    drop(db);
    if let Some(app) = crate::sessions::ACTIVITY_TARGET.get() {
        let _ = app.emit("threads-changed", ());
    }
    Ok(id)
}
async fn deliver(app: &AppHandle, message: Message) {
    let state = app.state::<AppState>();
    let sent = crate::chat::send_registered_turn(&state, None, message.thread.clone(), message.text.clone(), None, None, Some(false), None, tauri::ipc::Channel::new(|_| Ok(())), None, None, None).await;
    if let Err(error) = sent {
        lock(&PROBLEMS).get_or_insert_default().insert(message.thread, json!({"error": error.chars().take(400).collect::<String>(), "text": message.text}));
    }
    let _ = app.emit("threads-changed", ());
    changed();
}

fn decide(state: &AppState, body: &Value) -> Result<Reply, Reply> {
    let id = body["id"].as_str().unwrap_or_default();
    // Only what is being asked right now, whatever else has an ID.
    let asked = runs(state).map_err(broken)?.into_values().flat_map(|run| run["approvals"].as_array().cloned().unwrap_or_default()).find(|approval| approval["id"] == id);
    let Some(asked) = asked else { return Err(refuse(409, "This was already answered.")) };
    match asked["kind"].as_str().unwrap_or("tool") {
        "tool" => state.approvals.resolve(id, body["allow"] == true),
        "ask_user" | "plan_approval" => state.ask_user.resolve_choice(id, body["choice"].as_str().map(String::from)),
        _ => return Err(refuse(409, "Answer this one on the computer.")),
    }
    .map_err(|error| refuse(409, &error))?;
    changed();
    Ok(Reply::json(200, json!({})))
}

/// Tells the page that there is something new. The page then asks for it.
async fn events<S: AsyncWrite + Unpin>(state: &AppState, session: &Session, socket: &mut S) {
    static OPEN: LazyLock<tokio::sync::Semaphore> = LazyLock::new(|| tokio::sync::Semaphore::new(24));
    let Ok(_place) = OPEN.try_acquire() else { return refuse(429, "Too many open pages.").send(socket).await };
    let mut news = CHANGES.subscribe();
    let age = AGE.load(Ordering::Acquire);
    let head = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n{COMMON}Connection: close\r\n\r\nretry: 2000\n\ndata: hello\n\n");
    if socket.write_all(head.as_bytes()).await.is_err() {
        return;
    }
    loop {
        let line = tokio::select! {
            got = news.recv() => {
                if matches!(got, Err(tokio::sync::broadcast::error::RecvError::Closed)) {
                    return;
                }
                // An answer changes many times a second. The page needs far fewer.
                tokio::time::sleep(Duration::from_millis(400)).await;
                while news.try_recv().is_ok() {}
                "data: changed\n\n"
            }
            () = tokio::time::sleep(Duration::from_secs(20)) => ": still here\n\n",
        };
        if session.until.is_some_and(|until| now() >= until) {
            return;
        }
        if AGE.load(Ordering::Acquire) != age && !state.database().and_then(|db| db.setting::<Book>(KEY)).is_ok_and(|book| book.on && book.sessions.iter().any(|other| other.id == session.id)) {
            return;
        }
        match tokio::time::timeout(Duration::from_secs(10), socket.write_all(line.as_bytes())).await {
            Ok(Ok(())) => {}
            _ => return,
        }
    }
}

#[cfg(test)]
mod tests;
