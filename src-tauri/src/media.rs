//! Pictures, video and sound in a project: details, playback, thumbnails and
//! quick exports.
//!
//! Playback streams from disk through a private URI scheme, so a long recording
//! never travels through the bridge or stays in memory. Everything that has to
//! decode a file uses the user's own FFmpeg. Without it, files still open and
//! play when the web view knows their format.
//!
//! FFmpeg gets fixed argument lists and local files only. An export writes a
//! new file beside the original and never replaces one.
use lmcode_enterprise_core::paths::Access;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock, Mutex, PoisonError,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    Emitter, Manager,
};

pub const SCHEME: &str = "lmcode-media";
const PROGRESS: &str = "media-progress";
const MAX_OPEN: usize = 128;
/// One answer to a player. It asks for the next part itself.
const MAX_CHUNK: u64 = 4 * 1024 * 1024;
const QUICK: Duration = Duration::from_secs(20);
const LONG: Duration = Duration::from_secs(60 * 60);
const MAX_STILL: usize = 24 * 1024 * 1024;
const CACHE_LIMIT: u64 = 3 * 1024 * 1024 * 1024;
const CACHE_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Files shown in the media view, newest first.
const MAX_LISTED: usize = 2000;
const MAX_VISITED: usize = 250_000;
const LIST_TIME: Duration = Duration::from_secs(6);
/// Numbered pictures from a render. More than this become one entry.
const SEQUENCE: usize = 12;

// ---- Files ----------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Image,
    Video,
    Audio,
}

/// The kind a file name promises. Content is checked again before use.
pub fn kind_of(path: &str) -> Option<Kind> {
    let extension = path.rsplit(['/', '\\']).next()?.rsplit_once('.')?.1;
    Some(match extension.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "heic" | "heif" | "tif"
        | "tiff" | "psd" | "exr" | "hdr" | "tga" => Kind::Image,
        "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" | "ogv" | "mpg" | "mpeg" | "m2ts"
        | "mxf" | "wmv" | "flv" | "3gp" => Kind::Video,
        "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" | "oga" | "opus" | "aif" | "aiff"
        | "wma" => Kind::Audio,
        _ => return None,
    })
}

struct Located {
    absolute: PathBuf,
    size: u64,
    modified: u128,
    kind: Kind,
    mime: &'static str,
    format: &'static str,
}

impl Located {
    /// Changes when the file does, so nothing shows an older version.
    fn key(&self, what: &str) -> String {
        let mut hash = Sha256::new();
        hash.update(self.absolute.to_string_lossy().as_bytes());
        hash.update(format!("|{}|{}|{what}", self.size, self.modified));
        format!("{:x}", hash.finalize())[..40].to_owned()
    }
    fn input(&self) -> String {
        format!("file:{}", self.absolute.to_string_lossy())
    }
}

/// Open a project file as media. The content decides, so a playlist or script
/// with a video name never reaches FFmpeg.
fn locate(root: &str, path: &str) -> Result<Located, String> {
    let (absolute, mut file) = crate::editor::scoped_file(root, path)?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    let mut head = vec![0u8; 512];
    let read = file.read(&mut head).map_err(|e| e.to_string())?;
    head.truncate(read);
    let (kind, mime, format) = identify(&head, path)
        .ok_or("This file is not a picture, video or sound that LM Code can open.")?;
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.into_std().duration_since(UNIX_EPOCH).ok())
        .map_or(0, |time| time.as_nanos());
    Ok(Located {
        absolute,
        size: meta.len(),
        modified,
        kind,
        mime,
        format,
    })
}

pub(crate) fn identify(head: &[u8], path: &str) -> Option<(Kind, &'static str, &'static str)> {
    if let Some(mime) = crate::file_preview::sniff_media_mime(head) {
        let format = mime.strip_prefix("image/")?;
        return Some((Kind::Image, mime, format));
    }
    let extension = path
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    if let Some((kind, mime, format)) = crate::file_preview::sniff_audio_or_video(head, &extension)
    {
        return Some((
            if kind == "audio" {
                Kind::Audio
            } else {
                Kind::Video
            },
            mime,
            format,
        ));
    }
    let magic = match extension.as_str() {
        "psd" => (b"8BPS".as_slice(), "image/vnd.adobe.photoshop", "psd"),
        "exr" => (b"\x76\x2f\x31\x01".as_slice(), "image/x-exr", "exr"),
        "hdr" => (b"#?".as_slice(), "image/vnd.radiance", "hdr"),
        _ => return None,
    };
    head.starts_with(magic.0)
        .then_some((Kind::Image, magic.1, magic.2))
}

// ---- FFmpeg ---------------------------------------------------------------

struct Tools {
    ffmpeg: PathBuf,
    ffprobe: Option<PathBuf>,
    encoders: HashSet<String>,
}

const MISSING: &str =
    "This needs FFmpeg, which was not found on this computer. Install FFmpeg, then try again.";

fn program(path: &Path) -> Command {
    let mut command = Command::new(path);
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

/// Looked up again until it is found, so installing FFmpeg needs no restart.
fn tools() -> Result<Arc<Tools>, String> {
    static FOUND: LazyLock<Mutex<Option<Arc<Tools>>>> = LazyLock::new(Default::default);
    let mut found = FOUND.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(tools) = found.as_ref().filter(|tools| tools.ffmpeg.is_file()) {
        return Ok(tools.clone());
    }
    let find = |name| crate::provider_hub::process::resolve_binary(Some(name), "");
    let ffmpeg = find("ffmpeg").ok_or(MISSING)?;
    let listing = program(&ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .map_err(|_| MISSING)?;
    let encoders = String::from_utf8_lossy(&listing.stdout)
        .lines()
        .filter_map(|line| line.split_whitespace().nth(1).map(str::to_owned))
        .collect();
    let tools = Arc::new(Tools {
        ffmpeg,
        ffprobe: find("ffprobe"),
        encoders,
    });
    *found = Some(tools.clone());
    Ok(tools)
}

impl Tools {
    fn has(&self, encoder: &str) -> bool {
        self.encoders.contains(encoder)
    }
    /// H.264 with whatever this FFmpeg was built with.
    fn h264(&self, quality: u32) -> Result<Vec<String>, String> {
        let args: Vec<String> = if self.has("libx264") {
            vec![
                "-c:v".into(),
                "libx264".into(),
                "-preset".into(),
                "medium".into(),
                "-crf".into(),
                quality.to_string(),
            ]
        } else if self.has("h264_videotoolbox") {
            vec![
                "-c:v".into(),
                "h264_videotoolbox".into(),
                "-q:v".into(),
                (100 - quality * 2).to_string(),
            ]
        } else if self.has("libopenh264") {
            vec![
                "-c:v".into(),
                "libopenh264".into(),
                "-b:v".into(),
                if quality < 20 { "12M" } else { "5M" }.into(),
            ]
        } else {
            return Err(
                "This FFmpeg cannot write H.264 video. Install a build that includes x264.".into(),
            );
        };
        Ok([args, words("-pix_fmt yuv420p -movflags +faststart")].concat())
    }
}

fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_owned).collect()
}

/// Told how far along a job is, from 0 to 1.
type Report<'a> = &'a (dyn Fn(f64) + Sync);

struct Run<'a> {
    limit: Duration,
    cancel: Option<&'a AtomicBool>,
    /// The length of the result in seconds, and who wants to hear about it.
    progress: Option<(f64, Report<'a>)>,
}

