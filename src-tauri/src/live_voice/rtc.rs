//! Some desktop webviews lack RTCPeerConnection. Keep the same Web Audio
//! PCM interface while negotiating the ChatGPT WebRTC transport in Rust.
use super::*;
use std::sync::Arc;
use webrtc::{
    api::{
        media_engine::{MediaEngine, MIME_TYPE_OPUS},
        APIBuilder,
    },
    media::Sample,
    peer_connection::{
        peer_connection_state::RTCPeerConnectionState as Status,
        sdp::session_description::RTCSessionDescription, RTCPeerConnection,
    },
    rtp_transceiver::{
        rtp_codec::{RTCRtpCodecCapability, RTCRtpCodecParameters, RTPCodecType},
        rtp_sender::RTCRtpSender,
    },
    track::track_local::track_local_static_sample::TrackLocalStaticSample,
};

pub enum Event {
    Ready,
    Audio(Vec<u8>),
    Failed,
}

pub struct Peer {
    connection: Arc<RTCPeerConnection>,
    audio: Arc<TrackLocalStaticSample>,
    encoder: opus::Encoder,
    samples: Vec<i16>,
    rtcp_task: tokio::task::JoinHandle<()>,
    pub events: mpsc::Receiver<Event>,
}
fn err(e: impl std::fmt::Display) -> String {
    format!("Voice transport: {e}")
}

