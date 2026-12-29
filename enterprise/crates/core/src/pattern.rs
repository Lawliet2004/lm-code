//! Wildcard matching for identifiers, hosts and commands.

/// Match the whole value. `*` matches any run of characters and `?` exactly
/// one. Matching ignores ASCII case: provider, model and host names do.
pub fn matches(pattern: &str, value: &str) -> bool {
    let pattern: Vec<char> = pattern.trim().to_ascii_lowercase().chars().collect();
    let value: Vec<char> = value.trim().to_ascii_lowercase().chars().collect();
    let (mut p, mut v) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while v < value.len() {
        if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, v));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == value[v]) {
            p += 1;
            v += 1;
        } else if let Some((star_p, star_v)) = star {
            p = star_p + 1;
            v = star_v + 1;
            star = Some((star_p, star_v + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

pub fn any(patterns: &[String], value: &str) -> bool {
    patterns.iter().any(|pattern| matches(pattern, value))
}

/// A host pattern covers one host. `*.example.com` covers subdomains only, so
/// an administrator who also wants the apex domain lists it explicitly.
pub fn host(pattern: &str, host: &str) -> bool {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    let pattern = pattern.trim().trim_end_matches('.').to_ascii_lowercase();
    match pattern.strip_prefix("*.") {
        Some(suffix) => host
            .strip_suffix(suffix)
            .is_some_and(|rest| rest.len() > 1 && rest.ends_with('.')),
        None => pattern == "*" || pattern == host,
    }
}

/// The parts of an endpoint that policy cares about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub scheme: String,
    pub host: String,
    pub port: Option<u16>,
    pub path: String,
}

/// Parse an absolute HTTP(S) or WebSocket URL. Credentials in the authority
/// are refused: `https://approved.example@evil.example` must not look approved.
pub fn endpoint(url: &str) -> Option<Endpoint> {
    let (scheme, rest) = url.trim().split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https" | "ws" | "wss") {
        return None;
    }
    let end = rest.find(['/', '?', '#', '\\']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = if let Some(v6) = authority.strip_prefix('[') {
        let (host, after) = v6.split_once(']')?;
        let port = match after.strip_prefix(':') {
            Some(port) => Some(port.parse().ok()?),
            None if after.is_empty() => None,
            None => return None,
        };
        (host, port)
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => (host, Some(port.parse().ok()?)),
            None => (authority, None),
        }
    };
    if host.is_empty() {
        return None;
    }
    let path = tail.split(['?', '#']).next().unwrap_or("").to_string();
    Some(Endpoint {
        scheme,
        host: host.trim_end_matches('.').to_ascii_lowercase(),
        port,
        path,
    })
}

/// Endpoint patterns are `host`, `host:port`, or a URL prefix. A URL prefix
/// also pins the scheme, the port and a whole-segment path prefix.
pub fn endpoint_matches(pattern: &str, url: &str) -> bool {
    let Some(target) = endpoint(url) else {
        return false;
    };
    if let Some(wanted) = pattern.contains("://").then(|| endpoint(pattern)).flatten() {
        let prefix = wanted.path.trim_end_matches('/');
        let path_ok = prefix.is_empty()
            || target.path == prefix
            || target.path.starts_with(&format!("{prefix}/"));
        return wanted.scheme == target.scheme
            && host(&wanted.host, &target.host)
            && effective_port(&wanted) == effective_port(&target)
            && path_ok
            && !target.path.split('/').any(|part| part == "..");
    }
    if pattern.contains("://") {
        return false;
    }
    match pattern.rsplit_once(':') {
        Some((name, port)) if port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty() => {
            host(name, &target.host) && port.parse() == Ok(effective_port(&target))
        }
        _ => host(pattern, &target.host),
    }
}

fn effective_port(endpoint: &Endpoint) -> u16 {
    endpoint
        .port
        .unwrap_or(if matches!(endpoint.scheme.as_str(), "https" | "wss") {
            443
        } else {
            80
        })
}

/// Loopback only. A private address is still another machine.
pub fn is_loopback(url: &str) -> bool {
    endpoint(url).is_some_and(|e| {
        e.host == "localhost"
            || e.host
                .parse::<std::net::IpAddr>()
                .is_ok_and(|ip| ip.is_loopback())
    })
}

/// Bounds and shape for administrator-supplied patterns.
pub fn validate(pattern: &str) -> Result<(), String> {
    if pattern.trim().is_empty() {
        return Err("A pattern cannot be empty.".into());
    }
    if pattern.len() > 512 {
        return Err("A pattern can have at most 512 characters.".into());
    }
    if pattern.chars().any(char::is_control) {
        return Err("A pattern cannot contain control characters.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wildcards_match_the_whole_value() {
        assert!(matches("gpt-5*", "GPT-5.4-mini"));
        assert!(matches("*sonnet*", "claude-sonnet-5-6"));
        assert!(matches("*", ""));
        assert!(matches("a?c", "abc"));
        assert!(!matches("gpt-5", "gpt-5.4"));
        assert!(!matches("a*b", "acbd"));
        assert!(matches("a*b*c", "aXbXbXc"));
    }

    #[test]
    fn host_wildcards_do_not_cover_lookalikes_or_the_apex() {
        assert!(host("*.example.com", "api.example.com"));
        assert!(host("*.example.com", "a.b.example.com"));
        assert!(!host("*.example.com", "example.com"));
        assert!(!host("*.example.com", "evilexample.com"));
        assert!(!host("*.example.com", ".example.com"));
        assert!(!host("example.com", "example.com.evil.net"));
        assert!(host("Example.com.", "example.COM"));
    }

    #[test]
    fn endpoint_patterns_pin_scheme_port_and_path() {
        assert!(endpoint_matches("api.openai.com", "https://api.openai.com/v1"));
        assert!(!endpoint_matches("api.openai.com", "https://api.openai.com@evil.test/v1"));
        assert!(!endpoint_matches("api.openai.com", "https://evil.test/api.openai.com"));
        assert!(!endpoint_matches("api.openai.com", "https://evil.test\\@api.openai.com/"));
        assert!(endpoint_matches("https://ai.corp/v1", "https://ai.corp/v1/chat"));
        assert!(!endpoint_matches("https://ai.corp/v1", "https://ai.corp/v10"));
        assert!(!endpoint_matches("https://ai.corp/v1", "https://ai.corp/v1/../admin"));
        assert!(!endpoint_matches("https://ai.corp", "http://ai.corp"));
        assert!(endpoint_matches("ai.corp:8443", "https://ai.corp:8443/v1"));
        assert!(!endpoint_matches("ai.corp:8443", "https://ai.corp/v1"));
    }

    #[test]
    fn only_real_loopback_is_local() {
        for url in ["http://127.0.0.1:8080", "http://localhost/v1", "http://[::1]:11434"] {
            assert!(is_loopback(url), "{url}");
        }
        for url in ["http://10.0.0.1", "http://localhost.evil.test", "http://127.0.0.1.evil.test", "file:///etc"] {
            assert!(!is_loopback(url), "{url}");
        }
    }
}
