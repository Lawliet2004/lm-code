use base64::Engine;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const MAX_CLIPBOARD_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImage {
    pub name: String,
    pub mime_type: String,
    pub base64: String,
    pub size: usize,
}

pub fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes[..4] == [137, 80, 78, 71] {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[..3] == [255, 216, 255] {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn extension_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "png",
    }
}

fn sanitize_name(name: Option<&str>, mime: &str) -> String {
    let fallback = format!("pasted-image.{}", extension_for_mime(mime));
    let Some(raw) = name else {
        return fallback;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback;
    }
    let basename = Path::new(trimmed)
        .file_name()
        .and_then(|value| value.to_str())
        .map(str::trim)
        .unwrap_or("");
    if basename.is_empty() {
        fallback
    } else {
        basename.to_string()
    }
}

pub fn build_clipboard_image(
    bytes: &[u8],
    preferred_name: Option<&str>,
) -> Result<ClipboardImage, String> {
    if bytes.is_empty() {
        return Err("Clipboard image is empty.".into());
    }
    if bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err("Pasted image must be under 10 MiB.".into());
    }
    let mime = sniff_image_mime(bytes)
        .ok_or_else(|| "Clipboard image format is not supported.".to_string())?;
    let name = sanitize_name(preferred_name, mime);
    let base64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(ClipboardImage {
        name,
        mime_type: mime.to_string(),
        base64,
        size: bytes.len(),
    })
}

fn percent_decode_utf8(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn decode_file_uri(uri: &str) -> Option<PathBuf> {
    let trimmed = uri.trim();
    let rest = trimmed.strip_prefix("file://")?;
    let path_part = if let Some(after_localhost) = rest.strip_prefix("localhost/") {
        format!("/{after_localhost}")
    } else if rest.starts_with('/') {
        rest.to_string()
    } else {
        return None;
    };
    let path_without_query = path_part.split(['?', '#']).next().unwrap_or(&path_part);
    let decoded = percent_decode_utf8(path_without_query)?;
    if decoded.contains('\0') {
        return None;
    }
    Some(PathBuf::from(decoded))
}

fn is_supported_image_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp"
            )
        })
        .unwrap_or(false)
}

pub fn read_image_from_uris(uris: &[String]) -> Result<Option<ClipboardImage>, String> {
    for uri in uris {
        let Some(path) = decode_file_uri(uri) else {
            continue;
        };
        if !is_supported_image_extension(&path) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if meta.len() > MAX_CLIPBOARD_IMAGE_BYTES as u64 {
            return Err(format!(
                "{}: choose a file under 10 MiB.",
                path.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("pasted-image")
            ));
        }
        let bytes = std::fs::read(&path)
            .map_err(|_| "Could not read the pasted image file from disk.".to_string())?;
        let name = path.file_name().and_then(|value| value.to_str());
        return build_clipboard_image(&bytes, name).map(Some);
    }
    Ok(None)
}

#[cfg(target_os = "linux")]
fn read_linux_clipboard_on_main_thread() -> Result<Option<ClipboardImage>, String> {
    let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    let Some(targets) = clipboard.wait_for_targets() else {
        return Ok(None);
    };
    let target_names: Vec<String> = targets.iter().map(|atom| atom.name().to_string()).collect();

    // 1. Prefer raw PNG/JPEG/WebP targets to preserve original bytes without re-encoding.
    for (mime, default_name) in [
        ("image/png", "pasted-image.png"),
        ("image/jpeg", "pasted-image.jpg"),
        ("image/webp", "pasted-image.webp"),
    ] {
        if target_names.iter().any(|name| name == mime) {
            let atom = gtk::gdk::Atom::intern(mime);
            if let Some(selection) = clipboard.wait_for_contents(&atom) {
                let data = selection.data();
                if !data.is_empty() && sniff_image_mime(&data).is_some() {
                    return build_clipboard_image(&data, Some(default_name)).map(Some);
                }
            }
        }
    }

    // 2. Fall back to GTK pixbuf decoding (handles BMP, TIFF, raw RGBA, etc.) and encode as PNG.
    if target_names.iter().any(|name| name.starts_with("image/")) {
        if let Some(pixbuf) = clipboard.wait_for_image() {
            let png_bytes = pixbuf
                .save_to_bufferv("png", &[])
                .map_err(|e| format!("Could not encode clipboard image: {e}"))?;
            return build_clipboard_image(&png_bytes, Some("pasted-image.png")).map(Some);
        }
    }

    // 3. Fall back to copied image file URIs (e.g. from Nautilus, Dolphin, Thunar).
    if target_names.iter().any(|name| name == "text/uri-list") {
        let uris: Vec<String> = clipboard
            .wait_for_uris()
            .into_iter()
            .map(|value| value.to_string())
            .collect();
        if !uris.is_empty() {
            return read_image_from_uris(&uris);
        }
    }

    Ok(None)
}

