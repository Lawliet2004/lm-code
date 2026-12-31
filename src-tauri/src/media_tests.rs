use super::*;

fn request(range: Option<&str>, url: &str) -> Request<Vec<u8>> {
    let mut request = Request::builder().uri(url);
    if let Some(range) = range {
        request = request.header(header::RANGE, range);
    }
    request.body(Vec::new()).unwrap()
}

/// A project with one short clip. `None` where FFmpeg is not installed.
fn project() -> Option<(tempfile::TempDir, String)> {
    let tools = tools()
        .ok()
        .filter(|tools| tools.ffprobe.is_some() && tools.has("libx264"))?;
    let folder = tempfile::tempdir().unwrap();
    let clip = folder.path().join("clip.mp4");
    let mut args = words("-v error -f lavfi -i testsrc2=size=320x180:rate=24:duration=2 -f lavfi -i sine=frequency=440:duration=2 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest");
    args.push(clip.to_string_lossy().into_owned());
    assert!(program(&tools.ffmpeg)
        .args(args)
        .status()
        .unwrap()
        .success());
    let root = folder
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    Some((folder, root))
}

fn save(root: &str, path: &str, request: Export) -> Result<String, String> {
    export(root, path, &request, &AtomicBool::new(false), &|_| {})
}

#[test]
fn players_get_only_the_part_they_ask_for() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("long.webm");
    let bytes: Vec<u8> = (0..=255).cycle().take(MAX_CHUNK as usize + 1000).collect();
    std::fs::write(&path, &bytes).unwrap();
    let store = MediaStore::default();
    let url = store.register(path.clone(), "video/webm");
    assert_eq!(
        url,
        store.register(path.clone(), "video/webm"),
        "one address per file"
    );
    let read = |range| store.respond(&request(range, &url));

    let part = read(Some("bytes=10-19"));
    assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.body().as_slice(), &bytes[10..20]);
    assert_eq!(
        part.headers()[header::CONTENT_RANGE],
        format!("bytes 10-19/{}", bytes.len())
    );
    // An open end and a missing header are both answered with a bounded part.
    assert_eq!(read(Some("bytes=0-")).body().len(), MAX_CHUNK as usize);
    assert_eq!(read(None).body().len(), MAX_CHUNK as usize);
    assert_eq!(
        read(Some("bytes=-5")).body().as_slice(),
        &bytes[bytes.len() - 5..]
    );
    assert_eq!(
        read(Some("bytes=99999999-")).status(),
        StatusCode::RANGE_NOT_SATISFIABLE
    );

    let unknown = url.replace(
        url.rsplit('/').next().unwrap(),
        &uuid::Uuid::new_v4().to_string(),
    );
    assert_eq!(
        store.respond(&request(None, &unknown)).status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        store
            .respond(&request(None, "lmcode-media://localhost/../../etc/passwd"))
            .status(),
        StatusCode::NOT_FOUND
    );
    std::fs::remove_file(path).unwrap();
    assert_eq!(read(None).status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn linux_players_stream_over_a_private_address() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    // Some sandboxes forbid sockets.
    let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await else {
        return;
    };
    let port = listener.local_addr().unwrap().port();
    let folder = tempfile::tempdir().unwrap();
    let bytes: Vec<u8> = (0..=255).cycle().take(MAX_CHUNK as usize * 2).collect();
    std::fs::write(folder.path().join("a.webm"), &bytes).unwrap();
    let store = Arc::new(MediaStore::default());
    store.port.set(port).unwrap();
    let url = store.register(folder.path().join("a.webm"), "video/webm");
    let path = url
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .unwrap()
        .to_owned();
    let served = store.clone();
    tokio::spawn(async move {
        while let Ok((socket, _)) = listener.accept().await {
            let _ = answer(socket, port, |path, asked| served.part(path, asked)).await;
        }
    });
    let ask = |text: String| async move {
        let mut socket = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        socket.write_all(text.as_bytes()).await.unwrap();
        let mut reply = Vec::new();
        socket.read_to_end(&mut reply).await.unwrap();
        let end = reply
            .windows(4)
            .position(|part| part == b"\r\n\r\n")
            .unwrap()
            + 4;
        (
            String::from_utf8(reply[..end].to_vec()).unwrap(),
            reply[end..].to_vec(),
        )
    };
    let host = format!("Host: 127.0.0.1:{port}\r\n");
    let (head, body) = ask(format!(
        "GET {path} HTTP/1.1\r\n{host}Range: bytes=100-\r\n\r\n"
    ))
    .await;
    assert!(
        head.starts_with("HTTP/1.1 206")
            && head.contains(&format!(
                "content-range: bytes 100-{}/{}",
                bytes.len() - 1,
                bytes.len()
            )),
        "{head}"
    );
    assert!(body == bytes[100..], "the whole rest is streamed");
    assert!(ask(format!("GET {path} HTTP/1.1\r\n{host}\r\n"))
        .await
        .0
        .starts_with("HTTP/1.1 200"));
    // Another site that points its name at this computer gets nothing.
    assert!(ask(format!(
        "GET {path} HTTP/1.1\r\nHost: evil.test:{port}\r\n\r\n"
    ))
    .await
    .0
    .starts_with("HTTP/1.1 403"));
    assert!(ask(format!(
        "GET /{} HTTP/1.1\r\n{host}\r\n",
        uuid::Uuid::new_v4()
    ))
    .await
    .0
    .starts_with("HTTP/1.1 404"));
    assert!(ask(format!("POST {path} HTTP/1.1\r\n{host}\r\n"))
        .await
        .0
        .starts_with("HTTP/1.1 405"));
}