impl Run<'_> {
    const QUICK: Run<'static> = Run {
        limit: QUICK,
        cancel: None,
        progress: None,
    };

    /// Runs a program to its end. Returns its output and the end of its log.
    fn go(&self, path: &Path, args: &[String]) -> Result<(Vec<u8>, String), String> {
        let mut child = program(path)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start {}: {e}", path.display()))?;
        let stdout = child.stdout.take().ok_or("No output.")?;
        let stderr = child.stderr.take().ok_or("No log.")?;
        let (status, output, log) = std::thread::scope(|scope| {
            let output = scope.spawn(move || {
                let mut bytes = Vec::new();
                if let Some((length, report)) = self.progress {
                    for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                        if let Some(time) = line
                            .strip_prefix("out_time_us=")
                            .and_then(|v| v.parse::<f64>().ok())
                        {
                            report((time / 1e6 / length.max(0.01)).clamp(0.0, 0.99));
                        }
                    }
                } else {
                    let _ = stdout.take(MAX_STILL as u64 + 1).read_to_end(&mut bytes);
                }
                bytes
            });
            let log = scope.spawn(move || {
                let mut last = VecDeque::new();
                for line in BufReader::new(stderr).split(b'\n').map_while(Result::ok) {
                    last.push_back(String::from_utf8_lossy(&line).into_owned());
                    if last.len() > 60 {
                        last.pop_front();
                    }
                }
                last.into_iter().collect::<Vec<_>>().join("\n")
            });
            let started = Instant::now();
            let status = loop {
                match child.try_wait() {
                    Ok(Some(status)) => break Ok(status),
                    Ok(None) => {}
                    Err(e) => break Err(e.to_string()),
                }
                let stopped = self.cancel.is_some_and(|flag| flag.load(Ordering::Relaxed));
                if stopped || started.elapsed() > self.limit {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(if stopped {
                        "Cancelled."
                    } else {
                        "This took too long and was stopped."
                    }
                    .into());
                }
                std::thread::sleep(Duration::from_millis(12));
            };
            (
                status,
                output.join().unwrap_or_default(),
                log.join().unwrap_or_default(),
            )
        });
        if !status?.success() {
            let reason = log
                .lines()
                .rev()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .unwrap_or("no details");
            let reason: String = reason.chars().take(300).collect();
            return Err(format!("FFmpeg could not process this file: {reason}"));
        }
        if output.len() > MAX_STILL {
            return Err("The result is too large to show here.".into());
        }
        Ok((output, log))
    }

    fn ffmpeg(&self, args: Vec<String>) -> Result<(Vec<u8>, String), String> {
        let tools = tools()?;
        let mut all = words("-hide_banner -nostdin -y");
        if self.progress.is_some() {
            all.extend(words("-nostats -progress pipe:1"));
        }
        all.extend(args);
        self.go(&tools.ffmpeg, &all)
    }
}

/// Local files only: a crafted file must not make FFmpeg open an address.
fn read_input(file: &Located, seek: Option<f64>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(seek) = seek.filter(|time| *time > 0.0) {
        args.extend(["-ss".to_owned(), format!("{seek:.3}")]);
    }
    args.extend(words("-protocol_whitelist file,pipe -i"));
    args.push(file.input());
    args
}

// ---- Details --------------------------------------------------------------

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub duration: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub channels: Option<u32>,
    pub sample_rate: Option<u32>,
    pub bit_rate: Option<u64>,
}

fn number(value: &Value) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|n| n.is_finite())
}