impl Peer {
    pub async fn offer() -> Result<(Self, String), String> {
        let opus = RTCRtpCodecCapability {
            mime_type: MIME_TYPE_OPUS.into(),
            clock_rate: 48000,
            channels: 2,
            sdp_fmtp_line: "minptime=10;useinbandfec=1".into(),
            ..Default::default()
        };
        let mut engine = MediaEngine::default();
        engine
            .register_codec(
                RTCRtpCodecParameters {
                    capability: opus.clone(),
                    payload_type: 111,
                    ..Default::default()
                },
                RTPCodecType::Audio,
            )
            .map_err(err)?;
        let api = APIBuilder::new().with_media_engine(engine).build();
        let connection = Arc::new(
            api.new_peer_connection(Default::default())
                .await
                .map_err(err)?,
        );
        let audio = Arc::new(TrackLocalStaticSample::new(
            opus,
            "microphone".into(),
            "lm-code".into(),
        ));
        let sender: Arc<RTCRtpSender> = connection.add_track(audio.clone()).await.map_err(err)?;
        let (tx, events) = mpsc::channel(64);
        let rtcp_task = tokio::spawn(async move { while sender.read_rtcp().await.is_ok() {} });
        let peer = Self {
            connection,
            audio,
            encoder: opus::Encoder::new(24000, opus::Channels::Mono, opus::Application::Voip)
                .map_err(err)?,
            samples: vec![],
            rtcp_task,
            events,
        };
        let pc = &peer.connection;
        let status = tx.clone();
        pc.on_peer_connection_state_change(Box::new(move |s| {
            let status = status.clone();
            Box::pin(async move {
                match s {
                    Status::Connected => {
                        let _ = status.send(Event::Ready).await;
                    }
                    Status::Disconnected | Status::Failed | Status::Closed => {
                        let _ = status.send(Event::Failed).await;
                    }
                    _ => {}
                }
            })
        }));
        pc.on_track(Box::new(move |track, _, _| {
            let tx = tx.clone();
            Box::pin(async move {
                let Ok(mut decoder) = opus::Decoder::new(24000, opus::Channels::Mono) else {
                    let _ = tx.send(Event::Failed).await;
                    return;
                };
                let mut buf = vec![0i16; 2880];
                while let Ok((packet, _)) = track.read_rtp().await {
                    let Ok(n) = decoder.decode(&packet.payload, &mut buf, false) else {
                        continue;
                    };
                    let bytes = buf[..n].iter().flat_map(|s| s.to_le_bytes()).collect();
                    if tx.send(Event::Audio(bytes)).await.is_err() {
                        break;
                    }
                }
            })
        }));
        pc.create_data_channel("oai-events", None)
            .await
            .map_err(err)?;
        let offer = pc.create_offer(None).await.map_err(err)?;
        let mut complete = pc.gathering_complete_promise().await;
        pc.set_local_description(offer).await.map_err(err)?;
        let _ = timeout(Duration::from_secs(2), complete.recv()).await;
        let sdp = pc
            .local_description()
            .await
            .ok_or("Missing local voice offer.")?
            .sdp;
        Ok((peer, sdp))
    }
    pub async fn answer(&mut self, sdp: String) -> Result<(), String> {
        self.connection
            .set_remote_description(RTCSessionDescription::answer(sdp).map_err(err)?)
            .await
            .map_err(err)
    }
    pub async fn send(&mut self, pcm: &[u8]) -> Result<(), String> {
        // Bound buffered audio to 2 seconds at 24 kHz so a stalled encoder/sink
        // never accumulates unbounded PCM memory.
        const MAX_BUFFERED_SAMPLES: usize = 48_000;
        self.samples.extend(
            pcm.as_chunks::<2>().0.iter()
                .map(|p| i16::from_le_bytes([p[0], p[1]])),
        );
        if self.samples.len() > MAX_BUFFERED_SAMPLES {
            let excess = self.samples.len() - MAX_BUFFERED_SAMPLES;
            self.samples.drain(..excess);
        }
        while self.samples.len() >= 480 {
            let data = self
                .encoder
                .encode_vec(&self.samples[..480], 1275)
                .map_err(err)?;
            self.samples.drain(..480);
            self.audio
                .write_sample(&Sample {
                    data: data.into(),
                    duration: Duration::from_millis(20),
                    ..Default::default()
                })
                .await
                .map_err(err)?;
        }
        Ok(())
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        self.rtcp_task.abort();
        let pc = self.connection.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let _ = pc.close().await;
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn native_peer_offers_only_opus_and_data() {
        let (_peer, sdp) = Peer::offer().await.unwrap();
        assert!(sdp.contains("opus/48000/2"));
        assert!(sdp.contains("m=application"));
        assert!(!sdp.contains("m=video"));
    }
}

// Run only with an explicitly selected synthetic coding prompt. No microphone,
// speaker, project files or existing conversation are used.
#[cfg(test)]
#[tokio::test]
#[ignore = "uses a connected ChatGPT account and a synthetic 24 kHz PCM16 prompt"]
async fn connected_voice_interrupt() -> Result<(), String> {
    let input = std::fs::read(std::env::var("LM_VOICE_TEST_PCM").map_err(err)?).map_err(err)?;
    let temp = tempfile::tempdir().map_err(err)?;
    let mut command = tokio::process::Command::new(
        std::env::var("LM_VOICE_TEST_CODEX").unwrap_or_else(|_| "codex".into()),
    );
    command.current_dir(temp.path()).arg("app-server");
    for key in ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"] {
        command.env_remove(key);
    }
    let mut rpc = Rpc::spawn(command, "ChatGPT")?;
    codex::initialize(&mut rpc).await?;
    let thread = rpc
        .call(
            "thread/start",
            json!({"cwd":temp.path(),"sandbox":"read-only","approvalPolicy":"never"}),
        )
        .await?;
    let tid = thread["thread"]["id"].as_str().ok_or("No ID")?;
    let (mut peer, sdp) = Peer::offer().await?;
    rpc.request("thread/realtime/start", start_params(tid, Some(sdp)))
        .await?;
    let mut ticks = tokio::time::interval(Duration::from_millis(20));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut packets = input.as_chunks::<960>().0.iter();
    let mut delay = 75;
    let mut ready = false;
    let mut heard = false;
    let mut transcribed = false;
    let mut interrupted = false;
    let deadline = tokio::time::sleep(Duration::from_secs(65));
    tokio::pin!(deadline);
    loop {
        tokio::select! {
            _=&mut deadline=>break,
            _=ticks.tick(), if ready=>{
                let packet=if delay>0 {delay-=1;&[0;960][..]}else{packets.next().unwrap_or(&[0;960])};
                peer.send(packet).await?;
            }
            ev=peer.events.recv()=>match ev{
                Some(Event::Ready)=>ready=true,
                Some(Event::Audio(bytes))=>heard|=bytes.as_chunks::<2>().0.iter().any(|s|i16::from_le_bytes([s[0],s[1]]).unsigned_abs()>300),
                _=>return Err("WebRTC disconnected".into())
            },
            m=rpc.next()=>{
                let m=m?;
                let p=&m["params"];
                if let Some(id)=m.get("id").filter(|_|m.get("method").is_some()){rpc.unsupported(id).await?;continue}
                if m.get("error").is_some(){return Err(m["error"]["message"].to_string())}
                match m["method"].as_str(){
                    Some("thread/realtime/sdp")=>peer.answer(p["sdp"].as_str().unwrap().to_string()).await?,
                    Some("thread/realtime/transcript/done") if p["role"]=="user"=>transcribed=true,
                    Some("thread/realtime/error")=>return Err(p["message"].to_string()),
                    Some("turn/started")=>{rpc.request("turn/interrupt",json!({"threadId":tid,"turnId":p["turn"]["id"]})).await?;},
                    Some("turn/completed")=>interrupted=p["turn"]["status"]=="interrupted",
                    _=>{}
                }
            }
        }
        if heard && transcribed && interrupted {
            break;
        }
    }
    rpc.call("thread/realtime/stop", json!({"threadId":tid}))
        .await?;
    rpc.stop().await;
    assert!(
        heard && transcribed && interrupted,
        "ready={ready} heard={heard} transcribed={transcribed} interrupted={interrupted}"
    );
    Ok(())
}
