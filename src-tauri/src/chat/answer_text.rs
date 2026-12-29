//! Reading model text: private reasoning, calls written as text, repeated
//! output and the sources footer.
use super::*;

#[derive(Default, Debug, Clone)]
pub struct ThinkFilter {
    pub inside_think: bool,
    pub buffer: String,
    pub(super) answer_started: bool,
}

impl ThinkFilter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_thinking(&self) -> bool {
        self.inside_think
    }

    /// Feeds incremental tokens and returns (answer_chunk, reasoning_chunk)
    pub fn feed(&mut self, text: &str) -> (String, String) {
        let mut answer = String::new();
        let mut reasoning = String::new();

        for ch in text.chars() {
            // Thinking is a leading protocol wrapper. Literal tags in the
            // answer's code/examples must never reopen the thinking channel.
            if self.answer_started && !self.inside_think {
                answer.push(ch);
                continue;
            }
            self.buffer.push(ch);
            let target = if self.inside_think {
                "</think>"
            } else {
                "<think>"
            };

            if target.starts_with(&self.buffer) {
                if self.buffer == target {
                    self.buffer.clear();
                    self.inside_think = !self.inside_think;
                }
            } else {
                while !self.buffer.is_empty() && !target.starts_with(&self.buffer) {
                    let first_char = self.buffer.remove(0);
                    if self.inside_think {
                        reasoning.push(first_char);
                    } else {
                        self.answer_started |= !first_char.is_whitespace();
                        answer.push(first_char);
                    }
                }
                if self.answer_started && !self.inside_think {
                    answer.push_str(&self.buffer);
                    self.buffer.clear();
                } else if self.buffer == target {
                    self.buffer.clear();
                    self.inside_think = !self.inside_think;
                }
            }
        }

        (answer, reasoning)
    }

    pub fn flush(&mut self) -> (String, String) {
        let mut answer = String::new();
        let mut reasoning = String::new();
        if !self.buffer.is_empty() {
            if self.inside_think {
                reasoning.push_str(&self.buffer);
            } else {
                answer.push_str(&self.buffer);
            }
            self.buffer.clear();
        }
        (answer, reasoning)
    }
}

pub(super) const OUTPUT_RECOVERY_LIMIT: u32 = 2;
pub(super) const RETRY_TRUNCATED_CALL: &str = "The previous response hit the output token limit before completing. No tool from that response was executed. Continue the user's task now using the available tools. Retry the unfinished call as a fresh complete call; do not assume any file was saved. Keep calls small: create a minimal working file first, then use patches to add features. Do not paste the entire program in chat or ask the user to say go again.";

pub enum TextCallDecision {
    Execute(crate::tool_calls::ToolCalls),
    Repair { error: String },
    Fail { error: String },
    NotACall,
}

/// Malformed text is never executed. One repair carries a bounded error; a
/// later valid call still returns [`TextCallDecision::Execute`].
pub fn decide_text_tool_call(round_answer: &str, repairs_used: u32) -> TextCallDecision {
    if !is_text_tool_call(round_answer) {
        return TextCallDecision::NotACall;
    }
    match crate::tool_calls::parse_text_tool_calls(round_answer) {
        Some(parsed) => {
            TextCallDecision::Execute(crate::tool_calls::ToolCalls::from_parsed(parsed))
        }
        None => match crate::continuation::malformed_call_disposition(
            false,
            repairs_used,
            "text-form tool call could not be parsed",
        ) {
            crate::continuation::ParseDisposition::Repair { error } => {
                TextCallDecision::Repair { error }
            }
            crate::continuation::ParseDisposition::Fail { error } => {
                TextCallDecision::Fail { error }
            }
            crate::continuation::ParseDisposition::Execute => TextCallDecision::NotACall,
        },
    }
}

pub(super) fn is_text_tool_call(text: &str) -> bool {
    let visible = crate::tool_calls::without_presentation_fences(text);
    let text = visible.trim_start();
    if text.starts_with("<function=") || text.starts_with("<tool_call>") {
        return true;
    }
    // A call embedded after prose still counts. `<tool_call>` is unambiguous
    // markup even when left unterminated; a mid-text `<function=` needs its
    // closing tag so a literal mention in the answer is not misread as a call.
    let mut rest = text;
    while let Some(start) = [rest.find("<tool_call>"), rest.find("<function=")]
        .into_iter()
        .flatten()
        .min()
    {
        let after = &rest[start..];
        if after.starts_with("<tool_call>") {
            return true;
        }
        rest = &after["<function=".len()..];
        if rest.contains("</function>") {
            return true;
        }
    }
    false
}