fn details_from(probe: &Value) -> Details {
    let streams = probe["streams"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let stream = |kind: &str| {
        streams
            .iter()
            .find(|s| s["codec_type"] == kind && s["disposition"]["attached_pic"] != 1)
    };
    let (video, audio) = (stream("video"), stream("audio"));
    let size = |key: &str| {
        video
            .and_then(|v| v[key].as_u64())
            .map(|n| n as u32)
            .filter(|n| *n > 0)
    };
    let turned = video.is_some_and(|v| {
        let sides = v["side_data_list"]
            .as_array()
            .into_iter()
            .flatten()
            .find_map(|side| number(&side["rotation"]));
        let degrees = sides
            .or_else(|| number(&v["tags"]["rotate"]))
            .unwrap_or(0.0);
        (degrees.abs() as i64) % 180 == 90
    });
    let (width, height) = if turned {
        (size("height"), size("width"))
    } else {
        (size("width"), size("height"))
    };
    let ratio = |text: &Value| {
        let (top, bottom) = text.as_str()?.split_once('/')?;
        let rate = top.parse::<f64>().ok()? / bottom.parse::<f64>().ok()?;
        (rate.is_finite() && rate > 0.0 && rate < 1000.0).then_some(rate)
    };
    let name = |s: Option<&Value>| s.and_then(|s| s["codec_name"].as_str()).map(str::to_owned);
    Details {
        duration: number(&probe["format"]["duration"])
            .or_else(|| video.or(audio).and_then(|s| number(&s["duration"])))
            .filter(|n| *n > 0.0),
        width,
        height,
        fps: video.and_then(|v| ratio(&v["avg_frame_rate"]).or_else(|| ratio(&v["r_frame_rate"]))),
        video_codec: name(video),
        audio_codec: name(audio),
        channels: audio.and_then(|a| a["channels"].as_u64()).map(|n| n as u32),
        sample_rate: audio
            .and_then(|a| number(&a["sample_rate"]))
            .map(|n| n as u32),
        bit_rate: number(&probe["format"]["bit_rate"]).map(|n| n as u64),
    }
}

fn probe(file: &Located) -> Result<Details, String> {
    let tools = tools()?;
    let ffprobe = tools.ffprobe.as_ref().ok_or(MISSING)?;
    let mut args = words(
        "-v error -print_format json -show_format -show_streams -protocol_whitelist file,pipe",
    );
    args.push(file.input());
    let (output, _) = Run::QUICK.go(ffprobe, &args)?;
    let value: Value =
        serde_json::from_slice(&output).map_err(|_| "Could not read this file's details.")?;
    Ok(details_from(&value))
}

// ---- Playback -------------------------------------------------------------

#[derive(Clone)]
struct Playable {
    path: PathBuf,
    mime: String,
}

#[derive(Default)]
pub struct MediaStore {
    open: Mutex<(VecDeque<String>, HashMap<String, Playable>)>,
    /// Set where players need an ordinary address.
    port: std::sync::OnceLock<u16>,
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

fn plain(status: StatusCode) -> Response<Vec<u8>> {
    let mut response = Response::new(Vec::new());
    *response.status_mut() = status;
    response
}

pub fn refused() -> Response<Vec<u8>> {
    plain(StatusCode::FORBIDDEN)
}

/// The part of a file a `Range` header asks for, as first and last byte.
fn range(header: &str, size: u64) -> Option<(u64, u64)> {
    let (from, to) = header
        .strip_prefix("bytes=")?
        .split(',')
        .next()?
        .trim()
        .split_once('-')?;
    let (first, last) = match (from.parse::<u64>(), to.parse::<u64>()) {
        (Ok(first), Ok(last)) => (first, last),
        (Ok(first), Err(_)) if to.is_empty() => (first, size.checked_sub(1)?),
        (Err(_), Ok(tail)) if from.is_empty() && tail > 0 => {
            (size.saturating_sub(tail), size.checked_sub(1)?)
        }
        _ => return None,
    };
    let last = last.min(size.checked_sub(1)?);
    (first <= last).then_some((first, last))
}

struct Part {
    file: std::fs::File,
    mime: String,
    size: u64,
    first: u64,
    last: u64,
    asked: bool,
}

impl Part {
    fn status(&self) -> StatusCode {
        if self.asked || self.last + 1 < self.size {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        }
    }
    fn headers(&self) -> Vec<(&'static str, String)> {
        let mut headers = vec![
            ("content-type", self.mime.clone()),
            ("content-length", (self.last - self.first + 1).to_string()),
            ("accept-ranges", "bytes".into()),
            ("cache-control", "no-store".into()),
            ("x-content-type-options", "nosniff".into()),
        ];
        if self.status() == StatusCode::PARTIAL_CONTENT {
            headers.push((
                "content-range",
                format!("bytes {}-{}/{}", self.first, self.last, self.size),
            ));
        }
        headers
    }
}

impl MediaStore {
    /// An address the player can open. It only works inside this app.
    fn register(&self, path: PathBuf, mime: &str) -> String {
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some((id, _)) = open
            .1
            .iter()
            .find(|(_, item)| item.path == path && item.mime == mime)
        {
            return self.address(id);
        }
        while open.0.len() >= MAX_OPEN {
            if let Some(oldest) = open.0.pop_front() {
                open.1.remove(&oldest);
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        open.0.push_back(id.clone());
        open.1.insert(
            id.clone(),
            Playable {
                path,
                mime: mime.into(),
            },
        );
        self.address(&id)
    }

    /// The file behind an address, and the part of it that was asked for.
    fn part(&self, path: &str, asked: Option<&str>) -> Result<Part, StatusCode> {
        let id = path.trim_matches('/');
        let item = self
            .open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .1
            .get(id)
            .cloned();
        let item = item.ok_or(StatusCode::NOT_FOUND)?;
        let file = std::fs::File::open(&item.path).map_err(|_| StatusCode::NOT_FOUND)?;
        let size = file
            .metadata()
            .ok()
            .filter(|meta| meta.is_file())
            .ok_or(StatusCode::NOT_FOUND)?
            .len();
        let bounds = match asked {
            Some(text) => range(text, size),
            None => (size > 0).then(|| (0, size - 1)),
        };
        let (first, last) = bounds.ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
        Ok(Part {
            file,
            mime: item.mime,
            size,
            first,
            last,
            asked: asked.is_some(),
        })
    }

    pub fn respond<T>(&self, request: &Request<T>) -> Response<Vec<u8>> {
        if request.method() != Method::GET && request.method() != Method::HEAD {
            return plain(StatusCode::METHOD_NOT_ALLOWED);
        }
        let asked = request
            .headers()
            .get(header::RANGE)
            .and_then(|value| value.to_str().ok());
        let mut part = match self.part(request.uri().path(), asked) {
            Ok(part) => part,
            Err(status) => return plain(status),
        };
        // This answer is built in memory. A player asks for the next part itself.
        part.last = part.last.min(part.first + MAX_CHUNK - 1);
        let mut body = Vec::new();
        if request.method() == Method::GET {
            let length = part.last - part.first + 1;
            body.reserve_exact(length as usize);
            if part.file.seek(SeekFrom::Start(part.first)).is_err()
                || (&part.file).take(length).read_to_end(&mut body).is_err()
            {
                return plain(StatusCode::INTERNAL_SERVER_ERROR);
            }
        }
        let mut answer = Response::builder().status(part.status());
        for (name, value) in part.headers() {
            answer = answer.header(name, value);
        }
        answer
            .body(body)
            .unwrap_or_else(|_| plain(StatusCode::INTERNAL_SERVER_ERROR))
    }

    fn start(&self, job: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.jobs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(job.into(), flag.clone());
        flag
    }
    fn finish(&self, job: &str) {
        self.jobs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(job);
    }
}

impl MediaStore {
    fn address(&self, id: &str) -> String {
        if let Some(port) = self.port.get() {
            return format!("http://127.0.0.1:{port}/{id}");
        }
        if cfg!(any(target_os = "windows", target_os = "android")) {
            format!("http://{SCHEME}.localhost/{id}")
        } else {
            format!("{SCHEME}://localhost/{id}")
        }
    }
}

/// GStreamer, the player behind WebKitGTK, cannot open an address of our own
/// kind. On Linux the same files are therefore also served on this computer
/// only. The random name of a file is the key to it.
pub async fn serve(app: tauri::AppHandle) -> std::io::Result<()> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let _ = app.state::<MediaStore>().port.set(port);
    loop {
        let (socket, _) = listener.accept().await?;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            // A player closes the connection whenever it seeks.
            let _ = answer(socket, port, |path, asked| {
                app.state::<MediaStore>().part(path, asked)
            })
            .await;
        });
    }
}

async fn answer(
    mut socket: tokio::net::TcpStream,
    port: u16,
    find: impl Fn(&str, Option<&str>) -> Result<Part, StatusCode>,
) -> std::io::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
    let mut head = Vec::new();
    let read = async {
        while !head.windows(4).any(|end| end == b"\r\n\r\n") && head.len() < 16 * 1024 {
            if socket.read_buf(&mut head).await? == 0 {
                break;
            }
        }
        std::io::Result::Ok(())
    };
    tokio::time::timeout(Duration::from_secs(10), read)
        .await
        .map_err(|_| std::io::ErrorKind::TimedOut)??;
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut request = httparse::Request::new(&mut headers);
    let complete = request
        .parse(&head)
        .is_ok_and(|status| status.is_complete());
    let value = |name: &str| {
        let found = request
            .headers
            .iter()
            .find(|header| header.name.eq_ignore_ascii_case(name))?;
        std::str::from_utf8(found.value).ok()
    };
    // The host is checked so no web page can reach this under another name.
    let own = value("host") == Some(format!("127.0.0.1:{port}").as_str());
    let get = request.method == Some("GET");
    let found = if !complete || !own {
        Err(StatusCode::FORBIDDEN)
    } else if !get && request.method != Some("HEAD") {
        Err(StatusCode::METHOD_NOT_ALLOWED)
    } else {
        find(request.path.unwrap_or_default(), value("range"))
    };
    let part = match found {
        Ok(part) => part,
        Err(status) => {
            let text =
                format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
            return socket.write_all(text.as_bytes()).await;
        }
    };
    let mut text = format!("HTTP/1.1 {}\r\nconnection: close\r\n", part.status());
    for (name, value) in part.headers() {
        text.push_str(&format!("{name}: {value}\r\n"));
    }
    text.push_str("\r\n");
    socket.write_all(text.as_bytes()).await?;
    if get {
        let mut file = tokio::fs::File::from_std(part.file);
        file.seek(SeekFrom::Start(part.first)).await?;
        tokio::io::copy(&mut file.take(part.last - part.first + 1), &mut socket).await?;
    }
    socket.shutdown().await
}

// ---- Cached results -------------------------------------------------------

fn cache_folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let folder = app.state::<crate::AppState>().data_dir.join("media-cache");
    std::fs::create_dir_all(&folder).map_err(|e| format!("Could not open the media cache: {e}"))?;
    Ok(folder)
}

