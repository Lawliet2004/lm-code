//! One foreground call per main window. Only final transcripts reach the store.
use crate::{
    provider_hub::{
        self, config,
        drivers::{codex, native::Rpc},
        registry::ProviderDriver,
        types::ProviderDriverKind,
    },
    AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{mpsc, oneshot},
    time::timeout,
};

mod agent;
mod antigravity;
mod gemini;
mod mic;
mod rtc;
use agent::{Agent, Control, Work};

#[derive(Default)]
pub struct Calls(Mutex<Option<Handle>>);
struct Handle {
    id: String,
    input: mpsc::Sender<Input>,
    controls: mpsc::Sender<Control>,
    cancel: oneshot::Sender<()>,
    finished: oneshot::Receiver<()>,
}
enum Input {
    Audio(String, usize),
    Text(String),
}

impl Calls {
    fn remove(&self, id: Option<&str>) -> Option<Handle> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if id.is_none_or(|id| slot.as_ref().is_some_and(|h| h.id == id)) {
            slot.take()
        } else {
            None
        }
    }
    pub fn disconnect(&self) {
        self.remove(None);
    }
    pub fn is_active(&self) -> bool {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }
    fn send(&self, id: &str, input: Input) -> Result<(), String> {
        let slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let call = slot
            .as_ref()
            .filter(|h| h.id == id)
            .ok_or("Voice call ended.")?;
        call.input
            .try_send(input)
            .map_err(|_| "Voice connection stalled.".into())
    }
}

async fn connect(
    state: &AppState,
    instance_id: &str,
    project: Option<&str>,
) -> Result<Rpc, String> {
    let cfg = config::load_config(&*state.database()?, Some(&state.vault))?;
    let mut instance = cfg
        .instance(instance_id)
        .filter(|i| i.driver == ProviderDriverKind::Codex)
        .cloned()
        .ok_or("Choose a ChatGPT account.")?;
    instance.enabled = cfg.is_instance_enabled_for_project(instance_id, project);
    if !instance.enabled {
        return Err("ChatGPT is disabled for this project.".into());
    }
    codex::select_cli(&mut instance).await;
    let env = config::resolve_instance_env(&instance, Some(&state.vault));
    let invocation = codex::CodexDriver.build_cli_invocation(
        &instance,
        &env,
        "",
        &provider_hub::resolve_probe_cwd(state),
        None,
    )?;
    let mut rpc = Rpc::from_invocation(&invocation, "ChatGPT")?;
    codex::initialize(&mut rpc).await?;
    let account = rpc.call("account/read", json!({})).await?;
    if account["account"]["type"] != "chatgpt" {
        return Err("Sign in with ChatGPT in Connected agents.".into());
    }
    Ok(rpc)
}

#[tauri::command]
pub async fn live_voice_options(
    state: State<'_, AppState>,
    instance_id: Option<String>,
    project_id: Option<String>,
) -> Result<Value, String> {
    let Some(id) = instance_id else {
        return gemini::options(&state);
    };
    if config::load_config(&*state.database()?, Some(&state.vault))?
        .instance(&id)
        .is_some_and(|i| i.driver == ProviderDriverKind::Antigravity)
    {
        return Ok(json!({"selected":"","voices":[],"nativeCli":true}));
    }
    let mut rpc = connect(&state, &id, project_id.as_deref()).await?;
    let list = rpc.call("thread/realtime/listVoices", json!({})).await;
    let settings = rpc.call("account/voiceSettings/read", json!({})).await;
    rpc.stop().await;
    if let Ok(ref settings) = settings {
        if settings["voices"].as_array().is_some_and(|v| !v.is_empty()) {
            return Ok(settings.clone());
        }
    }
    let list = list?;
    let voices = &list["voices"];
    let choices = voices["v2"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|v| json!({"voice":v,"name":v}))
        .collect::<Vec<_>>();
    Ok(json!({"voices":choices,"selected":voices["defaultV2"]}))
}

#[tauri::command]
pub async fn live_voice_save(
    state: State<'_, AppState>,
    instance_id: Option<String>,
    project_id: Option<String>,
    voice: String,
) -> Result<(), String> {
    let Some(id) = instance_id else {
        return gemini::save(&state, &voice);
    };
    let mut rpc = connect(&state, &id, project_id.as_deref()).await?;
    let result = rpc
        .call("account/voiceSettings/write", json!({"voice":voice}))
        .await;
    rpc.stop().await;
    result.map(|_| ())
}

