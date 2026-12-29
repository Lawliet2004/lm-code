//! A fresh view of a grant. Never return cached source text.
use super::{err, Result};
use crate::{
    permission_rules::{RuleSet, SearchPermissions},
    workspace::{valid_path, Workspace},
};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

#[derive(Default, Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub exclude: Vec<String>,
    #[serde(default)]
    pub markdown: bool,
}

pub struct Scope {
    workspace: Workspace,
    policies: Vec<SearchPermissions>,
    ignores: HashMap<String, Gitignore>,
    filter: regex::Regex,
    options: Options,
    notes: bool,
}

pub fn identity(root: &str) -> Result<String> {
    let path = std::fs::canonicalize(root).map_err(err)?;
    let meta = path.metadata().map_err(err)?;
    if !meta.is_dir() {
        return Err("Workspace folder is missing.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(format!("{:?}/{}/{}", path, meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        Ok(format!("{:?}/{:?}", path, meta.created().map_err(err)?))
    }
}

impl Scope {
    pub fn open(root: &str, options: Options, rules: RuleSet) -> Result<Self> {
        Self::with_kind(root, options, rules, false)
    }
    /// A connected notes folder: Markdown only, split by heading.
    pub fn notes(folder: &str, exclude: &[String], rules: RuleSet) -> Result<Self> {
        let options = Options {
            exclude: exclude.to_vec(),
            markdown: true,
            ..Options::default()
        };
        Self::with_kind(folder, options, rules, true)
    }
    pub fn is_notes(&self) -> bool {
        self.notes
    }
    fn with_kind(root: &str, options: Options, rules: RuleSet, notes: bool) -> Result<Self> {
        if !options.folder.is_empty() {
            valid_path(&options.folder, false)?;
        }
        if options.exclude.len() > 64 {
            return Err("Choose up to 64 exclusions.".into());
        }
        for path in &options.exclude {
            valid_path(path, false)?;
        }
        let canonical = std::fs::canonicalize(root).map_err(err)?;
        let mut policies = vec![];
        for name in [
            "workspace_read_file",
            "workspace_search_content",
            "workspace_semantic_search",
        ] {
            if !rules.allows_unattended(name) {
                return Err("Search blocked by tool permissions.".into());
            }
            policies.push(SearchPermissions::with_canonical_root(
                rules.clone(),
                root.into(),
                canonical.clone(),
                name,
            ));
        }
        let prefix = if options.folder.is_empty() {
            String::new()
        } else {
            format!("{}/", regex::escape(&options.folder))
        };
        let md = if options.markdown { "|md" } else { "" };
        let code = "rs|[cm]?[jt]sx?|py|java|kt|go|cpp|cc|c|h|hpp|cs|css|html|rb|swift|php|sh|sql|vue|svelte";
        let types = if notes {
            "md".to_owned()
        } else {
            format!("{code}{md}")
        };
        let filter = regex::Regex::new(&format!(r"^{prefix}.*\.(?i:{types})$")).map_err(err)?;
        Ok(Self {
            workspace: Workspace::open(root)?,
            policies,
            ignores: HashMap::new(),
            filter,
            options,
            notes,
        })
    }
    fn permits(&self, path: &str) -> bool {
        self.policies.iter().all(|p| p.allows(path))
    }
    pub fn paths(&self) -> (Vec<String>, bool) {
        self.workspace.retrieval_paths(
            &self.policies[0],
            Some(&self.filter),
            &self.options.folder,
            &self.options.exclude,
        )
    }

    fn ignored(&mut self, path: &str) -> Result<bool> {
        let parts: Vec<_> = path.split('/').collect();
        if parts.iter().any(|s| {
            s.starts_with('.')
                || matches!(
                    *s,
                    "vendor"
                        | "node_modules"
                        | "dist"
                        | "target"
                        | "build"
                        | "coverage"
                        | "__pycache__"
                )
        }) || self
            .options
            .exclude
            .iter()
            .any(|s| path == s || path.strip_prefix(s).is_some_and(|p| p.starts_with('/')))
        {
            return Ok(true);
        }
        let mut base = String::new();
        let mut ignored = false;
        for depth in 0..parts.len() {
            let rulefile = format!("{base}.gitignore");
            if !self.ignores.contains_key(&rulefile) {
                if !self.permits(&rulefile) {
                    return Err("Ignore rules are inaccessible.".into());
                }
                let mut builder = GitignoreBuilder::new(Path::new(""));
                if let Some(bytes) = self.workspace.retrieval_bytes(&rulefile, 128 * 1024)? {
                    for line in std::str::from_utf8(&bytes).map_err(err)?.lines() {
                        builder.add_line(None, line).map_err(err)?;
                    }
                }
                self.ignores
                    .insert(rulefile.clone(), builder.build().map_err(err)?);
            }
            let matcher = &self.ignores[&rulefile];
            let rel = &path[base.len()..];
            for (i, _) in rel.match_indices('/') {
                if matcher.matched(&rel[..i], true).is_ignore() {
                    return Ok(true);
                }
            }
            let decision = matcher.matched(rel, false);
            if !decision.is_none() {
                ignored = decision.is_ignore();
            }
            base.push_str(parts[depth]);
            base.push('/');
        }
        Ok(ignored)
    }

    pub fn read(&mut self, path: &str) -> Result<Option<String>> {
        valid_path(path, false)?;
        if !self.filter.is_match(path) || !self.permits(path) || self.ignored(path)? {
            return Ok(None);
        }
        self.workspace
            .retrieval_bytes(path, 1024 * 1024)?
            .map(|b| String::from_utf8(b).map_err(err))
            .transpose()
    }
}
