//! Universal, magic-byte-first, bounded file preview backend for the right sidebar.
//!
//! Security invariants:
//! - Reuses `editor::read_scoped_file` (cap-std no-follow opens, path validation,
//!   workspace transaction lock, strict size caps).
//! - Format detection relies on magic bytes and ZIP central-directory members
//!   rather than trusting file extensions (extensions only disambiguate legacy
//!   OLE2 containers and ambiguous containers like `.ogv`/`.jar`/`.epub`).
//! - XML parsing uses a tiny zero-dependency tokenizer that never resolves DTDs
//!   or external entities, preventing XXE and billion-laughs expansion.
//! - ZIP extraction bounds member count, per-member size, and parsed output
//!   size so crafted archives cannot exhaust memory.
//! - Optional LibreOffice conversion for legacy binary Office formats (`.doc`,
//!   `.xls`, `.xlsb`, `.ppt`) runs without a shell inside an isolated temp dir
//!   and user profile with a strict timeout, falling back cleanly when absent.

use base64::Engine;
use serde::Serialize;
use std::{
    collections::HashMap,
    io::{Cursor, Read},
    process::{Command, Stdio},
    sync::OnceLock,
    time::{Duration, Instant},
};

pub(crate) const MAX_EDITABLE_TEXT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_TEXT_PREVIEW_BYTES: usize = 256 * 1024;
pub(crate) const MAX_PDF_BYTES: u64 = 16 * 1024 * 1024;
pub(crate) const MAX_IMAGE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_MEDIA_BYTES: u64 = 16 * 1024 * 1024;
const MAX_OFFICE_BYTES: u64 = 24 * 1024 * 1024;
const MAX_ZIP_MEMBERS: usize = 4096;
const MAX_MEMBER_BYTES: u64 = 8 * 1024 * 1024;
const MAX_ARCHIVE_LIST: usize = 500;
const MAX_SHEETS: usize = 32;
const MAX_SHEET_ROWS: usize = 500;
const MAX_SHEET_COLS: usize = 100;
const MAX_WORD_BLOCKS: usize = 2000;
const MAX_SLIDES: usize = 128;
const MAX_PLAIN_TEXT_BYTES: usize = 256 * 1024;
const MAX_HEX_BYTES: usize = 2048;
const MAX_SAMPLE_HASH_BYTES: u64 = 64 * 1024 * 1024;
const LIBREOFFICE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    pub text: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub italic: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub underline: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub strike: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub code: bool,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DocBlock {
    Heading {
        level: u8,
        text: String,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        runs: Vec<TextRun>,
    },
    Paragraph {
        text: String,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        runs: Vec<TextRun>,
        #[serde(skip_serializing_if = "Option::is_none")]
        list_level: Option<u8>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        list_ordered: bool,
    },
    Table {
        rows: Vec<Vec<String>>,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpreadsheetSheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    pub total_rows: usize,
    pub total_cols: usize,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SlideBlock {
    Paragraph {
        text: String,
        level: u8,
        bullet: bool,
    },
    Table {
        rows: Vec<Vec<String>>,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentationSlide {
    pub number: usize,
    pub title: String,
    pub blocks: Vec<SlideBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub name: String,
    pub size: u64,
    pub compressed_size: u64,
    pub is_dir: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HexRow {
    pub offset: String,
    pub hex: String,
    pub ascii: String,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FilePreviewPayload {
    Text {
        content: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        size_bytes: u64,
        encoding: String,
        line_ending: String,
        editable: bool,
        truncated: bool,
        mime_type: String,
        detected_format: String,
    },
    Image {
        mime_type: String,
        base64: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<u64>,
        detected_format: String,
    },
    Pdf {
        mime_type: String,
        base64: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        total_pages: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        encrypted: Option<bool>,
        detected_format: String,
    },
    Spreadsheet {
        detected_format: String,
        mime_type: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        sheets: Vec<SpreadsheetSheet>,
        truncated: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        converted_from: Option<String>,
    },
    Word {
        detected_format: String,
        mime_type: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        author: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        modified: Option<String>,
        blocks: Vec<DocBlock>,
        plain_text: String,
        truncated: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        converted_from: Option<String>,
    },
    Presentation {
        detected_format: String,
        mime_type: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<u64>,
        slides: Vec<PresentationSlide>,
        truncated: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        converted_from: Option<String>,
    },
    Media {
        media_kind: String,
        mime_type: String,
        base64: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        detected_format: String,
    },
    Archive {
        detected_format: String,
        mime_type: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        entry_count: usize,
        truncated: bool,
        entries: Vec<ArchiveEntry>,
    },
    Binary {
        detected_format: String,
        mime_type: String,
        size_bytes: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        sha256: Option<String>,
        hex_preview: Vec<HexRow>,
        preview_bytes: usize,
        note: String,
    },
}

fn extension_of(path: &str) -> String {
    let leaf = path.rsplit(['/', '\\']).next().unwrap_or(path);
    match leaf.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

/// Shared strict magic-byte sniffer for inline PDF and raster image previews.
pub(crate) fn sniff_media_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"%PDF-") {
        return Some("application/pdf");
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        return Some("image/webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 26 && bytes.starts_with(b"BM") {
        let dib = u32::from_le_bytes(bytes[14..18].try_into().ok()?);
        if matches!(dib, 12 | 40 | 52 | 56 | 108 | 124) {
            return Some("image/bmp");
        }
    }
    if bytes.len() >= 22 && bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        let count = u16::from_le_bytes(bytes[4..6].try_into().ok()?);
        if count > 0 {
            return Some("image/x-icon");
        }
    }
    if bytes.len() >= 12 && bytes.get(4..8) == Some(b"ftyp") {
        let brand = bytes.get(8..12)?;
        if matches!(brand, b"avif" | b"avis") {
            return Some("image/avif");
        }
        if matches!(brand, b"heic" | b"heix" | b"hevc" | b"hevx") {
            return Some("image/heic");
        }
    }
    if bytes.len() >= 4 && (bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*")) {
        return Some("image/tiff");
    }
    None
}

pub(crate) fn sniff_audio_or_video(
    bytes: &[u8],
    ext: &str,
) -> Option<(&'static str, &'static str, &'static str)> {
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        return Some(("audio", "audio/wav", "wav"));
    }
    if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"AVI ") {
        return Some(("video", "video/x-msvideo", "avi"));
    }
    if bytes.starts_with(b"fLaC") {
        return Some(("audio", "audio/flac", "flac"));
    }
    if bytes.starts_with(b"OggS") {
        return if matches!(ext, "ogv" | "ogm") {
            Some(("video", "video/ogg", "ogv"))
        } else {
            Some(("audio", "audio/ogg", "ogg"))
        };
    }
    if bytes.starts_with(b"ID3") {
        return Some(("audio", "audio/mpeg", "mp3"));
    }
    if bytes.starts_with(b"FORM") && matches!(bytes.get(8..12), Some(b"AIFF" | b"AIFC")) {
        return Some(("audio", "audio/aiff", "aiff"));
    }
    // Camera and studio containers. The name only decides between their uses.
    if bytes.starts_with(&[0x00, 0x00, 0x01, 0xba]) && matches!(ext, "mpg" | "mpeg") {
        return Some(("video", "video/mpeg", "mpg"));
    }
    if matches!(ext, "mts" | "m2ts")
        && (bytes.first() == Some(&0x47) || bytes.get(4) == Some(&0x47))
    {
        return Some(("video", "video/mp2t", "mts"));
    }
    if bytes.starts_with(&[0x06, 0x0e, 0x2b, 0x34]) {
        return Some(("video", "application/mxf", "mxf"));
    }
    if bytes.starts_with(b"FLV\x01") {
        return Some(("video", "video/x-flv", "flv"));
    }
    if bytes.starts_with(&[0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11]) {
        return Some(if ext == "wma" {
            ("audio", "audio/x-ms-wma", "wma")
        } else {
            ("video", "video/x-ms-wmv", "wmv")
        });
    }
    if bytes.len() >= 4
        && bytes[0] == 0xff
        && (bytes[1] & 0xe0) == 0xe0
        && (bytes[1] & 0x18) != 0x08
        && (bytes[1] & 0x06) != 0x00
        && matches!(ext, "mp3" | "mp2" | "mp1" | "aac")
    {
        return if ext == "aac" {
            Some(("audio", "audio/aac", "aac"))
        } else {
            Some(("audio", "audio/mpeg", "mp3"))
        };
    }
    if bytes.len() >= 12 && bytes.get(4..8) == Some(b"ftyp") {
        let brand = &bytes[8..12];
        if matches!(brand, b"M4A " | b"M4B ") || ext == "m4a" {
            return Some(("audio", "audio/mp4", "m4a"));
        }
        if brand == b"qt  " || ext == "mov" {
            return Some(("video", "video/quicktime", "mov"));
        }
        if matches!(
            brand,
            b"isom" | b"iso2" | b"mp41" | b"mp42" | b"avc1" | b"M4V " | b"dash"
        ) {
            return Some(("video", "video/mp4", "mp4"));
        }
        // Cameras and editors write many other brands into the same container.
        if matches!(ext, "mp4" | "m4v" | "3gp") {
            return Some(("video", "video/mp4", "mp4"));
        }
    }
    if bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        let head = &bytes[..bytes.len().min(64)];
        if head.windows(4).any(|w| w.eq_ignore_ascii_case(b"webm")) || ext == "webm" {
            return Some(("video", "video/webm", "webm"));
        }
        return Some(("video", "video/x-matroska", "mkv"));
    }
    None
}

fn is_ole2(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
}

fn is_zip_magic(bytes: &[u8]) -> bool {
    bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06")
}

fn is_rtf(bytes: &[u8]) -> bool {
    let trimmed = bytes
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|i| &bytes[i..])
        .unwrap_or(bytes);
    trimmed.starts_with(b"{\\rtf")
}

fn image_dimensions(bytes: &[u8], mime: &str) -> (Option<u64>, Option<u64>) {
    match mime {
        "image/png" if bytes.len() >= 24 => {
            let w = u32::from_be_bytes(bytes[16..20].try_into().unwrap()) as u64;
            let h = u32::from_be_bytes(bytes[20..24].try_into().unwrap()) as u64;
            (Some(w).filter(|&v| v > 0), Some(h).filter(|&v| v > 0))
        }
        "image/gif" if bytes.len() >= 10 => {
            let w = u16::from_le_bytes(bytes[6..8].try_into().unwrap()) as u64;
            let h = u16::from_le_bytes(bytes[8..10].try_into().unwrap()) as u64;
            (Some(w).filter(|&v| v > 0), Some(h).filter(|&v| v > 0))
        }
        "image/bmp" if bytes.len() >= 26 => {
            let dib = u32::from_le_bytes(bytes[14..18].try_into().unwrap());
            if dib == 12 && bytes.len() >= 22 {
                let w = u16::from_le_bytes(bytes[18..20].try_into().unwrap()) as u64;
                let h = u16::from_le_bytes(bytes[20..22].try_into().unwrap()) as u64;
                (Some(w).filter(|&v| v > 0), Some(h).filter(|&v| v > 0))
            } else {
                let w = i32::from_le_bytes(bytes[18..22].try_into().unwrap()).unsigned_abs() as u64;
                let h = i32::from_le_bytes(bytes[22..26].try_into().unwrap()).unsigned_abs() as u64;
                (Some(w).filter(|&v| v > 0), Some(h).filter(|&v| v > 0))
            }
        }
        "image/x-icon" if bytes.len() >= 8 => {
            let w = if bytes[6] == 0 { 256 } else { bytes[6] as u64 };
            let h = if bytes[7] == 0 { 256 } else { bytes[7] as u64 };
            (Some(w), Some(h))
        }
        "image/webp" | "image/jpeg" => match crate::automation::sniff_image(bytes) {
            Ok((_, w, h)) => (Some(w).filter(|&v| v > 0), Some(h).filter(|&v| v > 0)),
            Err(_) => (None, None),
        },
        _ => (None, None),
    }
}

fn build_hex_preview(bytes: &[u8]) -> (Vec<HexRow>, usize) {
    let slice = &bytes[..bytes.len().min(MAX_HEX_BYTES)];
    let mut rows = Vec::with_capacity(slice.len().div_ceil(16));
    for (i, chunk) in slice.chunks(16).enumerate() {
        let mut hex = String::with_capacity(48);
        let mut ascii = String::with_capacity(16);
        for (j, b) in chunk.iter().enumerate() {
            if j == 8 {
                hex.push(' ');
            }
            if j > 0 {
                hex.push(' ');
            }
            use std::fmt::Write;
            let _ = write!(&mut hex, "{b:02x}");
            ascii.push(if b.is_ascii_graphic() || *b == b' ' {
                *b as char
            } else {
                '.'
            });
        }
        rows.push(HexRow {
            offset: format!("{:08x}", i * 16),
            hex,
            ascii,
        });
    }
    (rows, slice.len())
}

fn detect_line_ending(text: &str) -> &'static str {
    if text.contains("\r\n") {
        "CRLF"
    } else if text.contains('\r') {
        "CR"
    } else {
        "LF"
    }
}

