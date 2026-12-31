use super::{
    embed::{Encoder, DIM},
    index,
    scope::{Options, Scope},
    Result,
};
use crate::permission_rules::{Action, Effect, Rule, RuleSet};
use std::fs;

pub(super) struct Fake;
impl Encoder for Fake {
    fn offsets(&self, text: &str) -> Result<Vec<(usize, usize)>> {
        Ok(text
            .char_indices()
            .map(|(i, c)| (i, i + c.len_utf8()))
            .collect())
    }
    fn encode(&mut self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        Ok(texts
            .iter()
            .map(|text| {
                let mut v = vec![0.; DIM];
                v[usize::from(text.contains("budget") || text.contains("capacity"))] = 1.;
                v
            })
            .collect())
    }
}
fn policy(action: Action, resource: &str, effect: Effect) -> RuleSet {
    RuleSet {
        rules: vec![Rule {
            action,
            resource: resource.into(),
            effect,
        }],
    }
}
#[test]
fn search_fuses_terms_with_vectors_and_rechecks_the_live_source() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_str().unwrap();
    let mut db = index::open(&dir.path().join("cache.sqlite")).unwrap();
    let mut scope = Scope::open(root, Default::default(), Default::default()).unwrap();
    fs::write(dir.path().join("a.rs"), "fn budget_limit() { /* α */ }").unwrap();
    fs::write(
        dir.path().join("b.ts"),
        "function checkInput() { return true; }",
    )
    .unwrap();
    let first = index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    assert_eq!(first.embedded, 2);
    assert_eq!(
        index::build(&mut db, &mut scope, &mut Fake, |_| Ok(()))
            .unwrap()
            .embedded,
        0
    );
    let v = Fake.encode(&["capacity"]).unwrap();
    let hits = index::query(&db, &mut scope, "capacity", Some(&v[0]))
        .unwrap()
        .hits;
    assert_eq!(
        (hits.len(), hits[0].source, hits[0].path.as_str()),
        (1, "meaning", "a.rs")
    );
    assert_eq!(
        index::query(&db, &mut scope, "budget_limit", Some(&v[0]))
            .unwrap()
            .hits[0]
            .source,
        "both"
    );
    assert_eq!(
        index::query(&db, &mut scope, "input", None).unwrap().hits[0].path,
        "b.ts"
    );
    let mut blocked = Scope::open(
        root,
        Default::default(),
        policy(Action::Path, "a.rs", Effect::Ask),
    )
    .unwrap();
    assert!(index::query(&db, &mut blocked, "capacity", Some(&v[0]))
        .unwrap()
        .hits
        .is_empty());
    fs::write(dir.path().join("a.rs"), "fn replacement() {}").unwrap();
    let stale = index::query(&db, &mut scope, "budget", None).unwrap();
    assert!(stale.partial && stale.hits.is_empty());
    fs::remove_file(dir.path().join("b.ts")).unwrap();
    assert!(index::query(&db, &mut scope, "checkInput", None)
        .unwrap()
        .hits
        .is_empty());
    let edited = index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    assert_eq!((edited.files, edited.embedded, edited.chunks), (1, 1, 1));
    assert!(index::query(&db, &mut scope, "budget", None)
        .unwrap()
        .hits
        .is_empty());
    assert!(!index::query(&db, &mut scope, "replacement", None)
        .unwrap()
        .hits
        .is_empty());
    assert!(index::build(&mut db, &mut scope, &mut Fake, |_| Err("cancel".into())).is_err());
    assert_eq!(
        index::build(&mut db, &mut scope, &mut Fake, |_| Ok(()))
            .unwrap()
            .embedded,
        0
    );
}

#[test]
fn respects_scope_ignores_permissions_and_binary_limits() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    fs::create_dir_all(d.join("src/private")).unwrap();
    fs::write(d.join(".gitignore"), "*.rs\n").unwrap();
    fs::write(d.join("src/.gitignore"), "!keep.rs\n").unwrap();
    for file in [
        "src/keep.rs",
        "src/skip.rs",
        "src/a.ts",
        "src/private/b.ts",
        "root.ts",
        "notes.md",
        "src/.hidden.ts",
    ] {
        fs::write(d.join(file), "sensitive").unwrap()
    }
    fs::write(d.join("src/binary.ts"), [0, 1, 2]).unwrap();
    fs::write(d.join("src/large.ts"), vec![b'x'; 1024 * 1024 + 1]).unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(d.join("root.ts"), d.join("src/link.ts")).unwrap();
        fs::hard_link(d.join("root.ts"), d.join("src/alias.ts")).unwrap();
    }
    let root = d.to_str().unwrap();
    let opts = Options {
        folder: "src".into(),
        exclude: vec!["src/private".into()],
        markdown: false,
    };
    let mut scope = Scope::open(
        root,
        opts.clone(),
        policy(Action::Path, "src/a.ts", Effect::Deny),
    )
    .unwrap();
    let mut db = index::open(&d.join("cache.db")).unwrap();
    let stats = index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    assert_eq!(stats.files, 1);
    assert_eq!(
        index::query(&db, &mut scope, "sensitive", None)
            .unwrap()
            .hits[0]
            .path,
        "src/keep.rs"
    );
    fs::write(d.join("src/.gitignore"), "keep.rs").unwrap();
    let mut changed = Scope::open(root, opts, Default::default()).unwrap();
    assert!(index::query(&db, &mut changed, "sensitive", None)
        .unwrap()
        .hits
        .is_empty());
    assert!(Scope::open(
        root,
        Default::default(),
        policy(Action::Tool, "workspace_read_file", Effect::Ask)
    )
    .is_err());
    assert!(Scope::open(
        root,
        Options {
            folder: "../".into(),
            ..Default::default()
        },
        Default::default()
    )
    .is_err());
}

