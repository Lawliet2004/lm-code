use super::*;
use lmcode_enterprise_core::bundle::{Signer, BUNDLE_SCHEMA};
use serde_json::json;

const NOW: i64 = 1_000_000;

fn layer(scope: Scope, scope_id: Option<&str>, document: serde_json::Value) -> PolicyLayer {
    PolicyLayer {
        policy_id: "p".into(),
        name: "Company policy".into(),
        version: 2,
        scope,
        scope_id: scope_id.map(Into::into),
        document: PolicyDocument::parse(&document).unwrap(),
    }
}

fn payload(user: Option<&str>, layers: Vec<PolicyLayer>) -> BundlePayload {
    BundlePayload {
        schema: BUNDLE_SCHEMA.into(),
        organization_id: "org".into(),
        organization_name: "Acme".into(),
        user_id: user.map(Into::into),
        device_id: user.map(|_| "device".into()),
        projects: vec![BundleProject {
            id: "payments".into(),
            name: "Payments".into(),
            matchers: vec!["https://git.acme.test/core/payments".into()],
        }],
        revision: 5,
        issued_at: NOW - 10,
        expires_at: i64::MAX,
        layers,
    }
}

fn enrolled(signer: &Signer, payload: &BundlePayload) -> Enrollment {
    Enrollment {
        organization_id: "org".into(),
        organization_name: "Acme".into(),
        server_url: "https://lmcode.test".into(),
        user_id: "user".into(),
        user_name: "Test User".into(),
        user_email: "user@lmcode.test".into(),
        device_id: "device".into(),
        trusted_keys: vec![signer.trusted_key()],
        bundle: Some(signer.sign(payload).unwrap()),
        revision: 5,
        last_sync_at: NOW,
        last_error: None,
        revoked: false,
    }
}

/// Nothing may run: no model on any route, no agent and no tool.
fn assert_locked(snapshot: Option<Snapshot>) -> Condition {
    let snapshot = snapshot.expect("the device must stay managed");
    let rules = snapshot.rules(Some("/work/app"));
    for category in ToolCategory::ALL {
        assert!(rules.policy.category(category).denied(), "{category:?}");
    }
    let document = &rules.policy.layers.first().unwrap().document;
    assert_eq!(document.providers.external_processing, Some(Effect::Deny));
    assert_eq!(document.providers.local_inference, Some(Effect::Deny));
    assert_eq!(document.agents.allowed, Some(vec![]));
    assert_ne!(snapshot.condition, Condition::Current);
    snapshot.condition
}

#[test]
fn only_a_device_without_any_organization_is_personal() {
    assert!(assemble(Loaded::Absent, None, Ok(None), NOW).is_none());
    assert!(current().is_none());
}

#[test]
fn losing_or_damaging_organization_data_locks_the_device() {
    let marker = || {
        Some(Marker {
            organization_id: "org".into(),
            organization_name: "Acme".into(),
        })
    };
    assert_locked(assemble(Loaded::Absent, marker(), Ok(None), NOW));
    assert_locked(assemble(Loaded::Absent, None, Err("damaged".into()), NOW));
    assert_locked(assemble(
        Loaded::Broken("damaged".into()),
        None,
        Ok(None),
        NOW,
    ));

    let (signer, _) = Signer::generate().unwrap();
    let good = enrolled(&signer, &payload(Some("user"), vec![]));
    let current = assemble(Loaded::Absent, marker(), Ok(Some(good.clone())), NOW).unwrap();
    assert_eq!(current.condition, Condition::Current);

    let locked = |change: &dyn Fn(&mut Enrollment)| {
        let mut item = good.clone();
        change(&mut item);
        assert_locked(assemble(Loaded::Absent, marker(), Ok(Some(item)), NOW))
    };
    assert_eq!(locked(&|item| item.revoked = true), Condition::Revoked);
    locked(&|item| item.bundle = None);
    locked(&|item| item.trusted_keys.clear());
    locked(&|item| item.revision = 6);
    locked(&|item| item.user_id = "someone-else".into());
    locked(&|item| item.device_id = "another-device".into());
    locked(&|item| item.bundle.as_mut().unwrap().signature = "AAAA".into());
}