struct Call {
    app: AppHandle,
    id: String,
    conversation: String,
    closed: Option<Value>,
    input: mpsc::Receiver<Input>,
    controls: mpsc::Receiver<Control>,
    work: Work,
    native_rtc: bool,
    system_mic: bool,
    cancel: oneshot::Receiver<()>,
}
impl Call {
    fn emit(&self, method: &str, params: &Value) -> Result<(), String> {
        if method == "thread/realtime/transcript/done" {
            let role = match params["role"].as_str() {
                Some("user") => "user",
                Some("assistant") => "assistant",
                _ => return Ok(()),
            };
            if let Some(text) = params["text"].as_str().filter(|t| !t.trim().is_empty()) {
                self.app.state::<AppState>().database()?.append_message(
                    &self.conversation,
                    role,
                    text,
                    "complete",
                )?;
            }
        }
        self.app
            .emit_to(
                "main",
                "live-voice",
                json!({"sessionId":self.id,"method":method,"params":params}),
            )
            .map_err(|e| e.to_string())
    }
    async fn run(
        &mut self,
        id: Option<String>,
        sdp: Option<String>,
        plan: bool,
    ) -> Result<(), String> {
        let app = self.app.clone();
        let state = app.state::<AppState>();
        let _guard = state.turns.acquire(&self.conversation)?;
        let _lease = state
            .operation
            .try_shared()
            .map_err(|_| "Wait for account changes to finish.")?;
        use lmcode_enterprise_core::policy::AccountType;
        let workspace = match crate::enterprise::current() {
            Some(_) => {
                let store = state.database()?;
                crate::workspace_ui::task_workspace(&store, &self.conversation)?
            }
            None => None,
        };
        let allowed = |service: &str, account| {
            crate::enterprise::agent::voice(service, account, workspace.as_deref())
        };
        let Some(id) = id else {
            allowed("gemini", AccountType::ApiKey)?;
            return gemini::run(self).await;
        };
        let agent = tokio::select! {
            _=&mut self.cancel=>return Ok(()),
            a=Agent::resolve(&state,&self.conversation,&id,plan)=>a?,
        };
        allowed(agent.instance.driver.id(), AccountType::Unknown)?;
        match agent.instance.driver {
            ProviderDriverKind::Codex => self.codex(agent, sdp).await,
            ProviderDriverKind::Antigravity => antigravity::run(self, agent).await,
            _ => Err("This connector has no native voice driver.".into()),
        }
    }

    async fn codex(&mut self, agent: Agent, sdp: Option<String>) -> Result<(), String> {
        let mut rpc = Rpc::from_invocation(&agent.invocation, "ChatGPT")?;
        let (method, params) = agent.thread();
        self.work.read_only = params["sandbox"] == "read-only";
        let thread = tokio::select! {
            _=&mut self.cancel=>return Ok(()),
            r=async {
                codex::initialize(&mut rpc).await?;
                let account=rpc.call("account/read",json!({})).await?;
                if account["account"]["type"]!="chatgpt"{return Err("Sign in with ChatGPT in Connected agents.".to_string())}
                rpc.call(method,params).await
            }=>r?,
        };
        let tid = thread["thread"]["id"]
            .as_str()
            .ok_or("Missing ChatGPT thread ID.")?;
        // Empty Codex threads have no rollout on disk. Anchor the user's
        // explicit start action before storing a resumable ID or retrying.
        if agent.saved.is_none() {
            rpc.call("thread/inject_items",json!({"threadId":tid,"items":[{"type":"message","role":"user","content":[{"type":"input_text","text":"Start voice."}]}]})).await?;
        }
        agent.bind(&self.app.state::<AppState>(), &self.conversation, tid)?;
        let (peer, sdp) = if self.native_rtc {
            let (peer, offer) = rtc::Peer::offer().await?;
            (Some(peer), Some(offer))
        } else {
            (None, sdp)
        };
        rpc.request("thread/realtime/start", start_params(tid, sdp))
            .await?;
        let result = self.stream(&mut rpc, tid, peer).await;
        let _ = timeout(
            Duration::from_secs(1),
            self.work.control(&mut rpc, tid, Control::Interrupt),
        )
        .await;
        if self.closed.is_none() {
            // The ordinary RPC call helper discards notifications. Keep receiving
            // final transcript parts while waiting for the stop acknowledgement.
            let _ = timeout(Duration::from_secs(2), self.finish(&mut rpc, tid)).await;
        }
        rpc.stop().await;
        result
    }