#[cfg(target_os = "macos")]
fn read_macos_clipboard_blocking() -> Result<Option<ClipboardImage>, String> {
    let script = r#"
ObjC.import('AppKit');
ObjC.import('Foundation');
const pb = $.NSPasteboard.generalPasteboard;
const pngData = pb.dataForType($.NSPasteboardTypePNG);
if (pngData && pngData.length > 0) {
  ObjC.unwrap(pngData.base64EncodedStringWithOptions(0));
} else {
  const img = $.NSImage.alloc.initWithPasteboard(pb);
  if (img && img.isValid) {
    const tiff = img.TIFFRepresentation;
    const rep = tiff ? $.NSBitmapImageRep.imageRepWithData(tiff) : null;
    const png = rep ? rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary) : null;
    png && png.length > 0 ? ObjC.unwrap(png.base64EncodedStringWithOptions(0)) : '';
  } else {
    '';
  }
}
"#;
    let output = std::process::Command::new("osascript")
        .args(["-l", "JavaScript", "-e", script])
        .output()
        .map_err(|e| format!("Could not inspect clipboard: {e}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    let encoded = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if encoded.is_empty() {
        return Ok(None);
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .map_err(|_| "Could not decode clipboard image.".to_string())?;
    build_clipboard_image(&bytes, Some("pasted-image.png")).map(Some)
}

#[cfg(target_os = "windows")]
fn read_windows_clipboard_blocking() -> Result<Option<ClipboardImage>, String> {
    let script = r#"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$img = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -ne $img) {
  $ms = New-Object System.IO.MemoryStream
  try {
    $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    [Convert]::ToBase64String($ms.ToArray())
  } finally {
    $ms.Dispose()
    $img.Dispose()
  }
}
"#;
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
        .output()
        .map_err(|e| format!("Could not inspect clipboard: {e}"))?;
    if !output.status.success() {
        return Ok(None);
    }
    let encoded = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if encoded.is_empty() {
        return Ok(None);
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .map_err(|_| "Could not decode clipboard image.".to_string())?;
    build_clipboard_image(&bytes, Some("pasted-image.png")).map(Some)
}

#[tauri::command]
pub async fn read_clipboard_image(app: tauri::AppHandle) -> Result<Option<ClipboardImage>, String> {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(read_linux_clipboard_on_main_thread());
        })
        .map_err(|e| format!("Could not access clipboard on main thread: {e}"))?;
        rx.await
            .map_err(|_| "Clipboard read was interrupted.".to_string())?
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        tokio::task::spawn_blocking(read_macos_clipboard_blocking)
            .await
            .map_err(|_| "Clipboard read was interrupted.".to_string())?
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        tokio::task::spawn_blocking(read_windows_clipboard_blocking)
            .await
            .map_err(|_| "Clipboard read was interrupted.".to_string())?
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sniffs_supported_image_headers_and_builds_payload() {
        let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 0, 0];
        let image = build_clipboard_image(&png, None).expect("png should succeed");
        assert_eq!(image.mime_type, "image/png");
        assert_eq!(image.name, "pasted-image.png");
        assert_eq!(image.size, png.len());
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&image.base64)
                .unwrap(),
            png
        );

        let jpeg = [255u8, 216, 255, 224, 0, 16];
        let image =
            build_clipboard_image(&jpeg, Some("/tmp/photo.jpg")).expect("jpeg should succeed");
        assert_eq!(image.mime_type, "image/jpeg");
        assert_eq!(image.name, "photo.jpg");

        let mut webp = b"RIFF\x00\x00\x00\x00WEBP".to_vec();
        webp.extend_from_slice(&[1, 2, 3]);
        let image = build_clipboard_image(&webp, Some("")).expect("webp should succeed");
        assert_eq!(image.mime_type, "image/webp");
        assert_eq!(image.name, "pasted-image.webp");
    }

    #[test]
    fn rejects_invalid_or_oversized_clipboard_images() {
        assert!(build_clipboard_image(&[], None).is_err());
        assert!(build_clipboard_image(b"plain text", None).is_err());
        let mut oversized = vec![0u8; MAX_CLIPBOARD_IMAGE_BYTES + 1];
        oversized[..8].copy_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
        let err = build_clipboard_image(&oversized, None).unwrap_err();
        assert!(err.contains("10 MiB"), "unexpected error: {err}");
    }

    #[test]
    fn decodes_file_uris_and_reads_copied_image_files() {
        assert_eq!(
            decode_file_uri("file:///tmp/my%20shot.png"),
            Some(PathBuf::from("/tmp/my shot.png"))
        );
        assert_eq!(
            decode_file_uri("file://localhost/tmp/pic.jpg"),
            Some(PathBuf::from("/tmp/pic.jpg"))
        );
        assert_eq!(decode_file_uri("https://example.com/pic.png"), None);
        assert_eq!(decode_file_uri("file://remote-host/tmp/pic.png"), None);

        let dir = tempfile::tempdir().unwrap();
        let img_path = dir.path().join("screen shot.png");
        let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
        std::fs::write(&img_path, png).unwrap();
        let uri = format!("file://{}", img_path.to_str().unwrap().replace(' ', "%20"));
        let result = read_image_from_uris(&[uri])
            .unwrap()
            .expect("should read image");
        assert_eq!(result.name, "screen shot.png");
        assert_eq!(result.mime_type, "image/png");
        assert_eq!(result.size, png.len());

        let txt_path = dir.path().join("notes.txt");
        std::fs::write(&txt_path, b"hello").unwrap();
        let txt_uri = format!("file://{}", txt_path.to_str().unwrap());
        assert_eq!(read_image_from_uris(&[txt_uri]).unwrap(), None);
    }
}
