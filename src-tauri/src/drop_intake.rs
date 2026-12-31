//! Native OS drag-and-drop intake for files, folders, images, PDFs, and videos.
//!
//! Security & resource invariants:
//! - Only invoked from the `"main"` webview (enforced by `lib.rs` invoke handler).
//! - Rejects relative paths, NUL bytes, nonexistent targets, and non-regular
//!   special files (FIFOs, sockets, devices).
//! - Detects binary media strictly from magic bytes (reusing
//!   `file_preview::sniff_media_mime` plus MP4 `ftyp`), matching the exact
//!   `attachments.rs` contract (`image/png`, `image/jpeg`, `image/webp`,
//!   `application/pdf`, `video/mp4`).
//! - Caps batch size, media bytes (10 MiB), and UTF-8 text bytes (250 KB)
//!   before reading payloads into memory.

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

pub const MAX_DROP_PATHS: usize = 64;
const MAX_MEDIA_BYTES: u64 = 10 * 1024 * 1024;
const MAX_TEXT_BYTES: u64 = 256_000;
const HEADER_SNIFF_BYTES: usize = 64;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DroppedPathItem {
    Directory {
        path: String,
        name: String,
    },
    Image {
        path: String,
        name: String,
        size: u64,
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(rename = "imageUrl")]
        image_url: String,
    },
    Media {
        path: String,
        name: String,
        size: u64,
        #[serde(rename = "mimeType")]
        mime_type: String,
        #[serde(rename = "mediaUrl")]
        media_url: String,
    },
    Text {
        path: String,
        name: String,
        size: u64,
        content: String,
    },
    /// A recording or picture that is too large, or of a kind, that cannot
    /// travel inside a message. The draft names the file instead.
    #[serde(rename_all = "camelCase")]
    Reference {
        path: String,
        name: String,
        size: u64,
        media_kind: crate::media::Kind,
    },
    Error {
        path: String,
        name: String,
        message: String,
    },
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn extension_lower(path: &Path) -> String {
    path.extension()
        .map(|ext| format!(".{}", ext.to_string_lossy().to_ascii_lowercase()))
        .unwrap_or_default()
}

fn is_mp4_header(header: &[u8]) -> bool {
    header.len() >= 8 && &header[4..8] == b"ftyp"
}

fn is_supported_image_mime(mime: &str) -> bool {
    matches!(mime, "image/png" | "image/jpeg" | "image/webp")
}

fn is_supported_media_mime(mime: &str) -> bool {
    matches!(mime, "application/pdf" | "video/mp4")
}

fn is_claimed_media_extension(ext: &str) -> bool {
    matches!(ext, ".png" | ".jpg" | ".jpeg" | ".webp" | ".pdf" | ".mp4")
}

fn error_item(raw_path: &str, name: String, message: impl Into<String>) -> DroppedPathItem {
    DroppedPathItem::Error {
        path: raw_path.to_string(),
        name,
        message: message.into(),
    }
}

fn read_bounded_file(mut file: File, max_bytes: u64, name: &str) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    file.by_ref()
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("{name}: could not read file ({e})."))?;
    if bytes.len() as u64 > max_bytes {
        let limit = if max_bytes >= 1024 * 1024 {
            "10 MiB"
        } else {
            "250 KB"
        };
        return Err(format!("{name}: choose a file under {limit}."));
    }
    Ok(bytes)
}