    async fn finish(&mut self, rpc: &mut Rpc, tid: &str) -> Result<(), String> {
        let id = rpc
            .request("thread/realtime/stop", json!({"threadId":tid}))
            .await?;
        loop {
            let msg = rpc.next().await?;
            if msg.get("method").is_none() && msg["id"] == id {
                return Ok(());
            }
            if msg.get("method").is_some() {
                self.notification(rpc, tid, msg).await?;
            }
        }
    }

    async fn notification(&mut self, rpc: &mut Rpc, tid: &str, msg: Value) -> Result<(), String> {
        let Some(method) = msg["method"].as_str() else {
            if let Some(error) = msg.get("error") {
                return Err(error["message"]
                    .as_str()
                    .unwrap_or("ChatGPT rejected voice input.")
                    .into());
            }
            return Ok(());
        };
        if let Some(id) = msg.get("id") {
            if msg["params"]["threadId"] == tid {
                if let Some(request) = self.work.request(&msg) {
                    if self.work.read_only {
                        if let Some(reply) = self
                            .work
                            .decide(request["key"].as_str().unwrap_or_default(), false)
                        {
                            return rpc.send(reply).await;
                        }
                    }
                    return self.emit("voice/approval", &request);
                }
            }
            return rpc.unsupported(id).await;
        }
        let params = &msg["params"];
        if params["threadId"] != tid {
            return Ok(());
        }
        match method {
            "thread/realtime/closed" => self.closed = Some(params.clone()),
            "thread/realtime/error" => {
                return Err(params["message"]
                    .as_str()
                    .unwrap_or("ChatGPT voice error.")
                    .into())
            }
            "thread/realtime/started"
            | "thread/realtime/sdp"
            | "thread/realtime/outputAudio/delta"
            | "thread/realtime/transcript/delta"
            | "thread/realtime/transcript/done" => self.emit(method, params)?,
            _ => self.activity(method, params)?,
        }
        Ok(())
    }

    async fn stream(
        &mut self,
        rpc: &mut Rpc,
        tid: &str,
        mut peer: Option<rtc::Peer>,
    ) -> Result<(), String> {
        let mut microphone = None;
        let mut last_level_emit = std::time::Instant::now()
            .checked_sub(Duration::from_millis(100))
            .unwrap_or_else(std::time::Instant::now);
        while self.closed.is_none() {
            tokio::select! {
                _ = &mut self.cancel => break,
                Some(control) = self.controls.recv() => match control {
                    Control::Mute(muted) if self.system_mic && peer.is_some()=>{
                        microphone=if muted {None}else{Some(mic::Mic::open()?)};
                    }
                    other=>self.work.control(rpc,tid,other).await?,
                },
                data=mic::Mic::next(&mut microphone)=>{
                    let data=data?;
                    if let Some(p)=peer.as_mut(){
                        if last_level_emit.elapsed() >= Duration::from_millis(80) {
                            last_level_emit = std::time::Instant::now();
                            let energy=data.as_chunks::<2>().0.iter().map(|s| (i16::from_le_bytes([s[0],s[1]]) as f32/32768.).powi(2)).sum::<f32>();
                            self.emit("voice/level",&json!({"level":(8.*(energy/480.).sqrt()).min(1.)}))?;
                        }
                        p.send(&data).await?;
                    }
                }
                input = self.input.recv() => {
                    let Some(input) = input else { break };
                    if let (Some(rtc),Input::Audio(data,_))=(&mut peer,&input){
                        rtc.send(&STANDARD.decode(data).map_err(|_|"Invalid audio.")?).await?;
                        continue
                    }
                    let (method, params) = append(tid, input);
                    timeout(Duration::from_secs(3), rpc.request(method, params))
                        .await.map_err(|_| "ChatGPT audio stalled.")??;
                }
                event=async{
                    match peer.as_mut(){Some(p)=>p.events.recv().await,None=>std::future::pending().await}
                }=>match event{
                    Some(rtc::Event::Ready)=>{
                        if self.system_mic{microphone=Some(mic::Mic::open()?)}
                        self.emit("thread/realtime/started",&json!({"threadId":tid}))?;
                    },
                    Some(rtc::Event::Audio(bytes))=>self.emit("thread/realtime/outputAudio/delta",&json!({"threadId":tid,"audio":{"data":STANDARD.encode(bytes),"sampleRate":24000,"numChannels":1}}))?,
                    _=>return Err("Native voice connection lost.".into())
                },
                msg = rpc.next() => {
                    let msg=msg?;
                    if let Some(p)=peer.as_mut(){
                        if msg["params"]["threadId"]==tid && msg.get("id").is_none(){
                            match msg["method"].as_str(){
                                Some("thread/realtime/started")=>continue,
                                Some("thread/realtime/sdp")=>{
                                    p.answer(msg["params"]["sdp"].as_str().ok_or("Missing voice answer.")?.to_owned()).await?;
                                    continue
                                }
                                _=>{}
                            }
                        }
                    }
                    self.notification(rpc,tid,msg).await?
                },
            }
        }
        Ok(())
    }
}

