use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, Message},
};

const URL:&str="wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const VOICES: &[&str] = &[
    "Kore", "Puck", "Aoede", "Charon", "Fenrir", "Leda", "Orus", "Zephyr",
];
const SETTING: &str = "live_voice_gemini";

fn key_from_providers(providers: &[crate::providers::ProviderConnection], vault: &crate::vault::Vault) -> Option<String> {
    for p in providers {
        if reqwest::Url::parse(&p.base_url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
            .as_deref()
            != Some("generativelanguage.googleapis.com")
        {
            continue;
        }
        if let Ok(Some(bytes)) = vault.open(&crate::providers::credential_id(&p.id)) {
            if let Ok(value) = String::from_utf8(bytes) {
                if !value.trim().is_empty() {
                    return Some(value.trim().into());
                }
            }
        }
    }
    ["GEMINI_API_KEY", "GOOGLE_API_KEY"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .find(|s| !s.trim().is_empty())
}

fn key(state: &AppState) -> Option<String> {
    let providers = state
        .database()
        .ok()
        .and_then(|store| store.providers().ok())
        .unwrap_or_default();
    key_from_providers(&providers, &state.vault)
}

async fn key_async(state: &AppState) -> Option<String> {
    let providers = state
        .database()
        .ok()
        .and_then(|store| store.providers().ok())
        .unwrap_or_default();
    let vault = state.vault.clone();
    tokio::task::spawn_blocking(move || key_from_providers(&providers, &vault))
        .await
        .ok()
        .flatten()
}
fn selected(state: &AppState) -> Result<String, String> {
    let voice: String = state.database()?.setting(SETTING)?;
    Ok(if VOICES.contains(&voice.as_str()) {
        voice
    } else {
        VOICES[0].into()
    })
}
pub(super) fn options(state: &AppState) -> Result<Value, String> {
    if key(state).is_none() {
        return Err(
            "Add a Gemini API key in Providers or set GEMINI_API_KEY to use Gemini Live.".into(),
        );
    }
    let voices = VOICES
        .iter()
        .map(|v| json!({"voice":v,"name":v}))
        .collect::<Vec<_>>();
    Ok(json!({"voices":voices,"selected":selected(state)?}))
}
pub(super) fn save(state: &AppState, voice: &str) -> Result<(), String> {
    if !VOICES.contains(&voice) {
        return Err("Unknown Gemini voice.".into());
    }
    state.database()?.save_setting(SETTING, &voice)
}

pub(super) async fn run(call: &mut Call) -> Result<(), String> {
    let state = call.app.state::<AppState>();
    let offline: bool = state.database()?.setting("offline_mode")?;
    if offline {
        return Err("Offline mode is enabled. Turn off Offline mode in Security settings to use Gemini Live.".into());
    }
    let voice = selected(&state)?;
    let mut request = URL.into_client_request().map_err(|e| e.to_string())?;
    let key = key_async(&state).await.ok_or("Gemini API key required.")?;
    request.headers_mut().insert(
        "x-goog-api-key",
        key.trim().parse().map_err(|_| "Invalid Gemini API key.")?,
    );
    let (mut ws, _) = tokio::select! {
        _=&mut call.cancel=>return Ok(()),
        r=timeout(Duration::from_secs(15), connect_async(request))=>{
            r.map_err(|_| "Gemini Live connection timed out.".to_string())?
                .map_err(|e|format!("Gemini Live connection failed: {e}"))?
        }
    };
    let setup = json!({"setup":{"model":"models/gemini-4-live","generationConfig":{"responseModalities":["AUDIO"],"speechConfig":{"voiceConfig":{"prebuiltVoiceConfig":{"voiceName":voice}}}},"inputAudioTranscription":{},"outputAudioTranscription":{}}});
    timeout(
        Duration::from_secs(5),
        ws.send(Message::Text(setup.to_string().into())),
    )
    .await
    .map_err(|_| "Gemini setup timed out.")?
    .map_err(|e| e.to_string())?;
    let mut pending = [String::new(), String::new()];
    const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
    loop {
        tokio::select! {
            _=&mut call.cancel=>break,
            Some(_control)=call.controls.recv()=>{
                // Drain UI controls (mute/interrupt) so the control channel never fills up.
            }
            input=call.input.recv()=>{
                let content=match input{
                    None=>break,
                    Some(Input::Text(text))=>json!({"text":text}),
                    Some(Input::Audio(data,_))=>json!({"audio":{"data":data,"mimeType":"audio/pcm;rate=16000"}}),
                };
                let frame = Message::Text(json!({"realtimeInput":content}).to_string().into());
                timeout(Duration::from_secs(3), ws.send(frame)).await
                    .map_err(|_| "Gemini audio stalled.")?.map_err(|e| e.to_string())?;
            }
            frame=timeout(IDLE_TIMEOUT, ws.next())=>{
                let frame = frame.map_err(|_| "Gemini Live session timed out waiting for server.".to_string())?;
                let frame=frame.ok_or("Gemini disconnected.")?.map_err(|e|e.to_string())?;
                if let Message::Close(reason)=frame{
                    if let Some(reason)=reason{if u16::from(reason.code)!=1000{return Err(format!("Gemini Live closed: {}",reason.reason))}}
                    break
                }
                if !(frame.is_text()||frame.is_binary()){continue}
                let event:Value=serde_json::from_slice(&frame.into_data()).map_err(|e|e.to_string())?;
                if event.get("setupComplete").is_some(){call.emit("thread/realtime/started",&json!({}))?}
                if let Some(err) = event.get("error") {
                    let detail = err["message"].as_str().map(str::trim).filter(|s| !s.is_empty());
                    return Err(match detail {
                        Some(msg) => format!("Gemini Live error: {msg}"),
                        None => "Gemini rejected the live session. Check your API key and model access.".into(),
                    });
                }
                translate(&event["serverContent"],&mut pending,|m,p|call.emit(m,&p))?;
            }
        }
    }
    let _ = timeout(Duration::from_secs(1), ws.close(None)).await;
    Ok(())
}

fn translate(
    content: &Value,
    pending: &mut [String; 2],
    mut emit: impl FnMut(&str, Value) -> Result<(), String>,
) -> Result<(), String> {
    let interrupted = content["interrupted"] == true;
    if interrupted {
        emit("thread/realtime/interrupted", json!({}))?
    }
    for (i, (key, role)) in [
        ("inputTranscription", "user"),
        ("outputTranscription", "assistant"),
    ]
    .iter()
    .enumerate()
    {
        const MAX_PENDING_TRANSCRIPT_BYTES: usize = 256 * 1024;
        if let Some(delta) = content[key]["text"].as_str() {
            let remaining = MAX_PENDING_TRANSCRIPT_BYTES.saturating_sub(pending[i].len());
            if remaining > 0 {
                if delta.len() <= remaining {
                    pending[i].push_str(delta);
                } else {
                    let mut end = remaining;
                    while end > 0 && !delta.is_char_boundary(end) {
                        end -= 1;
                    }
                    pending[i].push_str(&delta[..end]);
                }
            }
            emit(
                "thread/realtime/transcript/delta",
                json!({"role":role,"delta":delta}),
            )?;
        }
        if (content[key]["finished"] == true || content["turnComplete"] == true || interrupted)
            && !pending[i].is_empty()
        {
            emit(
                "thread/realtime/transcript/done",
                json!({"role":role,"text":std::mem::take(&mut pending[i])}),
            )?;
        }
    }
    for part in content["modelTurn"]["parts"]
        .as_array()
        .into_iter()
        .flatten()
    {
        let blob = &part["inlineData"];
        if !interrupted
            && blob["mimeType"]
                .as_str()
                .is_some_and(|s| s.starts_with("audio/pcm"))
        {
            emit(
                "thread/realtime/outputAudio/delta",
                json!({"audio":{"data":blob["data"],"sampleRate":24000,"numChannels":1}}),
            )?;
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interrupted_turn_finishes_once() {
        let mut events = Vec::new();
        let mut pending = Default::default();
        for frame in [
            json!({"inputTranscription":{"text":"hello"},"outputTranscription":{"text":"hi"}}),
            json!({"outputTranscription":{"text":"!"},"interrupted":true}),
            json!({"turnComplete":true}),
        ] {
            translate(&frame, &mut pending, |m, v| {
                events.push((m.to_string(), v));
                Ok(())
            })
            .unwrap();
        }
        assert_eq!(events.len(), 6);
        assert_eq!(events[2].0, "thread/realtime/interrupted");
        assert_eq!(events[5].1, json!({"role":"assistant","text":"hi!"}));
    }
}
