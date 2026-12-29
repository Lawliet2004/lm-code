use super::quick_omits_harness;
#[test]
fn quick_keeps_controls_the_prompt_asks_for() {
    assert!(quick_omits_harness("subagent", "What is 2 + 2?"));
    assert!(!quick_omits_harness("file_search", "What is 2 + 2?"));
    assert!(!quick_omits_harness(
        "memory_recall",
        "Recall my saved preferences"
    ));
}
