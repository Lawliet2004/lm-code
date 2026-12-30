//! The text inside a tool call while the model is still writing the call.
//!
//! Arguments arrive as pieces of JSON. This follows them as they come and
//! collects what a person would want to read: the text of a file, the new side
//! of an edit, a command, a plan. It is for display only. Nothing here is ever
//! executed, stored, or read back as an argument.

/// Argument names whose value is text someone would read while it is written.
const READABLE: &[&str] = &[
    "content",
    "new_text",
    "new_string",
    "replacement",
    "patch",
    "code",
    "command",
    "plan",
    "prompt",
    "message",
    "text",
    "fact",
];
/// More than anyone reads as it passes by.
const LIMIT: usize = 256 * 1024;

#[derive(Clone, Debug, Default)]
pub struct WrittenText {
    text: String,
    /// The name before the value that is being read.
    key: String,
    /// The string being read, while it may still turn out to be a name.
    token: String,
    /// Open objects (true) and lists (false).
    open: Vec<bool>,
    in_string: bool,
    /// The string being read is a value, and shown.
    shown: bool,
    after_colon: bool,
    escaped: bool,
    /// Digits of a `\u` escape read so far.
    unicode: Option<(u32, u8)>,
    high_surrogate: Option<u32>,
}

impl WrittenText {
    pub fn as_str(&self) -> &str {
        &self.text
    }

    pub fn push(&mut self, fragment: &str) {
        for c in fragment.chars() {
            if self.in_string {
                self.in_string(c);
                continue;
            }
            match c {
                '"' => self.open_string(),
                ':' => self.after_colon = true,
                ',' => self.after_colon = false,
                '{' | '[' => {
                    self.open.push(c == '{');
                    self.after_colon = false;
                }
                '}' | ']' => {
                    self.open.pop();
                    self.after_colon = false;
                }
                _ => {}
            }
        }
    }

    fn open_string(&mut self) {
        let named = self.open.last() == Some(&true);
        self.in_string = true;
        self.token.clear();
        self.shown = (self.after_colon || !named) && READABLE.contains(&self.key.as_str());
        // Two edits of one call are two pieces of text.
        if self.shown && !self.text.is_empty() && !self.text.ends_with('\n') {
            self.text.push('\n');
        }
    }

    fn in_string(&mut self, c: char) {
        if let Some((value, digits)) = self.unicode {
            let value = value * 16 + c.to_digit(16).unwrap_or(0);
            if digits < 3 {
                self.unicode = Some((value, digits + 1));
                return;
            }
            self.unicode = None;
            match (self.high_surrogate.take(), value) {
                (_, 0xD800..=0xDBFF) => self.high_surrogate = Some(value),
                (Some(high), 0xDC00..=0xDFFF) => {
                    let scalar = 0x10000 + ((high - 0xD800) << 10) + (value - 0xDC00);
                    self.write(char::from_u32(scalar).unwrap_or('\u{FFFD}'));
                }
                _ => self.write(char::from_u32(value).unwrap_or('\u{FFFD}')),
            }
            return;
        }
        if self.escaped {
            self.escaped = false;
            match c {
                'n' => self.write('\n'),
                't' => self.write('\t'),
                'u' => self.unicode = Some((0, 0)),
                'r' | 'b' | 'f' => {}
                other => self.write(other),
            }
            return;
        }
        match c {
            '\\' => self.escaped = true,
            '"' => {
                self.in_string = false;
                if self.open.last() == Some(&true) && !self.after_colon {
                    std::mem::swap(&mut self.key, &mut self.token);
                }
            }
            other => self.write(other),
        }
    }

    fn write(&mut self, c: char) {
        if !self.shown {
            // Long enough for every name above.
            if self.token.len() < 32 {
                self.token.push(c);
            }
        } else if self.text.len() < LIMIT {
            self.text.push(c);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same arguments, however they are cut into pieces.
    fn written(arguments: &str) -> String {
        let mut whole = WrittenText::default();
        whole.push(arguments);
        for size in [1, 2, 3, 7] {
            let mut pieces = WrittenText::default();
            let chars: Vec<char> = arguments.chars().collect();
            for piece in chars.chunks(size) {
                pieces.push(&piece.iter().collect::<String>());
            }
            assert_eq!(pieces.as_str(), whole.as_str(), "in pieces of {size}");
        }
        whole.as_str().to_owned()
    }

    #[test]
    fn collects_the_text_of_files_edits_and_commands() {
        assert_eq!(written(r#"{"path":"src/a.ts","content":"one\n\ttwo \"x\" \\n"#), "one\n\ttwo \"x\" \\n");
        assert_eq!(written(r#"{"path":"a","old_text":"before","new_text":"after"}"#), "after");
        assert_eq!(written(r#"{"command":"npm test","cwd":"/tmp"}"#), "npm test");
        assert_eq!(
            written(r#"{"changes":[{"path":"a","replacements":[{"old_text":"x","new_text":"y"},{"new_text":"z"}]},{"path":"b","content":"new\n"}]}"#),
            "y\nz\nnew\n"
        );
    }

    #[test]
    fn decodes_characters_split_across_pieces() {
        assert_eq!(written(r#"{"content":"\u00e9 \ud83d\ude00 é 😀"}"#), "é 😀 é 😀");
        assert_eq!(written(r#"{"content":"\ud83d"}"#), "");
    }

    #[test]
    fn ignores_everything_that_is_not_text_to_read() {
        assert_eq!(written(r#"{"path":"content","query":"message","limit":3,"flags":["command"]}"#), "");
        // A value that looks like a name is a value.
        assert_eq!(written(r#"{"language":"code","code":"1 + 1"}"#), "1 + 1");
        assert_eq!(written("not json at all"), "");
        assert_eq!(written(""), "");
    }

    #[test]
    fn stops_collecting_at_a_limit() {
        let mut text = WrittenText::default();
        text.push(r#"{"content":""#);
        text.push(&"x".repeat(LIMIT + 5_000));
        assert_eq!(text.as_str().len(), LIMIT);
    }
}