/// Keep the cache small. Everything in it can be made again.
fn prune(folder: &Path, limit: u64) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut files: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok().filter(|meta| meta.is_file())?;
            Some((meta.modified().ok()?, meta.len(), entry.path()))
        })
        .collect();
    files.sort_by_key(|(modified, ..)| std::cmp::Reverse(*modified));
    let mut total = 0;
    for (modified, size, path) in files {
        total += size;
        let old = SystemTime::now()
            .duration_since(modified)
            .is_ok_and(|age| age > CACHE_AGE);
        if old || total > limit {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    use base64::Engine;
    format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

/// A small picture, made once and then read back.
fn cached(
    folder: &Path,
    key: &str,
    make: impl FnOnce() -> Result<Vec<u8>, String>,
) -> Result<Vec<u8>, String> {
    let path = folder.join(format!("{key}.img"));
    if let Ok(bytes) = std::fs::read(&path) {
        if !bytes.is_empty() {
            return Ok(bytes);
        }
    }
    let bytes = make()?;
    if bytes.is_empty() {
        return Err("This file has no picture at that point.".into());
    }
    let part = folder.join(format!("{}.part", uuid::Uuid::new_v4()));
    if std::fs::write(&part, &bytes).is_ok() {
        let _ = std::fs::rename(&part, &path);
    }
    Ok(bytes)
}

fn thumbnail(file: &Located, size: u32) -> Result<Vec<u8>, String> {
    let scale =
        format!("scale='if(gte(iw,ih),min({size},iw),-2)':'if(gte(iw,ih),-2,min({size},ih))'");
    let mut args;
    if file.kind == Kind::Video {
        let length = probe(file)
            .ok()
            .and_then(|details| details.duration)
            .unwrap_or(0.0);
        args = read_input(file, Some((length * 0.1).min(3.0)));
        args.extend([
            "-frames:v".into(),
            "1".into(),
            "-an".into(),
            "-vf".into(),
            scale,
        ]);
        args.extend(words(
            "-c:v mjpeg -q:v 4 -pix_fmt yuvj420p -f image2pipe pipe:1",
        ));
    } else {
        args = read_input(file, None);
        args.extend(["-frames:v".into(), "1".into(), "-vf".into(), scale]);
        // Pictures keep their transparency.
        args.extend(words(if tools()?.has("libwebp") {
            "-c:v libwebp -quality 82 -f image2pipe pipe:1"
        } else {
            "-c:v png -f image2pipe pipe:1"
        }));
    }
    Ok(Run::QUICK.ffmpeg(args)?.0)
}

/// A picture of any format as a JPEG that fits the limits for models.
pub(crate) fn shrink(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if identify(&bytes[..bytes.len().min(512)], "").is_none_or(|(kind, ..)| kind != Kind::Image) {
        return Err("This is not a picture.".into());
    }
    let file = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
    std::fs::write(file.path(), bytes).map_err(|e| e.to_string())?;
    let mut args = words("-protocol_whitelist file,pipe -i");
    args.push(format!("file:{}", file.path().to_string_lossy()));
    args.extend(words("-frames:v 1 -vf scale='if(gte(iw,ih),min(2560,iw),-2)':'if(gte(iw,ih),-2,min(2560,ih))' -c:v mjpeg -q:v 3 -pix_fmt yuvj420p -f image2pipe pipe:1"));
    Ok(Run::QUICK.ffmpeg(args)?.0)
}

fn image_mime(bytes: &[u8]) -> &'static str {
    crate::file_preview::sniff_media_mime(bytes).unwrap_or("image/png")
}

/// Evenly spaced frames in rows, from one decoder per frame.
fn frame_sheet(
    file: &Located,
    times: &[f64],
    cell: (u32, u32),
    columns: usize,
) -> Result<Vec<u8>, String> {
    let (width, height) = cell;
    let mut args = Vec::new();
    for time in times {
        args.extend(words("-threads 1"));
        args.extend(read_input(file, Some(*time)));
    }
    let mut filter = String::new();
    for index in 0..times.len() {
        filter.push_str(&format!("[{index}:v:0]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1,format=yuvj420p[f{index}];"));
    }
    let inputs: String = (0..times.len())
        .map(|index| format!("[f{index}]"))
        .collect();
    if times.len() == 1 {
        filter.push_str("[f0]null[out]");
    } else {
        let layout: Vec<_> = (0..times.len())
            .map(|index| {
                format!(
                    "{}_{}",
                    index % columns * width as usize,
                    index / columns * height as usize
                )
            })
            .collect();
        filter.push_str(&format!(
            "{inputs}xstack=inputs={}:layout={}:fill=black[out]",
            times.len(),
            layout.join("|")
        ));
    }
    args.extend([
        "-filter_complex".into(),
        filter,
        "-map".into(),
        "[out]".into(),
    ]);
    args.extend(words("-frames:v 1 -c:v mjpeg -q:v 4 -f image2pipe pipe:1"));
    Ok(Run::QUICK.ffmpeg(args)?.0)
}

fn spaced(start: f64, end: f64, count: usize) -> Vec<f64> {
    let step = (end - start).max(0.0) / count as f64;
    (0..count)
        .map(|index| start + step * (index as f64 + 0.5))
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Strip {
    image: String,
    frames: usize,
}

fn strip(file: &Located, folder: &Path) -> Result<Strip, String> {
    const FRAMES: usize = 12;
    if file.kind == Kind::Audio {
        let bytes = cached(folder, &file.key("wave-1"), || {
            let mut args = read_input(file, None);
            args.extend(words("-filter_complex [0:a:0]aformat=channel_layouts=mono,showwavespic=s=1400x160:colors=white:scale=sqrt -frames:v 1 -c:v png -f image2pipe pipe:1"));
            Ok(Run {
                limit: Duration::from_secs(90),
                ..Run::QUICK
            }
            .ffmpeg(args)?
            .0)
        })?;
        return Ok(Strip {
            image: data_url("image/png", &bytes),
            frames: 1,
        });
    }
    let bytes = cached(folder, &file.key("strip-1"), || {
        let details = probe(file)?;
        let length = details
            .duration
            .ok_or("This video does not say how long it is.")?;
        let shape = f64::from(details.width.unwrap_or(16)) / f64::from(details.height.unwrap_or(9));
        let width = ((90.0 * shape / 2.0).round() as u32 * 2).clamp(50, 240);
        frame_sheet(file, &spaced(0.0, length, FRAMES), (width, 90), FRAMES)
    })?;
    Ok(Strip {
        image: data_url("image/jpeg", &bytes),
        frames: FRAMES,
    })
}

/// A light copy for formats the web view cannot play.
fn preview_copy(
    file: &Located,
    folder: &Path,
    cancel: &AtomicBool,
    report: Report<'_>,
) -> Result<(PathBuf, &'static str), String> {
    // WebKitGTK always plays VP8 and Opus. H.264 depends on extra packages.
    let webm = cfg!(target_os = "linux");
    let video = file.kind == Kind::Video;
    let (extension, mime) = match (video, webm) {
        (true, true) => ("webm", "video/webm"),
        (true, false) => ("mp4", "video/mp4"),
        (false, true) => ("ogg", "audio/ogg"),
        (false, false) => ("m4a", "audio/mp4"),
    };
    let target = folder.join(format!("{}.{extension}", file.key("preview-1")));
    if target.is_file() {
        return Ok((target, mime));
    }
    let details = probe(file)?;
    let mut args = read_input(file, None);
    if video {
        args.extend(words("-map 0:v:0 -map 0:a:0? -sn -dn"));
        let rate = if details.fps.is_some_and(|fps| fps > 31.0) {
            "fps=30,"
        } else {
            ""
        };
        args.push("-vf".into());
        args.push(format!("{rate}scale='if(gte(iw,ih),min(1280,iw),-2)':'if(gte(iw,ih),-2,min(1280,ih))':flags=fast_bilinear,format=yuv420p"));
        if webm {
            let threads = std::thread::available_parallelism()
                .map_or(4, |n| n.get())
                .clamp(2, 8);
            args.extend(words(&format!("-c:v libvpx -deadline realtime -cpu-used 16 -slices 4 -threads {threads} -b:v 3500k -maxrate 6M -bufsize 6M -g 30 -auto-alt-ref 0 -lag-in-frames 0")));
        } else {
            args.extend(words(
                "-c:v libx264 -preset ultrafast -crf 24 -g 30 -movflags +faststart",
            ));
        }
    } else {
        args.extend(words("-map 0:a:0 -vn"));
    }
    args.extend(words(if webm {
        "-c:a libopus -b:a 128k -ac 2"
    } else {
        "-c:a aac -b:a 160k -ac 2"
    }));
    // Kept under another name until it is complete.
    let part = folder.join(format!("{}.part", uuid::Uuid::new_v4()));
    args.extend([
        "-f".into(),
        match extension {
            "webm" => "webm",
            "ogg" => "ogg",
            _ => "mp4",
        }
        .into(),
        part.to_string_lossy().into_owned(),
    ]);
    let run = Run {
        limit: LONG,
        cancel: Some(cancel),
        progress: Some((details.duration.unwrap_or(60.0), report)),
    };
    let result = run
        .ffmpeg(args)
        .and_then(|_| std::fs::rename(&part, &target).map_err(|e| e.to_string()));
    if let Err(error) = result {
        let _ = std::fs::remove_file(&part);
        return Err(error);
    }
    Ok((target, mime))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Loudness {
    /// LUFS over the whole file.
    integrated: f64,
    /// Highest true peak in dBTP.
    peak: f64,
    range: f64,
    #[serde(skip)]
    threshold: f64,
}

fn loudness_from(log: &str) -> Option<Loudness> {
    let text = &log[log.rfind('{')?..=log.rfind('}')?];
    let value: Value = serde_json::from_str(text).ok()?;
    Some(Loudness {
        integrated: number(&value["input_i"])?,
        peak: number(&value["input_tp"])?,
        range: number(&value["input_lra"])?,
        threshold: number(&value["input_thresh"])?,
    })
}

fn measure(file: &Located, cancel: Option<&AtomicBool>) -> Result<Loudness, String> {
    let mut args = read_input(file, None);
    args.extend(words(
        "-map 0:a:0 -af loudnorm=I=-14:TP=-1:LRA=11:print_format=json -f null -",
    ));
    let (_, log) = Run {
        limit: LONG,
        cancel,
        progress: None,
    }
    .ffmpeg(args)?;
    loudness_from(&log)
        .ok_or_else(|| "This file is silent, so its loudness cannot be measured.".into())
}

// ---- Exports --------------------------------------------------------------

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Span {
    start: f64,
    end: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Export {
    /// Part of a recording. `exact` encodes again, so the cut is on the frame.
    Clip {
        span: Span,
        exact: bool,
    },
    Frame {
        time: f64,
    },
    Audio {
        format: String,
        span: Option<Span>,
    },
    Gif {
        span: Span,
        width: u32,
    },
    /// A smaller MP4 that plays everywhere.
    Compress {
        height: u32,
        span: Option<Span>,
    },
    /// Another shape for another place, such as 9:16.
    Reframe {
        width: u32,
        height: u32,
        fill: Fill,
        span: Option<Span>,
    },
    /// Streaming loudness: -14 LUFS with peaks below -1 dBTP.
    Loudness,
    Image {
        width: Option<u32>,
        height: Option<u32>,
        fill: Fill,
        format: String,
    },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Fill {
    Crop,
    Blur,
    Fit,
}

struct Plan {
    args: Vec<String>,
    suffix: String,
    extension: String,
    length: f64,
}

fn even(value: u32, limit: u32) -> Result<u32, String> {
    if !(16..=limit).contains(&value) {
        return Err(format!("Choose a size between 16 and {limit} pixels."));
    }
    Ok(value / 2 * 2)
}

fn plan(file: &Located, details: &Details, export: &Export) -> Result<Plan, String> {
    let total = details.duration.unwrap_or(0.0);
    let checked = |span: &Span| -> Result<Span, String> {
        let end = if total > 0.0 {
            span.end.min(total)
        } else {
            span.end
        };
        if !span.start.is_finite()
            || !end.is_finite()
            || span.start < 0.0
            || end - span.start < 0.04
        {
            return Err("Choose a start and an end inside the recording.".into());
        }
        Ok(Span {
            start: span.start,
            end,
        })
    };
    let part = |span: &Option<Span>| -> Result<(Vec<String>, f64), String> {
        let Some(span) = span else {
            return Ok((read_input(file, None), total));
        };
        let span = checked(span)?;
        let mut args = read_input(file, Some(span.start));
        args.extend(["-t".into(), format!("{:.3}", span.end - span.start)]);
        Ok((args, span.end - span.start))
    };
    let tools = tools()?;
    let original = file
        .absolute
        .extension()
        .map(|ext| ext.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let needs = |kind: Kind| {
        if file.kind == kind {
            Ok(())
        } else {
            Err("This export does not fit this kind of file.".to_owned())
        }
    };
    let sound = words("-c:a aac -b:a 256k");
    let streams = words("-map 0:v:0 -map 0:a:0? -sn -dn");
    let made = |args: Vec<Vec<String>>, suffix: &str, extension: &str, length: f64| {
        Ok(Plan {
            args: args.concat(),
            suffix: suffix.into(),
            extension: extension.into(),
            length,
        })
    };
    match export {
        Export::Clip { span, exact } => {
            let (input, length) = part(&Some(*span))?;
            if file.kind == Kind::Audio {
                return if *exact && matches!(original.as_str(), "wav" | "flac" | "mp3") {
                    made(
                        vec![input, words("-map 0:a:0 -vn")],
                        "-clip",
                        &original,
                        length,
                    )
                } else {
                    made(
                        vec![input, words("-map 0:a:0 -vn -c copy")],
                        "-clip",
                        &original,
                        length,
                    )
                };
            }
            needs(Kind::Video)?;
            if *exact {
                made(
                    vec![input, streams, tools.h264(17)?, sound],
                    "-clip",
                    "mp4",
                    length,
                )
            } else {
                made(
                    vec![
                        input,
                        streams,
                        words("-c copy -avoid_negative_ts make_zero"),
                    ],
                    "-clip",
                    &original,
                    length,
                )
            }
        }
        Export::Frame { time } => {
            needs(Kind::Video)?;
            let time = time.clamp(0.0, (total - 0.02).max(0.0));
            let name = format!("-frame-{}", clock(time).replace(':', "."));
            made(
                vec![
                    read_input(file, Some(time)),
                    words("-map 0:v:0 -frames:v 1 -update 1 -c:v png"),
                ],
                &name,
                "png",
                1.0,
            )
        }
        Export::Audio { format, span } => {
            if details.audio_codec.is_none() {
                return Err("This recording has no sound.".into());
            }
            let (input, length) = part(span)?;
            let codec = match format.as_str() {
                "wav" => "-c:a pcm_s24le -ar 48000",
                "mp3" => "-c:a libmp3lame -q:a 0",
                "m4a" => "-c:a aac -b:a 256k",
                _ => return Err("Choose WAV, MP3 or M4A.".into()),
            };
            made(
                vec![input, words("-map 0:a:0 -vn"), words(codec)],
                "-audio",
                format,
                length,
            )
        }
        Export::Gif { span, width } => {
            needs(Kind::Video)?;
            let (input, length) = part(&Some(*span))?;
            if length > 60.0 {
                return Err(
                    "A GIF of more than a minute would be huge. Choose a shorter part.".into(),
                );
            }
            let width = even(*width, 1280)?;
            let filter = format!("fps=15,scale='min({width},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4");
            made(
                vec![
                    input,
                    vec!["-an".into(), "-filter_complex".into(), filter],
                    words("-loop 0"),
                ],
                "",
                "gif",
                length,
            )
        }
        Export::Compress { height, span } => {
            needs(Kind::Video)?;
            let height = even(*height, 4320)?;
            let (input, length) = part(span)?;
            // The short side sets the size, so a vertical video stays vertical.
            let filter = format!(
                "scale='if(gte(iw,ih),-2,min({height},iw))':'if(gte(iw,ih),min({height},ih),-2)'"
            );
            made(
                vec![
                    input,
                    streams,
                    vec!["-vf".into(), filter],
                    tools.h264(23)?,
                    words("-c:a aac -b:a 160k"),
                ],
                &format!("-{height}p"),
                "mp4",
                length,
            )
        }
        Export::Reframe {
            width,
            height,
            fill,
            span,
        } => {
            needs(Kind::Video)?;
            let (width, height) = (even(*width, 4320)?, even(*height, 4320)?);
            let (input, length) = part(span)?;
            let filter = reframe(width, height, *fill);
            made(
                vec![
                    input,
                    vec!["-filter_complex".into(), format!("[0:v:0]{filter}[v]")],
                    words("-map [v] -map 0:a:0? -sn -dn"),
                    tools.h264(18)?,
                    sound,
                ],
                &format!("-{width}x{height}"),
                "mp4",
                length,
            )
        }
        Export::Loudness => {
            if details.audio_codec.is_none() {
                return Err("This recording has no sound.".into());
            }
            let now = measure(file, None)?;
            let filter = format!(
                "loudnorm=I=-14:TP=-1:LRA=11:measured_I={}:measured_TP={}:measured_LRA={}:measured_thresh={}:linear=true,aresample=48000",
                now.integrated, now.peak, now.range, now.threshold
            );
            let filter = vec!["-af".to_owned(), filter];
            if file.kind == Kind::Video {
                let extension = if matches!(original.as_str(), "mp4" | "mov" | "m4v" | "mkv") {
                    original.as_str()
                } else {
                    "mkv"
                };
                made(
                    vec![
                        read_input(file, None),
                        words("-map 0:v:0 -map 0:a:0 -c:v copy"),
                        filter,
                        sound,
                    ],
                    "-loudness",
                    extension,
                    total,
                )
            } else {
                made(
                    vec![
                        read_input(file, None),
                        words("-map 0:a:0 -vn"),
                        filter,
                        words("-c:a pcm_s24le"),
                    ],
                    "-loudness",
                    "wav",
                    total,
                )
            }
        }
        Export::Image {
            width,
            height,
            fill,
            format,
        } => {
            needs(Kind::Image)?;
            let codec = match format.as_str() {
                "png" => "-c:v png",
                "jpg" => "-c:v mjpeg -q:v 2 -pix_fmt yuvj444p",
                "webp" if tools.has("libwebp") => "-c:v libwebp -quality 90",
                _ => return Err("Choose PNG, JPG or WebP.".into()),
            };
            let (filter, suffix) = match (width, height) {
                (Some(width), Some(height)) => {
                    let size = (even(*width, 16384)?, even(*height, 16384)?);
                    (
                        Some(reframe(size.0, size.1, *fill)),
                        format!("-{}x{}", size.0, size.1),
                    )
                }
                (Some(width), None) => {
                    let width = even(*width, 16384)?;
                    (
                        Some(format!("scale={width}:-2:flags=lanczos")),
                        format!("-{width}w"),
                    )
                }
                _ => (None, String::new()),
            };
            let mut args = read_input(file, None);
            if let Some(filter) = filter {
                args.extend([
                    "-filter_complex".into(),
                    format!("[0:v:0]{filter}[v]"),
                    "-map".into(),
                    "[v]".into(),
                ]);
            }
            args.extend(words("-frames:v 1 -update 1"));
            made(vec![args, words(codec)], &suffix, format, 1.0)
        }
    }
}

fn reframe(width: u32, height: u32, fill: Fill) -> String {
    match fill {
        Fill::Crop => format!("scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},setsar=1"),
        Fill::Fit => format!("scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos,pad={width}:{height}:-1:-1:color=black,setsar=1"),
        Fill::Blur => format!("split[a][b];[a]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},scale=iw/8:-2,gblur=sigma=6,scale={width}:{height},eq=brightness=-0.08[c];[b]scale={width}:{height}:force_original_aspect_ratio=decrease:flags=lanczos[d];[c][d]overlay=(W-w)/2:(H-h)/2,setsar=1"),
    }
}

/// 75.5 becomes 01:15.500.
/// FFmpeg and what it needs to write a video that is being made right now.
pub(crate) fn live_encoder() -> Result<(PathBuf, Vec<String>), String> {
    let tools = tools()?;
    let args = tools.h264(20)?.into_iter().map(|arg| if arg == "medium" { "veryfast".into() } else { arg }).collect();
    Ok((tools.ffmpeg.clone(), args))
}
/// Six moments of a video in one picture, for a model that cannot watch it.
pub(crate) fn moments(path: &Path) -> Result<String, String> {
    let (Some(folder), Some(name)) = (path.parent().and_then(Path::to_str), path.file_name().and_then(|name| name.to_str())) else {
        return Err("This video has no name.".into());
    };
    let file = locate(folder, name)?;
    let details = probe(&file)?;
    let length = details.duration.ok_or("This video does not say how long it is.")?;
    let shape = f64::from(details.height.unwrap_or(9)) / f64::from(details.width.unwrap_or(16));
    let height = ((480.0 * shape / 2.0).round() as u32 * 2).clamp(120, 1040);
    Ok(data_url("image/jpeg", &frame_sheet(&file, &spaced(0.0, length, 6), (480, height), 3)?))
}

fn clock(seconds: f64) -> String {
    let millis = (seconds.max(0.0) * 1000.0).round() as u64;
    let (hours, minutes) = (millis / 3_600_000, millis / 60_000 % 60);
    let rest = format!(
        "{:02}:{:02}.{:03}",
        minutes,
        millis / 1000 % 60,
        millis % 1000
    );
    if hours > 0 {
        format!("{hours}:{rest}")
    } else {
        rest
    }
}

/// Take a free name beside the original. The empty file keeps others off it.
fn reserve(folder: &Path, stem: &str, suffix: &str, extension: &str) -> Result<PathBuf, String> {
    for attempt in 1..1000 {
        let count = if attempt == 1 {
            String::new()
        } else {
            format!("-{attempt}")
        };
        let path = folder.join(format!("{stem}{suffix}{count}.{extension}"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Could not write beside the original: {e}")),
        }
    }
    Err("There are too many exports of this file. Rename or remove some first.".into())
}

/// The path of a new file, relative to the project.
fn beside(path: &str, created: &Path) -> String {
    let name = created.file_name().unwrap_or_default().to_string_lossy();
    match path.rsplit_once('/') {
        Some((folder, _)) => format!("{folder}/{name}"),
        None => name.into_owned(),
    }
}

/// Write a new file through a hidden one, so a failure leaves nothing behind.
fn write_new(
    root: &str,
    path: &str,
    file: &Located,
    suffix: &str,
    extension: &str,
    write: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<String, String> {
    let folder = file.absolute.parent().ok_or("This file has no folder.")?;
    let stem = file
        .absolute
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let target = reserve(folder, &stem, suffix, extension)?;
    let relative = beside(path, &target);
    let part = folder.join(format!(
        ".lmcode-export-{}.{extension}",
        uuid::Uuid::new_v4()
    ));
    let result = crate::enterprise::guard::file(Some(Path::new(root)), &relative, Access::Write)
        .and_then(|()| write(&part))
        .and_then(|()| {
            std::fs::rename(&part, &target).map_err(|e| format!("Could not save the export: {e}"))
        });
    if let Err(error) = result {
        let _ = std::fs::remove_file(&part);
        let _ = std::fs::remove_file(&target);
        return Err(error);
    }
    Ok(relative)
}

fn export(
    root: &str,
    path: &str,
    request: &Export,
    cancel: &AtomicBool,
    report: Report<'_>,
) -> Result<String, String> {
    let file = locate(root, path)?;
    let details = if file.kind == Kind::Image {
        Details::default()
    } else {
        probe(&file)?
    };
    let plan = plan(&file, &details, request)?;
    write_new(root, path, &file, &plan.suffix, &plan.extension, |part| {
        let mut args = plan.args;
        args.push(part.to_string_lossy().into_owned());
        Run {
            limit: LONG,
            cancel: Some(cancel),
            progress: Some((plan.length, report)),
        }
        .ffmpeg(args)
        .map(drop)
    })
}

// ---- The project's media --------------------------------------------------

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    path: String,
    kind: Kind,
    size: u64,
    /// Milliseconds since 1970.
    modified: u64,
    /// How many numbered pictures this entry stands for.
    #[serde(skip_serializing_if = "Option::is_none")]
    sequence: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    items: Vec<Item>,
    truncated: bool,
}

fn millis(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |time| time.as_millis() as u64)
}

/// The name without its frame number: `shot-0042.png` belongs to `shot-#.png`.
fn series(path: &str) -> Option<String> {
    let (stem, extension) = path.rsplit_once('.')?;
    let name = stem.trim_end_matches(|c: char| c.is_ascii_digit());
    (stem.len() - name.len() >= 2).then(|| format!("{name}#.{extension}"))
}

fn library(root: &Path) -> Library {
    const SKIP: [&str; 9] = [
        "node_modules",
        "target",
        "__pycache__",
        "venv",
        "site-packages",
        "bower_components",
        "vendor",
        "Pods",
        "DerivedData",
    ];
    let allowed = crate::enterprise::guard::Listing::new(root);
    let started = Instant::now();
    let mut truncated = false;
    let mut items = Vec::new();
    // Renders are often ignored by Git, so ignore files do not count here.
    let walk = ignore::WalkBuilder::new(root)
        .standard_filters(false)
        .hidden(true)
        .follow_links(false)
        .filter_entry(|entry| {
            !entry.file_type().is_some_and(|kind| kind.is_dir())
                || !SKIP.contains(&entry.file_name().to_string_lossy().as_ref())
        })
        .build();
    for (visited, entry) in walk.flatten().enumerate() {
        if visited > MAX_VISITED || started.elapsed() > LIST_TIME {
            truncated = true;
            break;
        }
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let Ok(relative) = entry.path().strip_prefix(root) else {
            continue;
        };
        let path = relative.to_string_lossy().replace('\\', "/");
        let Some(kind) = kind_of(&path) else { continue };
        if allowed.as_ref().is_some_and(|rules| !rules.allows(&path)) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > 0 {
            items.push(Item {
                path,
                kind,
                size: meta.len(),
                modified: millis(&meta),
                sequence: None,
            });
        }
    }
    let mut counts: HashMap<String, usize> = HashMap::new();
    for item in items.iter().filter(|item| item.kind == Kind::Image) {
        if let Some(name) = series(&item.path) {
            *counts.entry(name).or_default() += 1;
        }
    }
    items.sort_by(|a, b| {
        b.modified
            .cmp(&a.modified)
            .then_with(|| a.path.cmp(&b.path))
    });
    let mut shown = HashSet::new();
    items.retain_mut(|item| {
        let Some(name) = series(&item.path).filter(|_| item.kind == Kind::Image) else {
            return true;
        };
        let count = counts.get(&name).copied().unwrap_or_default();
        if count <= SEQUENCE {
            return true;
        }
        item.sequence = Some(count);
        shown.insert(name)
    });
    truncated |= items.len() > MAX_LISTED;
    items.truncate(MAX_LISTED);
    Library { items, truncated }
}

/// The files among `paths` that exist in the project and changed after `since`.
fn lookup(root: &str, paths: &[String], since: u64) -> Vec<Item> {
    let base = Path::new(root);
    let mut seen = HashSet::new();
    paths
        .iter()
        .take(200)
        .filter_map(|raw| {
            let text = raw.trim().trim_start_matches("file://").replace('\\', "/");
            let path = match Path::new(&text).strip_prefix(base) {
                Ok(inside) => inside.to_string_lossy().into_owned(),
                Err(_) => text.trim_start_matches("./").to_owned(),
            };
            let kind = kind_of(&path)?;
            if !seen.insert(path.clone()) {
                return None;
            }
            crate::enterprise::guard::file(Some(base), &path, Access::Read).ok()?;
            let (absolute, _) = crate::editor::scoped_file(root, &path).ok()?;
            let meta = std::fs::metadata(absolute).ok()?;
            let modified = millis(&meta);
            (meta.len() > 0 && modified >= since).then_some(Item {
                path,
                kind,
                size: meta.len(),
                modified,
                sequence: None,
            })
        })
        .collect()
}

// ---- For models -----------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InspectRequest {
    path: String,
    start: Option<f64>,
    end: Option<f64>,
    frames: Option<usize>,
    #[serde(default)]
    loudness: bool,
}

/// What a recording contains, with a sheet of frames for models that see.
pub fn inspect(root: &Path, arguments: Value) -> Result<Value, String> {
    let request: InspectRequest = serde_json::from_value(arguments).map_err(|e| e.to_string())?;
    let file = locate(&root.to_string_lossy(), &request.path)?;
    if file.kind == Kind::Image {
        return Err("This is a picture. Use view_image to see it.".into());
    }
    let details = probe(&file)?;
    let mut out = json!({"path":request.path,"format":file.format,"sizeBytes":file.size,"details":details,"untrustedContent":true});
    if request.loudness && details.audio_codec.is_some() {
        out["loudness"] = serde_json::to_value(measure(&file, None)?).map_err(|e| e.to_string())?;
    }
    let count = request.frames.unwrap_or(9).min(16);
    if file.kind == Kind::Video && count > 0 {
        let total = details
            .duration
            .ok_or("This video does not say how long it is.")?;
        let start = request.start.unwrap_or(0.0).clamp(0.0, total);
        let end = request.end.unwrap_or(total).clamp(start, total);
        let times = spaced(start, end, count);
        let columns = (count as f64).sqrt().ceil() as usize;
        let shape = f64::from(details.width.unwrap_or(16)) / f64::from(details.height.unwrap_or(9));
        let (width, height) = if shape >= 1.0 {
            (480, (480.0 / shape) as u32 / 2 * 2)
        } else {
            ((480.0 * shape) as u32 / 2 * 2, 480)
        };
        let sheet = frame_sheet(&file, &times, (width.max(32), height.max(32)), columns)?;
        use base64::Engine;
        let labels: Vec<_> = times.iter().map(|time| clock(*time)).collect();
        out["frames"] = json!({"columns":columns,"times":labels});
        out["content"] = json!([
            {"type":"text","text":format!("{count} frames in reading order, {columns} per row, at {}.", labels.join(", "))},
            {"type":"image","mimeType":"image/jpeg","data":base64::engine::general_purpose::STANDARD.encode(sheet)}
        ]);
    }
    Ok(out)
}

pub(crate) fn definitions() -> Vec<(&'static str, &'static str, Value, Vec<&'static str>)> {
    vec![("media_inspect", "Look at a workspace video or sound file. Returns length, size in pixels, frame rate and codecs. For a video it also returns one sheet of evenly spaced frames with their times, which vision-capable models see. Narrow start and end (seconds) to look closer at one part. Set loudness to measure LUFS and true peak. To change media, run ffmpeg with the shell.", json!({"path":{"type":"string"},"start":{"type":"number","minimum":0},"end":{"type":"number","minimum":0},"frames":{"type":"integer","minimum":0,"maximum":16},"loudness":{"type":"boolean"}}), vec!["path"])]
}

// ---- Commands -------------------------------------------------------------

/// Decoding is heavy. A grid of thumbnails must not take the whole machine.
static DECODING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
static CONVERTING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

fn root_of(app: &tauri::AppHandle, root: &str) -> Result<String, String> {
    crate::editor::bound_root(&app.state::<crate::AppState>(), root)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    url: String,
    kind: Kind,
    mime_type: String,
    format: String,
    size_bytes: u64,
    details: Details,
    /// Whether frames, exports and preview copies are available.
    tools: bool,
}

#[tauri::command]
pub async fn media_open(
    app: tauri::AppHandle,
    root: String,
    path: String,
) -> Result<Opened, String> {
    let root = root_of(&app, &root)?;
    blocking(move || {
        let file = locate(&root, &path)?;
        let ready = tools().is_ok_and(|tools| tools.ffprobe.is_some());
        let details = if ready {
            probe(&file).unwrap_or_default()
        } else {
            Details::default()
        };
        Ok(Opened {
            url: app
                .state::<MediaStore>()
                .register(file.absolute.clone(), file.mime),
            kind: file.kind,
            mime_type: file.mime.into(),
            format: file.format.into(),
            size_bytes: file.size,
            details,
            tools: ready,
        })
    })
    .await
}

/// Runs one job that reports progress and can be stopped with `media_cancel`.
async fn job<T: Send + 'static>(
    app: tauri::AppHandle,
    id: String,
    work: impl FnOnce(&AtomicBool, Report<'_>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let flag = app.state::<MediaStore>().start(&id);
    let _turn = CONVERTING.acquire().await.map_err(|e| e.to_string())?;
    let (handle, name) = (app.clone(), id.clone());
    let result = if flag.load(Ordering::Relaxed) {
        Err("Cancelled.".into())
    } else {
        blocking(move || {
            let last = Mutex::new(0.0);
            work(&flag, &|done| {
                let mut last = last.lock().unwrap_or_else(PoisonError::into_inner);
                if done - *last >= 0.005 {
                    *last = done;
                    let _ = handle.emit(PROGRESS, json!({"job":name,"done":done}));
                }
            })
        })
        .await
    };
    app.state::<MediaStore>().finish(&id);
    result
}

#[tauri::command]
pub async fn media_preview(
    app: tauri::AppHandle,
    root: String,
    path: String,
    job_id: String,
) -> Result<String, String> {
    let root = root_of(&app, &root)?;
    let handle = app.clone();
    job(app, job_id, move |cancel, report| {
        let folder = cache_folder(&handle)?;
        prune(&folder, CACHE_LIMIT);
        let (copy, mime) = preview_copy(&locate(&root, &path)?, &folder, cancel, report)?;
        Ok(handle.state::<MediaStore>().register(copy, mime))
    })
    .await
}

#[tauri::command]
pub fn media_cancel(store: tauri::State<'_, MediaStore>, job_id: String) {
    if let Some(flag) = store
        .jobs
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&job_id)
    {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub async fn media_thumbnail(
    app: tauri::AppHandle,
    root: String,
    path: String,
    size: u32,
) -> Result<String, String> {
    let root = root_of(&app, &root)?;
    let _turn = DECODING.acquire().await.map_err(|e| e.to_string())?;
    blocking(move || {
        let size = size.clamp(64, 4096);
        let file = locate(&root, &path)?;
        if file.kind == Kind::Audio {
            return Err("Sound has no picture.".into());
        }
        let bytes = cached(
            &cache_folder(&app)?,
            &file.key(&format!("thumb-{size}")),
            || thumbnail(&file, size),
        )?;
        Ok(data_url(image_mime(&bytes), &bytes))
    })
    .await
}

#[tauri::command]
pub async fn media_strip(
    app: tauri::AppHandle,
    root: String,
    path: String,
) -> Result<Strip, String> {
    let root = root_of(&app, &root)?;
    let _turn = DECODING.acquire().await.map_err(|e| e.to_string())?;
    blocking(move || strip(&locate(&root, &path)?, &cache_folder(&app)?)).await
}

/// One full-size frame for the chat.
#[tauri::command]
pub async fn media_frame(
    app: tauri::AppHandle,
    root: String,
    path: String,
    time: f64,
) -> Result<String, String> {
    let root = root_of(&app, &root)?;
    let _turn = DECODING.acquire().await.map_err(|e| e.to_string())?;
    blocking(move || {
        let file = locate(&root, &path)?;
        if file.kind != Kind::Video || !time.is_finite() {
            return Err("Choose a moment in a video.".into());
        }
        let mut args = read_input(&file, Some(time));
        args.extend(words("-map 0:v:0 -frames:v 1 -vf"));
        args.push("scale='if(gte(iw,ih),min(1920,iw),-2)':'if(gte(iw,ih),-2,min(1920,ih))'".into());
        args.extend(words(
            "-c:v mjpeg -q:v 2 -pix_fmt yuvj420p -f image2pipe pipe:1",
        ));
        let (bytes, _) = Run::QUICK.ffmpeg(args)?;
        if bytes.is_empty() {
            return Err("There is no frame at the very end. Step back a little.".into());
        }
        Ok(data_url("image/jpeg", &bytes))
    })
    .await
}

#[tauri::command]
pub async fn media_loudness(
    app: tauri::AppHandle,
    root: String,
    path: String,
    job_id: String,
) -> Result<Loudness, String> {
    let root = root_of(&app, &root)?;
    job(app, job_id, move |cancel, _| {
        measure(&locate(&root, &path)?, Some(cancel))
    })
    .await
}

#[tauri::command]
pub async fn media_export(
    app: tauri::AppHandle,
    root: String,
    path: String,
    job_id: String,
    request: Export,
) -> Result<String, String> {
    let root = root_of(&app, &root)?;
    job(app, job_id, move |cancel, report| {
        export(&root, &path, &request, cancel, report)
    })
    .await
}

/// Save a picture edited in the app as a new file beside the original.
#[tauri::command]
pub async fn media_save_edit(
    app: tauri::AppHandle,
    root: String,
    path: String,
    data_url: String,
) -> Result<String, String> {
    let root = root_of(&app, &root)?;
    blocking(move || {
        use base64::Engine;
        let (head, body) = data_url
            .split_once(";base64,")
            .ok_or("This picture could not be saved.")?;
        let extension = match head {
            "data:image/png" => "png",
            "data:image/jpeg" => "jpg",
            "data:image/webp" => "webp",
            _ => return Err("This picture could not be saved.".into()),
        };
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(body)
            .map_err(|_| "This picture could not be saved.")?;
        if crate::file_preview::sniff_media_mime(&bytes) != head.strip_prefix("data:") {
            return Err("This picture could not be saved.".into());
        }
        let file = locate(&root, &path)?;
        write_new(&root, &path, &file, "-edited", extension, |part| {
            std::fs::write(part, &bytes).map_err(|e| e.to_string())
        })
    })
    .await
}

#[tauri::command]
pub async fn media_library(app: tauri::AppHandle, root: String) -> Result<Library, String> {
    let root = root_of(&app, &root)?;
    blocking(move || Ok(library(Path::new(&root)))).await
}

#[tauri::command]
pub async fn media_lookup(
    app: tauri::AppHandle,
    root: String,
    paths: Vec<String>,
    since: u64,
) -> Result<Vec<Item>, String> {
    let root = root_of(&app, &root)?;
    blocking(move || Ok(lookup(&root, &paths, since))).await
}

#[cfg(test)]
#[path = "media_tests.rs"]
mod tests;