#[test]
fn markdown_is_explicit_and_long_unicode_lines_have_valid_byte_spans() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_str().unwrap();
    fs::write(
        dir.path().join("notes.md"),
        format!("{} needle", "你".repeat(712)),
    )
    .unwrap();
    let mut db = index::open(&dir.path().join("index")).unwrap();
    let mut disabled = Scope::open(root, Options::default(), Default::default()).unwrap();
    assert_eq!(
        index::build(&mut db, &mut disabled, &mut Fake, |_| Ok(()))
            .unwrap()
            .files,
        0
    );
    let mut scope = Scope::open(
        root,
        Options {
            markdown: true,
            ..Default::default()
        },
        Default::default(),
    )
    .unwrap();
    assert_eq!(
        index::build(&mut db, &mut scope, &mut Fake, |_| Ok(()))
            .unwrap()
            .chunks,
        3
    );
    let r = index::query(&db, &mut scope, "needle", None).unwrap();
    assert_eq!(r.hits[0].line, 1);
    assert!(r.hits[0].excerpt.contains("needle"));
}

#[test]
fn fails_closed_for_incomplete_or_tampered_assets() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!super::assets::present(dir.path()));
    fs::create_dir(dir.path().join("onnx")).unwrap();
    fs::write(dir.path().join("onnx/model_quantized.onnx"), "not a model").unwrap();
    assert!(super::assets::verified(dir.path()).is_err());
}

#[test]
fn rename_updates_paths_and_failed_replacement_preserves_last_complete_file() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_str().unwrap();
    let mut scope = Scope::open(root, Default::default(), Default::default()).unwrap();
    let mut db = index::open(&dir.path().join("cache.db")).unwrap();
    let original = dir.path().join("old.rs");
    let renamed = dir.path().join("new.rs");
    fs::write(&original, "fn original() {}").unwrap();
    index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    fs::rename(&original, &renamed).unwrap();
    let stats = index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    assert_eq!((stats.chunks, stats.embedded), (1, 1));
    assert_eq!(
        index::query(&db, &mut scope, "original", None)
            .unwrap()
            .hits[0]
            .path,
        "new.rs"
    );

    // Simulate SQLITE_FULL using a small page limit, without filling the host disk.
    db.execute_batch("PRAGMA max_page_count=1;").unwrap();
    fs::write(&renamed, "fn replacement() {}\n".repeat(1000)).unwrap();
    assert!(index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).is_err());
    assert!(index::query(&db, &mut scope, "original", None)
        .unwrap()
        .hits
        .is_empty());
    fs::write(&renamed, "fn original() {}").unwrap();
    assert_eq!(
        index::query(&db, &mut scope, "original", None)
            .unwrap()
            .hits
            .len(),
        1
    );
}

#[test]
fn corrupt_cache_and_runtime_failure_are_reported() {
    let dir = tempfile::tempdir().unwrap();
    let cache = dir.path().join("cache.db");
    fs::write(&cache, [1u8; 4096]).unwrap();
    assert!(index::open(&cache).is_err());
    let mut db = index::open(&dir.path().join("clean.db")).unwrap();
    let root = dir.path().to_str().unwrap();
    let mut scope = Scope::open(root, Default::default(), Default::default()).unwrap();
    fs::write(dir.path().join("a.rs"), "fn sample() {}").unwrap();
    struct Broken;
    impl Encoder for Broken {
        fn offsets(&self, _: &str) -> Result<Vec<(usize, usize)>> {
            Err("model unavailable".into())
        }
        fn encode(&mut self, _: &[&str]) -> Result<Vec<Vec<f32>>> {
            unreachable!()
        }
    }
    assert_eq!(
        index::build(&mut db, &mut scope, &mut Broken, |_| Ok(())).unwrap_err(),
        "model unavailable"
    );
}

#[test]
fn changed_files_use_live_lines_and_respect_scope_before_reindex() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_str().unwrap();
    let mut db = index::open(&dir.path().join("cache.sqlite")).unwrap();
    let mut scope = Scope::open(
        root,
        Default::default(),
        policy(Action::Path, "blocked.rs", Effect::Deny),
    )
    .unwrap();
    fs::write(dir.path().join("a.rs"), "fn obsolete() {}").unwrap();
    index::build(&mut db, &mut scope, &mut Fake, |_| Ok(())).unwrap();
    let paths: Vec<String> = vec!["a.rs".into(), "blocked.rs".into(), ".hidden.rs".into()];
    for path in &paths {
        fs::write(dir.path().join(path), "// comment\nfn fresh_name() {}").unwrap();
    }
    let mut result = index::query(&db, &mut scope, "fresh_name", None).unwrap();
    index::include_changes(&db, &mut scope, &mut result, &paths, "fresh_name", "src", 5).unwrap();
    assert!(result.hits.is_empty());
    index::include_changes(&db, &mut scope, &mut result, &paths, "fresh_name", "", 5).unwrap();
    assert!(result.partial);
    assert_eq!(result.hits.len(), 1);
    assert_eq!(result.hits[0].path, "a.rs");
    assert_eq!(result.hits[0].line, 2);
    assert!(result.hits[0].excerpt.contains("fresh_name"));
}
