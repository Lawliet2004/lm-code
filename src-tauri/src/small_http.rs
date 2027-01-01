//! Just enough HTTP/1.1 for the two small servers in the app: webhooks of
//! scheduled tasks, and the page for other devices.
use std::collections::BTreeMap;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

const HEAD: usize = 16 * 1024;

/// What to answer when a request cannot be read.
#[derive(Debug, PartialEq)]
pub struct Bad(pub u16, pub &'static str);

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Raw {
    pub method: String,
    pub path: String,
    pub query: BTreeMap<String, String>,
    /// Names in small letters.
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}
impl Raw {
    pub fn header(&self, name: &str) -> &str {
        self.headers.get(name).map(String::as_str).unwrap_or_default()
    }
}

/// Reads one request. `check` sees everything before the body and can refuse it.
pub async fn read<S: AsyncRead + AsyncWrite + Unpin>(socket: &mut S, limit: usize, check: impl Fn(&Raw) -> Result<(), Bad>) -> Result<Raw, Bad> {
    let broken = || Bad(400, "Bad request");
    let mut data = Vec::new();
    let mut chunk = [0; 4096];
    let end = loop {
        if let Some(at) = data.windows(4).position(|part| part == b"\r\n\r\n") {
            break at + 4;
        }
        if data.len() > HEAD {
            return Err(Bad(431, "The headers are too long"));
        }
        let count = socket.read(&mut chunk).await.map_err(|_| broken())?;
        if count == 0 {
            return Err(broken());
        }
        data.extend_from_slice(&chunk[..count]);
    };
    let (mut request, length) = head(&data[..end])?;
    check(&request)?;
    if length.is_some_and(|length| length > limit) {
        return Err(Bad(413, "The request is too large"));
    }
    let mut body = data.split_off(end);
    if request.header("expect").eq_ignore_ascii_case("100-continue") {
        let _ = socket.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await;
    }
    loop {
        match length {
            Some(length) if body.len() >= length => {
                body.truncate(length);
                break;
            }
            None => {
                if let Some(whole) = unchunk(&body, limit).map_err(|()| broken())? {
                    body = whole;
                    break;
                }
            }
            _ => {}
        }
        if body.len() > limit + HEAD {
            return Err(Bad(413, "The request is too large"));
        }
        let count = socket.read(&mut chunk).await.map_err(|_| broken())?;
        if count == 0 {
            return Err(broken());
        }
        body.extend_from_slice(&chunk[..count]);
    }
    request.body = body;
    Ok(request)
}

/// The length is missing when the body comes in chunks.
fn head(data: &[u8]) -> Result<(Raw, Option<usize>), Bad> {
    let broken = || Bad(400, "Bad request");
    let mut parsed = [httparse::EMPTY_HEADER; 96];
    let mut line = httparse::Request::new(&mut parsed);
    if !line.parse(data).is_ok_and(|status| status.is_complete()) {
        return Err(broken());
    }
    let target = line.path.unwrap_or_default();
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let mut headers = BTreeMap::new();
    for header in line.headers.iter() {
        let name = header.name.to_ascii_lowercase();
        let value = String::from_utf8_lossy(header.value).trim().to_string();
        // Two different lengths are how one request hides another.
        if name == "content-length" && headers.get(&name).is_some_and(|other| *other != value) {
            return Err(broken());
        }
        headers.insert(name, value);
    }
    let chunked = headers.get("transfer-encoding").is_some_and(|value: &String| value.to_ascii_lowercase().contains("chunked"));
    if chunked && headers.contains_key("content-length") {
        return Err(broken());
    }
    let length = match headers.get("content-length") {
        Some(text) => Some(text.parse::<usize>().map_err(|_| broken())?),
        None if chunked => None,
        None => Some(0),
    };
    let query = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
    Ok((Raw { method: line.method.unwrap_or_default().into(), path: path.into(), query, headers, body: Vec::new() }, length))
}

/// The whole body once its last chunk arrived.
fn unchunk(data: &[u8], limit: usize) -> Result<Option<Vec<u8>>, ()> {
    let mut body = Vec::new();
    let mut at = 0;
    loop {
        let Some(line) = data[at..].windows(2).position(|part| part == b"\r\n") else {
            return if data.len() - at > 64 { Err(()) } else { Ok(None) };
        };
        let size = std::str::from_utf8(&data[at..at + line]).map_err(|_| ())?;
        let size = usize::from_str_radix(size.split(';').next().unwrap_or_default().trim(), 16).map_err(|_| ())?;
        at += line + 2;
        if size == 0 {
            // A last empty line follows, possibly after trailers nobody needs.
            return Ok((data[at..].windows(2).any(|part| part == b"\r\n")).then_some(body));
        }
        if size > limit || body.len() + size > limit {
            return Err(());
        }
        let Some(part) = data.get(at..at + size + 2) else { return Ok(None) };
        body.extend_from_slice(&part[..size]);
        at += size + 2;
    }
}

pub fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK", 202 => "Accepted", 400 => "Bad Request", 401 => "Unauthorized", 403 => "Forbidden", 404 => "Not Found", 405 => "Method Not Allowed",
        409 => "Conflict", 413 => "Content Too Large", 429 => "Too Many Requests", 431 => "Request Header Fields Too Large", _ => "Internal Server Error",
    }
}
/// Sends a whole answer and closes. `extra` is complete header lines.
pub async fn answer<S: AsyncWrite + Unpin>(socket: &mut S, code: u16, kind: &str, extra: &str, body: &[u8]) {
    let head = format!("HTTP/1.1 {code} {}\r\nContent-Type: {kind}\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n", reason(code), body.len());
    let _ = socket.write_all(head.as_bytes()).await;
    let _ = socket.write_all(body).await;
    let _ = socket.shutdown().await;
}
