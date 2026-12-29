//! Text from documents, and splitting it into passages.

use std::io::Read;

const TEXT_LIMIT: usize = 8 * 1024 * 1024;

/// File types worth indexing from a repository or a folder.
pub fn is_text_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".md", ".mdx", ".markdown", ".txt", ".rst", ".adoc", ".html", ".htm", ".csv"].iter().any(|end| lower.ends_with(end))
}
pub fn is_document_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    is_text_name(name) || [".pdf", ".docx", ".pptx", ".xlsx"].iter().any(|end| lower.ends_with(end))
}

/// The format is decided by the bytes. The name only separates text formats.
pub fn text(name: &str, bytes: &[u8]) -> Result<String, String> {
    let out = if bytes.starts_with(b"%PDF-") {
        pdf(bytes)?
    } else if bytes.starts_with(b"PK\x03\x04") {
        office(bytes)?
    } else {
        let text = std::str::from_utf8(bytes).map_err(|_| "This file format is not supported.".to_string())?;
        let lower = name.to_ascii_lowercase();
        if lower.ends_with(".html") || lower.ends_with(".htm") { html(text) } else { text.trim_start_matches('\u{feff}').to_string() }
    };
    let clean: String = out.chars().filter(|c| *c != '\0').take(TEXT_LIMIT).collect();
    if clean.trim().is_empty() {
        return Err("No text was found. Scanned documents need text recognition first.".into());
    }
    Ok(clean)
}

fn pdf(bytes: &[u8]) -> Result<String, String> {
    // The parser handles untrusted input. A panic must not end the request.
    std::panic::catch_unwind(|| {
        let document = lopdf::Document::load_mem(bytes).map_err(|_| "This PDF could not be read.".to_string())?;
        if document.is_encrypted() {
            return Err("This PDF is protected with a password.".into());
        }
        let mut out = String::new();
        for (number, _) in document.get_pages().into_iter().take(2000) {
            if let Ok(page) = document.extract_text(&[number]) {
                out.push_str(&format!("\n\n{page}"));
            }
            if out.len() > TEXT_LIMIT {
                break;
            }
        }
        Ok(out)
    })
    .unwrap_or_else(|_| Err("This PDF could not be read.".into()))
}

fn office(bytes: &[u8]) -> Result<String, String> {
    let bad = |_| "This document could not be read.".to_string();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(bad)?;
    let mut parts: Vec<String> = archive
        .file_names()
        .flatten()
        .map(|name| name.into_owned())
        .filter(|name| {
            name == "word/document.xml" || name == "xl/sharedStrings.xml" || (name.starts_with("ppt/slides/slide") && name.ends_with(".xml")) || (name.starts_with("word/footnotes") && name.ends_with(".xml"))
        })
        .collect();
    if parts.is_empty() {
        return Err("This file format is not supported.".into());
    }
    // slide2 before slide10.
    parts.sort_by_key(|name| (name.chars().filter(|c| !c.is_ascii_digit()).collect::<String>(), name.chars().filter(char::is_ascii_digit).collect::<String>().parse::<u32>().unwrap_or(0)));
    let mut out = String::new();
    let mut budget = 64 * 1024 * 1024_u64;
    for name in parts {
        let mut xml = Vec::new();
        // The limit applies to the unpacked size, against zip bombs.
        archive.by_name(&name).map_err(bad)?.take(budget).read_to_end(&mut xml).map_err(|_| "This document could not be read.".to_string())?;
        budget -= xml.len() as u64;
        if budget == 0 {
            return Err("This document is too large.".into());
        }
        xml_text(&xml, &mut out)?;
        out.push_str("\n\n");
    }
    Ok(out)
}

fn xml_text(xml: &[u8], out: &mut String) -> Result<(), String> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_reader(xml);
    let mut buffer = Vec::new();
    let (mut inside, mut heading) = (false, false);
    loop {
        match reader.read_event_into(&mut buffer).map_err(|_| "This document could not be read.".to_string())? {
            Event::Start(tag) => match tag.local_name().as_ref() {
                "t" => inside = true,
                "p" => heading = false,
                _ => {}
            },
            Event::Empty(tag) => match tag.local_name().as_ref() {
                "tab" => out.push('\t'),
                "br" => out.push('\n'),
                "pStyle" => {
                    let level = tag.attributes().flatten().find(|a| a.key.local_name().as_ref() == "val").map(|a| a.value.into_owned()).and_then(|style| style.strip_prefix("Heading")?.parse::<usize>().ok());
                    if let (Some(level), false) = (level, heading) {
                        out.push_str(&"#".repeat(level.clamp(1, 6)));
                        out.push(' ');
                        heading = true;
                    }
                }
                _ => {}
            },
            Event::Text(text) if inside => out.push_str(&text),
            Event::GeneralRef(entity) if inside => {
                if let Ok(Some(c)) = entity.resolve_char_ref() {
                    out.push(c);
                } else {
                    out.push_str(match entity.as_ref() { "amp" => "&", "lt" => "<", "gt" => ">", "quot" => "\"", "apos" => "'", _ => "" });
                }
            }
            Event::End(tag) => match tag.local_name().as_ref() {
                "t" => inside = false,
                "p" | "si" | "tr" => out.push('\n'),
                "tc" => out.push('\t'),
                _ => {}
            },
            Event::Eof => return Ok(()),
            _ => {}
        }
        buffer.clear();
    }
}