/// Visible text left behind by a suppressed text-form call: complete blocks
/// are stripped, then any leftover unterminated markup truncates the rest —
/// raw call markup never reaches the stored answer.
pub(super) fn strip_call_markup(text: &str) -> String {
    let stripped = crate::tool_calls::strip_text_tool_calls(text);
    let visible = crate::tool_calls::without_presentation_fences(&stripped);
    let end = ["<tool_call", "<function="]
        .iter()
        .filter_map(|tag| visible.find(tag))
        .min()
        .unwrap_or(stripped.len());
    stripped[..end].trim().to_string()
}

/// Detect a verbatim re-emission loop: the normalized tail of `text`
/// re-generates a block already produced earlier in the same round. Returns
/// the byte index where the redundant repetition begins so the caller can
/// truncate. Small local models can loop a whole answer once the context
/// already contains a draft; nothing else bounds that until the 4 MiB cap.
pub(super) fn repetition_cut(text: &str) -> Option<usize> {
    const MIN_PERIOD: usize = 400;
    const MAX_PERIOD: usize = 4096;
    if text.len() < 3 * MIN_PERIOD {
        return None;
    }
    if (text.contains("```")
        || text.contains("~~~")
        || text.contains("<tool_call>")
        || text.contains("<function="))
        && crate::tool_calls::without_presentation_fences(text) != text
    {
        return None;
    }
    // Code, structured data and tables legitimately repeat boilerplate. Their
    // hard output budget still applies; this heuristic only guards prose.
    if text.trim_start().starts_with(['{', '[', '<'])
        || text.lines().any(|line| {
            let line = line.trim();
            line.starts_with('|') || line.contains('\t') || line.matches(',').count() >= 3
        })
    {
        return None;
    }
    // Bound work on a long unique answer. Three consecutive copies are needed;
    // a second standalone example or an earlier shared ending is insufficient.
    let mut window = text.len().saturating_sub(32 * 1024);
    while !text.is_char_boundary(window) {
        window += 1;
    }
    let mut norm = Vec::new();
    let mut map = Vec::new();
    let mut last_ws = true;
    for (index, ch) in text[window..].char_indices() {
        if ch.is_whitespace() {
            if !last_ws {
                norm.push(' ');
                map.push(window + index);
            }
            last_ws = true;
        } else {
            norm.push(ch);
            map.push(window + index);
            last_ws = false;
        }
    }
    let n = norm.len();
    for period in MIN_PERIOD..=MAX_PERIOD.min(n / 3) {
        let a = &norm[n - 3 * period..n - 2 * period];
        let b = &norm[n - 2 * period..n - period];
        let c = &norm[n - period..];
        if a == b && b == c {
            return Some(map[n - 2 * period]);
        }
    }
    None
}

/// Collect (url, text) evidence pairs from web tool results (including
/// connector tools) for the sources footer. Walks visit `pages`, search `results`, and similar
/// objects that carry a URL alongside a text-ish field. Bounded.
pub(super) fn collect_evidence(value: &Value, out: &mut Vec<(String, String)>) {
    const MAX_ITEMS: usize = 24;
    const MAX_CHARS: usize = 1200;
    if out.len() >= MAX_ITEMS || result_is_error(value) {
        return;
    }
    match value {
        Value::Object(map) => {
            let url = map
                .get("url")
                .or_else(|| map.get("sourceUrl"))
                .and_then(Value::as_str)
                .unwrap_or("");
            for key in ["text", "snippet", "claim", "evidence"] {
                if let Some(text) = map.get(key).and_then(Value::as_str) {
                    let text = text.trim();
                    if text.len() > 40 {
                        let text: String = text.chars().take(MAX_CHARS).collect();
                        if !out.iter().any(|(u, t)| u == url && t == &text) {
                            out.push((url.to_string(), text));
                        }
                    }
                    break;
                }
            }
            for value in map.values() {
                collect_evidence(value, out);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_evidence(item, out);
            }
        }
        _ => {}
    }
}

pub(super) fn result_is_error(value: &Value) -> bool {
    value.get("isError") == Some(&Value::Bool(true))
}

/// Deterministic citation footer for a stalled research answer that reached
/// the user without URL citations: the collected evidence still identifies
/// the sources consulted.
pub(super) fn sources_footer(evidence: &[(String, String)]) -> Option<String> {
    let mut seen = std::collections::HashSet::new();
    let mut urls = Vec::new();
    for (url, _) in evidence {
        let url = url.trim();
        if url.is_empty() || !seen.insert(url.to_string()) {
            continue;
        }
        urls.push(url.to_string());
        if urls.len() >= 8 {
            break;
        }
    }
    if urls.is_empty() {
        return None;
    }
    let mut footer = String::from("\n\nSources consulted:\n");
    for url in urls {
        footer.push_str(&format!("- {url}\n"));
    }
    Some(footer)
}
