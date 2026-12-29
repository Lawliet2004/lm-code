use super::*;
#[test]
fn ordinary_quick_rounds_control_known_templates_without_changing_output_budget() {
    let preferences = crate::store::Preferences {
        model_path: "Qwen3.5-9B-UD-Q4_K_XL.gguf".into(),
        reasoning_mode: crate::store::ReasoningMode::Quick,
        ..Default::default()
    };
    let payload = request_payload(&[], &[], &preferences, false, false);
    assert_eq!(payload["lmcode_reasoning_mode"], "quick");
    assert_eq!(payload["max_tokens"], preferences.max_tokens);
    let thinking = crate::store::Preferences {
        reasoning_mode: crate::store::ReasoningMode::Think,
        ..preferences
    };
    assert_eq!(
        request_payload(&[], &[], &thinking, false, false)["lmcode_reasoning_mode"],
        "think"
    );
}
#[test]
fn older_preferences_default_to_auto_and_unknown_modes_are_rejected() {
    let mut saved = serde_json::to_value(crate::store::Preferences::default()).unwrap();
    saved.as_object_mut().unwrap().remove("reasoningMode");
    assert_eq!(
        serde_json::from_value::<crate::store::Preferences>(saved.clone())
            .unwrap()
            .reasoning_mode,
        crate::store::ReasoningMode::Auto
    );
    saved["reasoningMode"] = json!("turbo");
    assert!(serde_json::from_value::<crate::store::Preferences>(saved).is_err());
}
