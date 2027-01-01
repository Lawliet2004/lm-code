//! Tells a phone that a thread needs its person, or that an answer is there.
//!
//! There are two ways and both are off until somebody chooses one. A web
//! address, such as an ntfy topic, works with any phone. The page of a paired
//! device can also be told directly once it was opened through HTTPS. That text
//! is encrypted for this one browser, and the service that delivers it cannot
//! read it.
use super::{allowed, change as change_book, lock, refuse, Reply, Session, R};
use crate::{store::Store, AppState};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};

const KEY: &str = "sharing_push_v1";
const IDENTITY: &str = "sharing-push-identity";
/// Who runs the sending program, as the services want to know. It names LM Code and no user.
const CONTACT: &str = "https://github.com/Lawliet2004/lm-code";
/// The services browsers use. Nothing else gets a request because a device named it.
const SERVICES: &[&str] = &["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const SERVICE_ENDS: &[&str] = &[".push.apple.com", ".notify.windows.com", ".push.services.mozilla.com"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Subscription {
    /// The paired device it belongs to. It goes with it.
    session: String,
    endpoint: String,
    key: String,
    auth: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    /// Gets every message. Empty when it is not used.
    address: String,
    /// Also while LM Code is in front.
    always: bool,
    subscriptions: Vec<Subscription>,
}
/// What went wrong last, for the settings page.
static PROBLEM: Mutex<Option<String>> = Mutex::new(None);

pub(super) fn view(db: &Store) -> R<Value> {
    let saved: Settings = db.setting(KEY)?;
    let devices: Vec<_> = saved.subscriptions.iter().map(|one| &one.session).collect();
    Ok(json!({"address": saved.address, "always": saved.always, "devices": devices, "problem": *lock(&PROBLEM)}))
}
pub(super) fn set(db: &Store, input: &Value) -> R<()> {
    let mut saved: Settings = db.setting(KEY)?;
    if let Some(address) = input["address"].as_str() {
        let address = address.trim();
        if !address.is_empty() {
            allowed()?;
            Target::read(address)?;
        }
        saved.address = address.into();
        *lock(&PROBLEM) = None;
    }
    saved.always = input["always"].as_bool().unwrap_or(saved.always);
    db.save_setting(KEY, &saved)
}
/// Devices that were signed out get nothing any more.
pub(super) fn keep_only(db: &Store, sessions: &[Session]) -> R<()> {
    let mut saved: Settings = db.setting(KEY)?;
    let before = saved.subscriptions.len();
    saved.subscriptions.retain(|one| sessions.iter().any(|session| session.id == one.session));
    if saved.subscriptions.len() != before { db.save_setting(KEY, &saved) } else { Ok(()) }
}

/* A web address --------------------------------------------------------- */

#[derive(Debug, PartialEq)]
enum Target {
    /// The server, and the topic in it.
    Ntfy(String, String),
    /// The address, and the field its service reads.
    Text(String, &'static str),
    Gotify(String),
}
impl Target {
    fn read(address: &str) -> R<Self> {
        let url = url::Url::parse(address).ok().filter(|url| url.has_host() && address.len() <= 1000).ok_or("Write a whole address, such as https://ntfy.sh/your-topic.")?;
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        let near = match url.host() {
            Some(url::Host::Ipv4(ip)) => super::private(ip.into()),
            Some(url::Host::Ipv6(ip)) => super::private(ip.into()),
            _ => host == "localhost" || host.ends_with(".local") || !host.contains('.'),
        };
        if url.scheme() != "https" && !(url.scheme() == "http" && near) {
            return Err("Use an address that starts with https://. Plain http:// works only inside your own network.".into());
        }
        if host == "hooks.slack.com" {
            return Ok(Self::Text(url.into(), "text"));
        }
        if matches!(host.as_str(), "discord.com" | "discordapp.com") && url.path().starts_with("/api/webhooks/") {
            return Ok(Self::Text(url.into(), "content"));
        }
        if url.path().ends_with("/message") && url.query_pairs().any(|(name, _)| name == "token") {
            return Ok(Self::Gotify(url.into()));
        }
        let mut parts: Vec<&str> = url.path().split('/').filter(|part| !part.is_empty()).collect();
        let topic = parts.pop().filter(|topic| topic.len() <= 64 && topic.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))).ok_or("The address has to end with the name of a topic, such as https://ntfy.sh/your-topic.")?.to_string();
        let mut server = url.clone();
        server.set_path(&parts.join("/"));
        server.set_query(None);
        server.set_fragment(None);
        Ok(Self::Ntfy(server.into(), topic))
    }
    fn request(&self, news: &News) -> (&str, Value) {
        let whole = format!("{}\n{}", news.title, news.body);
        match self {
            Self::Ntfy(server, topic) => {
                let mut body = json!({"topic": topic, "title": news.title, "message": news.body, "priority": if news.urgent { 4 } else { 3 }, "tags": [if news.urgent { "raising_hand" } else { "white_check_mark" }]});
                if let Some(link) = &news.link {
                    body["click"] = json!(link);
                }
                (server, body)
            }
            Self::Text(address, field) => (address, json!({ *field: whole })),
            Self::Gotify(address) => (address, json!({"title": news.title, "message": news.body, "priority": if news.urgent { 8 } else { 5 }})),
        }
    }
}

