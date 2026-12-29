use serde_json::json;

#[tokio::test]
async fn catalog_dispatch_honors_capability_kills() {
    let workspace = tempfile::tempdir().unwrap();
    let db_dir = tempfile::tempdir().unwrap();
    let db_path = db_dir.path().join("t.sqlite");
    let store = crate::store::Store::open(&db_path).unwrap();
    std::fs::write(workspace.path().join("note.txt"), "hello").unwrap();
    let config = crate::execution::ExecutionConfig::default();
    let path = workspace.path().to_str().unwrap();
    // While enabled, the public catalog path runs file_read normally.
    let ok = super::run_catalog_and_record(
        &db_path,
        "",
        path,
        config.clone(),
        "c1",
        "file_read",
        json!({"path": "note.txt"}),
    )
    .await
    .unwrap();
    assert!(ok.to_string().contains("hello"), "{ok}");
    // A saved kill rejects the same call before it touches the workspace.
    store
        .save_setting(
            crate::capabilities::DISABLED_KEY,
            &vec!["workspace_files".to_string()],
        )
        .unwrap();
    let error = super::run_catalog_and_record(
        &db_path,
        "",
        path,
        config.clone(),
        "c2",
        "file_read",
        json!({"path": "note.txt"}),
    )
    .await
    .unwrap_err();
    assert!(error.contains("disabled"), "{error}");
    // Corrupt settings fail closed, not open.
    store
        .save_setting(crate::capabilities::DISABLED_KEY, &"corrupt")
        .unwrap();
    assert!(super::run_catalog_and_record(
        &db_path,
        "",
        path,
        config.clone(),
        "c3",
        "file_read",
        json!({"path": "note.txt"})
    )
    .await
    .is_err());
    // Dependency cascade: session_log off gates nothing unrelated here, but
    // local_execution kills deny run_code before an interpreter launches.
    store
        .save_setting(
            crate::capabilities::DISABLED_KEY,
            &vec!["local_execution".to_string()],
        )
        .unwrap();
    let error = super::run_catalog_and_record(
        &db_path,
        "",
        path,
        config,
        "c4",
        "run_code",
        json!({"code": "open('x','w')"}),
    )
    .await
    .unwrap_err();
    assert!(error.contains("disabled"), "{error}");
    assert!(
        !workspace.path().join("x").exists(),
        "killed capability ran a process"
    );
}