#[test]
fn only_real_media_inside_the_project_is_opened() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder.path().to_string_lossy().into_owned();
    // A playlist could make FFmpeg read other files or open an address.
    std::fs::write(
        folder.path().join("list.mp4"),
        "#EXTM3U\nfile:///etc/passwd\n",
    )
    .unwrap();
    std::fs::write(folder.path().join("photo.png"), b"\x89PNG\r\n\x1a\n0000").unwrap();
    assert!(locate(&root, "list.mp4").is_err());
    assert!(locate(&root, "../photo.png").is_err());
    assert!(locate(&root, "/etc/passwd").is_err());
    assert_eq!(locate(&root, "photo.png").unwrap().kind, Kind::Image);
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/etc/passwd", folder.path().join("link.png")).unwrap();
        assert!(locate(&root, "link.png").is_err());
    }
    // Sony and other cameras name their container differently.
    assert_eq!(
        identify(b"\0\0\0\x1cftypXAVC\0\0\0\0", "a.MP4").unwrap().0,
        Kind::Video
    );
    assert!(identify(b"\0\0\0\x1cftypXAVC\0\0\0\0", "a.txt").is_none());
}

#[test]
fn details_follow_rotation_and_ignore_cover_art() {
    let phone = json!({"format":{"duration":"12.5","bit_rate":"8000000"},"streams":[
        {"codec_type":"video","codec_name":"hevc","width":1920,"height":1080,"avg_frame_rate":"30000/1001",
         "side_data_list":[{"rotation":-90}]},
        {"codec_type":"audio","codec_name":"aac","channels":2,"sample_rate":"48000"}]});
    let details = details_from(&phone);
    assert_eq!((details.width, details.height), (Some(1080), Some(1920)));
    assert_eq!(details.duration, Some(12.5));
    assert!((details.fps.unwrap() - 29.97).abs() < 0.01);
    let song = json!({"format":{"duration":"200"},"streams":[
        {"codec_type":"audio","codec_name":"mp3","channels":2,"sample_rate":"44100"},
        {"codec_type":"video","codec_name":"mjpeg","width":600,"height":600,"disposition":{"attached_pic":1}}]});
    assert_eq!(details_from(&song).width, None);
    assert_eq!(details_from(&json!({})), Details::default());
}

