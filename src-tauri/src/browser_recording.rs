//! Records a page of the browser panel as a video: pictures of the page at a
//! steady pace, written by the person's own FFmpeg into their video folder.
use crate::inspector_browser::{self as browser, Frame, PIXELS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    future::Future,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::watch,
};

type R<T> = Result<T, String>;
const LONGEST: u64 = 10 * 60;
/// A larger page is recorded at half its size.
const MOST: usize = 2560 * 1600;
const MARKS: &str = include_str!("browser_recording_marks.js");
const UNMARK: &str = "(function(){var marks=window[Symbol.for('lmcode.recording')];if(marks)marks.end()})()";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    path: String,
    seconds: f64,
    bytes: u64,
}
struct Now {
    label: String,
    begun: Instant,
    stop: watch::Sender<bool>,
    over: watch::Receiver<Option<R<Saved>>>,
}
static NOW: Mutex<Option<Now>> = Mutex::new(None);
/// Only files made here are opened or shown again.
static MADE: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn lock<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Wish {
    /// Pictures in a second.
    rate: u32,
    /// Shows the pointer, clicks and shortcut keys.
    marks: bool,
    path: Option<String>,
}

fn halve(frame: Frame) -> Frame {
    let (width, height) = (frame.width / 2, frame.height / 2);
    let mut pixels = Vec::with_capacity(width * height * 4);
    for y in 0..height {
        let rows = [&frame.pixels[2 * y * frame.width * 4..], &frame.pixels[(2 * y + 1) * frame.width * 4..]];
        for x in 0..width {
            for part in 0..4 {
                let at = 2 * x * 4 + part;
                let sum: u16 = rows.iter().map(|row| u16::from(row[at]) + u16::from(row[at + 4])).sum();
                pixels.push((sum / 4) as u8);
            }
        }
    }
    Frame { width, height, pixels }
}
/// The video keeps the size it began with, also when the panel changes.
fn fit(frame: Frame, width: usize, height: usize) -> Vec<u8> {
    let frame = if frame.width * frame.height > MOST { halve(frame) } else { frame };
    if (frame.width, frame.height) == (width, height) {
        return frame.pixels;
    }
    let mut canvas = [0, 0, 0, 255].repeat(width * height);
    let part = frame.width.min(width) * 4;
    for (into, from) in canvas.chunks_mut(width * 4).zip(frame.pixels.chunks(frame.width.max(1) * 4)) {
        into[..part].copy_from_slice(&from[..part]);
    }
    canvas
}

/// Writes pictures until it is told to stop. `take` answers `None` when the page is gone.
async fn write<F>(program: &Path, encoder: &[String], part: &Path, rate: u32, stop: &mut watch::Receiver<bool>, take: impl Fn() -> F) -> R<f64>
where
    F: Future<Output = R<Option<Frame>>>,
{
    let first = take().await?.ok_or("Open a page first.")?;
    let half = if first.width * first.height > MOST { 2 } else { 1 };
    // H.264 wants even numbers.
    let (width, height) = (((first.width / half) & !1).max(2), ((first.height / half) & !1).max(2));
    let latest = Mutex::new(Arc::new(fit(first, width, height)));
    let mut command = tokio::process::Command::new(program);
    command
        .args(["-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pixel_format", PIXELS, "-video_size"])
        .arg(format!("{width}x{height}"))
        .args(["-framerate", &rate.to_string(), "-i", "pipe:0", "-an"])
        .args(encoder)
        .arg(part)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = crate::execution::managed_spawn(command).map_err(|e| format!("FFmpeg could not start: {e}"))?;
    let mut input = child.stdin().take().ok_or("FFmpeg takes no pictures.")?;
    let log = child.stderr().take();
    let log = tokio::spawn(async move {
        let mut text = Vec::new();
        if let Some(log) = log {
            let _ = log.take(16 * 1024).read_to_end(&mut text).await;
        }
        String::from_utf8_lossy(&text).into_owned()
    });
    let pause = Duration::from_secs(1) / rate;
    let mut written = 0u64;
    let looking = async {
        loop {
            let begun = Instant::now();
            match take().await {
                Ok(Some(frame)) => *lock(&latest) = Arc::new(fit(frame, width, height)),
                Ok(None) => return,
                // A page that is hidden or loading keeps its last picture.
                Err(_) => {}
            }
            tokio::time::sleep(pause.saturating_sub(begun.elapsed()).max(Duration::from_millis(4))).await;
        }
    };
    let writing = async {
        // Late pictures are caught up, so the video is as long as it took.
        let mut beat = tokio::time::interval(pause);
        while written < LONGEST * u64::from(rate) {
            beat.tick().await;
            let picture = lock(&latest).clone();
            if input.write_all(&picture).await.is_err() {
                break;
            }
            written += 1;
        }
    };
    tokio::select! { () = looking => {}, () = writing => {}, _ = stop.changed() => {} }
    drop(input);
    let ended = tokio::time::timeout(Duration::from_secs(90), child.wait()).await.map_err(|_| "FFmpeg did not finish the video.")?.map_err(|e| e.to_string())?;
    if !ended.success() {
        let log = log.await.unwrap_or_default();
        return Err(format!("FFmpeg could not write the video: {}", log.lines().last().unwrap_or("no details").chars().take(300).collect::<String>()));
    }
    Ok(written as f64 / f64::from(rate))
}