struct News {
    title: String,
    body: String,
    thread: Option<String>,
    urgent: bool,
    /// Opens the thread on the page, when it can be reached through HTTPS.
    link: Option<String>,
}
fn web() -> R<reqwest::Client> {
    crate::http_client::client(crate::http_client::Policy::no_redirects(Duration::from_secs(20)), "Could not prepare the message.")
}
async fn post(address: &str, news: &News) -> R<()> {
    let target = Target::read(address)?;
    let (url, body) = target.request(news);
    let reply = web()?.post(url).json(&body).send().await.map_err(|error| format!("The address could not be reached: {}", error.without_url()))?;
    match reply.status() {
        status if status.is_success() => Ok(()),
        status => Err(format!("The address answered with {status}.")),
    }
}

/// Called with everything the system shows as a notification.
pub fn tell(app: &AppHandle, title: &str, body: &str, thread: Option<&str>, urgent: bool) {
    let state = app.state::<AppState>();
    let Ok(saved) = state.database().and_then(|db| Ok((db.setting::<Settings>(KEY)?, db.setting::<bool>("offline_mode")?))) else { return };
    let (saved, offline) = saved;
    let here = app.webview_windows().values().any(|window| window.is_focused().unwrap_or(false));
    if offline || saved.address.is_empty() && saved.subscriptions.is_empty() || here && !saved.always || allowed().is_err() {
        return;
    }
    let link = thread.and_then(|id| super::tailnet::address().map(|address| format!("{address}/#/t/{id}")));
    let news = News { title: title.into(), body: body.into(), thread: thread.map(Into::into), urgent, link };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let mut problem = None;
        if !saved.address.is_empty() {
            problem = post(&saved.address, &news).await.err();
        }
        let mut gone = Vec::new();
        for one in &saved.subscriptions {
            match push(&state, one, &news).await {
                Ok(true) => {}
                Ok(false) => gone.push(one.endpoint.clone()),
                Err(error) => problem = Some(error),
            }
        }
        if !gone.is_empty() {
            let _ = state.database().and_then(|db| {
                let mut saved: Settings = db.setting(KEY)?;
                saved.subscriptions.retain(|one| !gone.contains(&one.endpoint));
                db.save_setting(KEY, &saved)
            });
        }
        *lock(&PROBLEM) = problem;
        super::tell_window();
    });
}
/// Sends one message now and says what happened.
pub(super) async fn test(state: &AppState) -> R<()> {
    let (saved, offline) = { let db = state.database()?; (db.setting::<Settings>(KEY)?, db.setting::<bool>("offline_mode")?) };
    allowed()?;
    if offline {
        return Err("Offline mode is on.".into());
    }
    let news = News { title: "LM Code".into(), body: "This is how a message from your threads looks.".into(), thread: None, urgent: false, link: None };
    let result = async {
        if !saved.address.is_empty() {
            post(&saved.address, &news).await?;
        }
        for one in &saved.subscriptions {
            push(state, one, &news).await?;
        }
        Ok(())
    }
    .await;
    *lock(&PROBLEM) = result.clone().err();
    result
}

/* The page of a paired device ------------------------------------------- */

/// The pair of keys that shows a service that all messages come from the same place.
fn identity(state: &AppState) -> R<p256::SecretKey> {
    if let Some(bytes) = state.vault.load(IDENTITY)? {
        return p256::SecretKey::from_slice(&bytes).map_err(|_| "The key for messages is damaged.".into());
    }
    let made = p256::SecretKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
    state.vault.save(IDENTITY, &made.to_bytes())?;
    Ok(made)
}
fn public(key: &p256::SecretKey) -> Vec<u8> {
    use p256::elliptic_curve::sec1::ToEncodedPoint;
    key.public_key().to_encoded_point(false).as_bytes().to_vec()
}
/// What a browser needs before it lets a page ask for messages.
pub(super) fn key(state: &AppState) -> R<String> {
    Ok(B64.encode(public(&identity(state)?)))
}

