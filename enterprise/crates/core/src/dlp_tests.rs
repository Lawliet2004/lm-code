use super::*;
use crate::policy::{PolicyDocument, Scope};
use serde_json::json;

fn layer(dlp: DlpRules) -> PolicyLayer {
    PolicyLayer {
        policy_id: "p".into(),
        name: "Test".into(),
        version: 1,
        scope: Scope::Organization,
        scope_id: None,
        document: PolicyDocument { dlp, ..Default::default() },
    }
}

fn scanner(action: Action) -> Scanner {
    let detectors = Detector::ALL.iter().map(|detector| (*detector, action)).collect();
    Scanner::new(&[layer(DlpRules { detectors, uninspectable: Some(action), ..Default::default() })]).unwrap()
}

fn found(text: &str) -> Vec<String> {
    scanner(Action::Block).scan(text).detectors()
}

// Synthetic values assembled at run time, so this file never contains a
// string that a secret scanner would report.
fn join(parts: &[&str]) -> String {
    parts.concat()
}

#[test]
fn every_required_kind_of_secret_is_detected() {
    let hex40 = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0";
    let cases: Vec<(&str, String)> = vec![
        ("apiKey", join(&["use sk-", "ant-api03-", "Zk39vQx81LmNopQrStUv"])),
        ("apiKey", join(&["api_key = \"", "f81k2Jd8s0aKq93LmZx1\""])),
        ("accessToken", join(&["gh", "p_", "0123456789abcdefABCDEF0123456789abcdef"])),
        ("accessToken", join(&["eyJ", "hbGciOiJIUzI1NiJ9.eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP"])),
        ("privateKey", join(&["-----BEGIN RSA ", "PRIVATE KEY-----\nMIIEow\n-----END RSA ", "PRIVATE KEY-----"])),
        ("privateKey", join(&["-----BEGIN ", "PRIVATE KEY-----\ntruncated"])),
        ("password", "db.password: hunter2hunter2".into()),
        ("password", r#"{\"password\":\"s3cretValue9\"}"#.into()),
        ("connectionString", "postgres://app:s3cretValue@db.internal:5432/app".into()),
        ("connectionString", "Server=db;Database=x;User Id=sa;Password=s3cretValue;".into()),
        ("cloudCredential", join(&["AKI", "AIOSFODNN7ABCDEFG"])),
        ("cloudCredential", format!("aws_secret_access_key = {hex40}")),
        ("authHeader", "Authorization: Bearer abcdef0123456789".into()),
        ("envSecret", "export DEPLOY_CREDENTIAL=9f8e7d6c5b4a".into()),
        ("email", "ask maria.silva@contoso-corp.com".into()),
        ("phone", "call +44 20 7946 0958".into()),
        ("nationalId", "SSN 536-22-1234".into()),
        ("bankAccount", "GB82 WEST 1234 5698 7654 32".into()),
        ("paymentCard", "card 4111 1111 1111 1111".into()),
    ];
    for (wanted, text) in cases {
        assert!(found(&text).iter().any(|id| id == wanted), "{wanted} not found in {text:?}: {:?}", found(&text));
    }
}

#[test]
fn code_and_documentation_do_not_trigger() {
    for text in [
        "interface Login { password: string; apiKey: string }",
        "API_KEY=${API_KEY}",
        "token = os.environ[\"ACCESS_TOKEN\"]",
        "Authorization: Bearer <your-token>",
        "password = process.env.DB_PASSWORD",
        "git@github.com:acme/app.git and user@example.com",
        "order 1234 5678 9012 3456",
        "commit 3f786850e387550fdab836ed7e6dc881de23001b",
        "postgres://app:${DB_PASSWORD}@db/app",
        "https://example.com/a:b/c",
        "000-12-3456 and 666-12-3456",
        "icon@2x.png",
        "PASSWORD=********",
    ] {
        assert_eq!(found(text), Vec::<String>::new(), "false positive in {text:?}");
    }
}

#[test]
fn encoded_secrets_are_found_and_the_whole_run_is_removed() {
    let secret = "password: hunter2hunter2 for the staging database";
    let encoded = base64::engine::general_purpose::STANDARD.encode(secret);
    let scanner = scanner(Action::Redact);
    let text = format!("payload={encoded} end");
    let report = scanner.scan(&text);
    assert!(report.findings.iter().any(|f| f.encoded && f.detector == "password"), "{report:?}");
    let clean = scanner.redact(&text, &report);
    assert!(!clean.contains(&encoded), "{clean}");
    assert!(clean.ends_with(" end"));
    let percent = "url=postgres%3A%2F%2Fapp%3As3cretValue%40db.internal%2Fapp";
    assert!(!scanner.scan(percent).findings.is_empty());
}

#[test]
fn redaction_keeps_surrounding_text_and_handles_overlap() {
    let scanner = scanner(Action::Redact);
    let text = "é Authorization: Bearer abcdef0123456789, card 4111-1111-1111-1111 ✓";
    let clean = scanner.redact(text, &scanner.scan(text));
    assert_eq!(clean, "é Authorization: Bearer [REDACTED:authHeader], card [REDACTED:paymentCard] ✓");
}

#[test]
fn json_bodies_are_redacted_in_place_and_opaque_parts_are_reported() {
    let scanner = scanner(Action::Redact);
    let mut body = json!({
        "model": "m",
        "messages": [
            {"role": "user", "content": [
                {"type": "text", "text": "db password: hunter2hunter2"},
                {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo="}}
            ]},
            {"role": "assistant", "tool_calls": [{"function": {"arguments": "{\"password\":\"s3cretValue9\"}"}}]}
        ]
    });
    let report = scanner.scan_json(&mut body);
    let text = body.to_string();
    assert!(!text.contains("hunter2") && !text.contains("s3cretValue9"), "{text}");
    assert_eq!(report.opaque[0].kind, "image");
    assert_eq!(report.findings.len(), 2);
    assert_eq!(report.action, Action::Redact);
}

#[test]
fn files_hidden_in_base64_fields_are_not_treated_as_clean_text() {
    let scanner = scanner(Action::Block);
    let mut zip = b"PK\x03\x04".to_vec();
    zip.extend(std::iter::repeat_n(7u8, 400));
    let mut body = json!({"file_data": base64::engine::general_purpose::STANDARD.encode(&zip)});
    let report = scanner.scan_json(&mut body);
    assert_eq!((report.action, report.opaque[0].kind.as_str()), (Action::Block, "archive"));
    let text_file = base64::engine::general_purpose::STANDARD.encode(format!("{}password: hunter2hunter2", "x ".repeat(200)));
    assert_eq!(scanner.scan_json(&mut json!({"data": text_file})).detectors(), ["password"]);
}

#[test]
fn provider_state_is_returned_unchanged() {
    let blob = base64::engine::general_purpose::STANDARD.encode(vec![0u8; 2000]);
    let mut body = json!({"encrypted_content": blob, "signature": blob});
    let before = body.clone();
    let report = scanner(Action::Block).scan_json(&mut body);
    assert_eq!((report.action, body), (Action::Allow, before));
}

#[test]
fn oversized_and_binary_content_uses_the_uninspectable_action() {
    let rules = DlpRules { max_inspect_bytes: Some(1024), uninspectable: Some(Action::RequireApproval), ..Default::default() };
    let scanner = Scanner::new(&[layer(rules)]).unwrap();
    let report = scanner.scan(&"a ".repeat(1000));
    assert_eq!((report.action, report.opaque[0].kind.as_str()), (Action::RequireApproval, "oversized"));
    assert_eq!(scanner.scan_bytes(&[1, 0, 2]).opaque[0].kind, "binary");
    assert_eq!(scanner.scan_bytes(b"%PDF-1.7 x").opaque[0].kind, "document");
}

#[test]
fn the_strictest_layer_sets_the_action_and_custom_rules_apply() {
    let warn = layer(DlpRules { detectors: [(Detector::Password, Action::Warn)].into(), ..Default::default() });
    let block = layer(DlpRules {
        detectors: [(Detector::Password, Action::Block)].into(),
        patterns: vec![CustomPattern { id: "ticket".into(), pattern: r"\bACME-\d{4}\b".into(), action: Action::Redact }],
        project_identifiers: vec![Marker { id: "bluebird".into(), text: "Project Bluebird".into(), action: Action::Block }],
        ..Default::default()
    });
    let scanner = Scanner::new(&[warn, block]).unwrap();
    let report = scanner.scan("password: hunter2hunter2");
    assert_eq!((report.action, report.findings[0].layer), (Action::Block, 1));
    assert_eq!(scanner.scan("see ACME-1234").detectors(), ["custom:ticket"]);
    assert_eq!(scanner.scan("status of project bluebird").detectors(), ["project:bluebird"]);
    assert!(Scanner::new(&[]).unwrap().is_idle());
}

#[test]
fn reports_never_contain_the_matched_text() {
    let scanner = scanner(Action::Block);
    let report = scanner.scan("password: hunter2hunter2");
    let text = format!("{} {}", serde_json::to_string(&report).unwrap(), report.describe());
    assert!(!text.contains("hunter2"), "{text}");
    assert_eq!(report.describe(), "a password");
}

#[test]
fn invalid_custom_rules_are_rejected() {
    let rules = DlpRules {
        patterns: vec![
            CustomPattern { id: "bad".into(), pattern: "(abc".into(), action: Action::Block },
            CustomPattern { id: "all".into(), pattern: "x*y*z*".into(), action: Action::Block },
            CustomPattern { id: "all".into(), pattern: "abc".into(), action: Action::Block },
        ],
        ..Default::default()
    };
    assert_eq!(rules.validate().len(), 3);
}
