//! Jira keeps text as a tree of nodes, the Atlassian Document Format. The interface
//! shows and edits Markdown.
use super::*;

/// The document as Markdown, and whether that Markdown holds all of it. A document
/// with tables, files or mentions can be shown, but writing it back would lose them.
pub(super) fn to_markdown(document: &Value) -> (String, bool) {
    let mut whole = true;
    let text = blocks(&document["content"], &mut whole);
    (text.trim().to_string(), whole)
}

fn blocks(content: &Value, whole: &mut bool) -> String {
    list(content).map(|node| block(node, whole)).filter(|b| !b.is_empty()).collect::<Vec<_>>().join("\n\n")
}

fn indent(text: &str, first: &str) -> String {
    let rest = " ".repeat(first.len());
    text.lines()
        .enumerate()
        .map(|(at, line)| match (at, line.is_empty()) {
            (0, _) => format!("{first}{line}"),
            (_, true) => String::new(),
            _ => format!("{rest}{line}"),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn block(node: &Value, whole: &mut bool) -> String {
    let content = &node["content"];
    match text(node, "/type") {
        "paragraph" => escape_start(&inline(content, whole)),
        "heading" => {
            let level = node.pointer("/attrs/level").and_then(Value::as_u64).unwrap_or(2).clamp(1, 6) as usize;
            format!("{} {}", "#".repeat(level), inline(content, whole))
        }
        kind @ ("bulletList" | "orderedList") => {
            let start = node.pointer("/attrs/order").and_then(Value::as_u64).unwrap_or(1);
            list(content)
                .enumerate()
                .map(|(at, item)| {
                    let mark = if kind == "bulletList" { "- ".into() } else { format!("{}. ", start + at as u64) };
                    // One paragraph and a list below it stay a compact item.
                    let parts: Vec<String> = list(&item["content"]).map(|n| block(n, whole)).collect();
                    let tight = list(&item["content"]).skip(1).all(|n| matches!(text(n, "/type"), "bulletList" | "orderedList"));
                    indent(&parts.join(if tight { "\n" } else { "\n\n" }), &mark)
                })
                .collect::<Vec<_>>()
                .join("\n")
        }
        "taskList" => list(content)
            .map(|item| {
                let mark = if item.pointer("/attrs/state").is_some_and(|s| s == "DONE") { "- [x] " } else { "- [ ] " };
                format!("{mark}{}", inline(&item["content"], whole))
            })
            .collect::<Vec<_>>()
            .join("\n"),
        "codeBlock" => {
            let code: String = list(content).map(|n| text(n, "/text")).collect();
            let fence = if code.contains("```") { "````" } else { "```" };
            format!("{fence}{}\n{code}\n{fence}", text(node, "/attrs/language"))
        }
        "blockquote" => blocks(content, whole).lines().map(|l| format!("> {l}").trim_end().to_string()).collect::<Vec<_>>().join("\n"),
        "rule" => "---".into(),
        "table" => {
            *whole = false;
            let mut rows: Vec<String> = Vec::new();
            for row in list(content) {
                let cells: Vec<String> = list(&row["content"])
                    .map(|cell| blocks(&cell["content"], whole).replace("  \n", " ").replace('\n', " ").replace('|', "\\|"))
                    .collect();
                rows.push(format!("| {} |", cells.join(" | ")));
                if rows.len() == 1 {
                    rows.push(format!("|{}", " --- |".repeat(cells.len())));
                }
            }
            rows.join("\n")
        }
        "mediaSingle" | "mediaGroup" | "media" => {
            *whole = false;
            "*[attachment, open it in Jira]*".into()
        }
        "blockCard" | "embedCard" => {
            *whole = false;
            let link = text(node, "/attrs/url");
            format!("<{link}>")
        }
        _ => {
            // Panels, expanders and layouts have readable content of their own.
            *whole = false;
            if content.is_array() { blocks(content, whole) } else { inline(&json!([node]), whole) }
        }
    }
}

fn inline(content: &Value, whole: &mut bool) -> String {
    let mut out = String::new();
    for node in list(content) {
        match text(node, "/type") {
            "text" => out.push_str(&marked(node, whole)),
            "hardBreak" => out.push_str("  \n"),
            "mention" => {
                *whole = false;
                let name = text(node, "/attrs/text");
                out.push_str(&format!("@{}", name.trim_start_matches('@')));
            }
            "emoji" => {
                *whole = false;
                out.push_str(node.pointer("/attrs/text").and_then(Value::as_str).unwrap_or(text(node, "/attrs/shortName")));
            }
            "inlineCard" => {
                *whole = false;
                out.push_str(&format!("<{}>", text(node, "/attrs/url")));
            }
            "date" => {
                *whole = false;
                out.push_str(since_epoch(&node["attrs"]["timestamp"]).as_str().map_or("", |d| &d[..10]));
            }
            "status" => {
                *whole = false;
                out.push_str(&format!("`{}`", text(node, "/attrs/text")));
            }
            _ => {
                *whole = false;
                out.push_str(text(node, "/text"));
                out.push_str(&inline(&node["content"], whole));
            }
        }
    }
    out
}

fn marked(node: &Value, whole: &mut bool) -> String {
    let raw = text(node, "/text");
    let marks: Vec<&str> = list(&node["marks"]).map(|m| text(m, "/type")).collect();
    let mut out = if marks.contains(&"code") { format!("`{raw}`") } else { escape(raw) };
    for mark in list(&node["marks"]) {
        // Marks cannot touch a space, so it stays outside.
        let around = |sign: &str, text: &str| {
            let core = text.trim();
            if core.is_empty() {
                return text.to_string();
            }
            let start = text.len() - text.trim_start().len();
            let end = text.trim_end().len();
            format!("{}{sign}{core}{sign}{}", &text[..start], &text[end..])
        };
        out = match text(mark, "/type") {
            "strong" => around("**", &out),
            "em" => around("*", &out),
            "strike" => around("~~", &out),
            "link" => format!("[{out}]({})", text(mark, "/attrs/href").replace(')', "%29").replace(' ', "%20")),
            "code" => out,
            _ => {
                *whole = false;
                out
            }
        };
    }
    out
}

fn escape(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let word = |at: Option<&char>| at.is_some_and(|c| c.is_alphanumeric());
    let mut out = String::with_capacity(text.len());
    for (at, c) in chars.iter().enumerate() {
        let inside_word = at > 0 && word(chars.get(at - 1)) && word(chars.get(at + 1));
        if matches!(c, '\\' | '*' | '`' | '[' | '<') || (*c == '_' && !inside_word) || (*c == '~' && chars.get(at + 1) == Some(&'~')) {
            out.push('\\');
        }
        out.push(*c);
    }
    out
}

/// Text at the start of a line that Markdown would read as a heading, list or quote.
fn escape_start(paragraph: &str) -> String {
    paragraph
        .split('\n')
        .map(|line| {
            let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
            let special = line.starts_with(['#', '>', '-', '+', '=']) || (digits > 0 && line[digits..].starts_with(['.', ')']));
            match (special, digits) {
                (true, 0) => format!("\\{line}"),
                (true, _) => format!("{}\\{}", &line[..digits], &line[digits..]),
                _ => line.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn from_markdown(markdown: &str) -> Value {
    let lines: Vec<&str> = markdown.lines().collect();
    json!({ "type": "doc", "version": 1, "content": parse(&lines) })
}

/// The mark of a list item: its width, whether it is numbered, and the number.
fn item_mark(line: &str) -> Option<(usize, bool, u64)> {
    let lead = line.len() - line.trim_start().len();
    let rest = &line[lead..];
    if let Some(after) = rest.strip_prefix(['-', '*', '+']) {
        return after.starts_with(' ').then_some((lead + 2, false, 1));
    }
    let digits = rest.len() - rest.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    (digits > 0 && digits < 10 && (rest[digits..].starts_with(". ") || rest[digits..].starts_with(") ")))
        .then(|| (lead + digits + 2, true, rest[..digits].parse().unwrap_or(1)))
}

fn rule(line: &str) -> bool {
    let line: String = line.split_whitespace().collect();
    line.len() >= 3 && ["-", "*", "_"].iter().any(|sign| line.replace(sign, "").is_empty())
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let level = line.len() - line.trim_start_matches('#').len();
    ((1..=6).contains(&level)).then(|| line[level..].strip_prefix(' ')).flatten().map(|rest| (level, rest.trim()))
}

fn parse(lines: &[&str]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let mut at = 0;
    while at < lines.len() {
        let line = lines[at];
        let trimmed = line.trim();
        if trimmed.is_empty() {
            at += 1;
        } else if let Some(fence) = ["````", "```", "~~~"].iter().find(|f| trimmed.starts_with(**f)) {
            let language = trimmed[fence.len()..].trim();
            let end = lines[at + 1..].iter().position(|l| l.trim() == *fence).map_or(lines.len(), |n| at + 1 + n);
            let code = lines[at + 1..end].join("\n");
            let mut node = json!({ "type": "codeBlock" });
            if !language.is_empty() {
                node["attrs"] = json!({ "language": language });
            }
            // An empty text node is refused by Jira.
            if !code.is_empty() {
                node["content"] = json!([{ "type": "text", "text": code }]);
            }
            out.push(node);
            at = end + 1;
        } else if let Some((level, title)) = heading(trimmed) {
            out.push(json!({ "type": "heading", "attrs": { "level": level }, "content": spans(title) }));
            at += 1;
        } else if rule(trimmed) {
            out.push(json!({ "type": "rule" }));
            at += 1;
        } else if trimmed.starts_with('>') {
            let end = lines[at..].iter().position(|l| !l.trim_start().starts_with('>')).map_or(lines.len(), |n| at + n);
            let inner: Vec<&str> = lines[at..end]
                .iter()
                .map(|l| l.trim_start().trim_start_matches('>'))
                .map(|l| l.strip_prefix(' ').unwrap_or(l))
                .collect();
            out.push(json!({ "type": "blockquote", "content": parse(&inner) }));
            at = end;
        } else if let Some((_, numbered, first)) = item_mark(line) {
            let base = line.len() - line.trim_start().len();
            let mut items: Vec<Vec<&str>> = Vec::new();
            while at < lines.len() {
                let line = lines[at];
                let lead = line.len() - line.trim_start().len();
                match item_mark(line) {
                    Some((width, kind, _)) if lead <= base + 1 && kind == numbered && !rule(line) => items.push(vec![&line[width..]]),
                    _ if line.trim().is_empty() => {
                        let continues = lines[at + 1..].iter().find(|l| !l.trim().is_empty()).is_some_and(|l| {
                            l.len() - l.trim_start().len() > base + 1 || item_mark(l).is_some_and(|(_, kind, _)| kind == numbered)
                        });
                        if !continues {
                            break;
                        }
                        items.last_mut().unwrap().push("");
                    }
                    _ if lead > base + 1 => {
                        let cut = lead.min(base + if numbered { 3 } else { 2 });
                        items.last_mut().unwrap().push(&line[cut..]);
                    }
                    _ => break,
                }
                at += 1;
            }
            let tasks: Option<Vec<(bool, &str)>> = items
                .iter()
                .map(|item| {
                    let rest = item[0].strip_prefix('[')?;
                    let done = rest.starts_with(['x', 'X']);
                    (item.len() == 1).then(|| rest.get(1..)?.strip_prefix("] ")).flatten().map(|text| (done, text))
                })
                .collect();
            out.push(match tasks.filter(|_| !numbered) {
                Some(tasks) => json!({
                    "type": "taskList", "attrs": { "localId": uuid::Uuid::new_v4() },
                    "content": tasks.iter().map(|(done, text)| json!({
                        "type": "taskItem", "content": spans(text),
                        "attrs": { "localId": uuid::Uuid::new_v4(), "state": if *done { "DONE" } else { "TODO" } },
                    })).collect::<Vec<_>>(),
                }),
                None => {
                    let content: Vec<Value> = items
                        .iter()
                        .map(|item| {
                            let mut inner = parse(item);
                            // Jira wants a paragraph first in every item.
                            if inner.first().is_none_or(|n| n["type"] != "paragraph") {
                                inner.insert(0, json!({ "type": "paragraph", "content": [] }));
                            }
                            json!({ "type": "listItem", "content": inner })
                        })
                        .collect();
                    if numbered {
                        json!({ "type": "orderedList", "attrs": { "order": first }, "content": content })
                    } else {
                        json!({ "type": "bulletList", "content": content })
                    }
                }
            });
        } else {
            let mut content: Vec<Value> = Vec::new();
            while at < lines.len() {
                let line = lines[at].trim();
                let starts = line.is_empty() || line.starts_with('>') || line.starts_with("```") || heading(line).is_some() || rule(line);
                if !content.is_empty() && (starts || item_mark(lines[at]).is_some_and(|(_, numbered, n)| !numbered || n == 1)) {
                    break;
                }
                if !content.is_empty() {
                    content.push(json!({ "type": "hardBreak" }));
                }
                content.extend(spans(line.strip_suffix('\\').unwrap_or(line)));
                at += 1;
            }
            out.push(json!({ "type": "paragraph", "content": content }));
        }
    }
    out
}

fn spans(text: &str) -> Vec<Value> {
    let mut out = Vec::new();
    styled(text, &[], &mut out);
    out
}

fn push(out: &mut Vec<Value>, text: &str, marks: &[Value]) {
    if text.is_empty() {
        return;
    }
    let same = out.last().is_some_and(|l| l["type"] == "text" && l.get("marks").cloned().unwrap_or(json!([])) == json!(marks));
    if same {
        let last = out.last_mut().unwrap();
        last["text"] = json!(format!("{}{text}", last["text"].as_str().unwrap_or("")));
        return;
    }
    let mut node = json!({ "type": "text", "text": text });
    if !marks.is_empty() {
        node["marks"] = json!(marks);
    }
    out.push(node);
}

fn styled(text: &str, marks: &[Value], out: &mut Vec<Value>) {
    let with = |mark: Value| {
        let mut all = marks.to_vec();
        all.push(mark);
        all
    };
    let mut rest = text;
    let mut before: Option<char> = None;
    while let Some(c) = rest.chars().next() {
        if c == '\\' {
            if let Some(next) = rest[1..].chars().next().filter(char::is_ascii_punctuation) {
                push(out, &next.to_string(), marks);
                rest = &rest[1 + next.len_utf8()..];
                before = Some(next);
                continue;
            }
        }
        if c == '`' {
            if let Some(end) = rest[1..].find('`').filter(|end| *end > 0) {
                // Code allows no other mark except a link.
                let mut code: Vec<Value> = marks.iter().filter(|m| m["type"] == "link").cloned().collect();
                code.push(json!({ "type": "code" }));
                push(out, &rest[1..=end], &code);
                rest = &rest[end + 2..];
                before = Some('`');
                continue;
            }
        }
        let sign = [("**", "strong"), ("__", "strong"), ("~~", "strike"), ("*", "em"), ("_", "em")]
            .into_iter()
            .find(|(sign, _)| rest.starts_with(sign));
        if let Some((sign, kind)) = sign {
            let inner = &rest[sign.len()..];
            let opens = inner.chars().next().is_some_and(|c| !c.is_whitespace())
                && !(sign.starts_with('_') && before.is_some_and(char::is_alphanumeric));
            let end = opens.then(|| closing(inner, sign)).flatten();
            if let Some(end) = end {
                styled(&inner[..end], &with(json!({ "type": kind })), out);
                rest = &inner[end + sign.len()..];
                before = Some('*');
                continue;
            }
        }
        if c == '[' {
            let parts = rest.find("](").and_then(|middle| {
                let end = rest[middle..].find(')')? + middle;
                Some((&rest[1..middle], &rest[middle + 2..end], end))
            });
            if let Some((label, link, end)) = parts.filter(|(_, link, _)| safe_link(link)) {
                styled(label, &with(json!({ "type": "link", "attrs": { "href": link } })), out);
                rest = &rest[end + 1..];
                before = Some(')');
                continue;
            }
        }
        if (rest.starts_with("https://") || rest.starts_with("http://")) && !before.is_some_and(char::is_alphanumeric)
            && !marks.iter().any(|m| m["type"] == "link") {
            let end = rest.find(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | ')' | '"')).unwrap_or(rest.len());
            let link = rest[..end].trim_end_matches(['.', ',', ';', ':', '!', '?']);
            push(out, link, &with(json!({ "type": "link", "attrs": { "href": link } })));
            rest = &rest[link.len()..];
            before = Some('/');
            continue;
        }
        push(out, &rest[..c.len_utf8()], marks);
        rest = &rest[c.len_utf8()..];
        before = Some(c);
    }
}

fn safe_link(link: &str) -> bool {
    ["https://", "http://", "mailto:"].iter().any(|start| link.starts_with(start)) && !link.contains(char::is_whitespace)
}

/// Where a mark ends: not after a space, not escaped, and not half of a longer one.
fn closing(text: &str, sign: &str) -> Option<usize> {
    let mut from = text.chars().next()?.len_utf8();
    while let Some(found) = text.get(from..).and_then(|t| t.find(sign)) {
        let at = from + found;
        let before = text[..at].chars().next_back()?;
        let doubled = sign.len() == 1 && text[at + 1..].starts_with(sign);
        let after_word = sign.starts_with('_') && text[at + sign.len()..].starts_with(char::is_alphanumeric);
        if !before.is_whitespace() && before != '\\' && !doubled && !after_word {
            return Some(at);
        }
        from = at + if doubled { 2 } else { sign.len() };
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_survives_the_way_to_jira_and_back() {
        let source = "# Crash on launch\n\nOpens **then** *dies* with `EPIPE`, see [the log](https://logs.test/1).\n\n\
            - first\n- second\n  1. nested\n  2. again\n\n```ts\nconst a = 1;\n```\n\n> quoted\n\n- [x] shipped\n- [ ] review\n\n---\n\n\
            Typed \\*stars\\* but snake_case\n\n\\# no heading\n\n1\\. no list\n\none  \ntwo";
        let document = from_markdown(source);
        let (back, whole) = to_markdown(&document);
        assert_eq!(back, source);
        assert!(whole);
        assert_eq!(document["content"][2]["content"][1]["content"][1]["type"], "orderedList");
        assert_eq!(document["content"][5]["content"][0]["attrs"]["state"], "DONE");
        // Characters of more than one byte do not break the parser.
        assert_eq!(to_markdown(&from_markdown("**é** ü_ñ_ü → *ß*")).0, "**é** ü_ñ_ü → *ß*");
    }

    #[test]
    fn a_document_with_more_than_markdown_is_shown_but_marked() {
        let document = json!({ "type": "doc", "content": [
            { "type": "paragraph", "content": [{ "type": "text", "text": "Ask " }, { "type": "mention", "attrs": { "text": "@Kim" } }] },
            { "type": "panel", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "Note" }] }] },
            { "type": "table", "content": [{ "type": "tableRow", "content": [
                { "type": "tableHeader", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "a" }] }] }] }] },
        ] });
        let (text, whole) = to_markdown(&document);
        assert_eq!(text, "Ask @Kim\n\nNote\n\n| a |\n| --- |");
        assert!(!whole);
    }

    #[test]
    fn plain_links_are_linked_and_unsafe_ones_stay_text() {
        let document = from_markdown("see https://a.test/x. [no](javascript:alert)");
        let nodes = document["content"][0]["content"].as_array().unwrap();
        assert_eq!(nodes[1]["text"], "https://a.test/x");
        assert_eq!(nodes[1]["marks"][0]["attrs"]["href"], "https://a.test/x");
        assert!(nodes[2]["text"].as_str().unwrap().contains("javascript"));
        assert!(nodes[2].get("marks").is_none());
    }
}
