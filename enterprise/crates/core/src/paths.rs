//! Sensitive path matching.

use crate::policy::{Effect, PathGroup, PolicyLayer};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    /// Reading, searching, attaching or sending the content.
    Read,
    Write,
}

impl PathGroup {
    pub const ALL: [PathGroup; 8] = [
        Self::EnvFiles, Self::SshKeys, Self::Certificates, Self::CredentialFiles,
        Self::CloudConfig, Self::TerraformState, Self::DatabaseBackups, Self::SecretDirectories,
    ];

    pub fn label(self) -> &'static str {
        match self {
            Self::EnvFiles => ".env files",
            Self::SshKeys => "SSH keys",
            Self::Certificates => "certificates and keystores",
            Self::CredentialFiles => "credential files",
            Self::CloudConfig => "cloud configuration",
            Self::TerraformState => "Terraform state",
            Self::DatabaseBackups => "database backups",
            Self::SecretDirectories => "secret folders",
        }
    }

    pub fn patterns(self) -> &'static [&'static str] {
        match self {
            Self::EnvFiles => &["**/.env", "**/.env.*", "**/*.env", "**/.envrc"],
            Self::SshKeys => &[
                "**/.ssh", "**/.ssh/**", "**/id_rsa*", "**/id_dsa*", "**/id_ecdsa*",
                "**/id_ed25519*", "**/*.ppk",
            ],
            Self::Certificates => &[
                "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/*.jks", "**/*.keystore",
                "**/*.crt", "**/*.cer", "**/*.der",
            ],
            Self::CredentialFiles => &[
                "**/credentials", "**/credentials.json", "**/.netrc", "**/_netrc", "**/.npmrc",
                "**/.pypirc", "**/.pgpass", "**/.my.cnf", "**/.git-credentials", "**/.htpasswd",
                "**/service-account*.json", "**/*credentials*.json", "**/*.kdbx",
                "**/.docker/config.json", "**/.cargo/credentials.toml",
            ],
            Self::CloudConfig => &[
                "**/.aws/**", "**/.azure/**", "**/.config/gcloud/**", "**/.kube/**",
                "**/kubeconfig", "**/.oci/**", "**/.terraformrc",
            ],
            Self::TerraformState => &[
                "**/*.tfstate", "**/*.tfstate.*", "**/*.tfvars", "**/*.tfvars.json", "**/.terraform/**",
            ],
            Self::DatabaseBackups => &[
                "**/*.dump", "**/*.sql.gz", "**/*.bak", "**/*.sqlite-backup", "**/*.pgdump",
                "**/*dump*.sql", "**/*backup*.sql",
            ],
            Self::SecretDirectories => &[
                "**/secrets/**", "**/.secrets/**", "**/secret/**", "**/private_keys/**", "**/vault/**",
            ],
        }
    }
}

/// Templates that document which variables exist carry no secrets. Denying
/// them would push people to turn the protection off.
const ENV_TEMPLATES: [&str; 5] = [
    ".env.example", ".env.sample", ".env.template", ".env.dist", ".env.defaults",
];

/// One rule that covers a path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    pub layer: usize,
    pub effect: Effect,
    pub rule: String,
    pub what: String,
}

/// Every protection that covers `path`, across all layers.
pub fn protections(layers: &[PolicyLayer], path: &str, access: Access) -> Vec<Match> {
    let mut found = Vec::new();
    for (index, layer) in layers.iter().enumerate() {
        for (group, effect) in &layer.document.files.groups {
            if *effect != Effect::Allow && in_group(*group, path) {
                found.push(Match {
                    layer: index,
                    effect: *effect,
                    rule: "files.groups".into(),
                    what: group.label().into(),
                });
            }
        }
        for rule in &layer.document.files.protected {
            let effect = match access {
                Access::Read => rule.read,
                Access::Write => rule.write,
            };
            if effect != Effect::Allow && glob(&rule.pattern, path) {
                found.push(Match {
                    layer: index,
                    effect,
                    rule: "files.protected".into(),
                    what: format!("files matching {}", rule.pattern),
                });
            }
        }
    }
    found
}

pub fn in_group(group: PathGroup, path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_ascii_lowercase();
    if group == PathGroup::EnvFiles && ENV_TEMPLATES.contains(&name.as_str()) {
        return false;
    }
    if group == PathGroup::SshKeys && name.ends_with(".pub") {
        return false;
    }
    group.patterns().iter().any(|pattern| glob(pattern, path))
}

/// Arguments in a shell command that look like file references. This finds
/// ordinary use (`cat .env`). A shell can always hide a name, so policies that
/// must prevent reads also deny shell commands.
pub fn command_paths(command: &str) -> Vec<String> {
    let mut found: Vec<String> = command
        .split(|c: char| c.is_whitespace() || matches!(c, ';' | '|' | '&' | '<' | '>' | '(' | ')' | '`' | '"' | '\'' | ',' | '{' | '}'))
        .flat_map(|token| {
            // --file=.env and VAR=path keep their value in the same token.
            let value = token.split_once('=').map(|(_, value)| value);
            [Some(token), value]
        })
        .flatten()
        .map(|token| token.trim_start_matches('@').trim_matches(':'))
        .filter(|token| !token.is_empty() && !token.starts_with('-') && token.len() <= 4096)
        .map(str::to_string)
        .collect();
    found.sort_unstable();
    found.dedup();
    found
}