#[test]
fn an_old_policy_blocks_outside_processing_and_keeps_its_own_rules() {
    let (signer, _) = Signer::generate().unwrap();
    let document = json!({"schema":"lmcode.policy/1","offline":{"maxAgeHours":24},
        "tools":{"categories":{"shell":"deny"}}});
    let mut item = enrolled(
        &signer,
        &payload(
            Some("user"),
            vec![layer(Scope::Organization, None, document)],
        ),
    );
    item.last_sync_at = now() - 23 * 3600;
    let fresh = assemble(Loaded::Absent, None, Ok(Some(item.clone())), now()).unwrap();
    let rules = fresh.rules(Some("/work/app"));
    assert!(!rules.expired && rules.policy.category(ToolCategory::Network).allowed());

    item.last_sync_at = now() - 25 * 3600;
    let old = assemble(Loaded::Absent, None, Ok(Some(item)), now()).unwrap();
    let rules = old.rules(Some("/work/app"));
    assert!(rules.expired);
    assert!(rules.policy.category(ToolCategory::Network).denied());
    assert!(rules.policy.category(ToolCategory::Shell).denied());
    // Work on this computer continues under the cached policy.
    assert!(rules.policy.category(ToolCategory::FileRead).allowed());
}

#[test]
fn a_managed_file_applies_without_a_server_and_pins_the_organization() {
    let (signer, _) = Signer::generate().unwrap();
    let document = json!({"schema":"lmcode.policy/1","tools":{"categories":{"mcp":"deny"}}});
    let file = managed::ManagedFile {
        schema: managed::SCHEMA.into(),
        organization_id: "org".into(),
        organization_name: None,
        server_url: None,
        trusted_keys: vec![signer.trusted_key()],
        bundle: Some(
            signer
                .sign(&payload(
                    None,
                    vec![layer(Scope::Organization, None, document)],
                ))
                .unwrap(),
        ),
    };
    let present = |file: managed::ManagedFile| Loaded::Present {
        file: Box::new(file),
        warning: None,
    };
    let alone = assemble(present(file.clone()), None, Ok(None), NOW).unwrap();
    assert_eq!(alone.condition, Condition::Current);
    assert!(alone
        .rules(Some("/x"))
        .policy
        .category(ToolCategory::Mcp)
        .denied());

    // Signing in adds the user's policy. It cannot remove the file's rules.
    let item = enrolled(&signer, &payload(Some("user"), vec![]));
    let both = assemble(present(file.clone()), None, Ok(Some(item.clone())), NOW).unwrap();
    assert_eq!(both.condition, Condition::Current);
    assert!(both
        .rules(Some("/x"))
        .policy
        .category(ToolCategory::Mcp)
        .denied());

    let mut other = item;
    other.organization_id = "other".into();
    assert_locked(assemble(present(file.clone()), None, Ok(Some(other)), NOW));

    let sign_in = managed::ManagedFile {
        bundle: None,
        server_url: Some("https://lmcode.test".into()),
        ..file
    };
    assert_locked(assemble(present(sign_in), None, Ok(None), NOW));
}

#[test]
fn project_rules_follow_the_repository_and_apply_everywhere_when_unknown() {
    let (signer, _) = Signer::generate().unwrap();
    let document = json!({"schema":"lmcode.policy/1","tools":{"categories":{"shell":"deny"}}});
    let item = enrolled(
        &signer,
        &payload(
            Some("user"),
            vec![layer(Scope::Project, Some("payments"), document)],
        ),
    );
    let snapshot = assemble(Loaded::Absent, None, Ok(Some(item)), NOW).unwrap();
    let shell = |folder: Option<&Path>| {
        snapshot
            .rules(folder.map(|path| path.to_str().unwrap()))
            .policy
            .category(ToolCategory::Shell)
            .denied()
    };
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("checkout");
    std::fs::create_dir_all(repository.join(".git/worktrees/side")).unwrap();
    std::fs::create_dir_all(repository.join("src/deep")).unwrap();
    std::fs::write(
        repository.join(".git/config"),
        "[remote \"origin\"]\n\turl = git@git.acme.test:core/payments.git\n",
    )
    .unwrap();
    let side = root.path().join("side");
    std::fs::create_dir_all(&side).unwrap();
    let gitdir = repository.join(".git/worktrees/side");
    std::fs::write(side.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
    std::fs::write(gitdir.join("commondir"), "../..\n").unwrap();
    let plain = root.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();

    assert!(shell(Some(&repository)));
    assert!(shell(Some(&repository.join("src/deep"))));
    assert!(shell(Some(&side)));
    assert!(!shell(Some(&plain)));
    assert!(shell(None));
}
