//! Takes a shell line apart, so a permission rule about one command is not
//! fooled by a second one next to it. It reads, it never runs or rewrites.
//!
//! What it cannot read counts as another command. An allowance then does not
//! cover the line and the user is asked, which is the safe way to be wrong.

/// Nested quotes and substitutions beyond this are not looked into.
const DEEPEST: usize = 6;
const MOST: usize = 200;

/// One simple command of a line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Part {
    pub text: String,
    /// It sends output into a file.
    pub writes: bool,
}

/// Every command a line would run: chained, piped, substituted and inside `sh -c`.
pub fn parts(line: &str) -> Vec<Part> {
    let mut found = Vec::new();
    split(line, 0, &mut found);
    found
}

fn split(line: &str, depth: usize, found: &mut Vec<Part>) {
    if depth > DEEPEST || found.len() > MOST {
        found.push(Part { text: line.trim().into(), writes: true });
        return;
    }
    let chars: Vec<char> = line.chars().collect();
    let mut text = String::new();
    let mut writes = false;
    let mut documents: Vec<(String, bool)> = Vec::new();
    let mut i = 0;
    let close = |text: &mut String, writes: &mut bool, found: &mut Vec<Part>| {
        let said = std::mem::take(text);
        let said = said.trim().trim_start_matches(['{', '!']).trim().trim_end_matches('}').trim();
        let redirects = std::mem::take(writes);
        if said.is_empty() {
            return;
        }
        // `sh -c 'a && b'` runs a and b, whoever starts the shell.
        match script(said) {
            Some(inner) if !redirects => split(&inner, depth + 1, found),
            _ => found.push(Part { text: said.into(), writes: redirects }),
        }
    };
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        match c {
            '\\' => {
                // A line that goes on below is one command.
                if next != Some('\n') {
                    text.push(c);
                    text.extend(next);
                }
                i += 2;
                continue;
            }
            '\'' => {
                let end = chars[i + 1..].iter().position(|c| *c == '\'').map_or(chars.len(), |at| i + 1 + at + 1);
                text.extend(&chars[i..end]);
                i = end;
                continue;
            }
            '"' => {
                text.push('"');
                i += 1;
                while i < chars.len() && chars[i] != '"' {
                    if chars[i] == '\\' {
                        text.push('\\');
                        text.extend(chars.get(i + 1));
                        i += 2;
                    } else if let Some((inner, end)) = substitution(&chars, i, true) {
                        split(&inner, depth + 1, found);
                        text.extend(&chars[i..end]);
                        i = end;
                    } else {
                        text.push(chars[i]);
                        i += 1;
                    }
                }
                if i < chars.len() {
                    text.push('"');
                }
                i += 1;
                continue;
            }
            '#' if text.chars().last().is_none_or(char::is_whitespace) => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            '<' if next == Some('<') && chars.get(i + 2) != Some(&'<') => {
                // The text of a here-document is input, not commands.
                let mut at = i + 2;
                if chars.get(at) == Some(&'-') {
                    at += 1;
                }
                while chars.get(at).is_some_and(|c| *c == ' ' || *c == '\t') {
                    at += 1;
                }
                let start = at;
                while chars.get(at).is_some_and(|c| !c.is_whitespace() && !matches!(c, ';' | '|' | '&' | '<' | '>' | '(' | ')')) {
                    at += 1;
                }
                let raw: String = chars[start..at].iter().collect();
                let name: String = raw.chars().filter(|c| !matches!(c, '\'' | '"' | '\\')).collect();
                if name.is_empty() {
                    text.push(c);
                    i += 1;
                    continue;
                }
                documents.push((name.clone(), raw == name));
                text.extend(&chars[i..at]);
                i = at;
                continue;
            }
            '>' | '&' if c == '>' || next == Some('>') => {
                // `2>&1`, `>/dev/null`, `>file`, `>>file`, `&>file`, `>|file`
                let mut at = i;
                while chars.get(at).is_some_and(|c| matches!(c, '&' | '>' | '|')) {
                    at += 1;
                }
                let to_stream = at > i && chars[at - 1] == '&';
                while chars.get(at).is_some_and(|c| *c == ' ' || *c == '\t') {
                    at += 1;
                }
                let target: String = chars[at..].iter().take_while(|c| !c.is_whitespace() && !matches!(c, ';' | '|' | '&' | ')')).collect();
                let harmless = target == "/dev/null" || target.eq_ignore_ascii_case("nul") || target == "$null" || (to_stream && target.chars().all(|c| c.is_ascii_digit() || c == '-'));
                writes |= !harmless;
                text.extend(&chars[i..at]);
                i = at;
                continue;
            }
            '\n' | ';' | '|' | '&' | '(' | ')' => {
                if let Some((inner, end)) = (c == '(').then(|| substitution(&chars, i, false)).flatten() {
                    split(&inner, depth + 1, found);
                    i = end;
                    continue;
                }
                close(&mut text, &mut writes, found);
                i += 1;
                if c == '\n' {
                    for (name, expands) in documents.drain(..) {
                        let mut body = String::new();
                        while i < chars.len() {
                            let line: String = chars[i..].iter().take_while(|c| **c != '\n').collect();
                            i += line.chars().count() + 1;
                            if line.trim() == name {
                                break;
                            }
                            body.push_str(&line);
                            body.push('\n');
                        }
                        i = i.min(chars.len());
                        if expands {
                            inside(&body, depth, found);
                        }
                    }
                }
                continue;
            }
            _ => {}
        }
        if let Some((inner, end)) = substitution(&chars, i, false) {
            split(&inner, depth + 1, found);
            text.extend(&chars[i..end]);
            i = end;
            continue;
        }
        text.push(c);
        i += 1;
    }
    close(&mut text, &mut writes, found);
}