fn inspect_single_path(raw: &str) -> DroppedPathItem {
    let trimmed = raw.trim_end_matches(['\r', '\n']);
    let fallback_name = if trimmed.is_empty() {
        "dropped-item".to_string()
    } else {
        display_name(Path::new(trimmed))
    };

    if trimmed.is_empty() || trimmed.contains('\0') {
        return error_item(raw, fallback_name, "Invalid dropped path.");
    }

    let candidate = Path::new(trimmed);
    if !candidate.is_absolute() {
        return error_item(
            raw,
            fallback_name,
            "Only absolute local filesystem paths can be dropped.",
        );
    }

    let canonical: PathBuf = match std::fs::canonicalize(candidate) {
        Ok(path) => path,
        Err(e) => {
            return error_item(
                raw,
                fallback_name.clone(),
                format!("{fallback_name}: cannot access ({e})."),
            );
        }
    };
    let name = display_name(&canonical);
    let canon_str = canonical.to_string_lossy().into_owned();

    let meta = match std::fs::metadata(&canonical) {
        Ok(meta) => meta,
        Err(e) => {
            return error_item(
                &canon_str,
                name.clone(),
                format!("{name}: cannot inspect ({e})."),
            );
        }
    };

    if meta.is_dir() {
        if let Err(err) = crate::workspace::Workspace::open(&canon_str) {
            return error_item(&canon_str, name.clone(), format!("{name}: {err}"));
        }
        return DroppedPathItem::Directory {
            path: canon_str,
            name,
        };
    }

    if !meta.is_file() {
        return error_item(
            &canon_str,
            name.clone(),
            format!("{name}: drop regular files or folders."),
        );
    }

    let size = meta.len();
    let ext = extension_lower(&canonical);

    // Peek at the header first so oversized binary/text files fail fast without loading them.
    let mut header_file = match File::open(&canonical) {
        Ok(file) => file,
        Err(e) => {
            return error_item(
                &canon_str,
                name.clone(),
                format!("{name}: cannot open ({e})."),
            );
        }
    };
    let mut header = vec![0u8; HEADER_SNIFF_BYTES];
    let header_len = match header_file.read(&mut header) {
        Ok(n) => n,
        Err(e) => {
            return error_item(
                &canon_str,
                name.clone(),
                format!("{name}: cannot read ({e})."),
            );
        }
    };
    header.truncate(header_len);

    // A long recording stays where it is. Agents and tools work with its path.
    let media = crate::media::identify(&header, &canon_str).map(|(kind, ..)| kind);
    let reference = |kind| DroppedPathItem::Reference {
        path: canon_str.clone(),
        name: name.clone(),
        size,
        media_kind: kind,
    };

    let sniffed = crate::file_preview::sniff_media_mime(&header)
        .or_else(|| (ext == ".mp4" && is_mp4_header(&header)).then_some("video/mp4"));

    if let Some(mime) = sniffed {
        if is_supported_image_mime(mime) || is_supported_media_mime(mime) {
            if size > MAX_MEDIA_BYTES {
                if let Some(kind) = media {
                    return reference(kind);
                }
                return error_item(
                    &canon_str,
                    name.clone(),
                    format!("{name}: choose a file under 10 MiB."),
                );
            }
            let file = match File::open(&canonical) {
                Ok(file) => file,
                Err(e) => {
                    return error_item(
                        &canon_str,
                        name.clone(),
                        format!("{name}: cannot open ({e})."),
                    );
                }
            };
            let bytes = match read_bounded_file(file, MAX_MEDIA_BYTES, &name) {
                Ok(bytes) => bytes,
                Err(msg) => return error_item(&canon_str, name, msg),
            };
            let data_url = format!("data:{mime};base64,{}", STANDARD.encode(&bytes));
            let actual_size = bytes.len() as u64;
            return if is_supported_image_mime(mime) {
                DroppedPathItem::Image {
                    path: canon_str,
                    name,
                    size: actual_size,
                    mime_type: mime.to_string(),
                    image_url: data_url,
                }
            } else {
                DroppedPathItem::Media {
                    path: canon_str,
                    name,
                    size: actual_size,
                    mime_type: mime.to_string(),
                    media_url: data_url,
                }
            };
        }
        if let Some(kind) = media {
            return reference(kind);
        }
        return error_item(
            &canon_str,
            name.clone(),
            format!("{name}: attach PNG, JPEG, WebP, PDF, MP4, or UTF-8 text."),
        );
    }
    if let Some(kind) = media {
        return reference(kind);
    }

    if is_claimed_media_extension(&ext) {
        return error_item(
            &canon_str,
            name.clone(),
            format!("{name}: media format is not supported or is invalid."),
        );
    }

    if size > MAX_TEXT_BYTES {
        return error_item(
            &canon_str,
            name.clone(),
            format!("{name}: choose a file under 250 KB."),
        );
    }

    let file = match File::open(&canonical) {
        Ok(file) => file,
        Err(e) => {
            return error_item(
                &canon_str,
                name.clone(),
                format!("{name}: cannot open ({e})."),
            );
        }
    };
    let bytes = match read_bounded_file(file, MAX_TEXT_BYTES, &name) {
        Ok(bytes) => bytes,
        Err(msg) => return error_item(&canon_str, name, msg),
    };
    if bytes.contains(&0) {
        return error_item(
            &canon_str,
            name.clone(),
            format!("{name}: attach UTF-8 text, not binary data."),
        );
    }
    let content = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(_) => {
            return error_item(
                &canon_str,
                name.clone(),
                format!("{name}: save this file as UTF-8 text before attaching it."),
            );
        }
    };
    let actual_size = content.len() as u64;
    DroppedPathItem::Text {
        path: canon_str,
        name,
        size: actual_size,
        content,
    }
}