/// Decode text bytes cleanly: handles UTF-8, UTF-8 BOM, UTF-16 LE/BE BOM,
/// and falls back to lossy UTF-8 when bytes look text-like (no NUL bytes and
/// low control-byte ratio). Returns `(text, encoding, editable_utf8)`.
fn decode_text(bytes: &[u8], full_file: bool) -> Option<(String, &'static str, bool)> {
    if bytes.starts_with(&[0xff, 0xfe]) && bytes.len() >= 2 {
        let body = &bytes[2..];
        let units: Vec<u16> = body
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return Some((String::from_utf16_lossy(&units), "UTF-16 LE", false));
    }
    if bytes.starts_with(&[0xfe, 0xff]) && bytes.len() >= 2 {
        let body = &bytes[2..];
        let units: Vec<u16> = body
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return Some((String::from_utf16_lossy(&units), "UTF-16 BE", false));
    }
    if bytes.contains(&0) {
        return None;
    }
    let has_utf8_bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    if let Ok(text) = std::str::from_utf8(bytes) {
        let editable = full_file && bytes.len() as u64 <= MAX_EDITABLE_TEXT_BYTES;
        return Some((
            text.to_string(),
            if has_utf8_bom { "UTF-8 BOM" } else { "UTF-8" },
            editable,
        ));
    }
    // Truncated UTF-8 prefix may end mid-codepoint; check the valid prefix.
    if !full_file {
        if let Err(err) = std::str::from_utf8(bytes) {
            if err.error_len().is_none() {
                let valid = &bytes[..err.valid_up_to()];
                if let Ok(text) = std::str::from_utf8(valid) {
                    return Some((text.to_string(), "UTF-8", false));
                }
            }
        }
    }
    // Reject obvious binary data that merely lacks NUL bytes.
    let sample = &bytes[..bytes.len().min(8192)];
    let ctrl = sample
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r' | 0x0c))
        .count();
    if !sample.is_empty() && ctrl * 20 > sample.len() {
        return None;
    }
    Some((
        String::from_utf8_lossy(bytes).into_owned(),
        "Lossy UTF-8",
        false,
    ))
}

fn binary_payload(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
    detected_format: &str,
    mime_type: &str,
    note: impl Into<String>,
) -> FilePreviewPayload {
    let (hex_preview, preview_bytes) = build_hex_preview(bytes);
    FilePreviewPayload::Binary {
        detected_format: detected_format.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        sha256,
        hex_preview,
        preview_bytes,
        note: note.into(),
    }
}

// ---------------------------------------------------------------------------
// Minimal strict zero-dependency XML tokenizer (no DTD/external entity expansion)
// ---------------------------------------------------------------------------

enum XmlEvent {
    Start {
        name: String,
        attrs: Vec<(String, String)>,
        empty: bool,
    },
    End {
        name: String,
    },
    Text(String),
}

fn local_name(raw: &str) -> String {
    raw.rsplit(':').next().unwrap_or(raw).to_string()
}

fn decode_entities(text: &str) -> String {
    if !text.contains('&') {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let tail = &rest[start..];
        let Some(end) = tail.find(';') else {
            out.push_str(tail);
            return out;
        };
        if end > 12 {
            out.push('&');
            rest = &tail[1..];
            continue;
        }
        let entity = &tail[1..end];
        match entity {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                if let Some(ch) = u32::from_str_radix(&entity[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                {
                    out.push(ch);
                } else {
                    out.push_str(&tail[..end + 1]);
                }
            }
            _ if entity.starts_with('#') => {
                if let Some(ch) = entity[1..].parse::<u32>().ok().and_then(char::from_u32) {
                    out.push(ch);
                } else {
                    out.push_str(&tail[..end + 1]);
                }
            }
            _ => out.push_str(&tail[..end + 1]),
        }
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    out
}

fn parse_attrs(raw: &str) -> Vec<(String, String)> {
    let mut attrs = Vec::new();
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && bytes[i] != b'=' {
            i += 1;
        }
        let key = raw[name_start..i].to_string();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let quote = bytes[i];
        if quote == b'"' || quote == b'\'' {
            i += 1;
            let val_start = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            let value = decode_entities(&raw[val_start..i]);
            if i < bytes.len() {
                i += 1;
            }
            if !key.is_empty() {
                attrs.push((key, value));
            }
        } else {
            let val_start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if !key.is_empty() {
                attrs.push((key, decode_entities(&raw[val_start..i])));
            }
        }
    }
    attrs
}

fn attr_get<'a>(attrs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    if key.contains(':') {
        return attrs
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str());
    }
    attrs
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .or_else(|| {
            attrs
                .iter()
                .find(|(k, _)| local_name(k).eq_ignore_ascii_case(key))
        })
        .map(|(_, v)| v.as_str())
}

fn parse_xml_events(xml: &str) -> Vec<XmlEvent> {
    let mut events = Vec::new();
    let mut rest = xml;
    while let Some(lt) = rest.find('<') {
        if lt > 0 {
            let text = &rest[..lt];
            events.push(XmlEvent::Text(decode_entities(text)));
        }
        let after = &rest[lt..];
        if after.starts_with("<!--") {
            match after.find("-->") {
                Some(end) => rest = &after[end + 3..],
                None => break,
            }
            continue;
        }
        if after.starts_with("<![CDATA[") {
            match after.find("]]>") {
                Some(end) => {
                    events.push(XmlEvent::Text(after[9..end].to_string()));
                    rest = &after[end + 3..];
                }
                None => break,
            }
            continue;
        }
        if after.starts_with("<?") {
            match after.find("?>") {
                Some(end) => rest = &after[end + 2..],
                None => break,
            }
            continue;
        }
        if after.starts_with("<!") {
            // Skip DOCTYPE / declarations without expanding any entities.
            let mut depth = 0usize;
            let mut end_idx = None;
            for (idx, ch) in after.char_indices() {
                if ch == '<' {
                    depth += 1;
                } else if ch == '>' {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        end_idx = Some(idx);
                        break;
                    }
                }
            }
            match end_idx {
                Some(end) => rest = &after[end + 1..],
                None => break,
            }
            continue;
        }
        // Find closing '>' outside quoted attributes.
        let mut quote: Option<u8> = None;
        let mut gt = None;
        for (idx, b) in after.bytes().enumerate().skip(1) {
            match quote {
                Some(q) if b == q => quote = None,
                Some(_) => {}
                None if b == b'"' || b == b'\'' => quote = Some(b),
                None if b == b'>' => {
                    gt = Some(idx);
                    break;
                }
                None => {}
            }
        }
        let Some(gt_idx) = gt else {
            break;
        };
        let inside = after[1..gt_idx].trim();
        rest = &after[gt_idx + 1..];
        if inside.is_empty() {
            continue;
        }
        if let Some(end_name) = inside.strip_prefix('/') {
            let name = end_name
                .split_whitespace()
                .next()
                .map(local_name)
                .unwrap_or_default();
            if !name.is_empty() {
                events.push(XmlEvent::End { name });
            }
            continue;
        }
        let (body, empty) = if let Some(stripped) = inside.strip_suffix('/') {
            (stripped.trim_end(), true)
        } else {
            (inside, false)
        };
        let split_at = body
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(body.len());
        let name = local_name(&body[..split_at]);
        let attrs = if split_at < body.len() {
            parse_attrs(&body[split_at..])
        } else {
            Vec::new()
        };
        if !name.is_empty() {
            events.push(XmlEvent::Start { name, attrs, empty });
        }
    }
    if !rest.is_empty() {
        events.push(XmlEvent::Text(decode_entities(rest)));
    }
    events
}