/// `localhost 5173 2027-01-31 18.05.10.mp4` in the person's video folder.
fn target(folder: &Path, page: Option<&tauri::Url>) -> R<PathBuf> {
    let site: String = page.map(|page| match (page.host_str(), page.port()) {
        (Some(host), Some(port)) => format!("{host} {port}"),
        (Some(host), None) => host.trim_start_matches("www.").to_string(),
        _ => page.path().rsplit('/').next().unwrap_or_default().to_string(),
    }).unwrap_or_default().chars().filter(|c| c.is_alphanumeric() || " .-_".contains(*c)).take(60).collect();
    let site = if site.trim_matches([' ', '.']).is_empty() { "Page" } else { site.trim_matches([' ', '.']) };
    std::fs::create_dir_all(folder).map_err(|e| format!("Could not make the folder {}: {e}", folder.display()))?;
    let stem = format!("{site} {}", chrono::Local::now().format("%Y-%m-%d %H.%M.%S"));
    (1..100).map(|count| folder.join(if count == 1 { format!("{stem}.mp4") } else { format!("{stem} {count}.mp4") })).find(|path| !path.exists()).ok_or_else(|| "There are too many recordings with this name.".into())
}
fn state() -> Value {
    lock(&NOW).as_ref().map_or(Value::Null, |now| json!({"label":now.label,"seconds":now.begun.elapsed().as_secs_f64()}))
}

async fn start(app: &AppHandle, label: String, wish: Wish) -> R<Value> {
    let (program, encoder) = tauri::async_runtime::spawn_blocking(crate::media::live_encoder).await.map_err(|e| e.to_string())??;
    let view = browser::view_of(app, &label).ok_or("Open a page first.")?;
    let folder = app.path().video_dir().or_else(|_| app.path().home_dir().map(|home| home.join("Videos"))).map_err(|e| e.to_string())?.join("LM Code");
    let path = target(&folder, view.url().ok().as_ref())?;
    let part = path.with_extension("part.mp4");
    let rate = if wish.rate == 0 { 15 } else { wish.rate.clamp(5, 30) };
    let (stop, mut stopped) = watch::channel(false);
    let (told, over) = watch::channel(None);
    {
        let mut now = lock(&NOW);
        if now.is_some() {
            return Err("Another page is being recorded. Stop that first.".into());
        }
        *now = Some(Now { label: label.clone(), begun: Instant::now(), stop, over });
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = app.emit("browser-recording", state());
        let marked = Mutex::new(None::<Instant>);
        let take = || async {
            if wish.marks && lock(&marked).is_none_or(|at| at.elapsed() > Duration::from_secs(1)) {
                *lock(&marked) = Some(Instant::now());
                if let Some(view) = browser::view_of(&app, &label) {
                    let _ = view.eval(MARKS);
                }
            }
            browser::frame(&app, &label).await
        };
        let result = write(&program, &encoder, &part, rate, &mut stopped, take).await.and_then(|seconds| {
            std::fs::rename(&part, &path).map_err(|e| format!("Could not save the video: {e}"))?;
            lock(&MADE).push(path.clone());
            Ok(Saved { path: path.to_string_lossy().into_owned(), seconds, bytes: std::fs::metadata(&path).map_or(0, |file| file.len()) })
        });
        let _ = std::fs::remove_file(&part);
        if let Some(view) = browser::view_of(&app, &label) {
            let _ = view.eval(UNMARK);
        }
        lock(&NOW).take();
        let _ = app.emit("browser-recording", match &result { Ok(saved) => json!({"label":label,"saved":saved}), Err(error) => json!({"label":label,"error":error}) });
        let _ = told.send(Some(result));
    });
    Ok(state())
}
async fn stop() -> R<Value> {
    let Some(mut over) = lock(&NOW).as_ref().map(|now| { let _ = now.stop.send(true); now.over.clone() }) else { return Ok(Value::Null) };
    let result = over.wait_for(Option::is_some).await.map_err(|_| "The recording ended.")?.clone();
    result.unwrap_or_else(|| Err("The recording ended.".into())).map(|saved| json!(saved))
}