fn start_params(tid: &str, sdp: Option<String>) -> Value {
    let transport = match sdp {
        Some(sdp) => json!({"type":"webrtc","sdp":sdp}),
        None => json!({"type":"websocket"}),
    };
    json!({"threadId":tid,"outputModality":"audio","version":"v3","transport":transport,"includeStartupContext":true,"flushTranscriptTailOnSessionEnd":true})
}
fn append(tid: &str, input: Input) -> (&'static str, Value) {
    match input {
        Input::Audio(data, n) => (
            "thread/realtime/appendAudio",
            json!({"threadId":tid,"audio":{"data":data,"sampleRate":24000,"numChannels":1,"samplesPerChannel":n,"itemId":null}}),
        ),
        Input::Text(text) => (
            "thread/realtime/appendText",
            json!({"threadId":tid,"role":"user","text":text}),
        ),
    }
}

#[tauri::command]
#[expect(clippy::too_many_arguments, reason = "Keep the existing named Tauri arguments and injected state")]
pub async fn live_voice_start(
    app: AppHandle,
    calls: State<'_, Calls>,
    state: State<'_, AppState>,
    session_id: String,
    conversation_id: String,
    instance_id: Option<String>,
    sdp: Option<String>,
    plan_mode: Option<bool>,
    native_rtc: Option<bool>,
    system_mic: Option<bool>,
) -> Result<(), String> {
    {
        let store = state.database()?;
        if !store.conversation_exists(&conversation_id)? {
            return Err("Thread no longer exists.".into());
        }
    }
    let (control_tx, controls) = mpsc::channel(8);
    let (tx, input) = mpsc::channel(32);
    let (stop, cancel) = oneshot::channel();
    let (done, finished) = oneshot::channel();
    {
        let mut slot = calls.0.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return Err("Another voice call is active.".into());
        }
        *slot = Some(Handle {
            id: session_id.clone(),
            input: tx,
            controls: control_tx,
            cancel: stop,
            finished,
        });
    }
    tauri::async_runtime::spawn(async move {
        let mut call = Call {
            app,
            id: session_id,
            conversation: conversation_id,
            closed: None,
            controls,
            work: Work::default(),
            native_rtc: native_rtc.unwrap_or(false),
            system_mic: system_mic.unwrap_or(false),
            input,
            cancel,
        };
        let result = call.run(instance_id, sdp, plan_mode.unwrap_or(false)).await;
        if let Err(message) = result {
            let _ = call.emit("thread/realtime/error", &json!({"message":message}));
        }
        let _ = call.emit(
            "thread/realtime/closed",
            &call.closed.clone().unwrap_or_else(|| json!({})),
        );
        call.app.state::<Calls>().remove(Some(&call.id));
        let _ = done.send(());
    });
    Ok(())
}

#[tauri::command]
pub fn live_voice_control(
    calls: State<'_, Calls>,
    session_id: String,
    approval: Option<String>,
    allow: Option<bool>,
    muted: Option<bool>,
) -> Result<(), String> {
    let control = match approval {
        None if muted.is_some() => Control::Mute(muted.unwrap_or(true)),
        Some(key) => Control::Decide(key, allow.unwrap_or(false)),
        None => Control::Interrupt,
    };
    calls
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|h| h.id == session_id)
        .ok_or("Call ended.")?
        .controls
        .try_send(control)
        .map_err(|_| "Voice control unavailable.".into())
}