fn known_service(endpoint: &str) -> bool {
    url::Url::parse(endpoint).is_ok_and(|url| {
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && endpoint.len() <= 2000 && (SERVICES.contains(&host.as_str()) || SERVICE_ENDS.iter().any(|end| host.ends_with(end)))
    })
}
pub(super) fn subscribe(state: &AppState, session: &Session, body: &Value) -> Result<Reply, Reply> {
    let text = |value: &Value| value.as_str().unwrap_or_default().trim_end_matches('=').to_string();
    let one = Subscription { session: session.id.clone(), endpoint: text(&body["endpoint"]), key: text(&body["keys"]["p256dh"]), auth: text(&body["keys"]["auth"]) };
    let on = body["on"] != false;
    if on && (!known_service(&one.endpoint) || p256::PublicKey::from_sec1_bytes(&B64.decode(&one.key).unwrap_or_default()).is_err() || B64.decode(&one.auth).map_or(0, |auth| auth.len()) != 16) {
        return Err(refuse(400, "LM Code cannot reach the message service of this browser."));
    }
    let db = state.database().map_err(super::broken)?;
    let mut saved: Settings = db.setting(KEY).map_err(super::broken)?;
    saved.subscriptions.retain(|other| other.session != session.id && other.endpoint != one.endpoint);
    if on {
        saved.subscriptions.push(one);
    }
    db.save_setting(KEY, &saved).map_err(super::broken)?;
    drop(db);
    let _ = change_book(state, |_| Ok(()));
    super::tell_window();
    Ok(Reply::json(200, json!({"on": on})))
}

/// `false` when the browser no longer wants messages.
async fn push(state: &AppState, one: &Subscription, news: &News) -> R<bool> {
    let text = json!({"title": news.title, "body": news.body.chars().take(400).collect::<String>(), "thread": news.thread}).to_string();
    let (body, authorization) = {
        let decode = |text: &str| B64.decode(text).map_err(|_| "This device has to turn messages on again.".to_string());
        let body = seal(text.as_bytes(), &decode(&one.key)?, &decode(&one.auth)?, &p256::SecretKey::random(&mut p256::elliptic_curve::rand_core::OsRng), &salt())?;
        (body, proof(&identity(state)?, &one.endpoint)?)
    };
    let reply = web()?
        .post(&one.endpoint)
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("TTL", "86400")
        .header("Urgency", if news.urgent { "high" } else { "normal" })
        .header("Authorization", authorization)
        .body(body)
        .send()
        .await
        .map_err(|error| format!("The message service could not be reached: {}", error.without_url()))?;
    match reply.status().as_u16() {
        200..=299 => Ok(true),
        404 | 410 => Ok(false),
        status => Err(format!("The message service answered with error {status}.")),
    }
}
fn salt() -> [u8; 16] {
    *uuid::Uuid::new_v4().as_bytes()
}