fn zip_member_text(
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    name: &str,
) -> Result<String, String> {
    let member = archive
        .by_name(name)
        .map_err(|_| format!("Missing archive member '{name}'."))?;
    if member.size() > MAX_MEMBER_BYTES {
        return Err(format!("Archive member '{name}' exceeds size limit."));
    }
    let mut bytes = Vec::new();
    member
        .take(MAX_MEMBER_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Could not read '{name}': {e}"))?;
    if bytes.len() as u64 > MAX_MEMBER_BYTES {
        return Err(format!("Archive member '{name}' exceeds size limit."));
    }
    String::from_utf8(bytes).map_err(|_| format!("Archive member '{name}' is not UTF-8."))
}

fn normalize_zip_rel(base_dir: &str, target: &str) -> String {
    if let Some(abs) = target.strip_prefix('/') {
        return abs.to_string();
    }
    let mut parts: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for part in target.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn parse_rels(xml: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for ev in parse_xml_events(xml) {
        if let XmlEvent::Start { name, attrs, .. } = ev {
            if name == "Relationship" {
                if let (Some(id), Some(target)) =
                    (attr_get(&attrs, "Id"), attr_get(&attrs, "Target"))
                {
                    map.insert(id.to_string(), target.to_string());
                }
            }
        }
    }
    map
}

fn parse_zip_archive_listing(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
    detected_format: &str,
    mime_type: &str,
) -> Result<FilePreviewPayload, String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Malformed ZIP archive.")?;
    let entry_count = archive.len();
    let take = entry_count.min(MAX_ARCHIVE_LIST);
    let mut entries = Vec::with_capacity(take);
    for i in 0..take {
        let entry = archive
            .by_index_raw(i)
            .map_err(|e| format!("Could not inspect archive entry: {e}"))?;
        let name = entry
            .name()
            .map_err(|e| format!("Invalid archive entry name: {e}"))?
            .to_string();
        entries.push(ArchiveEntry {
            is_dir: entry.is_dir() || name.ends_with('/'),
            name,
            size: entry.size(),
            compressed_size: entry.compressed_size(),
        });
    }
    Ok(FilePreviewPayload::Archive {
        detected_format: detected_format.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        sha256,
        entry_count,
        truncated: entry_count > MAX_ARCHIVE_LIST,
        entries,
    })
}

// ---------------------------------------------------------------------------
// OOXML Word (.docx / .docm / .dotx / .dotm)
// ---------------------------------------------------------------------------

fn parse_core_metadata(xml: &str) -> (Option<String>, Option<String>, Option<String>) {
    let mut title = None;
    let mut author = None;
    let mut modified = None;
    let mut current: Option<String> = None;
    let mut buf = String::new();
    for ev in parse_xml_events(xml) {
        match ev {
            XmlEvent::Start {
                name, empty: false, ..
            } if matches!(name.as_str(), "title" | "creator" | "modified") => {
                current = Some(name);
                buf.clear();
            }
            XmlEvent::Text(t) if current.is_some() => buf.push_str(&t),
            XmlEvent::End { name } if current.as_deref() == Some(name.as_str()) => {
                let value = buf.trim().to_string();
                if !value.is_empty() {
                    match name.as_str() {
                        "title" => title = Some(value),
                        "creator" => author = Some(value),
                        "modified" => modified = Some(value),
                        _ => {}
                    }
                }
                current = None;
                buf.clear();
            }
            _ => {}
        }
    }
    (title, author, modified)
}

fn heading_level_from_style(style: &str) -> Option<u8> {
    let lower = style.trim().to_ascii_lowercase();
    if lower == "title" {
        return Some(1);
    }
    if lower == "subtitle" {
        return Some(2);
    }
    if let Some(rest) = lower.strip_prefix("heading") {
        let trimmed = rest.trim_start_matches([' ', '-', '_']);
        if let Ok(n) = trimmed.parse::<u8>() {
            return Some(n.clamp(1, 6));
        }
    }
    None
}

fn parse_docx_bytes(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
    detected_format: &str,
    mime_type: &str,
    converted_from: Option<String>,
) -> Result<FilePreviewPayload, String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Malformed Word container.")?;
    if archive.len() > MAX_ZIP_MEMBERS {
        return Err("Word container has too many archive members.".into());
    }
    let (title, author, modified) = archive
        .by_name("docProps/core.xml")
        .ok()
        .and_then(|mut f| {
            if f.size() > MAX_MEMBER_BYTES {
                return None;
            }
            let mut s = String::new();
            let _ = f.by_ref().take(65536).read_to_string(&mut s);
            Some(parse_core_metadata(&s))
        })
        .unwrap_or((None, None, None));

    let xml = zip_member_text(&mut archive, "word/document.xml")?;
    let events = parse_xml_events(&xml);

    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut plain = String::new();
    let mut truncated = false;

    let mut in_table = 0usize;
    let mut current_table: Vec<Vec<String>> = Vec::new();
    let mut current_row: Vec<String> = Vec::new();
    let mut current_cell = String::new();
    let mut in_cell = false;

    let mut in_p = false;
    let mut in_rpr = false;
    let mut in_t = false;
    let mut p_heading: Option<u8> = None;
    let mut p_list_level: Option<u8> = None;
    let mut r_bold = false;
    let mut r_italic = false;
    let mut r_underline = false;
    let mut r_strike = false;
    let mut r_code = false;
    let mut p_runs: Vec<TextRun> = Vec::new();
    let mut p_text = String::new();

    let push_run = |runs: &mut Vec<TextRun>,
                    text: &str,
                    bold: bool,
                    italic: bool,
                    underline: bool,
                    strike: bool,
                    code: bool| {
        if text.is_empty() {
            return;
        }
        if let Some(last) = runs.last_mut() {
            if last.bold == bold
                && last.italic == italic
                && last.underline == underline
                && last.strike == strike
                && last.code == code
            {
                last.text.push_str(text);
                return;
            }
        }
        runs.push(TextRun {
            text: text.to_string(),
            bold,
            italic,
            underline,
            strike,
            code,
        });
    };

    for ev in events {
        if blocks.len() >= MAX_WORD_BLOCKS || plain.len() >= MAX_PLAIN_TEXT_BYTES {
            truncated = true;
            break;
        }
        match ev {
            XmlEvent::Start { name, attrs, empty } => match name.as_str() {
                "tbl" if !empty => {
                    in_table += 1;
                    if in_table == 1 {
                        current_table.clear();
                    }
                }
                "tr" if in_table == 1 && !empty => {
                    current_row.clear();
                }
                "tc" if in_table == 1 && !empty => {
                    in_cell = true;
                    current_cell.clear();
                }
                "p" => {
                    if in_cell && !current_cell.is_empty() && !current_cell.ends_with('\n') {
                        current_cell.push('\n');
                    }
                    if !empty {
                        in_p = true;
                        p_heading = None;
                        p_list_level = None;
                        p_runs.clear();
                        p_text.clear();
                    }
                }
                "pStyle" if in_p => {
                    if let Some(val) = attr_get(&attrs, "val") {
                        p_heading = heading_level_from_style(val);
                    }
                }
                "ilvl" if in_p => {
                    p_list_level = attr_get(&attrs, "val")
                        .and_then(|v| v.parse::<u8>().ok())
                        .or(Some(0));
                }
                "numPr" if in_p && p_list_level.is_none() => {
                    p_list_level = Some(0);
                }
                "r" if !empty => {
                    r_bold = false;
                    r_italic = false;
                    r_underline = false;
                    r_strike = false;
                    r_code = false;
                }
                "rPr" if !empty => in_rpr = true,
                "b" if in_rpr => {
                    let off = attr_get(&attrs, "val")
                        .is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("false"));
                    r_bold = !off;
                }
                "i" if in_rpr => {
                    let off = attr_get(&attrs, "val")
                        .is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("false"));
                    r_italic = !off;
                }
                "u" if in_rpr => {
                    let off =
                        attr_get(&attrs, "val").is_some_and(|v| v.eq_ignore_ascii_case("none"));
                    r_underline = !off;
                }
                "strike" | "dstrike" if in_rpr => {
                    let off = attr_get(&attrs, "val")
                        .is_some_and(|v| v == "0" || v.eq_ignore_ascii_case("false"));
                    r_strike = !off;
                }
                "rFonts" if in_rpr => {
                    if let Some(font) =
                        attr_get(&attrs, "ascii").or_else(|| attr_get(&attrs, "hAnsi"))
                    {
                        let lf = font.to_ascii_lowercase();
                        r_code = lf.contains("mono")
                            || lf.contains("courier")
                            || lf.contains("consolas")
                            || lf.contains("menlo")
                            || lf.contains("fira code");
                    }
                }
                "t" if !empty => in_t = true,
                "tab" => {
                    if in_cell {
                        current_cell.push('\t');
                    } else if in_p {
                        p_text.push('\t');
                        push_run(
                            &mut p_runs,
                            "\t",
                            r_bold,
                            r_italic,
                            r_underline,
                            r_strike,
                            r_code,
                        );
                    }
                }
                "br" | "cr" => {
                    if in_cell {
                        current_cell.push('\n');
                    } else if in_p {
                        p_text.push('\n');
                        push_run(
                            &mut p_runs,
                            "\n",
                            r_bold,
                            r_italic,
                            r_underline,
                            r_strike,
                            r_code,
                        );
                    }
                }
                _ => {}
            },
            XmlEvent::Text(text) if in_t => {
                if in_cell {
                    current_cell.push_str(&text);
                } else if in_p {
                    p_text.push_str(&text);
                    push_run(
                        &mut p_runs,
                        &text,
                        r_bold,
                        r_italic,
                        r_underline,
                        r_strike,
                        r_code,
                    );
                }
            }
            XmlEvent::End { name } => match name.as_str() {
                "t" => in_t = false,
                "rPr" => in_rpr = false,
                "r" => {
                    r_bold = false;
                    r_italic = false;
                    r_underline = false;
                    r_strike = false;
                    r_code = false;
                }
                "p" if in_p => {
                    in_p = false;
                    if in_table == 0 {
                        let trimmed = p_text.trim().to_string();
                        if !trimmed.is_empty() {
                            if !plain.is_empty() {
                                plain.push('\n');
                            }
                            plain.push_str(&trimmed);
                            if let Some(level) = p_heading {
                                blocks.push(DocBlock::Heading {
                                    level,
                                    text: trimmed,
                                    runs: std::mem::take(&mut p_runs),
                                });
                            } else {
                                blocks.push(DocBlock::Paragraph {
                                    text: trimmed,
                                    runs: std::mem::take(&mut p_runs),
                                    list_level: p_list_level,
                                    list_ordered: false,
                                });
                            }
                        } else {
                            p_runs.clear();
                        }
                    }
                }
                "tc" if in_table == 1 => {
                    in_cell = false;
                    current_row.push(current_cell.trim().to_string());
                    current_cell.clear();
                }
                "tr" if in_table == 1 => {
                    if !current_row.is_empty() {
                        current_table.push(std::mem::take(&mut current_row));
                    }
                }
                "tbl" => {
                    if in_table == 1 && !current_table.is_empty() {
                        let rows = std::mem::take(&mut current_table);
                        for row in &rows {
                            if !plain.is_empty() {
                                plain.push('\n');
                            }
                            plain.push_str(&row.join("\t"));
                        }
                        blocks.push(DocBlock::Table { rows });
                    }
                    in_table = in_table.saturating_sub(1);
                }
                _ => {}
            },
            _ => {}
        }
    }

    Ok(FilePreviewPayload::Word {
        detected_format: detected_format.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        sha256,
        title,
        author,
        modified,
        blocks,
        plain_text: plain,
        truncated,
        note: None,
        converted_from,
    })
}

// ---------------------------------------------------------------------------
// OOXML Excel (.xlsx / .xlsm / .xltx / .xltm)
// ---------------------------------------------------------------------------

fn col_letters_to_index(cell_ref: &str) -> Option<usize> {
    let mut col = 0usize;
    let mut seen = false;
    for b in cell_ref.bytes() {
        if b.is_ascii_alphabetic() {
            seen = true;
            col = col
                .checked_mul(26)?
                .checked_add((b.to_ascii_uppercase() - b'A') as usize + 1)?;
        } else {
            break;
        }
    }
    if seen && col > 0 {
        Some(col - 1)
    } else {
        None
    }
}

fn parse_shared_strings(xml: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_si = false;
    let mut in_t = false;
    let mut in_phonetic = false;
    let mut buf = String::new();
    for ev in parse_xml_events(xml) {
        match ev {
            XmlEvent::Start {
                name, empty: false, ..
            } => match name.as_str() {
                "si" => {
                    in_si = true;
                    buf.clear();
                }
                "rPh" => in_phonetic = true,
                "t" if in_si && !in_phonetic => in_t = true,
                _ => {}
            },
            XmlEvent::Text(t) if in_si && in_t && !in_phonetic => buf.push_str(&t),
            XmlEvent::End { name } => match name.as_str() {
                "t" => in_t = false,
                "rPh" => in_phonetic = false,
                "si" if in_si => {
                    in_si = false;
                    out.push(std::mem::take(&mut buf));
                }
                _ => {}
            },
            _ => {}
        }
    }
    out
}