/// Only what a text would run while it is put together.
fn inside(text: &str, depth: usize, found: &mut Vec<Part>) {
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' {
            i += 2;
        } else if let Some((inner, end)) = substitution(&chars, i, true) {
            split(&inner, depth + 1, found);
            i = end;
        } else {
            i += 1;
        }
    }
}

/// `$(…)`, `` `…` ``, `<(…)`, `>(…)` and `(…)`: what is in it and where it ends.
fn substitution(chars: &[char], at: usize, quoted: bool) -> Option<(String, usize)> {
    if chars[at] == '`' {
        let mut end = at + 1;
        while end < chars.len() && chars[end] != '`' {
            end += if chars[end] == '\\' { 2 } else { 1 };
        }
        let inner: String = chars[at + 1..end.min(chars.len())].iter().collect();
        return Some((inner.replace("\\`", "`"), (end + 1).min(chars.len())));
    }
    let start = match chars[at] {
        '$' if chars.get(at + 1) == Some(&'(') => at + 2,
        '<' | '>' if !quoted && chars.get(at + 1) == Some(&'(') => at + 2,
        '(' if !quoted => at + 1,
        _ => return None,
    };
    let (mut depth, mut i) = (1, start);
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 1,
            '\'' => i = chars[i + 1..].iter().position(|c| *c == '\'').map_or(chars.len(), |end| i + 1 + end),
            '"' => {
                i += 1;
                while i < chars.len() && chars[i] != '"' {
                    i += if chars[i] == '\\' { 2 } else { 1 };
                }
            }
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some((chars[start..i].iter().collect(), i + 1));
                }
            }
            _ => {}
        }
        i += 1;
    }
    Some((chars[start.min(chars.len())..].iter().collect(), chars.len()))
}

/// Whether a text is a shell that is given a script to run.
pub fn starts_shell(text: &str) -> bool {
    script(text).is_some()
}

/// The command without settings that cannot change what it does, such as `CI=1`.
pub fn without_quiet_settings(text: &str) -> &str {
    const QUIET: [&str; 14] = ["CI", "COLUMNS", "DEBIAN_FRONTEND", "FORCE_COLOR", "LANG", "LC_ALL", "LINES", "NODE_ENV", "NO_COLOR", "PYTHONUNBUFFERED", "RUST_BACKTRACE", "RUST_LOG", "TERM", "TZ"];
    let mut rest = text.trim_start();
    while let Some((word, after)) = rest.split_once(char::is_whitespace) {
        let quiet = word.split_once('=').is_some_and(|(name, value)| QUIET.contains(&name) && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | ',' | ':' | '/')));
        if !quiet {
            break;
        }
        rest = after.trim_start();
    }
    rest
}