/// RFC 8291: a text that only the browser behind these keys can read.
fn seal(text: &[u8], key: &[u8], auth: &[u8], own: &p256::SecretKey, salt: &[u8; 16]) -> R<Vec<u8>> {
    use aes_gcm::{aead::Aead, Aes128Gcm, KeyInit};
    let failed = |_| "The message could not be encrypted.".to_string();
    let theirs = p256::PublicKey::from_sec1_bytes(key).map_err(|_| "This device has to turn messages on again.")?;
    let shared = p256::ecdh::diffie_hellman(own.to_nonzero_scalar(), theirs.as_affine());
    let ours = public(own);
    let expand = |salt: &[u8], secret: &[u8], info: &[&[u8]], out: &mut [u8]| hkdf::Hkdf::<sha2::Sha256>::new(Some(salt), secret).expand_multi_info(info, out);
    let mut secret = [0u8; 32];
    expand(auth, shared.raw_secret_bytes(), &[b"WebPush: info\0", key, &ours], &mut secret).map_err(|e| failed(e.to_string()))?;
    let (mut lock, mut nonce) = ([0u8; 16], [0u8; 12]);
    expand(salt, &secret, &[b"Content-Encoding: aes128gcm\0"], &mut lock).map_err(|e| failed(e.to_string()))?;
    expand(salt, &secret, &[b"Content-Encoding: nonce\0"], &mut nonce).map_err(|e| failed(e.to_string()))?;
    // A 2 marks the last and only record.
    let plain = [text, &[2]].concat();
    let sealed = Aes128Gcm::new_from_slice(&lock).map_err(|e| failed(e.to_string()))?.encrypt(aes_gcm::Nonce::from_slice(&nonce), plain.as_slice()).map_err(|e| failed(e.to_string()))?;
    let mut out = Vec::with_capacity(86 + sealed.len());
    out.extend_from_slice(salt);
    out.extend_from_slice(&4096u32.to_be_bytes());
    out.push(ours.len() as u8);
    out.extend_from_slice(&ours);
    out.extend_from_slice(&sealed);
    Ok(out)
}
/// RFC 8292: shows the service that the same sender asked for the subscription.
fn proof(identity: &p256::SecretKey, endpoint: &str) -> R<String> {
    use p256::ecdsa::{signature::Signer, Signature, SigningKey};
    let origin = url::Url::parse(endpoint).map_err(|e| e.to_string())?.origin().ascii_serialization();
    let until = crate::store::now() / 1000 + 12 * 60 * 60;
    let claims = format!("{}.{}", B64.encode(json!({"typ": "JWT", "alg": "ES256"}).to_string()), B64.encode(json!({"aud": origin, "exp": until, "sub": CONTACT}).to_string()));
    let signature: Signature = SigningKey::from(identity).sign(claims.as_bytes());
    Ok(format!("vapid t={claims}.{}, k={}", B64.encode(signature.to_bytes()), B64.encode(public(identity))))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The example in RFC 8291, appendix A.
    #[test]
    fn a_message_is_sealed_as_the_standard_says() {
        let decode = |text: &str| B64.decode(text).unwrap();
        let own = p256::SecretKey::from_slice(&decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")).unwrap();
        let key = decode("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        let sealed = seal(b"When I grow up, I want to be a watermelon", &key, &decode("BTBZMqHH6r4Tts7J_aSIgg"), &own, &decode("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap()).unwrap();
        assert_eq!(B64.encode(sealed), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
    }

    #[test]
    fn the_sender_proves_itself_to_the_service_only() {
        use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
        let identity = p256::SecretKey::random(&mut p256::elliptic_curve::rand_core::OsRng);
        let proof = proof(&identity, "https://fcm.googleapis.com/fcm/send/abc").unwrap();
        let token = proof.strip_prefix("vapid t=").unwrap().split(", k=").next().unwrap();
        let (claims, signature) = token.rsplit_once('.').unwrap();
        VerifyingKey::from(identity.public_key()).verify(claims.as_bytes(), &Signature::from_slice(&B64.decode(signature).unwrap()).unwrap()).unwrap();
        let said: Value = serde_json::from_slice(&B64.decode(claims.split_once('.').unwrap().1).unwrap()).unwrap();
        assert_eq!((said["aud"].as_str(), said["sub"].as_str()), (Some("https://fcm.googleapis.com"), Some(CONTACT)));
    }

    #[test]
    fn only_services_of_browsers_are_written_to() {
        for good in ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"] {
            assert!(known_service(good), "{good}");
        }
        for bad in ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.test/x", "https://127.0.0.1/x", "https://evilnotify.windows.com.test", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x"] {
            assert!(!known_service(bad), "{bad}");
        }
    }

    #[test]
    fn an_address_is_used_the_way_its_service_wants() {
        let news = News { title: "A thread needs you".into(), body: "Fix the cart".into(), thread: None, urgent: true, link: Some("https://x/#/t/1".into()) };
        let sent = |address: &str| { let target = Target::read(address).unwrap(); let (url, body) = target.request(&news); (url.to_string(), body) };
        let (url, body) = sent("https://ntfy.sh/my-topic_1");
        assert_eq!((url.as_str(), &body["topic"], &body["priority"], &body["click"]), ("https://ntfy.sh/", &json!("my-topic_1"), &json!(4), &json!("https://x/#/t/1")));
        assert_eq!(sent("http://192.168.1.4:8080/push/alerts").0, "http://192.168.1.4:8080/push");
        assert_eq!(sent("https://hooks.slack.com/services/T/B/x").1, json!({"text": "A thread needs you\nFix the cart"}));
        assert_eq!(sent("https://discord.com/api/webhooks/1/x").1, json!({"content": "A thread needs you\nFix the cart"}));
        assert_eq!(sent("https://push.example.com/message?token=abc").1["priority"], 8);
        for bad in ["ntfy.sh/topic", "http://ntfy.sh/topic", "https://ntfy.sh", "https://ntfy.sh/a b", "ftp://x/y", ""] {
            assert!(Target::read(bad).is_err(), "{bad}");
        }
    }
}