pub fn inspect_dropped_paths(paths: &[String]) -> Vec<DroppedPathItem> {
    let mut items = Vec::with_capacity(paths.len().min(MAX_DROP_PATHS + 1));
    for raw in paths.iter().take(MAX_DROP_PATHS) {
        items.push(inspect_single_path(raw));
    }
    if paths.len() > MAX_DROP_PATHS {
        items.push(error_item(
            "",
            "dropped-items".to_string(),
            format!("Drop up to {MAX_DROP_PATHS} items at a time."),
        ));
    }
    items
}

#[tauri::command]
pub async fn read_dropped_paths(paths: Vec<String>) -> Result<Vec<DroppedPathItem>, String> {
    tokio::task::spawn_blocking(move || inspect_dropped_paths(&paths))
        .await
        .map_err(|_| "Reading dropped files was interrupted.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;

    #[test]
    fn inspects_directories_images_pdfs_mp4_and_utf8_text() {
        let dir = TempDir::new().unwrap();
        let sub = dir.path().join("my-project");
        std::fs::create_dir(&sub).unwrap();

        let png_path = dir.path().join("shot.png");
        let png_bytes = [
            0x89u8, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', 0, 0, 0, 0,
        ];
        std::fs::write(&png_path, png_bytes).unwrap();

        let jpg_path = dir.path().join("photo.JPG");
        std::fs::write(&jpg_path, [0xffu8, 0xd8, 0xff, 0xe0, 0, 16]).unwrap();

        let webp_path = dir.path().join("pic.webp");
        std::fs::write(&webp_path, b"RIFF\x10\x00\x00\x00WEBP").unwrap();

        let pdf_path = dir.path().join("spec.pdf");
        std::fs::write(&pdf_path, b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n").unwrap();

        let mp4_path = dir.path().join("demo.mp4");
        std::fs::write(&mp4_path, b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00").unwrap();

        let text_path = dir.path().join("notes.svelte");
        std::fs::write(&text_path, "<script>console.log('hi')</script>\n").unwrap();

        let paths = [
            &sub, &png_path, &jpg_path, &webp_path, &pdf_path, &mp4_path, &text_path,
        ]
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect::<Vec<_>>();

        let results = inspect_dropped_paths(&paths);
        assert_eq!(results.len(), 7);
        assert!(
            matches!(&results[0], DroppedPathItem::Directory { name, .. } if name == "my-project")
        );
        assert!(
            matches!(&results[1], DroppedPathItem::Image { mime_type, image_url, .. } if mime_type == "image/png" && image_url.starts_with("data:image/png;base64,"))
        );
        assert!(
            matches!(&results[2], DroppedPathItem::Image { mime_type, .. } if mime_type == "image/jpeg")
        );
        assert!(
            matches!(&results[3], DroppedPathItem::Image { mime_type, .. } if mime_type == "image/webp")
        );
        assert!(
            matches!(&results[4], DroppedPathItem::Media { mime_type, media_url, .. } if mime_type == "application/pdf" && media_url.starts_with("data:application/pdf;base64,"))
        );
        assert!(
            matches!(&results[5], DroppedPathItem::Media { mime_type, .. } if mime_type == "video/mp4")
        );
        assert!(
            matches!(&results[6], DroppedPathItem::Text { name, content, .. } if name == "notes.svelte" && content.contains("console.log"))
        );
    }

    #[test]
    fn long_recordings_are_named_instead_of_refused() {
        let dir = TempDir::new().unwrap();
        let film = dir.path().join("final.mp4");
        let mut file = File::create(&film).unwrap();
        file.write_all(b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00")
            .unwrap();
        file.set_len(600 * 1024 * 1024).unwrap();
        let sound = dir.path().join("voice.wav");
        std::fs::write(&sound, b"RIFF\x10\x00\x00\x00WAVEfmt ").unwrap();
        let paths = [&film, &sound].map(|path| path.to_string_lossy().into_owned());
        let results = inspect_dropped_paths(&paths);
        assert!(
            matches!(&results[0], DroppedPathItem::Reference { size, media_kind, .. }
            if *size == 600 * 1024 * 1024 && *media_kind == crate::media::Kind::Video)
        );
        assert!(
            matches!(&results[1], DroppedPathItem::Reference { media_kind, .. } if *media_kind == crate::media::Kind::Audio)
        );
        let sent = serde_json::to_value(&results[0]).unwrap();
        assert_eq!(
            (&sent["kind"], &sent["mediaKind"]),
            (&serde_json::json!("reference"), &serde_json::json!("video"))
        );
    }

    #[test]
    fn rejects_invalid_binary_relative_and_oversized_items() {
        let dir = TempDir::new().unwrap();

        let fake_png = dir.path().join("fake.png");
        std::fs::write(&fake_png, b"not actually a png").unwrap();

        let gif_path = dir.path().join("anim.gif");
        std::fs::write(&gif_path, b"GIF89a\x01\x00\x01\x00").unwrap();

        let binary_txt = dir.path().join("bin.txt");
        std::fs::write(&binary_txt, b"abc\0def").unwrap();

        let invalid_utf8 = dir.path().join("latin.txt");
        std::fs::write(&invalid_utf8, [0xffu8, 0xfe, 0xfa]).unwrap();

        let large_txt = dir.path().join("huge.txt");
        let mut f = File::create(&large_txt).unwrap();
        f.write_all(&vec![b'a'; (MAX_TEXT_BYTES + 1) as usize])
            .unwrap();

        let large_pdf = dir.path().join("huge.pdf");
        let mut pdf = File::create(&large_pdf).unwrap();
        pdf.write_all(b"%PDF-1.7\n").unwrap();
        pdf.set_len(MAX_MEDIA_BYTES + 1).unwrap();

        let paths = vec![
            "relative/path.txt".to_string(),
            dir.path()
                .join("missing.pdf")
                .to_string_lossy()
                .into_owned(),
            fake_png.to_string_lossy().into_owned(),
            gif_path.to_string_lossy().into_owned(),
            binary_txt.to_string_lossy().into_owned(),
            invalid_utf8.to_string_lossy().into_owned(),
            large_txt.to_string_lossy().into_owned(),
            large_pdf.to_string_lossy().into_owned(),
        ];

        let results = inspect_dropped_paths(&paths);
        assert_eq!(results.len(), 8);
        assert!(
            matches!(&results[0], DroppedPathItem::Error { message, .. } if message.contains("absolute"))
        );
        assert!(
            matches!(&results[1], DroppedPathItem::Error { message, .. } if message.contains("cannot access"))
        );
        assert!(
            matches!(&results[2], DroppedPathItem::Error { message, .. } if message.contains("not supported"))
        );
        assert!(
            matches!(&results[3], DroppedPathItem::Reference { media_kind, .. } if *media_kind == crate::media::Kind::Image)
        );
        assert!(
            matches!(&results[4], DroppedPathItem::Error { message, .. } if message.contains("UTF-8 text"))
        );
        assert!(
            matches!(&results[5], DroppedPathItem::Error { message, .. } if message.contains("UTF-8 text"))
        );
        assert!(
            matches!(&results[6], DroppedPathItem::Error { message, .. } if message.contains("250 KB"))
        );
        assert!(
            matches!(&results[7], DroppedPathItem::Error { message, .. } if message.contains("10 MiB"))
        );
    }

    #[test]
    fn enforces_max_drop_paths_cap() {
        let paths = (0..MAX_DROP_PATHS + 3)
            .map(|i| format!("rel-{i}.txt"))
            .collect::<Vec<_>>();
        let results = inspect_dropped_paths(&paths);
        assert_eq!(results.len(), MAX_DROP_PATHS + 1);
        assert!(matches!(
            results.last(),
            Some(DroppedPathItem::Error { message, .. }) if message.contains("64 items")
        ));
    }
}