/// The folder a plain `cd` goes to.
pub fn goes_to(text: &str) -> Option<String> {
    let words = words(text);
    (words.len() == 2 && words[0] == "cd" && !words[1].starts_with('-')).then(|| words[1].clone())
}

/// The words of one simple command, without their quotes.
fn words(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let (mut word, mut started) = (String::new(), false);
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                started = true;
                word.extend(chars.by_ref().take_while(|c| *c != '\''));
            }
            '"' => {
                started = true;
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' if chars.peek().is_some_and(|next| matches!(next, '"' | '\\' | '$' | '`')) => word.extend(chars.next()),
                        c => word.push(c),
                    }
                }
            }
            '\\' => {
                started = true;
                word.extend(chars.next());
            }
            c if c.is_whitespace() => {
                if started || !word.is_empty() {
                    found.push(std::mem::take(&mut word));
                    started = false;
                }
            }
            c => word.push(c),
        }
    }
    if started || !word.is_empty() {
        found.push(word);
    }
    found
}
fn program(word: &str) -> &str {
    let name = word.rsplit(['/', '\\']).next().unwrap_or(word);
    name.strip_suffix(".exe").unwrap_or(name)
}

/// The script a shell or `eval` is given: `bash -lc 'npm test'`, `pwsh -Command "…"`.
fn script(text: &str) -> Option<String> {
    let words = words(text);
    let name = program(words.first()?).to_ascii_lowercase();
    if name == "eval" {
        return Some(words[1..].join(" "));
    }
    let powershell = matches!(name.as_str(), "powershell" | "pwsh");
    if !powershell && !matches!(name.as_str(), "sh" | "bash" | "zsh" | "dash" | "ash" | "ksh" | "fish") {
        return None;
    }
    let at = words.iter().position(|word| {
        if powershell { word.eq_ignore_ascii_case("-command") || word.eq_ignore_ascii_case("-c") } else { word.starts_with('-') && !word.starts_with("--") && word.ends_with('c') }
    })?;
    let rest = &words[at + 1..];
    (!rest.is_empty()).then(|| if powershell { rest.join(" ") } else { rest[0].clone() })
}