#[test]
fn loudness_is_read_from_the_log() {
    let log = "size=N/A\n[Parsed_loudnorm_0 @ 0x1]\n{\n\"input_i\" : \"-23.10\",\n\"input_tp\" : \"-4.50\",\n\"input_lra\" : \"6.00\",\n\"input_thresh\" : \"-33.20\",\n\"target_offset\" : \"0.1\"\n}\n";
    let found = loudness_from(log).unwrap();
    assert_eq!(
        (found.integrated, found.peak, found.range, found.threshold),
        (-23.1, -4.5, 6.0, -33.2)
    );
    assert!(loudness_from(&log.replace("-23.10", "-inf")).is_none());
}

#[test]
fn the_library_is_newest_first_and_folds_numbered_frames() {
    let folder = tempfile::tempdir().unwrap();
    let put = |path: &str, age: u64| {
        let path = folder.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "x").unwrap();
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(age))
            .unwrap();
    };
    std::fs::write(folder.path().join(".gitignore"), "out/\n").unwrap();
    put("out/final.mp4", 1);
    put("assets/song.mp3", 50);
    put("assets/take-01.png", 60);
    put("src/index.ts", 5);
    put("node_modules/icon.png", 5);
    put(".cache/icon.png", 5);
    for index in 0..30 {
        put(&format!("frames/shot-{index:04}.png"), 10 + index);
    }
    let found = library(folder.path());
    let paths: Vec<_> = found
        .items
        .iter()
        .map(|item| (item.path.as_str(), item.sequence))
        .collect();
    assert_eq!(
        paths,
        [
            ("out/final.mp4", None),
            ("frames/shot-0000.png", Some(30)),
            ("assets/song.mp3", None),
            ("assets/take-01.png", None)
        ]
    );
    assert!(!found.truncated);
}

#[test]
fn a_reply_lists_only_media_made_since_it_started() {
    let folder = tempfile::tempdir().unwrap();
    let root = folder
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    std::fs::write(folder.path().join("new.png"), "x").unwrap();
    std::fs::write(folder.path().join("old.png"), "x").unwrap();
    std::fs::File::options()
        .write(true)
        .open(folder.path().join("old.png"))
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(900))
        .unwrap();
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        - 60_000;
    let named = [
        "./new.png",
        "old.png",
        "missing.png",
        "notes.md",
        "../x.png",
        &format!("{root}/new.png"),
    ]
    .map(str::to_owned);
    let found = lookup(&root, &named, since);
    assert_eq!(
        found
            .iter()
            .map(|item| item.path.as_str())
            .collect::<Vec<_>>(),
        ["new.png"]
    );
}

#[test]
fn small_things_are_named_and_spaced_evenly() {
    assert_eq!(clock(75.5), "01:15.500");
    assert_eq!(clock(3_661.25), "1:01:01.250");
    assert_eq!(spaced(0.0, 10.0, 2), [2.5, 7.5]);
    assert_eq!(series("a/shot-0042.png").as_deref(), Some("a/shot-#.png"));
    assert_eq!(series("a/take2.png"), None);
    assert_eq!(
        beside("renders/final.mp4", Path::new("/p/renders/final-clip.mp4")),
        "renders/final-clip.mp4"
    );
}

