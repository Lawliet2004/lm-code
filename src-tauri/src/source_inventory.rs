//! Bounded source/build-input inventory shared by impact and verification.
use crate::development_tools as dev;
use serde_json::{json, Value};
pub fn relevant(path: &str) -> bool {
    if path.split('/').any(|p| {
        matches!(
            p,
            "node_modules"
                | "target"
                | "dist"
                | "build"
                | ".git"
                | ".lmcode-transactions"
                | "coverage"
                | "__pycache__"
        )
    }) {
        return false;
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    matches!(
        name,
        "Cargo.toml"
            | "Cargo.lock"
            | "package.json"
            | "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "Makefile"
            | "Dockerfile"
            | "rust-toolchain.toml"
            | "AGENTS.md"
    ) || [
        "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "json", "toml", "yaml", "yml",
        "css", "html", "sql", "py", "pyi", "gd", "godot", "tscn", "tres", "shader", "gdshader",
        "glsl", "vert", "frag", "wgsl", "go", "mod", "sum", "cs", "csproj",
    ]
    .contains(&path.rsplit('.').next().unwrap_or(""))
}
const EXCLUDED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".git",
    ".lmcode-transactions",
    "coverage",
    "__pycache__",
];

fn walk_relevant(
    dir: &cap_std::fs::Dir,
    prefix: &str,
    depth: usize,
    entries_seen: &mut usize,
    paths: &mut Vec<String>,
    warnings: &mut Vec<Value>,
) {
    use cap_fs_ext::DirExt;
    const MAX_DEPTH: usize = 32;
    const MAX_ENTRIES: usize = 20_000;
    const MAX_FILES: usize = 4096;
    if depth > MAX_DEPTH || paths.len() >= MAX_FILES {
        return;
    }
    let Ok(read_dir) = dir.entries() else {
        return;
    };
    for entry in read_dir {
        if paths.len() >= MAX_FILES {
            warnings.push(json!({"reason": "file_limit"}));
            return;
        }
        *entries_seen += 1;
        if *entries_seen > MAX_ENTRIES {
            warnings.push(json!({"reason": "inventory_limit"}));
            return;
        }
        let Ok(entry) = entry else { continue };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.is_empty() || name.contains('\0') {
            continue;
        }
        let Ok(meta) = dir.symlink_metadata(&name) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        if meta.is_dir() {
            if EXCLUDED_DIRS.contains(&name.as_str()) {
                continue;
            }
            if let Ok(child) = dir.open_dir_nofollow(&name) {
                walk_relevant(&child, &rel, depth + 1, entries_seen, paths, warnings);
            }
        } else if meta.is_file() && relevant(&rel) {
            paths.push(rel);
        }
    }
}

pub fn inventory(root: &str) -> Result<Value, String> {
    // Validate workspace root using Workspace::open, then perform a single
    // no-follow pruned directory walk instead of paginating 21 full tree walks.
    let _workspace = crate::workspace::Workspace::open(root)?;
    let dir = cap_std::fs::Dir::open_ambient_dir(root, cap_std::ambient_authority())
        .map_err(|e| format!("Cannot open workspace directory: {e}"))?;
    let mut paths = Vec::new();
    let mut warnings = Vec::new();
    let mut entries_seen = 0usize;
    walk_relevant(&dir, "", 0, &mut entries_seen, &mut paths, &mut warnings);
    paths.sort_unstable();
    paths.dedup();
    let values: Vec<Value> = paths.into_iter().map(Value::String).collect();
    Ok(json!({"paths": values, "warnings": warnings, "complete": warnings.is_empty()}))
}
pub fn snapshot(root: &str, paths: &[Value], allow_absent: bool) -> Result<Value, String> {
    let workspace = crate::workspace::Workspace::open(root)?;
    let mut files = serde_json::Map::new();
    let mut warnings = Vec::new();
    let mut bytes = 0usize;
    for p in paths.iter().take(4096) {
        let p = p.as_str().ok_or("Source path must be text.")?;
        match workspace.language_optional_source(p) {
            Ok(Some(text)) => {
                bytes += text.len();
                if bytes > 64 * 1024 * 1024 {
                    warnings.push(json!({"path":p,"reason":"aggregate_byte_limit"}));
                    break;
                }
                files.insert(p.into(), json!(dev::hash(text.as_bytes())));
            }
            Ok(None) if allow_absent => {
                files.insert(p.into(), Value::Null);
            }
            Ok(None) => warnings.push(json!({"path":p,"reason":"missing"})),
            Err(_) => warnings.push(json!({"path":p,"reason":"unreadable_or_excluded"})),
        }
    }
    if paths.len() > 4096 {
        warnings.push(json!({"reason":"file_limit"}));
    }
    Ok(
        json!({"sha256":dev::hash(serde_json::to_vec(&files).map_err(|e|e.to_string())?.as_slice()),"files":files,"warnings":warnings,"complete":warnings.is_empty(),"scope":"selected_build_inputs"}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inventory_includes_nested_sources_and_manifests_and_excludes_build_outputs() {
        let t = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(t.path().join("src")).unwrap();
        std::fs::create_dir_all(t.path().join("target")).unwrap();
        std::fs::write(t.path().join("src/main.rs"), "fn main(){}").unwrap();
        std::fs::write(t.path().join("Cargo.toml"), "[package]\nname='test'\n").unwrap();
        std::fs::write(t.path().join("target/ignored.rs"), "ignored").unwrap();
        let inventory = inventory(t.path().to_str().unwrap()).unwrap();
        assert_eq!(inventory["complete"], true, "{inventory}");
        assert_eq!(inventory["paths"], json!(["Cargo.toml", "src/main.rs"]));
        let snapshot = snapshot(
            t.path().to_str().unwrap(),
            inventory["paths"].as_array().unwrap(),
            false,
        )
        .unwrap();
        assert_eq!(snapshot["complete"], true);
        assert_eq!(snapshot["files"].as_object().unwrap().len(), 2);
    }
}