/// The ways a rule may name this command: as it stands, and without what only
/// says how it is started. `sudo git -C app push` is still `git push`.
pub fn names(text: &str) -> Vec<String> {
    let mut found = vec![text.trim().to_string()];
    let mut words = words(text);
    let assignment = |word: &str| word.split_once('=').is_some_and(|(name, _)| !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !name.starts_with(|c: char| c.is_ascii_digit()));
    for _ in 0..8 {
        while words.first().is_some_and(|word| assignment(word)) {
            words.remove(0);
        }
        let Some(first) = words.first().map(|word| program(word).to_string()) else { return found };
        // How many words after each option belong to it.
        let takes: &[&str] = match first.as_str() {
            "sudo" => &["-u", "-g", "-h", "-p", "-C", "-r", "-t"],
            "doas" => &["-u", "-C"],
            "env" => &["-u", "-C", "-S"],
            "nice" | "ionice" => &["-n", "-c", "-p"],
            "timeout" => &["-s", "-k"],
            "xargs" => &["-I", "-n", "-P", "-L", "-d", "-a"],
            "command" | "exec" | "time" | "nohup" | "builtin" | "stdbuf" | "setsid" => &[],
            _ => {
                words[0] = first;
                break;
            }
        };
        words.remove(0);
        while words.first().is_some_and(|word| word.starts_with('-') && word.len() > 1) {
            let option = words.remove(0);
            if takes.contains(&option.as_str()) && !words.is_empty() {
                words.remove(0);
            }
        }
        if first == "timeout" && !words.is_empty() {
            words.remove(0);
        }
    }
    if words.first().is_some_and(|word| word == "git") {
        while words.len() > 1 && words[1].starts_with('-') {
            let option = words.remove(1);
            if matches!(option.as_str(), "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" | "--exec-path") && words.len() > 1 {
                words.remove(1);
            }
        }
    }
    let plain = words.join(" ");
    if !plain.is_empty() && !found.contains(&plain) {
        found.push(plain);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(line: &str) -> Vec<String> {
        parts(line).into_iter().map(|part| part.text).collect()
    }

    #[test]
    fn a_line_is_every_command_it_runs() {
        assert_eq!(texts("npm test"), ["npm test"]);
        assert_eq!(texts("npm test && rm -rf ~; ls | grep x || true & wait"), ["npm test", "rm -rf ~", "ls", "grep x", "true", "wait"]);
        assert_eq!(texts("npm test\nrm -rf ~"), ["npm test", "rm -rf ~"]);
        assert_eq!(texts("npm test \\\n  --watch"), ["npm test   --watch"]);
        assert_eq!(texts("(cd app; npm test) && { git push; }"), ["cd app", "npm test", "git push"]);
        // Operators in quotes are text.
        assert_eq!(texts("git commit -m 'a && b; c' -m \"d | e\""), ["git commit -m 'a && b; c' -m \"d | e\""]);
        assert_eq!(texts("echo a # && rm x"), ["echo a"]);
        assert_eq!(texts("curl https://x/#a"), ["curl https://x/#a"]);
    }

    #[test]
    fn hidden_commands_are_found() {
        for line in ["npm test $(rm -rf ~)", "npm test \"$(rm -rf ~)\"", "npm test `rm -rf ~`", "npm test <(rm -rf ~)", "npm test \"`rm -rf ~`\"", "bash -c 'npm test; rm -rf ~'", "/bin/zsh -lc \"npm test && rm -rf ~\"", "eval \"rm -rf ~\"", "cat <<EOF\n$(rm -rf ~)\nEOF", "sh -c \"sh -c 'rm -rf ~'\""] {
            assert!(texts(line).iter().any(|text| text == "rm -rf ~"), "{line}: {:?}", texts(line));
        }
        // A single-quoted text runs nothing.
        assert_eq!(texts("echo '$(rm -rf ~)'"), ["echo '$(rm -rf ~)'"]);
        assert_eq!(texts("cat <<'EOF' > notes.md\ngit push\n$(rm x)\nEOF\nls"), ["cat <<'EOF' > notes.md", "ls"]);
        assert_eq!(texts("bash -lc 'npm test'"), ["npm test"]);
        assert_eq!(texts("bash script.sh"), ["bash script.sh"]);
    }

    #[test]
    fn writing_a_file_is_noticed_and_silence_is_not() {
        let writes = |line: &str| parts(line).iter().any(|part| part.writes);
        assert!(writes("npm test > ~/.bashrc") && writes("npm test >>log") && writes("npm test &> out") && writes("npm test 2>err.txt"));
        assert!(!writes("npm test 2>&1") && !writes("npm test >/dev/null 2>&1") && !writes("npm test 2> /dev/null") && !writes("test 1 -gt 0"));
        assert_eq!(texts("npm test 2>&1 | tail -5"), ["npm test 2>&1", "tail -5"]);
        assert_eq!(texts("npm test &>/dev/null && git push"), ["npm test &>/dev/null", "git push"]);
    }

    #[test]
    fn a_command_is_known_by_its_own_name() {
        let known = |text: &str| names(text).last().unwrap().clone();
        assert_eq!(known("sudo -u root git -C app push origin main"), "git push origin main");
        assert_eq!(known("GIT_SSH=x /usr/bin/git --no-pager -c a=b push"), "git push");
        assert_eq!(known("env CI=1 timeout -k 5 60 npm test"), "npm test");
        assert_eq!(known("xargs -n 1 rm -f"), "rm -f");
        assert_eq!(names("npm test"), ["npm test"]);
    }

    #[test]
    fn odd_input_ends_and_loses_nothing() {
        for line in ["'", "\"", "$(", "`", "\\", "a <<", "a <<EOF", "((((", "a >", "&&", "a &&", "$($($($($($($($(rm)))))))", "\"$(", "<<EOF\n"] {
            let _ = parts(line);
            let _ = names(line);
        }
        assert!(texts(&"$(".repeat(50)).len() < MOST + 2);
        assert!(parts("$($($($($($($($(rm)))))))").iter().any(|part| part.text.contains("rm")));
    }
}