fn parse_xlsx_sheet(xml: &str, shared: &[String], name: String) -> SpreadsheetSheet {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut total_rows = 0usize;
    let mut total_cols = 0usize;
    let mut truncated = false;

    let mut in_row = false;
    let mut current_row: Vec<String> = Vec::new();
    let mut in_cell = false;
    let mut cell_type = String::new();
    let mut cell_col = 0usize;
    let mut in_v = false;
    let mut in_f = false;
    let mut in_is_t = false;
    let mut in_is = false;
    let mut val_buf = String::new();
    let mut formula_buf = String::new();
    let mut inline_buf = String::new();

    for ev in parse_xml_events(xml) {
        match ev {
            XmlEvent::Start {
                name: tag,
                attrs,
                empty,
            } => match tag.as_str() {
                "row" if !empty => {
                    in_row = true;
                    current_row.clear();
                    cell_col = 0;
                    total_rows += 1;
                }
                "c" if in_row => {
                    if let Some(r) = attr_get(&attrs, "r") {
                        if let Some(idx) = col_letters_to_index(r) {
                            cell_col = idx;
                        }
                    }
                    total_cols = total_cols.max(cell_col + 1);
                    if !empty {
                        in_cell = true;
                        cell_type = attr_get(&attrs, "t").unwrap_or("").to_string();
                        val_buf.clear();
                        formula_buf.clear();
                        inline_buf.clear();
                    } else {
                        cell_col += 1;
                    }
                }
                "v" if in_cell && !empty => in_v = true,
                "f" if in_cell && !empty => in_f = true,
                "is" if in_cell && !empty => in_is = true,
                "t" if in_cell && in_is && !empty => in_is_t = true,
                _ => {}
            },
            XmlEvent::Text(t) => {
                if in_v {
                    val_buf.push_str(&t);
                } else if in_f {
                    formula_buf.push_str(&t);
                } else if in_is_t {
                    inline_buf.push_str(&t);
                }
            }
            XmlEvent::End { name: tag } => match tag.as_str() {
                "v" => in_v = false,
                "f" => in_f = false,
                "t" => in_is_t = false,
                "is" => in_is = false,
                "c" if in_cell => {
                    in_cell = false;
                    let resolved = match cell_type.as_str() {
                        "s" => val_buf
                            .trim()
                            .parse::<usize>()
                            .ok()
                            .and_then(|i| shared.get(i))
                            .cloned()
                            .unwrap_or_default(),
                        "inlineStr" => inline_buf.clone(),
                        "b" => match val_buf.trim() {
                            "1" => "TRUE".to_string(),
                            "0" => "FALSE".to_string(),
                            other => other.to_string(),
                        },
                        _ => {
                            if !val_buf.is_empty() {
                                val_buf.clone()
                            } else if !formula_buf.is_empty() {
                                format!("={formula_buf}")
                            } else {
                                String::new()
                            }
                        }
                    };
                    if rows.len() < MAX_SHEET_ROWS && cell_col < MAX_SHEET_COLS {
                        while current_row.len() <= cell_col {
                            current_row.push(String::new());
                        }
                        current_row[cell_col] = resolved;
                    } else if cell_col >= MAX_SHEET_COLS {
                        truncated = true;
                    }
                    cell_col += 1;
                }
                "row" if in_row => {
                    in_row = false;
                    if rows.len() < MAX_SHEET_ROWS {
                        rows.push(std::mem::take(&mut current_row));
                    } else {
                        truncated = true;
                    }
                }
                _ => {}
            },
        }
    }

    // Pad rows to uniform width (bounded by MAX_SHEET_COLS).
    let width = total_cols.min(MAX_SHEET_COLS);
    for row in &mut rows {
        if row.len() < width {
            row.resize(width, String::new());
        }
    }
    // Trim trailing completely empty rows.
    while rows.last().is_some_and(|r| r.iter().all(|c| c.is_empty())) {
        rows.pop();
    }

    SpreadsheetSheet {
        name,
        rows,
        total_rows,
        total_cols,
        truncated,
    }
}