/// Visible text of an HTML page. The result is only stored and searched as
/// plain text, never rendered as HTML.
pub fn html(source: &str) -> String {
    let mut out = String::with_capacity(source.len() / 2);
    let mut rest = source;
    while let Some(start) = rest.find('<') {
        out.push_str(&rest[..start]);
        rest = &rest[start..];
        if let Some(after) = rest.strip_prefix("<!--") {
            rest = after.split_once("-->").map_or("", |(_, tail)| tail);
            continue;
        }
        let Some(end) = rest.find('>') else { break };
        let tag = rest[1..end].trim_start_matches('/').split(|c: char| !c.is_ascii_alphanumeric()).next().unwrap_or("").to_ascii_lowercase();
        let closing = rest.starts_with("</");
        rest = &rest[end + 1..];
        match tag.as_str() {
            "script" | "style" | "noscript" | "template" if !closing => {
                let close = format!("</{tag}");
                let position = rest.to_ascii_lowercase().find(&close);
                rest = position.map_or("", |position| &rest[position..]);
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if !closing => {
                out.push_str("\n\n");
                out.push_str(&"#".repeat(usize::from(tag.as_bytes()[1] - b'0')));
                out.push(' ');
            }
            "p" | "div" | "li" | "tr" | "br" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "section" | "pre" | "table" => out.push('\n'),
            "td" | "th" => out.push('\t'),
            _ => {}
        }
    }
    if !rest.starts_with('<') {
        out.push_str(rest);
    }
    let mut text = out;
    for (entity, value) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&rsquo;", "’"), ("&ndash;", "–"), ("&mdash;", "—"), ("&amp;", "&")] {
        text = text.replace(entity, value);
    }
    text
}

#[derive(Debug, PartialEq)]
pub struct Passage {
    /// The headings above the passage, such as `Setup › Database`.
    pub heading: String,
    pub text: String,
}

const TARGET: usize = 1600;

/// Split at headings and paragraphs. Neighbouring passages do not overlap,
/// because each one carries its headings.
pub fn passages(text: &str) -> Vec<Passage> {
    let mut out: Vec<Passage> = Vec::new();
    let mut path: Vec<(usize, String)> = Vec::new();
    let mut current = String::new();
    let mut fenced = false;
    let heading = |path: &[(usize, String)]| path.iter().map(|(_, title)| title.as_str()).collect::<Vec<_>>().join(" › ");
    let mut flush = |current: &mut String, path: &[(usize, String)]| {
        let body = current.trim();
        if !body.is_empty() {
            out.push(Passage { heading: heading(path), text: body.to_string() });
        }
        current.clear();
    };
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            fenced = !fenced;
        }
        let level = line.bytes().take_while(|b| *b == b'#').count();
        if !fenced && (1..=6).contains(&level) && line[level..].starts_with(' ') {
            flush(&mut current, &path);
            path.retain(|(known, _)| *known < level);
            path.push((level, line[level..].trim().chars().take(120).collect()));
            continue;
        }
        if current.len() > TARGET && !fenced && line.trim().is_empty() || current.len() > TARGET * 2 {
            flush(&mut current, &path);
        }
        let mut rest = line;
        while rest.len() > TARGET * 2 {
            let mut cut = TARGET;
            while !rest.is_char_boundary(cut) {
                cut -= 1;
            }
            cut = rest[..cut].rfind(' ').filter(|space| *space > TARGET / 2).unwrap_or(cut);
            current.push_str(&rest[..cut]);
            flush(&mut current, &path);
            rest = rest[cut..].trim_start();
        }
        current.push_str(rest);
        current.push('\n');
    }
    flush(&mut current, &path);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn docx(body: &str) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(body.as_bytes()).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn office_text_keeps_headings_and_entities() {
        let xml = r#"<w:document xmlns:w="w"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Setup</w:t></w:r></w:p><w:p><w:r><w:t>Use A &amp; B</w:t></w:r></w:p></w:body></w:document>"#;
        assert_eq!(text("a.docx", &docx(xml)).unwrap().trim(), "# Setup\nUse A & B");
        assert!(text("a.zip", b"PK\x03\x04garbage").is_err());
        assert!(text("a.pdf", b"%PDF-1.7 broken").is_err());
        assert!(text("a.bin", &[0xff, 0xfe, 0x00]).is_err());
    }

    #[test]
    fn html_drops_code_that_is_not_visible() {
        let out = html("<h2>Title</h2><script>steal()</script><p>Hello&nbsp;<b>world</b><!-- hidden --></p>");
        assert!(out.contains("## Title") && out.contains("Hello world"));
        assert!(!out.contains("steal") && !out.contains("hidden"));
    }

    #[test]
    fn passages_carry_their_headings_and_lose_no_text() {
        let list = passages("intro\n\n# A\n## B\ntext one\n```\n# not a heading\n```\n# C\nlast");
        let headings: Vec<&str> = list.iter().map(|p| p.heading.as_str()).collect();
        assert_eq!(headings, ["", "A › B", "C"]);
        assert!(list[1].text.contains("# not a heading"));
        let long = "wörd ".repeat(4000);
        let split = passages(&long);
        assert!(split.len() > 5 && split.iter().all(|p| p.text.len() <= TARGET * 2 + 10));
        assert_eq!(split.iter().map(|p| p.text.matches("wörd").count()).sum::<usize>(), 4000);
    }
}