#[tauri::command(async)]
pub fn live_voice_audio(
    calls: State<'_, Calls>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    if data.len() > 64000 {
        return Err("Audio chunk too large.".into());
    }
    let n = STANDARD
        .decode(&data)
        .map_err(|_| "Invalid PCM data.")?
        .len();
    if n == 0 || n % 2 != 0 {
        return Err("Expected PCM16.".into());
    }
    calls.send(&session_id, Input::Audio(data, n / 2))
}
#[tauri::command]
pub fn live_voice_text(
    calls: State<'_, Calls>,
    session_id: String,
    text: String,
) -> Result<(), String> {
    if text.trim().is_empty() || text.len() > 8192 {
        return Err("Invalid voice message.".into());
    }
    calls.send(&session_id, Input::Text(text))
}
#[tauri::command]
pub async fn live_voice_stop(calls: State<'_, Calls>, session_id: String) -> Result<(), String> {
    if let Some(handle) = calls.remove(Some(&session_id)) {
        let _ = handle.cancel.send(());
        timeout(Duration::from_secs(18), handle.finished)
            .await
            .map_err(|_| "Voice is still syncing the transcript.")?
            .map_err(|_| "Voice session exited unexpectedly.")?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn enable_microphone(app: &tauri::App) -> tauri::Result<()> {
    use gtk::prelude::*;
    use webkit2gtk::{
        PermissionRequestExt, SettingsExt, UserMediaPermissionRequest,
        UserMediaPermissionRequestExt, WebViewExt,
    };
    if let Some(main) = app.get_webview_window("main") {
        main.with_webview(|webview| {
            let view = webview.inner();
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_media_stream(true);
                settings.set_enable_webrtc(true);
            }
            view.connect_permission_request(|view, request| {
                let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else {
                    return false;
                };
                if !media.is_for_audio_device() || media.is_for_video_device() {
                    return false;
                }
                let parent = view
                    .toplevel()
                    .and_then(|w| w.downcast::<gtk::Window>().ok());
                let dialog = gtk::MessageDialog::new(
                    parent.as_ref(),
                    gtk::DialogFlags::MODAL,
                    gtk::MessageType::Question,
                    gtk::ButtonsType::YesNo,
                    "Allow LM Code to use your microphone for this call?",
                );
                let request = request.clone();
                dialog.connect_response(move |d, response| {
                    if response == gtk::ResponseType::Yes {
                        request.allow()
                    } else {
                        request.deny()
                    }
                    d.close();
                });
                dialog.show_all();
                true
            });
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[tokio::test]
    async fn a_cancelled_read_keeps_partial_audio_frames() {
        let mut command = tokio::process::Command::new("sh");
        command.args([
            "-c",
            r#"printf '{"method":"thread/realtime/'; read line; printf 'started"}\n'"#,
        ]);
        let mut rpc = Rpc::spawn(command, "test voice server").unwrap();
        assert!(timeout(Duration::from_millis(100), rpc.next())
            .await
            .is_err());
        rpc.request("thread/realtime/appendText", json!({}))
            .await
            .unwrap();
        assert_eq!(
            rpc.next().await.unwrap()["method"],
            "thread/realtime/started"
        );
        rpc.stop().await;
    }

    #[test]
    fn live_commands_are_registered() {
        let handler = include_str!("lib.rs")
            .split_once("generate_handler![")
            .unwrap()
            .1
            .split_once("];")
            .unwrap()
            .0;
        for command in [
            "options", "save", "start", "audio", "text", "control", "stop",
        ] {
            assert!(handler.contains(&format!("live_voice::live_voice_{command},")));
        }
    }
    #[test]
    fn transport_preserves_sdp() {
        assert_eq!(
            start_params("t", Some("v=0\r\n".into())),
            json!({"threadId":"t","outputModality":"audio","version":"v3","transport":{"type":"webrtc","sdp":"v=0\r\n"},"includeStartupContext":true,"flushTranscriptTailOnSessionEnd":true})
        );
        assert_eq!(
            start_params("t", None)["transport"],
            json!({"type":"websocket"})
        );
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn realtime_frames_round_trip_over_stdio() {
        let mut rpc = Rpc::spawn(tokio::process::Command::new("cat"), "echo").unwrap();
        let audio = append("t", Input::Audio("AAA=".into(), 1));
        let text = append("t", Input::Text("wait".into()));
        for (index, (method, params)) in [
            ("thread/realtime/start", start_params("t", None)),
            audio,
            text,
            ("thread/realtime/stop", json!({"threadId":"t"})),
        ]
        .into_iter()
        .enumerate()
        {
            rpc.request(method, params).await.unwrap();
            let frame = rpc.next().await.unwrap();
            assert_eq!(frame["jsonrpc"], "2.0");
            assert_eq!(frame["id"], index + 1);
            assert_eq!(
                frame["method"],
                [
                    "thread/realtime/start",
                    "thread/realtime/appendAudio",
                    "thread/realtime/appendText",
                    "thread/realtime/stop"
                ][index]
            );
            assert_eq!(frame["params"]["threadId"], "t");
            if index == 1 {
                assert_eq!(
                    frame["params"]["audio"],
                    json!({"sampleRate":24000,"numChannels":1,"data":"AAA=","samplesPerChannel":1,"itemId":null})
                )
            }
            if index == 2 {
                assert_eq!(
                    frame["params"],
                    json!({"threadId":"t","role":"user","text":"wait"})
                )
            }
        }
        rpc.stop().await;
    }
}
