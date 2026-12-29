//! Optional PipeWire input for Linux builds without webview microphone support.
//! Never selected automatically in response to a denied permission.
use std::process::Stdio;
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
};

pub struct Mic {
    child: Child,
    frame: [u8; 960],
    filled: usize,
}
impl Mic {
    pub fn open() -> Result<Self, String> {
        if !cfg!(target_os = "linux") {
            return Err("System microphone requires Linux PipeWire.".into());
        }
        let mut cmd = Command::new("pw-record");
        cmd.args([
            "--raw",
            "--latency",
            "20ms",
            "--format",
            "s16",
            "--rate",
            "24000",
            "--channels",
            "1",
            "-",
        ])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        #[cfg(target_os = "linux")]
        unsafe {
            cmd.pre_exec(|| {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL);
                Ok(())
            });
        }
        let child = cmd
            .spawn()
            .map_err(|e| format!("Cannot start PipeWire: {e}"))?;
        Ok(Self {
            child,
            frame: [0; 960],
            filled: 0,
        })
    }
    pub async fn next(mic: &mut Option<Self>) -> Result<[u8; 960], String> {
        let Some(mic) = mic else {
            return std::future::pending().await;
        };
        let input = mic.child.stdout.as_mut().ok_or("No microphone stream.")?;
        while mic.filled < mic.frame.len() {
            let n = input
                .read(&mut mic.frame[mic.filled..])
                .await
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("PipeWire microphone disconnected.".into());
            }
            mic.filled += n;
        }
        mic.filled = 0;
        Ok(mic.frame)
    }
}
