//! Azure DevOps stores older descriptions as HTML. The interface shows Markdown.

/// The readable text of an HTML fragment, with the formatting Markdown has.
pub(super) fn to_markdown(html: &str) -> String {
    if !html.contains('<') && !html.contains('&') {
        return html.trim().to_string();
    }
    let mut out = String::new();
    let mut links: Vec<String> = Vec::new();
    let mut lists: Vec<Option<usize>> = Vec::new();
    let mut hidden = 0usize;
    let mut rest = html;
    while !rest.is_empty() {
        let Some(at) = rest.find('<') else {
            if hidden == 0 {
                push_text(&mut out, rest);
            }
            break;
        };
        if hidden == 0 {
            push_text(&mut out, &rest[..at]);
        }
        let Some(end) = rest[at..].find('>') else { break };
        let tag = &rest[at + 1..at + end];
        rest = &rest[at + end + 1..];
        let closing = tag.starts_with('/');
        let name: String = tag
            .trim_start_matches('/')
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect::<String>()
            .to_ascii_lowercase();
        match name.as_str() {
            "script" | "style" | "head" => hidden = if closing { hidden.saturating_sub(1) } else { hidden + 1 },
            _ if hidden > 0 => {}
            "br" => out.push('\n'),
            "p" | "div" | "table" | "blockquote" | "pre" => blank(&mut out, if name == "div" { 1 } else { 2 }),
            "tr" => blank(&mut out, 1),
            "td" | "th" if closing => out.push(' '),
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                blank(&mut out, 2);
                if !closing {
                    out.push_str(&"#".repeat(usize::from(name.as_bytes()[1] - b'0')));
                    out.push(' ');
                }
            }
            "b" | "strong" => out.push_str("**"),
            "i" | "em" => out.push('*'),
            "code" => out.push('`'),
            "ul" | "ol" => {
                blank(&mut out, if lists.is_empty() { 2 } else { 1 });
                if closing {
                    lists.pop();
                } else {
                    lists.push((name == "ol").then_some(0));
                }
            }
            "li" if !closing => {
                blank(&mut out, 1);
                out.push_str(&"  ".repeat(lists.len().saturating_sub(1)));
                match lists.last_mut() {
                    Some(Some(number)) => {
                        *number += 1;
                        out.push_str(&format!("{number}. "));
                    }
                    _ => out.push_str("- "),
                }
            }
            "a" if closing => {
                if let Some(link) = links.pop().filter(|link| link.starts_with("http")) {
                    out.push_str(&format!("]({link})"));
                }
            }
            "a" => {
                let link = attribute(tag, "href");
                if link.starts_with("http") {
                    out.push('[');
                }
                links.push(link);
            }
            "img" => out.push_str("[image]"),
            _ => {}
        }
    }
    let mut lines: Vec<&str> = Vec::new();
    for line in out.lines().map(str::trim_end) {
        // Empty paragraphs leave marks with nothing between them.
        let line = if matches!(line.trim(), "****" | "**" | "``") { "" } else { line };
        if !line.is_empty() || lines.last().is_some_and(|last| !last.is_empty()) {
            lines.push(line);
        }
    }
    lines.join("\n").trim().to_string()
}

fn push_text(out: &mut String, text: &str) {
    let text = entities(text);
    let mut last_space = out.is_empty() || out.ends_with([' ', '\n']);
    for c in text.chars() {
        if c.is_whitespace() {
            if !last_space {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(c);
            last_space = false;
        }
    }
}

fn blank(out: &mut String, lines: usize) {
    while out.ends_with(' ') {
        out.pop();
    }
    if out.is_empty() {
        return;
    }
    let present = out.chars().rev().take_while(|c| *c == '\n').count();
    out.push_str(&"\n".repeat(lines.saturating_sub(present)));
}

fn attribute(tag: &str, name: &str) -> String {
    let lower = tag.to_ascii_lowercase();
    let Some(at) = lower.find(&format!("{name}=")) else { return String::new() };
    let rest = &tag[at + name.len() + 1..];
    let value = match rest.chars().next() {
        Some(quote @ ('"' | '\'')) => rest[1..].split(quote).next(),
        _ => rest.split_whitespace().next(),
    };
    entities(value.unwrap_or("")).replace([')', ' '], "")
}

fn entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let found = rest.find(';').filter(|end| *end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let character = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                "nbsp" => ' ',
                _ => {
                    let number = name.strip_prefix('#')?;
                    let code = match number.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => number.parse().ok()?,
                    };
                    char::from_u32(code)?
                }
            };
            Some((character, end + 1))
        });
        let (character, length) = found.unwrap_or(('&', 1));
        out.push(character);
        rest = &rest[length..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::to_markdown;

    #[test]
    fn descriptions_become_readable_text() {
        assert_eq!(to_markdown("Plain & simple"), "Plain & simple");
        assert_eq!(
            to_markdown("<div><h2>Steps</h2><ol><li>Open <b>it</b></li><li>See <a href=\"https://x.co/a\">this</a></li></ol></div><p>A &lt;tag&gt;&nbsp;x</p>"),
            "## Steps\n\n1. Open **it**\n2. See [this](https://x.co/a)\n\nA <tag> x"
        );
        assert_eq!(to_markdown("<style>p{}</style><p>a</p><p><br></p><p>b</p>"), "a\n\nb");
        // A script address is not turned into a link.
        assert_eq!(to_markdown("<a href='javascript:x'>go</a>"), "go");
        assert_eq!(to_markdown("half <b"), "half");
    }
}