#[test]
fn exports_are_new_files_and_leave_the_original_alone() {
    let Some((folder, root)) = project() else {
        return;
    };
    let before = std::fs::read(folder.path().join("clip.mp4")).unwrap();
    let span = Span {
        start: 0.5,
        end: 1.5,
    };
    let look = |path: &str| probe(&locate(&root, path).unwrap()).unwrap();

    let clip = save(&root, "clip.mp4", Export::Clip { span, exact: true }).unwrap();
    assert_eq!(clip, "clip-clip.mp4");
    assert!((look(&clip).duration.unwrap() - 1.0).abs() < 0.1);
    assert_eq!(
        save(&root, "clip.mp4", Export::Clip { span, exact: false }).unwrap(),
        "clip-clip-2.mp4"
    );

    let tall = save(
        &root,
        "clip.mp4",
        Export::Reframe {
            width: 108,
            height: 192,
            fill: Fill::Blur,
            span: Some(span),
        },
    )
    .unwrap();
    assert_eq!(
        (tall.as_str(), look(&tall).width, look(&tall).height),
        ("clip-108x192.mp4", Some(108), Some(192))
    );
    let small = save(
        &root,
        "clip.mp4",
        Export::Compress {
            height: 90,
            span: None,
        },
    )
    .unwrap();
    assert_eq!(
        (look(&small).width, look(&small).height),
        (Some(160), Some(90))
    );
    let frame = save(&root, "clip.mp4", Export::Frame { time: 1.0 }).unwrap();
    assert_eq!(frame, "clip-frame-00.01.000.png");
    let sound = save(
        &root,
        "clip.mp4",
        Export::Audio {
            format: "wav".into(),
            span: None,
        },
    )
    .unwrap();
    assert_eq!(look(&sound).audio_codec.as_deref(), Some("pcm_s24le"));
    assert_eq!(
        save(&root, "clip.mp4", Export::Gif { span, width: 160 }).unwrap(),
        "clip.gif"
    );
    let level = save(&root, "clip.mp4", Export::Loudness).unwrap();
    let heard = measure(&locate(&root, &level).unwrap(), None).unwrap();
    assert!((heard.integrated + 14.0).abs() < 1.5, "{heard:?}");
    let picture = save(
        &root,
        &frame,
        Export::Image {
            width: Some(128),
            height: Some(72),
            fill: Fill::Crop,
            format: "jpg".into(),
        },
    )
    .unwrap();
    assert_eq!(picture, "clip-frame-00.01.000-128x72.jpg");

    assert!(save(
        &root,
        "clip.mp4",
        Export::Clip {
            span: Span {
                start: 5.0,
                end: 9.0
            },
            exact: true
        }
    )
    .is_err());
    assert!(save(
        &root,
        "clip.mp4",
        Export::Audio {
            format: "exe".into(),
            span: None
        }
    )
    .is_err());
    let cancelled = export(
        &root,
        "clip.mp4",
        &Export::Compress {
            height: 90,
            span: None,
        },
        &AtomicBool::new(true),
        &|_| {},
    );
    assert!(cancelled.is_err());
    assert_eq!(
        std::fs::read(folder.path().join("clip.mp4")).unwrap(),
        before
    );
    let leftovers = std::fs::read_dir(folder.path())
        .unwrap()
        .flatten()
        .filter(|entry| {
            entry.file_name().to_string_lossy().starts_with(".lmcode")
                || entry.metadata().unwrap().len() == 0
        })
        .count();
    assert_eq!(leftovers, 0);
}

#[test]
fn previews_strips_and_model_sheets_are_made_once() {
    let Some((_folder, root)) = project() else {
        return;
    };
    let cache = tempfile::tempdir().unwrap();
    let file = locate(&root, "clip.mp4").unwrap();
    let heard = Mutex::new(Vec::new());
    let (copy, mime) = preview_copy(&file, cache.path(), &AtomicBool::new(false), &|done| {
        heard.lock().unwrap().push(done)
    })
    .unwrap();
    assert!(copy.is_file() && mime.starts_with("video/"));
    let again = preview_copy(&file, cache.path(), &AtomicBool::new(true), &|_| {
        panic!("made twice")
    })
    .unwrap();
    assert_eq!(again.0, copy);
    let sheet = strip(&file, cache.path()).unwrap();
    assert!(sheet.image.starts_with("data:image/jpeg;base64,") && sheet.frames == 12);
    assert!(!thumbnail(&file, 120).unwrap().is_empty());

    let seen = inspect(
        Path::new(&root),
        json!({"path":"clip.mp4","frames":4,"loudness":true}),
    )
    .unwrap();
    assert_eq!(seen["content"][1]["mimeType"], "image/jpeg");
    assert_eq!(seen["frames"]["times"][0], "00:00.250");
    assert!(seen["loudness"]["integrated"].is_number());
    assert_eq!(
        crate::file_preview::sniff_media_mime(&{
            use base64::Engine;
            base64::engine::general_purpose::STANDARD
                .decode(seen["content"][1]["data"].as_str().unwrap())
                .unwrap()
        }),
        Some("image/jpeg")
    );
    prune(cache.path(), 0);
    assert_eq!(std::fs::read_dir(cache.path()).unwrap().count(), 0);
}