/// Glob over a path. `**` crosses folders, `*` and `?` stay inside one.
/// Case and separator style are ignored so a rule cannot be avoided by
/// spelling. A relative pattern matches at any depth on a folder boundary.
pub fn glob(pattern: &str, path: &str) -> bool {
    let pattern = normalize(pattern);
    let path = normalize(path);
    if pattern.is_empty() || path.is_empty() {
        return false;
    }
    let candidates = |pattern: &str| {
        if full(pattern, &path) {
            return true;
        }
        if pattern.starts_with('/') || pattern.starts_with("**") {
            return false;
        }
        path.match_indices('/').any(|(index, _)| full(pattern, &path[index + 1..]))
    };
    candidates(&pattern)
        || pattern.strip_prefix("**/").is_some_and(|rest| full(rest, &path))
        || pattern.strip_suffix("/**").is_some_and(candidates)
}

/// Lower case, forward slashes, no `.` segments, and `..` resolved in place.
pub fn normalize(path: &str) -> String {
    let unified = path.trim().replace('\\', "/").to_lowercase();
    let absolute = unified.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in unified.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| *last != "..") {
                    parts.pop();
                } else if !absolute {
                    parts.push("..");
                }
            }
            part => parts.push(part),
        }
    }
    format!("{}{}", if absolute { "/" } else { "" }, parts.join("/"))
}

fn full(pattern: &str, path: &str) -> bool {
    fn walk(pattern: &[&str], path: &[&str]) -> bool {
        match pattern.split_first() {
            None => path.is_empty(),
            Some((&"**", rest)) => (0..=path.len()).any(|skip| walk(rest, &path[skip..])),
            Some((segment, rest)) => path
                .split_first()
                .is_some_and(|(first, tail)| crate::pattern::matches(segment, first) && walk(rest, tail)),
        }
    }
    if pattern.starts_with('/') != path.starts_with('/') && !pattern.starts_with("**") {
        return false;
    }
    let split = |value: &str| -> Vec<String> {
        value.split('/').filter(|part| !part.is_empty()).map(str::to_string).collect()
    };
    let (pattern, path) = (split(pattern), split(path));
    // Bounded: administrator patterns with many `**` must not cost much.
    if pattern.iter().filter(|part| *part == "**").count() > 6 || path.len() > 256 {
        return pattern.last().is_some_and(|last| path.last().is_some_and(|name| crate::pattern::matches(last, name)));
    }
    walk(
        &pattern.iter().map(String::as_str).collect::<Vec<_>>(),
        &path.iter().map(String::as_str).collect::<Vec<_>>(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_cover_common_secrets_at_any_depth_and_spelling() {
        for (group, path) in [
            (PathGroup::EnvFiles, ".env"),
            (PathGroup::EnvFiles, "apps/web/.env.production"),
            (PathGroup::EnvFiles, "C:\\work\\app\\.ENV"),
            (PathGroup::EnvFiles, "src/../.env"),
            (PathGroup::SshKeys, "/home/dev/.ssh/config"),
            (PathGroup::SshKeys, "backup/id_ed25519"),
            (PathGroup::Certificates, "deploy/tls/server.KEY"),
            (PathGroup::CredentialFiles, "/home/dev/.docker/config.json"),
            (PathGroup::CloudConfig, "/home/dev/.aws/credentials"),
            (PathGroup::TerraformState, "infra/prod.tfstate.backup"),
            (PathGroup::DatabaseBackups, "db/prod-dump-2026.sql"),
            (PathGroup::SecretDirectories, "k8s/secrets/db.yaml"),
        ] {
            assert!(in_group(group, path), "{group:?} should cover {path}");
        }
    }

    #[test]
    fn ordinary_files_and_templates_stay_usable() {
        for path in ["src/main.rs", "docs/environment.md", ".env.example", "src/env.ts", "keyboard.ts", "id_rsa.pub"] {
            for group in PathGroup::ALL {
                assert!(!in_group(group, path), "{group:?} should not cover {path}");
            }
        }
    }

    #[test]
    fn globs_respect_folder_boundaries() {
        assert!(glob("payroll/**", "apps/payroll/2026/june.csv"));
        assert!(glob("payroll/**", "payroll"));
        assert!(!glob("payroll/**", "apps/not-payroll/june.csv"));
        assert!(glob("/srv/data/**", "/srv/data/a/b"));
        assert!(!glob("/srv/data/**", "srv/data/a"));
        assert!(glob("**/*.sql", "a/b/c.sql"));
        assert!(!glob("*.sql", "a/b/c.sqlite"));
    }

    #[test]
    fn command_arguments_are_checked_as_paths() {
        let paths = command_paths("cat .env && curl -F file=@secrets/key.pem --config=.netrc \"a b\"");
        for wanted in [".env", "secrets/key.pem", ".netrc"] {
            assert!(paths.iter().any(|path| path == wanted), "{wanted} in {paths:?}");
        }
    }
}