/// `start`, `stop` and `state`, and `show`, `play` and `pictures` for a video made here.
#[tauri::command]
pub async fn browser_record(app: AppHandle, action: String, label: Option<String>, wish: Option<Wish>) -> R<Value> {
    use tauri_plugin_opener::OpenerExt;
    let wish = wish.unwrap_or_default();
    match action.as_str() {
        "state" => return Ok(state()),
        "start" => return start(&app, label.unwrap_or_default(), wish).await,
        "stop" => return stop().await,
        _ => {}
    }
    let path = wish.path.map(PathBuf::from).filter(|path| lock(&MADE).contains(path)).ok_or("This recording was not made here.")?;
    if !path.is_file() {
        return Err("The recording was moved or deleted.".into());
    }
    let text = path.to_string_lossy().into_owned();
    match action.as_str() {
        "show" => app.opener().reveal_item_in_dir(&path).map(|()| Value::Null).map_err(|e| e.to_string()),
        "play" => app.opener().open_path(text, None::<&str>).map(|()| Value::Null).map_err(|e| e.to_string()),
        "pictures" => tauri::async_runtime::spawn_blocking(move || crate::media::moments(&path)).await.map_err(|e| e.to_string())?.map(Value::String),
        _ => Err("Unknown action.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(width: usize, height: usize, color: [u8; 4]) -> Frame {
        Frame { width, height, pixels: color.repeat(width * height) }
    }

    #[test]
    fn a_picture_of_another_size_does_not_break_the_video() {
        let red = [0, 0, 255, 255];
        assert_eq!(fit(plain(4, 2, red), 4, 2), red.repeat(8));
        let smaller = fit(plain(2, 1, red), 4, 2);
        assert_eq!((&smaller[..8], &smaller[8..12], smaller.len()), (&red.repeat(2)[..], &[0, 0, 0, 255][..], 32));
        assert_eq!(fit(plain(9, 9, red), 4, 2), red.repeat(8));
        let half = halve(Frame { width: 2, height: 2, pixels: [[0, 0, 0, 255], [100, 0, 0, 255], [0, 40, 0, 255], [100, 0, 0, 255]].concat() });
        assert_eq!((half.width, half.height, half.pixels), (1, 1, vec![50, 10, 0, 255]));
    }

    #[test]
    fn the_file_is_named_after_the_page() {
        let folder = tempfile::tempdir().unwrap();
        let name = |url: &str| target(folder.path(), Some(&url.parse().unwrap())).unwrap().file_name().unwrap().to_string_lossy().into_owned();
        assert!(name("http://localhost:5173/a?b=1").starts_with("localhost 5173 20"));
        assert!(name("https://www.example.com/x").starts_with("example.com 20"));
        assert!(name("file:///home/me/%2e%2e/index.html").starts_with("index.html 20"));
        assert!(name("about:blank").starts_with("blank 20"));
        let first = target(folder.path(), None).unwrap();
        std::fs::write(&first, "").unwrap();
        assert_ne!(target(folder.path(), None).unwrap(), first);
    }

    /// Needs FFmpeg, like the other media tests.
    #[tokio::test]
    async fn the_video_is_as_long_as_the_recording() {
        let Ok((program, encoder)) = crate::media::live_encoder() else { return };
        let folder = tempfile::tempdir().unwrap();
        let part = folder.path().join("page.mp4");
        let (stop, mut stopped) = watch::channel(false);
        let shown = Mutex::new(0u8);
        let take = || async {
            let mut shown = lock(&shown);
            *shown = shown.wrapping_add(9);
            Ok(Some(plain(321, 201, [*shown, 90, 200, 255])))
        };
        let begun = Instant::now();
        let (seconds, ()) = tokio::join!(write(&program, &encoder, &part, 10, &mut stopped, take), async { tokio::time::sleep(Duration::from_millis(1500)).await; stop.send(true).unwrap(); });
        let seconds = seconds.unwrap();
        assert!((1.2..=begun.elapsed().as_secs_f64()).contains(&seconds), "{seconds}");
        assert!(crate::media::moments(&part).unwrap().starts_with("data:image/jpeg;base64,"));

        // The page was closed: what is there is kept.
        let (_stop, mut stopped) = watch::channel(false);
        let left = Mutex::new(4);
        let take = || async { let mut left = lock(&left); *left -= 1; Ok((*left > 0).then(|| plain(64, 64, [1, 2, 3, 255]))) };
        write(&program, &encoder, &part, 10, &mut stopped, take).await.unwrap();
        assert!(part.metadata().unwrap().len() > 100);
    }
}