fn parse_xlsx_bytes(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
    detected_format: &str,
    mime_type: &str,
    converted_from: Option<String>,
) -> Result<FilePreviewPayload, String> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Malformed spreadsheet container.")?;
    if archive.len() > MAX_ZIP_MEMBERS {
        return Err("Spreadsheet container has too many archive members.".into());
    }
    let names: Vec<String> = archive
        .file_names()
        .map(|n| n.map(|s| s.to_string()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid spreadsheet member name.")?;

    let shared = if names.iter().any(|n| n == "xl/sharedStrings.xml") {
        let xml = zip_member_text(&mut archive, "xl/sharedStrings.xml")?;
        parse_shared_strings(&xml)
    } else {
        Vec::new()
    };

    let rels = if names.iter().any(|n| n == "xl/_rels/workbook.xml.rels") {
        zip_member_text(&mut archive, "xl/_rels/workbook.xml.rels")
            .map(|xml| parse_rels(&xml))
            .unwrap_or_default()
    } else {
        HashMap::new()
    };

    let mut ordered_sheets: Vec<(String, String)> = Vec::new();
    if names.iter().any(|n| n == "xl/workbook.xml") {
        if let Ok(xml) = zip_member_text(&mut archive, "xl/workbook.xml") {
            for ev in parse_xml_events(&xml) {
                if let XmlEvent::Start { name, attrs, .. } = ev {
                    if name == "sheet" {
                        let sheet_name = attr_get(&attrs, "name").unwrap_or("Sheet").to_string();
                        if let Some(rid) =
                            attr_get(&attrs, "r:id").or_else(|| attr_get(&attrs, "id"))
                        {
                            if let Some(target) = rels.get(rid) {
                                let path = normalize_zip_rel("xl", target);
                                ordered_sheets.push((sheet_name, path));
                            }
                        }
                    }
                }
            }
        }
    }

    if ordered_sheets.is_empty() {
        let mut fallback: Vec<String> = names
            .iter()
            .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
            .cloned()
            .collect();
        fallback.sort_by_key(|n| {
            let digits: String = n
                .rsplit('/')
                .next()
                .unwrap_or("")
                .chars()
                .filter(|c| c.is_ascii_digit())
                .collect();
            digits.parse::<usize>().unwrap_or(usize::MAX)
        });
        for (idx, path) in fallback.into_iter().enumerate() {
            ordered_sheets.push((format!("Sheet {}", idx + 1), path));
        }
    }

    let mut truncated = ordered_sheets.len() > MAX_SHEETS;
    let mut sheets = Vec::new();
    for (sheet_name, path) in ordered_sheets.into_iter().take(MAX_SHEETS) {
        if !names.iter().any(|n| n == &path) {
            continue;
        }
        let xml = zip_member_text(&mut archive, &path)?;
        let parsed = parse_xlsx_sheet(&xml, &shared, sheet_name);
        if parsed.truncated {
            truncated = true;
        }
        sheets.push(parsed);
    }

    if sheets.is_empty() {
        return Err("This spreadsheet has no readable worksheets.".into());
    }

    Ok(FilePreviewPayload::Spreadsheet {
        detected_format: detected_format.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        sha256,
        sheets,
        truncated,
        note: None,
        converted_from,
    })
}

// ---------------------------------------------------------------------------
// OOXML PowerPoint (.pptx / .pptm / .potx / .potm / .ppsx / .ppsm)
// ---------------------------------------------------------------------------

fn parse_pptx_notes(xml: &str) -> Option<String> {
    let mut lines = Vec::new();
    let mut in_p = false;
    let mut in_t = false;
    let mut buf = String::new();
    for ev in parse_xml_events(xml) {
        match ev {
            XmlEvent::Start {
                name, empty: false, ..
            } if name == "p" => {
                in_p = true;
                buf.clear();
            }
            XmlEvent::Start {
                name, empty: false, ..
            } if name == "t" && in_p => in_t = true,
            XmlEvent::Start { name, .. } if name == "br" && in_p => buf.push('\n'),
            XmlEvent::Text(t) if in_t => buf.push_str(&t),
            XmlEvent::End { name } if name == "t" => in_t = false,
            XmlEvent::End { name } if name == "p" && in_p => {
                in_p = false;
                let trimmed = buf.trim().to_string();
                if !trimmed.is_empty() && !trimmed.chars().all(|c| c.is_ascii_digit()) {
                    lines.push(trimmed);
                }
            }
            _ => {}
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(lines.join("\n"))
    }
}

fn parse_pptx_slide(xml: &str, number: usize, notes: Option<String>) -> PresentationSlide {
    let mut title = String::new();
    let mut blocks: Vec<SlideBlock> = Vec::new();

    let mut in_sp = false;
    let mut is_title_shape = false;
    let mut in_tbl = false;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut in_tc = false;
    let mut cell = String::new();
    let mut in_p = false;
    let mut p_level: u8 = 0;
    let mut p_no_bullet = false;
    let mut in_t = false;
    let mut p_buf = String::new();

    for ev in parse_xml_events(xml) {
        match ev {
            XmlEvent::Start { name, attrs, empty } => match name.as_str() {
                "sp" if !empty => {
                    in_sp = true;
                    is_title_shape = false;
                }
                "ph" if in_sp => {
                    if let Some(kind) = attr_get(&attrs, "type") {
                        if matches!(kind, "title" | "ctrTitle") {
                            is_title_shape = true;
                        }
                    }
                }
                "tbl" if !empty => {
                    in_tbl = true;
                    table_rows.clear();
                }
                "tr" if in_tbl && !empty => row.clear(),
                "tc" if in_tbl && !empty => {
                    in_tc = true;
                    cell.clear();
                }
                "p" if !empty => {
                    in_p = true;
                    p_level = 0;
                    p_no_bullet = false;
                    p_buf.clear();
                    if in_tc && !cell.is_empty() {
                        cell.push('\n');
                    }
                }
                "pPr" if in_p => {
                    if let Some(lvl) = attr_get(&attrs, "lvl").and_then(|v| v.parse::<u8>().ok()) {
                        p_level = lvl.min(5);
                    }
                }
                "buNone" if in_p => p_no_bullet = true,
                "t" if in_p && !empty => in_t = true,
                "br" if in_p => {
                    if in_tc {
                        cell.push('\n');
                    } else {
                        p_buf.push('\n');
                    }
                }
                _ => {}
            },
            XmlEvent::Text(t) if in_t => {
                if in_tc {
                    cell.push_str(&t);
                } else {
                    p_buf.push_str(&t);
                }
            }
            XmlEvent::End { name } => match name.as_str() {
                "t" => in_t = false,
                "p" if in_p => {
                    in_p = false;
                    if !in_tc {
                        let trimmed = p_buf.trim().to_string();
                        if !trimmed.is_empty() {
                            if is_title_shape && title.is_empty() {
                                title = trimmed;
                            } else {
                                blocks.push(SlideBlock::Paragraph {
                                    text: trimmed,
                                    level: p_level,
                                    bullet: !is_title_shape && !p_no_bullet,
                                });
                            }
                        }
                    }
                }
                "tc" if in_tbl => {
                    in_tc = false;
                    row.push(cell.trim().to_string());
                    cell.clear();
                }
                "tr" if in_tbl => {
                    if !row.is_empty() {
                        table_rows.push(std::mem::take(&mut row));
                    }
                }
                "tbl" if in_tbl => {
                    in_tbl = false;
                    if !table_rows.is_empty() {
                        blocks.push(SlideBlock::Table {
                            rows: std::mem::take(&mut table_rows),
                        });
                    }
                }
                "sp" => {
                    in_sp = false;
                    is_title_shape = false;
                }
                _ => {}
            },
            _ => {}
        }
    }

    if title.is_empty() {
        title = format!("Slide {number}");
    }
    PresentationSlide {
        number,
        title,
        blocks,
        notes,
    }
}

fn parse_pptx_bytes(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
    detected_format: &str,
    mime_type: &str,
    converted_from: Option<String>,
) -> Result<FilePreviewPayload, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Malformed presentation container.")?;
    if archive.len() > MAX_ZIP_MEMBERS {
        return Err("Presentation container has too many archive members.".into());
    }
    let names: Vec<String> = archive
        .file_names()
        .map(|n| n.map(|s| s.to_string()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "Invalid presentation member name.")?;

    let rels = if names.iter().any(|n| n == "ppt/_rels/presentation.xml.rels") {
        zip_member_text(&mut archive, "ppt/_rels/presentation.xml.rels")
            .map(|xml| parse_rels(&xml))
            .unwrap_or_default()
    } else {
        HashMap::new()
    };

    let mut width = None;
    let mut height = None;
    let mut slide_paths: Vec<String> = Vec::new();
    if names.iter().any(|n| n == "ppt/presentation.xml") {
        if let Ok(xml) = zip_member_text(&mut archive, "ppt/presentation.xml") {
            for ev in parse_xml_events(&xml) {
                if let XmlEvent::Start { name, attrs, .. } = ev {
                    if name == "sldSz" {
                        width = attr_get(&attrs, "cx").and_then(|v| v.parse::<u64>().ok());
                        height = attr_get(&attrs, "cy").and_then(|v| v.parse::<u64>().ok());
                    } else if name == "sldId" {
                        if let Some(rid) = attr_get(&attrs, "r:id") {
                            if let Some(target) = rels.get(rid) {
                                slide_paths.push(normalize_zip_rel("ppt", target));
                            }
                        }
                    }
                }
            }
        }
    }

    if slide_paths.is_empty() {
        slide_paths = names
            .iter()
            .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
            .cloned()
            .collect();
        slide_paths.sort_by_key(|n| {
            let digits: String = n
                .rsplit('/')
                .next()
                .unwrap_or("")
                .chars()
                .filter(|c| c.is_ascii_digit())
                .collect();
            digits.parse::<usize>().unwrap_or(usize::MAX)
        });
    }

    let truncated = slide_paths.len() > MAX_SLIDES;
    let mut slides = Vec::new();
    for (idx, slide_path) in slide_paths.into_iter().take(MAX_SLIDES).enumerate() {
        if !names.iter().any(|n| n == &slide_path) {
            continue;
        }
        let xml = zip_member_text(&mut archive, &slide_path)?;
        // Resolve speaker notes via slide relationships if present.
        let notes = slide_path.rsplit_once('/').and_then(|(dir, leaf)| {
            let rel_path = format!("{dir}/_rels/{leaf}.rels");
            if !names.iter().any(|n| n == &rel_path) {
                return None;
            }
            let rel_xml = zip_member_text(&mut archive, &rel_path).ok()?;
            let srels = parse_rels(&rel_xml);
            let note_target = srels
                .values()
                .find(|t| t.to_ascii_lowercase().contains("notesslide"))?;
            let resolved = normalize_zip_rel(dir, note_target);
            if !names.iter().any(|n| n == &resolved) {
                return None;
            }
            let note_xml = zip_member_text(&mut archive, &resolved).ok()?;
            parse_pptx_notes(&note_xml)
        });
        slides.push(parse_pptx_slide(&xml, idx + 1, notes));
    }

    if slides.is_empty() {
        return Err("This presentation has no readable slides.".into());
    }

    Ok(FilePreviewPayload::Presentation {
        detected_format: detected_format.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        sha256,
        width,
        height,
        slides,
        truncated,
        note: None,
        converted_from,
    })
}

// ---------------------------------------------------------------------------
// OpenDocument (.odt / .ods / .odp)
// ---------------------------------------------------------------------------

fn parse_odt_bytes(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
) -> Result<FilePreviewPayload, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Malformed OpenDocument container.")?;
    let xml = zip_member_text(&mut archive, "content.xml")?;
    let mut blocks = Vec::new();
    let mut plain = String::new();
    let mut truncated = false;

    let mut in_block = false;
    let mut heading_level: Option<u8> = None;
    let mut in_list_depth = 0u8;
    let mut in_table = false;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut in_cell = false;
    let mut cell = String::new();
    let mut buf = String::new();

    for ev in parse_xml_events(&xml) {
        if blocks.len() >= MAX_WORD_BLOCKS || plain.len() >= MAX_PLAIN_TEXT_BYTES {
            truncated = true;
            break;
        }
        match ev {
            XmlEvent::Start { name, attrs, empty } => match name.as_str() {
                "list" if !empty => in_list_depth = in_list_depth.saturating_add(1),
                "table" if !empty => {
                    in_table = true;
                    table_rows.clear();
                }
                "table-row" if in_table && !empty => row.clear(),
                "table-cell" if in_table && !empty => {
                    in_cell = true;
                    cell.clear();
                }
                "h" if !empty => {
                    in_block = true;
                    heading_level = attr_get(&attrs, "outline-level")
                        .and_then(|v| v.parse::<u8>().ok())
                        .map(|n| n.clamp(1, 6))
                        .or(Some(1));
                    buf.clear();
                }
                "p" if !empty => {
                    in_block = true;
                    heading_level = None;
                    buf.clear();
                    if in_cell && !cell.is_empty() {
                        cell.push('\n');
                    }
                }
                "line-break" if in_block => {
                    if in_cell {
                        cell.push('\n');
                    } else {
                        buf.push('\n');
                    }
                }
                "tab" if in_block => {
                    if in_cell {
                        cell.push('\t');
                    } else {
                        buf.push('\t');
                    }
                }
                _ => {}
            },
            XmlEvent::Text(t) if in_block => {
                if in_cell {
                    cell.push_str(&t);
                } else {
                    buf.push_str(&t);
                }
            }
            XmlEvent::End { name } => match name.as_str() {
                "list" => in_list_depth = in_list_depth.saturating_sub(1),
                "h" | "p" if in_block => {
                    in_block = false;
                    if !in_table {
                        let text = buf.trim().to_string();
                        if !text.is_empty() {
                            if !plain.is_empty() {
                                plain.push('\n');
                            }
                            plain.push_str(&text);
                            if let Some(level) = heading_level {
                                blocks.push(DocBlock::Heading {
                                    level,
                                    text,
                                    runs: Vec::new(),
                                });
                            } else {
                                blocks.push(DocBlock::Paragraph {
                                    text,
                                    runs: Vec::new(),
                                    list_level: if in_list_depth > 0 {
                                        Some(in_list_depth - 1)
                                    } else {
                                        None
                                    },
                                    list_ordered: false,
                                });
                            }
                        }
                    }
                }
                "table-cell" if in_table => {
                    in_cell = false;
                    row.push(cell.trim().to_string());
                    cell.clear();
                }
                "table-row" if in_table => {
                    if !row.is_empty() {
                        table_rows.push(std::mem::take(&mut row));
                    }
                }
                "table" if in_table => {
                    in_table = false;
                    if !table_rows.is_empty() {
                        let rows = std::mem::take(&mut table_rows);
                        for r in &rows {
                            if !plain.is_empty() {
                                plain.push('\n');
                            }
                            plain.push_str(&r.join("\t"));
                        }
                        blocks.push(DocBlock::Table { rows });
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    Ok(FilePreviewPayload::Word {
        detected_format: "odt".into(),
        mime_type: "application/vnd.oasis.opendocument.text".into(),
        size_bytes,
        sha256,
        title: None,
        author: None,
        modified: None,
        blocks,
        plain_text: plain,
        truncated,
        note: None,
        converted_from: None,
    })
}

fn parse_ods_bytes(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
) -> Result<FilePreviewPayload, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Malformed OpenDocument spreadsheet.")?;
    let xml = zip_member_text(&mut archive, "content.xml")?;
    let mut sheets = Vec::new();
    let mut truncated = false;

    let mut in_table = false;
    let mut sheet_name = String::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut total_rows = 0usize;
    let mut total_cols = 0usize;
    let mut sheet_trunc = false;
    let mut in_row = false;
    let mut current_row: Vec<String> = Vec::new();
    let mut in_cell = false;
    let mut cell_repeat = 1usize;
    let mut row_repeat = 1usize;
    let mut in_p = false;
    let mut cell_buf = String::new();

    for ev in parse_xml_events(&xml) {
        match ev {
            XmlEvent::Start { name, attrs, empty } => match name.as_str() {
                "table" if !empty => {
                    in_table = true;
                    sheet_name = attr_get(&attrs, "name").unwrap_or("Sheet").to_string();
                    rows.clear();
                    total_rows = 0;
                    total_cols = 0;
                    sheet_trunc = false;
                }
                "table-row" if in_table && !empty => {
                    in_row = true;
                    current_row.clear();
                    row_repeat = attr_get(&attrs, "number-rows-repeated")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(1)
                        .clamp(1, 50);
                }
                "table-cell" if in_row => {
                    cell_repeat = attr_get(&attrs, "number-columns-repeated")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(1)
                        .clamp(1, MAX_SHEET_COLS);
                    cell_buf.clear();
                    if empty {
                        for _ in 0..cell_repeat {
                            if current_row.len() < MAX_SHEET_COLS {
                                current_row.push(String::new());
                            }
                        }
                    } else {
                        in_cell = true;
                    }
                }
                "p" if in_cell && !empty => {
                    in_p = true;
                    if !cell_buf.is_empty() {
                        cell_buf.push('\n');
                    }
                }
                _ => {}
            },
            XmlEvent::Text(t) if in_p => cell_buf.push_str(&t),
            XmlEvent::End { name } => match name.as_str() {
                "p" => in_p = false,
                "table-cell" if in_cell => {
                    in_cell = false;
                    let value = cell_buf.trim().to_string();
                    for _ in 0..cell_repeat {
                        if current_row.len() < MAX_SHEET_COLS {
                            current_row.push(value.clone());
                        } else {
                            sheet_trunc = true;
                        }
                    }
                }
                "table-row" if in_row => {
                    in_row = false;
                    // Trim trailing blank cells before tracking width.
                    while current_row.last().is_some_and(|c| c.is_empty()) {
                        current_row.pop();
                    }
                    if !current_row.is_empty() {
                        total_cols = total_cols.max(current_row.len());
                        for _ in 0..row_repeat {
                            total_rows += 1;
                            if rows.len() < MAX_SHEET_ROWS {
                                rows.push(current_row.clone());
                            } else {
                                sheet_trunc = true;
                            }
                        }
                    } else if !rows.is_empty() {
                        total_rows += row_repeat;
                    }
                }
                "table" if in_table => {
                    in_table = false;
                    if sheets.len() < MAX_SHEETS {
                        for r in &mut rows {
                            if r.len() < total_cols {
                                r.resize(total_cols, String::new());
                            }
                        }
                        if sheet_trunc {
                            truncated = true;
                        }
                        sheets.push(SpreadsheetSheet {
                            name: std::mem::take(&mut sheet_name),
                            rows: std::mem::take(&mut rows),
                            total_rows,
                            total_cols,
                            truncated: sheet_trunc,
                        });
                    } else {
                        truncated = true;
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    if sheets.is_empty() {
        return Err("This OpenDocument spreadsheet has no readable tables.".into());
    }

    Ok(FilePreviewPayload::Spreadsheet {
        detected_format: "ods".into(),
        mime_type: "application/vnd.oasis.opendocument.spreadsheet".into(),
        size_bytes,
        sha256,
        sheets,
        truncated,
        note: None,
        converted_from: None,
    })
}

fn parse_odp_bytes(
    bytes: &[u8],
    size_bytes: u64,
    sha256: Option<String>,
) -> Result<FilePreviewPayload, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| "Malformed OpenDocument presentation.")?;
    let xml = zip_member_text(&mut archive, "content.xml")?;
    let mut slides = Vec::new();
    let mut truncated = false;

    let mut in_page = false;
    let mut title = String::new();
    let mut blocks = Vec::new();
    let mut notes_lines = Vec::new();
    let mut in_notes = false;
    let mut in_p = false;
    let mut buf = String::new();

    for ev in parse_xml_events(&xml) {
        match ev {
            XmlEvent::Start { name, attrs, empty } => match name.as_str() {
                "page" if !empty => {
                    in_page = true;
                    title = attr_get(&attrs, "name").unwrap_or("").to_string();
                    blocks.clear();
                    notes_lines.clear();
                }
                "notes" if in_page && !empty => in_notes = true,
                "p" | "h" if in_page && !empty => {
                    in_p = true;
                    buf.clear();
                }
                _ => {}
            },
            XmlEvent::Text(t) if in_p => buf.push_str(&t),
            XmlEvent::End { name } => match name.as_str() {
                "p" | "h" if in_p => {
                    in_p = false;
                    let text = buf.trim().to_string();
                    if !text.is_empty() {
                        if in_notes {
                            notes_lines.push(text);
                        } else if title.is_empty() {
                            title = text;
                        } else {
                            blocks.push(SlideBlock::Paragraph {
                                text,
                                level: 0,
                                bullet: true,
                            });
                        }
                    }
                }
                "notes" => in_notes = false,
                "page" if in_page => {
                    in_page = false;
                    if slides.len() < MAX_SLIDES {
                        let number = slides.len() + 1;
                        slides.push(PresentationSlide {
                            number,
                            title: if title.is_empty() {
                                format!("Slide {number}")
                            } else {
                                std::mem::take(&mut title)
                            },
                            blocks: std::mem::take(&mut blocks),
                            notes: if notes_lines.is_empty() {
                                None
                            } else {
                                Some(notes_lines.join("\n"))
                            },
                        });
                    } else {
                        truncated = true;
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }

    if slides.is_empty() {
        return Err("This OpenDocument presentation has no readable slides.".into());
    }

    Ok(FilePreviewPayload::Presentation {
        detected_format: "odp".into(),
        mime_type: "application/vnd.oasis.opendocument.presentation".into(),
        size_bytes,
        sha256,
        width: None,
        height: None,
        slides,
        truncated,
        note: None,
        converted_from: None,
    })
}

// ---------------------------------------------------------------------------
// RTF parser (pure Rust, bounded)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct RtfState {
    bold: bool,
    italic: bool,
    underline: bool,
    strike: bool,
    skip: bool,
    uc: usize,
}

fn parse_rtf_bytes(bytes: &[u8], size_bytes: u64, sha256: Option<String>) -> FilePreviewPayload {
    let mut stack: Vec<RtfState> = vec![RtfState {
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        skip: false,
        uc: 1,
    }];
    let mut blocks: Vec<DocBlock> = Vec::new();
    let mut plain = String::new();
    let mut runs: Vec<TextRun> = Vec::new();
    let mut p_text = String::new();
    let mut truncated = false;

    let flush_paragraph = |blocks: &mut Vec<DocBlock>,
                           plain: &mut String,
                           runs: &mut Vec<TextRun>,
                           p_text: &mut String| {
        let trimmed = p_text.trim().to_string();
        p_text.clear();
        if trimmed.is_empty() {
            runs.clear();
            return;
        }
        if !plain.is_empty() {
            plain.push('\n');
        }
        plain.push_str(&trimmed);
        blocks.push(DocBlock::Paragraph {
            text: trimmed,
            runs: std::mem::take(runs),
            list_level: None,
            list_ordered: false,
        });
    };

    let push_char = |runs: &mut Vec<TextRun>, p_text: &mut String, st: RtfState, s: &str| {
        if st.skip || s.is_empty() {
            return;
        }
        p_text.push_str(s);
        if let Some(last) = runs.last_mut() {
            if last.bold == st.bold
                && last.italic == st.italic
                && last.underline == st.underline
                && last.strike == st.strike
            {
                last.text.push_str(s);
                return;
            }
        }
        runs.push(TextRun {
            text: s.to_string(),
            bold: st.bold,
            italic: st.italic,
            underline: st.underline,
            strike: st.strike,
            code: false,
        });
    };

    let mut i = 0usize;
    let mut skip_chars = 0usize;
    while i < bytes.len() {
        if blocks.len() >= MAX_WORD_BLOCKS || plain.len() >= MAX_PLAIN_TEXT_BYTES {
            truncated = true;
            break;
        }
        let b = bytes[i];
        let st = *stack.last().unwrap_or(&RtfState {
            bold: false,
            italic: false,
            underline: false,
            strike: false,
            skip: false,
            uc: 1,
        });
        match b {
            b'{' => {
                stack.push(st);
                i += 1;
            }
            b'}' => {
                if stack.len() > 1 {
                    stack.pop();
                }
                i += 1;
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                match next {
                    b'\\' | b'{' | b'}' => {
                        if skip_chars > 0 {
                            skip_chars -= 1;
                        } else {
                            let s = (next as char).to_string();
                            push_char(&mut runs, &mut p_text, st, &s);
                        }
                        i += 1;
                    }
                    b'*' => {
                        if let Some(top) = stack.last_mut() {
                            top.skip = true;
                        }
                        i += 1;
                    }
                    b'\'' if i + 2 < bytes.len() => {
                        let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                        if let Ok(byte_val) = u8::from_str_radix(hex, 16) {
                            if skip_chars > 0 {
                                skip_chars -= 1;
                            } else {
                                let ch = char::from(byte_val);
                                let mut buf = [0u8; 4];
                                push_char(&mut runs, &mut p_text, st, ch.encode_utf8(&mut buf));
                            }
                        }
                        i += 3;
                    }
                    b'~' => {
                        push_char(&mut runs, &mut p_text, st, "\u{00a0}");
                        i += 1;
                    }
                    b'_' => {
                        push_char(&mut runs, &mut p_text, st, "-");
                        i += 1;
                    }
                    b'-' => {
                        i += 1;
                    }
                    _ if next.is_ascii_alphabetic() => {
                        let word_start = i;
                        while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                            i += 1;
                        }
                        let word = std::str::from_utf8(&bytes[word_start..i]).unwrap_or("");
                        let num_start = i;
                        if i < bytes.len() && bytes[i] == b'-' {
                            i += 1;
                        }
                        while i < bytes.len() && bytes[i].is_ascii_digit() {
                            i += 1;
                        }
                        let param = if i > num_start {
                            std::str::from_utf8(&bytes[num_start..i])
                                .ok()
                                .and_then(|s| s.parse::<i32>().ok())
                        } else {
                            None
                        };
                        if i < bytes.len() && bytes[i] == b' ' {
                            i += 1;
                        }
                        if matches!(
                            word,
                            "fonttbl"
                                | "colortbl"
                                | "stylesheet"
                                | "info"
                                | "pict"
                                | "object"
                                | "header"
                                | "footer"
                                | "xmlnstbl"
                                | "datastore"
                                | "themedata"
                        ) {
                            if let Some(top) = stack.last_mut() {
                                top.skip = true;
                            }
                        } else if word == "uc" {
                            if let (Some(n), Some(top)) = (param, stack.last_mut()) {
                                top.uc = n.clamp(0, 8) as usize;
                            }
                        } else if word == "u" {
                            if let Some(n) = param {
                                let code = if n < 0 { (n + 65536) as u32 } else { n as u32 };
                                if let Some(ch) = char::from_u32(code) {
                                    let mut buf = [0u8; 4];
                                    push_char(&mut runs, &mut p_text, st, ch.encode_utf8(&mut buf));
                                }
                                skip_chars = st.uc;
                            }
                        } else if !st.skip {
                            match word {
                                "par" | "sect" | "page" => {
                                    flush_paragraph(
                                        &mut blocks,
                                        &mut plain,
                                        &mut runs,
                                        &mut p_text,
                                    );
                                }
                                "line" => push_char(&mut runs, &mut p_text, st, "\n"),
                                "tab" => push_char(&mut runs, &mut p_text, st, "\t"),
                                "b" => {
                                    if let Some(top) = stack.last_mut() {
                                        top.bold = param.unwrap_or(1) != 0;
                                    }
                                }
                                "i" => {
                                    if let Some(top) = stack.last_mut() {
                                        top.italic = param.unwrap_or(1) != 0;
                                    }
                                }
                                "ul" => {
                                    if let Some(top) = stack.last_mut() {
                                        top.underline = param.unwrap_or(1) != 0;
                                    }
                                }
                                "ulnone" => {
                                    if let Some(top) = stack.last_mut() {
                                        top.underline = false;
                                    }
                                }
                                "strike" => {
                                    if let Some(top) = stack.last_mut() {
                                        top.strike = param.unwrap_or(1) != 0;
                                    }
                                }
                                "plain" => {
                                    if let Some(top) = stack.last_mut() {
                                        top.bold = false;
                                        top.italic = false;
                                        top.underline = false;
                                        top.strike = false;
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                    _ => {
                        i += 1;
                    }
                }
            }
            _ => {
                if skip_chars > 0 {
                    skip_chars -= 1;
                } else {
                    let ch = char::from(b);
                    let mut buf = [0u8; 4];
                    push_char(&mut runs, &mut p_text, st, ch.encode_utf8(&mut buf));
                }
                i += 1;
            }
        }
    }
    flush_paragraph(&mut blocks, &mut plain, &mut runs, &mut p_text);

    FilePreviewPayload::Word {
        detected_format: "rtf".into(),
        mime_type: "application/rtf".into(),
        size_bytes,
        sha256,
        title: None,
        author: None,
        modified: None,
        blocks,
        plain_text: plain,
        truncated,
        note: None,
        converted_from: None,
    }
}

// ---------------------------------------------------------------------------
// Optional safe LibreOffice conversion for legacy OLE2 (.doc/.xls/.ppt) & .xlsb
// ---------------------------------------------------------------------------

fn find_libreoffice() -> Option<&'static str> {
    static FOUND: OnceLock<Option<&'static str>> = OnceLock::new();
    *FOUND.get_or_init(|| {
        for candidate in ["soffice", "libreoffice"] {
            let Ok(mut child) = Command::new(candidate)
                .arg("--version")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            else {
                continue;
            };
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if status.success() {
                            return Some(candidate);
                        }
                        break;
                    }
                    Ok(None) => {
                        if Instant::now() >= deadline {
                            let _ = child.kill();
                            let _ = child.wait();
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    Err(_) => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }
        None
    })
}

fn convert_legacy_office(
    bytes: &[u8],
    source_ext: &str,
    target_ext: &str,
) -> Result<Vec<u8>, String> {
    let bin = find_libreoffice().ok_or("LibreOffice is not installed on this system.")?;
    let temp = tempfile::tempdir().map_err(|e| format!("Cannot create temp folder: {e}"))?;
    let profile_dir = temp.path().join("profile");
    let out_dir = temp.path().join("out");
    std::fs::create_dir_all(&profile_dir).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;
    let input_path = temp.path().join(format!("input.{source_ext}"));
    std::fs::write(&input_path, bytes).map_err(|e| e.to_string())?;

    let profile_arg = format!("-env:UserInstallation=file://{}", profile_dir.display());
    let mut child = Command::new(bin)
        .arg(profile_arg)
        .arg("--headless")
        .arg("--norestore")
        .arg("--nolockcheck")
        .arg("--convert-to")
        .arg(target_ext)
        .arg("--outdir")
        .arg(&out_dir)
        .arg(&input_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not launch LibreOffice: {e}"))?;

    let deadline = Instant::now() + LIBREOFFICE_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Err("LibreOffice could not convert this document.".into());
                }
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Document conversion timed out.".into());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Failed while waiting for LibreOffice: {e}"));
            }
        }
    }

    let output_path = out_dir.join(format!("input.{target_ext}"));
    let meta = std::fs::metadata(&output_path)
        .map_err(|_| "LibreOffice did not produce a converted file.")?;
    if meta.len() > MAX_OFFICE_BYTES {
        return Err("Converted document exceeds preview size limit.".into());
    }
    std::fs::read(&output_path).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Unified entry point
// ---------------------------------------------------------------------------

enum ZipFormat {
    Docx,
    Xlsx,
    Xlsb,
    Pptx,
    Odt,
    Ods,
    Odp,
    Archive,
}

fn classify_zip(bytes: &[u8]) -> ZipFormat {
    let Ok(mut archive) = zip::ZipArchive::new(Cursor::new(bytes)) else {
        return ZipFormat::Archive;
    };
    if archive.len() > MAX_ZIP_MEMBERS {
        return ZipFormat::Archive;
    }
    let Ok(names) = archive
        .file_names()
        .map(|n| n.map(|s| s.to_string()))
        .collect::<Result<Vec<_>, _>>()
    else {
        return ZipFormat::Archive;
    };
    if names.iter().any(|n| n == "word/document.xml") {
        return ZipFormat::Docx;
    }
    if names.iter().any(|n| n == "xl/workbook.xml") {
        return ZipFormat::Xlsx;
    }
    if names.iter().any(|n| n == "xl/workbook.bin") {
        return ZipFormat::Xlsb;
    }
    if names.iter().any(|n| n == "ppt/presentation.xml") {
        return ZipFormat::Pptx;
    }
    if let Ok(mut mt) = archive.by_name("mimetype") {
        if mt.size() <= 256 {
            let mut s = String::new();
            let _ = mt.by_ref().take(256).read_to_string(&mut s);
            let mime = s.trim();
            if mime == "application/vnd.oasis.opendocument.text" {
                return ZipFormat::Odt;
            }
            if mime == "application/vnd.oasis.opendocument.spreadsheet" {
                return ZipFormat::Ods;
            }
            if mime == "application/vnd.oasis.opendocument.presentation" {
                return ZipFormat::Odp;
            }
        }
    }
    if names.iter().any(|n| n == "content.xml") {
        if let Ok(xml) = zip_member_text(&mut archive, "content.xml") {
            if xml.contains("<office:text") {
                return ZipFormat::Odt;
            }
            if xml.contains("<office:spreadsheet") {
                return ZipFormat::Ods;
            }
            if xml.contains("<office:presentation") {
                return ZipFormat::Odp;
            }
        }
    }
    ZipFormat::Archive
}

pub(crate) fn build_preview(
    bytes: &[u8],
    size_bytes: u64,
    truncated_read: bool,
    sha256: Option<String>,
    path: &str,
    allow_converter: bool,
) -> FilePreviewPayload {
    let ext = extension_of(path);

    // 1. PDF and raster images (magic bytes win over extension).
    if let Some(mime) = sniff_media_mime(bytes) {
        if mime == "application/pdf" {
            if truncated_read || size_bytes > MAX_PDF_BYTES {
                return binary_payload(
                    bytes,
                    size_bytes,
                    sha256,
                    "pdf",
                    mime,
                    "This PDF exceeds the 16 MiB inline preview limit. Open externally to view it.",
                );
            }
            let mut total_pages = None;
            let mut encrypted = None;
            let mut meta = serde_json::Map::new();
            if crate::workspace::documents::inspect_pdf(bytes, &mut meta).is_ok() {
                total_pages = meta.get("pages").and_then(|v| v.as_u64());
                encrypted = meta.get("encrypted").and_then(|v| v.as_bool());
            }
            return FilePreviewPayload::Pdf {
                mime_type: mime.into(),
                base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                size_bytes,
                sha256,
                total_pages,
                encrypted,
                detected_format: "pdf".into(),
            };
        }
        if truncated_read || size_bytes > MAX_IMAGE_BYTES {
            return binary_payload(
                bytes,
                size_bytes,
                sha256,
                mime.strip_prefix("image/").unwrap_or("image"),
                mime,
                "This image exceeds the 16 MiB inline preview limit. Open externally to view it.",
            );
        }
        let (width, height) = image_dimensions(bytes, mime);
        return FilePreviewPayload::Image {
            mime_type: mime.into(),
            base64: base64::engine::general_purpose::STANDARD.encode(bytes),
            size_bytes,
            sha256,
            width,
            height,
            detected_format: mime.strip_prefix("image/").unwrap_or("image").into(),
        };
    }

    // 2. Audio / Video containers.
    if let Some((media_kind, mime, fmt)) = sniff_audio_or_video(bytes, &ext) {
        if truncated_read || size_bytes > MAX_MEDIA_BYTES {
            return binary_payload(
                bytes,
                size_bytes,
                sha256,
                fmt,
                mime,
                format!("This {media_kind} file exceeds the 16 MiB inline preview limit. Open externally to play it."),
            );
        }
        return FilePreviewPayload::Media {
            media_kind: media_kind.into(),
            mime_type: mime.into(),
            base64: base64::engine::general_purpose::STANDARD.encode(bytes),
            size_bytes,
            sha256,
            detected_format: fmt.into(),
        };
    }

    // 3. ZIP-based containers: OOXML, OpenDocument, and generic archives.
    if is_zip_magic(bytes) {
        if truncated_read || size_bytes > MAX_OFFICE_BYTES {
            return binary_payload(
                bytes,
                size_bytes,
                sha256,
                "zip",
                "application/zip",
                "This archive or document exceeds the 24 MiB inline preview limit. Open externally to inspect it.",
            );
        }
        match classify_zip(bytes) {
            ZipFormat::Docx => {
                let mime =
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
                return parse_docx_bytes(bytes, size_bytes, sha256.clone(), "docx", mime, None)
                    .unwrap_or_else(|err| {
                        binary_payload(bytes, size_bytes, sha256, "docx", mime, err)
                    });
            }
            ZipFormat::Xlsx => {
                let mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
                return parse_xlsx_bytes(bytes, size_bytes, sha256.clone(), "xlsx", mime, None)
                    .unwrap_or_else(|err| {
                        binary_payload(bytes, size_bytes, sha256, "xlsx", mime, err)
                    });
            }
            ZipFormat::Xlsb => {
                let mime = "application/vnd.ms-excel.sheet.binary.macroEnabled.12";
                if allow_converter {
                    if let Ok(converted) = convert_legacy_office(bytes, "xlsb", "xlsx") {
                        if let Ok(payload) = parse_xlsx_bytes(
                            &converted,
                            size_bytes,
                            sha256.clone(),
                            "xlsb",
                            mime,
                            Some("xlsb".into()),
                        ) {
                            return payload;
                        }
                    }
                }
                return binary_payload(
                    bytes,
                    size_bytes,
                    sha256,
                    "xlsb",
                    mime,
                    "Binary Excel workbook (.xlsb) preview requires LibreOffice or an external spreadsheet app.",
                );
            }
            ZipFormat::Pptx => {
                let mime =
                    "application/vnd.openxmlformats-officedocument.presentationml.presentation";
                return parse_pptx_bytes(bytes, size_bytes, sha256.clone(), "pptx", mime, None)
                    .unwrap_or_else(|err| {
                        binary_payload(bytes, size_bytes, sha256, "pptx", mime, err)
                    });
            }
            ZipFormat::Odt => {
                let mime = "application/vnd.oasis.opendocument.text";
                return parse_odt_bytes(bytes, size_bytes, sha256.clone()).unwrap_or_else(|err| {
                    binary_payload(bytes, size_bytes, sha256, "odt", mime, err)
                });
            }
            ZipFormat::Ods => {
                let mime = "application/vnd.oasis.opendocument.spreadsheet";
                return parse_ods_bytes(bytes, size_bytes, sha256.clone()).unwrap_or_else(|err| {
                    binary_payload(bytes, size_bytes, sha256, "ods", mime, err)
                });
            }
            ZipFormat::Odp => {
                let mime = "application/vnd.oasis.opendocument.presentation";
                return parse_odp_bytes(bytes, size_bytes, sha256.clone()).unwrap_or_else(|err| {
                    binary_payload(bytes, size_bytes, sha256, "odp", mime, err)
                });
            }
            ZipFormat::Archive => {
                let (fmt, mime) = match ext.as_str() {
                    "jar" | "war" => ("jar", "application/java-archive"),
                    "epub" => ("epub", "application/epub+zip"),
                    "whl" => ("whl", "application/zip"),
                    "apk" => ("apk", "application/vnd.android.package-archive"),
                    _ => ("zip", "application/zip"),
                };
                return parse_zip_archive_listing(bytes, size_bytes, sha256.clone(), fmt, mime)
                    .unwrap_or_else(|err| {
                        binary_payload(bytes, size_bytes, sha256, fmt, mime, err)
                    });
            }
        }
    }

    // 4. Legacy binary OLE2 Office documents (.doc / .xls / .ppt).
    if is_ole2(bytes) {
        let (fmt, mime, target) = match ext.as_str() {
            "doc" | "dot" => ("doc", "application/msword", Some("docx")),
            "xls" | "xlt" => ("xls", "application/vnd.ms-excel", Some("xlsx")),
            "ppt" | "pps" | "pot" => ("ppt", "application/vnd.ms-powerpoint", Some("pptx")),
            _ => ("ole2", "application/x-ole-storage", None),
        };
        if allow_converter && !truncated_read && size_bytes <= MAX_OFFICE_BYTES {
            if let Some(target_ext) = target {
                if let Ok(converted) = convert_legacy_office(bytes, fmt, target_ext) {
                    let parsed = match target_ext {
                        "docx" => parse_docx_bytes(
                            &converted,
                            size_bytes,
                            sha256.clone(),
                            fmt,
                            mime,
                            Some(fmt.into()),
                        ),
                        "xlsx" => parse_xlsx_bytes(
                            &converted,
                            size_bytes,
                            sha256.clone(),
                            fmt,
                            mime,
                            Some(fmt.into()),
                        ),
                        "pptx" => parse_pptx_bytes(
                            &converted,
                            size_bytes,
                            sha256.clone(),
                            fmt,
                            mime,
                            Some(fmt.into()),
                        ),
                        _ => Err("Unsupported target format.".into()),
                    };
                    if let Ok(payload) = parsed {
                        return payload;
                    }
                }
            }
        }
        return binary_payload(
            bytes,
            size_bytes,
            sha256,
            fmt,
            mime,
            format!(
                "Legacy binary Office file (.{fmt}). Install LibreOffice for inline preview or open it in an external application."
            ),
        );
    }

    // 5. Rich Text Format (.rtf).
    if is_rtf(bytes) && !truncated_read {
        return parse_rtf_bytes(bytes, size_bytes, sha256);
    }

    // 6. Text fallback (UTF-8, UTF-8 BOM, UTF-16 LE/BE, lossy UTF-8, or oversized prefix).
    let sample = if truncated_read && bytes.len() > MAX_TEXT_PREVIEW_BYTES {
        &bytes[..MAX_TEXT_PREVIEW_BYTES]
    } else {
        bytes
    };
    if let Some((content, encoding, editable)) = decode_text(sample, !truncated_read) {
        let line_ending = detect_line_ending(&content).to_string();
        return FilePreviewPayload::Text {
            content,
            sha256,
            size_bytes,
            encoding: encoding.into(),
            line_ending,
            editable,
            truncated: truncated_read || bytes.len() > MAX_TEXT_PREVIEW_BYTES,
            mime_type: "text/plain".into(),
            detected_format: "text".into(),
        };
    }

    // 7. Universal binary fallback with bounded hex/ASCII dump.
    let fmt = if ext.is_empty() {
        "binary"
    } else {
        ext.as_str()
    };
    binary_payload(
        bytes,
        size_bytes,
        sha256,
        fmt,
        "application/octet-stream",
        "Binary file preview shows metadata and the first bytes as hex. Open in an external application for full viewing.",
    )
}

#[tauri::command]
pub async fn editor_preview_file(
    state: tauri::State<'_, crate::AppState>,
    root: String,
    path: String,
    allow_converter: Option<bool>,
) -> Result<FilePreviewPayload, String> {
    let root = crate::editor::bound_root(&state, &root)?;
    let convert = allow_converter.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        let scoped = crate::editor::read_scoped_file(
            &root,
            &path,
            MAX_OFFICE_BYTES,
            MAX_TEXT_PREVIEW_BYTES as u64,
            MAX_SAMPLE_HASH_BYTES,
        )?;
        Ok(build_preview(
            &scoped.bytes,
            scoped.size_bytes,
            scoped.truncated,
            scoped.sha256,
            &path,
            convert,
        ))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = zip::ZipWriter::new(&mut cursor);
            for (name, data) in files {
                writer
                    .start_file(*name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    /// The interface reads `mimeType`. A field sent as `mime_type` once made
    /// every picture fail to open.
    #[test]
    fn previews_use_the_field_names_the_interface_reads() {
        let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR\x00\x00\x00\x02\x00\x00\x00\x03";
        let list = DocBlock::Paragraph {
            text: "x".into(),
            runs: Vec::new(),
            list_level: Some(1),
            list_ordered: true,
        };
        for value in [
            serde_json::to_value(build_preview(
                png,
                png.len() as u64,
                false,
                None,
                "a.png",
                false,
            ))
            .unwrap(),
            serde_json::to_value(build_preview(b"hello", 5, false, None, "a.txt", false)).unwrap(),
            serde_json::to_value(build_preview(&[0, 1, 2, 3], 4, false, None, "a.bin", false))
                .unwrap(),
            serde_json::to_value(list).unwrap(),
        ] {
            let names: Vec<_> = value.as_object().unwrap().keys().collect();
            assert!(names.iter().all(|name| !name.contains('_')), "{names:?}");
        }
    }

    #[test]
    fn parses_docx_structure_with_headings_formatting_lists_and_tables() {
        let docx = make_zip(&[
            (
                "docProps/core.xml",
                br#"<?xml version="1.0"?><cp:coreProperties><dc:title>Q4 Report</dc:title><dc:creator>Ada</dc:creator></cp:coreProperties>"#,
            ),
            (
                "word/document.xml",
                br#"<?xml version="1.0"?><w:document><w:body>
                    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Overview</w:t></w:r></w:p>
                    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r><w:r><w:t> &amp; normal</w:t></w:r></w:p>
                    <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/></w:numPr></w:pPr><w:r><w:t>Bullet item</w:t></w:r></w:p>
                    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Key</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Val</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
                </w:body></w:document>"#,
            ),
        ]);
        let payload = build_preview(&docx, docx.len() as u64, false, None, "report.docx", false);
        match payload {
            FilePreviewPayload::Word {
                title,
                author,
                blocks,
                ..
            } => {
                assert_eq!(title.as_deref(), Some("Q4 Report"));
                assert_eq!(author.as_deref(), Some("Ada"));
                assert!(
                    matches!(&blocks[0], DocBlock::Heading { level: 1, text, .. } if text == "Overview")
                );
                assert!(
                    matches!(&blocks[1], DocBlock::Paragraph { text, runs, .. } if text == "Bold & normal" && runs[0].bold)
                );
                assert!(
                    matches!(&blocks[2], DocBlock::Paragraph { text, list_level: Some(1), .. } if text == "Bullet item")
                );
                assert!(
                    matches!(&blocks[3], DocBlock::Table { rows } if rows == &vec![vec!["Key".to_string(), "Val".to_string()]])
                );
            }
            other => panic!("Expected Word payload, got {other:?}"),
        }
    }

    #[test]
    fn parses_xlsx_with_sheet_names_shared_strings_sparse_cells_and_formulas() {
        let xlsx = make_zip(&[
            (
                "xl/workbook.xml",
                br#"<?xml version="1.0"?><workbook><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
            ),
            (
                "xl/_rels/workbook.xml.rels",
                br#"<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#,
            ),
            (
                "xl/sharedStrings.xml",
                br#"<?xml version="1.0"?><sst><si><t>Region</t></si><si><r><t>Nor</t></r><r><t>th</t></r></si></sst>"#,
            ),
            (
                "xl/worksheets/sheet1.xml",
                br#"<?xml version="1.0"?><worksheet><sheetData>
                    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Active</t></is></c></row>
                    <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>42</v></c><c r="C2" t="b"><v>1</v></c><c r="D2"><f>B2*2</f></c></row>
                </sheetData></worksheet>"#,
            ),
        ]);
        let payload = build_preview(&xlsx, xlsx.len() as u64, false, None, "sales.xlsx", false);
        match payload {
            FilePreviewPayload::Spreadsheet { sheets, .. } => {
                assert_eq!(sheets.len(), 1);
                assert_eq!(sheets[0].name, "Sales");
                assert_eq!(sheets[0].rows[0], vec!["Region", "", "Active", ""]);
                assert_eq!(sheets[0].rows[1], vec!["North", "42", "TRUE", "=B2*2"]);
            }
            other => panic!("Expected Spreadsheet payload, got {other:?}"),
        }
    }

    #[test]
    fn parses_pptx_in_presentation_order_with_titles_bullets_tables_and_notes() {
        let pptx = make_zip(&[
            (
                "ppt/presentation.xml",
                br#"<?xml version="1.0"?><p:presentation><p:sldSz cx="12192000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>"#,
            ),
            (
                "ppt/_rels/presentation.xml.rels",
                br#"<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>"#,
            ),
            (
                "ppt/slides/slide2.xml",
                br#"<?xml version="1.0"?><p:sld><p:cSld><p:spTree>
                    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>First By Order</a:t></a:r></a:p></p:txBody></p:sp>
                    <p:sp><p:txBody><a:p><a:pPr lvl="1"/><a:r><a:t>Detail bullet</a:t></a:r></a:p></p:txBody></p:sp>
                </p:spTree></p:cSld></p:sld>"#,
            ),
            (
                "ppt/slides/_rels/slide2.xml.rels",
                br#"<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="../notesSlides/notesSlide1.xml"/></Relationships>"#,
            ),
            (
                "ppt/notesSlides/notesSlide1.xml",
                br#"<?xml version="1.0"?><p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Remember to pause here</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>"#,
            ),
            (
                "ppt/slides/slide1.xml",
                br#"<?xml version="1.0"?><p:sld><p:cSld><p:spTree>
                    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Second By Order</a:t></a:r></a:p></p:txBody></p:sp>
                </p:spTree></p:cSld></p:sld>"#,
            ),
        ]);
        let payload = build_preview(&pptx, pptx.len() as u64, false, None, "deck.pptx", false);
        match payload {
            FilePreviewPayload::Presentation {
                width,
                height,
                slides,
                ..
            } => {
                assert_eq!(width, Some(12192000));
                assert_eq!(height, Some(6858000));
                assert_eq!(slides.len(), 2);
                assert_eq!(slides[0].title, "First By Order");
                assert_eq!(slides[0].notes.as_deref(), Some("Remember to pause here"));
                assert!(
                    matches!(&slides[0].blocks[0], SlideBlock::Paragraph { text, level: 1, bullet: true } if text == "Detail bullet")
                );
                assert_eq!(slides[1].title, "Second By Order");
            }
            other => panic!("Expected Presentation payload, got {other:?}"),
        }
    }

    #[test]
    fn parses_opendocument_and_rtf_and_archive_and_binary_hex() {
        let odt = make_zip(&[
            ("mimetype", b"application/vnd.oasis.opendocument.text"),
            ("content.xml", br#"<office:document-content><office:body><office:text><text:h text:outline-level="2">Heading</text:h><text:p>ODT body</text:p></office:text></office:body></office:document-content>"#),
        ]);
        assert!(matches!(
            build_preview(&odt, odt.len() as u64, false, None, "doc.odt", false),
            FilePreviewPayload::Word { detected_format, .. } if detected_format == "odt"
        ));

        let ods = make_zip(&[
            ("mimetype", b"application/vnd.oasis.opendocument.spreadsheet"),
            ("content.xml", br#"<office:document-content><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row><table:table-cell><text:p>A</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p>B</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>"#),
        ]);
        match build_preview(&ods, ods.len() as u64, false, None, "sheet.ods", false) {
            FilePreviewPayload::Spreadsheet { sheets, .. } => {
                assert_eq!(sheets[0].name, "Data");
                assert_eq!(sheets[0].rows[0], vec!["A", "B", "B"]);
            }
            other => panic!("Expected ODS Spreadsheet, got {other:?}"),
        }

        let rtf =
            br#"{\rtf1\ansi{\fonttbl{\f0 Arial;}}Hello {\b bold} world!\par Second \u233? line}"#;
        match build_preview(rtf, rtf.len() as u64, false, None, "note.rtf", false) {
            FilePreviewPayload::Word {
                detected_format,
                blocks,
                ..
            } => {
                assert_eq!(detected_format, "rtf");
                assert_eq!(blocks.len(), 2);
                assert!(
                    matches!(&blocks[0], DocBlock::Paragraph { text, .. } if text == "Hello bold world!")
                );
            }
            other => panic!("Expected RTF Word payload, got {other:?}"),
        }

        let zip = make_zip(&[("src/main.rs", b"fn main() {}")]);
        match build_preview(&zip, zip.len() as u64, false, None, "bundle.zip", false) {
            FilePreviewPayload::Archive {
                entry_count,
                entries,
                ..
            } => {
                assert_eq!(entry_count, 1);
                assert_eq!(entries[0].name, "src/main.rs");
            }
            other => panic!("Expected Archive payload, got {other:?}"),
        }

        let bin = b"\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00hello";
        match build_preview(bin, bin.len() as u64, false, None, "prog.bin", false) {
            FilePreviewPayload::Binary {
                hex_preview,
                preview_bytes,
                ..
            } => {
                assert_eq!(preview_bytes, bin.len());
                assert!(hex_preview[0].hex.starts_with("7f 45 4c 46"));
                assert!(hex_preview[0].ascii.contains("ELF"));
            }
            other => panic!("Expected Binary payload, got {other:?}"),
        }
    }

    #[test]
    fn sniffs_extended_images_audio_video_utf16_and_legacy_ole2_gracefully() {
        // BMP 2x1 header
        let mut bmp = vec![b'B', b'M', 0, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0];
        bmp.extend_from_slice(&2i32.to_le_bytes());
        bmp.extend_from_slice(&1i32.to_le_bytes());
        bmp.extend_from_slice(&[1, 0, 24, 0]);
        match build_preview(&bmp, bmp.len() as u64, false, None, "pic.bmp", false) {
            FilePreviewPayload::Image {
                mime_type,
                width,
                height,
                ..
            } => {
                assert_eq!(mime_type, "image/bmp");
                assert_eq!((width, height), (Some(2), Some(1)));
            }
            other => panic!("Expected BMP Image, got {other:?}"),
        }

        let wav = b"RIFF\x24\x00\x00\x00WAVEfmt ";
        assert!(matches!(
            build_preview(wav, wav.len() as u64, false, None, "clip.wav", false),
            FilePreviewPayload::Media { media_kind, mime_type, .. } if media_kind == "audio" && mime_type == "audio/wav"
        ));

        let mp4 = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom";
        assert!(matches!(
            build_preview(mp4, mp4.len() as u64, false, None, "movie.mp4", false),
            FilePreviewPayload::Media { media_kind, mime_type, .. } if media_kind == "video" && mime_type == "video/mp4"
        ));

        let mut utf16 = vec![0xff, 0xfe];
        for ch in "Hello".encode_utf16() {
            utf16.extend_from_slice(&ch.to_le_bytes());
        }
        match build_preview(&utf16, utf16.len() as u64, false, None, "notes.txt", false) {
            FilePreviewPayload::Text {
                content,
                encoding,
                editable,
                ..
            } => {
                assert_eq!(content, "Hello");
                assert_eq!(encoding, "UTF-16 LE");
                assert!(!editable);
            }
            other => panic!("Expected UTF-16 Text, got {other:?}"),
        }

        let ole2 = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0];
        match build_preview(&ole2, ole2.len() as u64, false, None, "old.doc", false) {
            FilePreviewPayload::Binary {
                detected_format,
                note,
                ..
            } => {
                assert_eq!(detected_format, "doc");
                assert!(note.contains("LibreOffice"));
            }
            other => panic!("Expected OLE2 fallback Binary, got {other:?}"),
        }
    }
}
