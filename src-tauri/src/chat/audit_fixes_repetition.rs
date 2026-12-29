#[test]
fn legitimate_shared_html_boilerplate_triggers_early_stream_stop() {
    let mut shared = String::from("<header><h1>Project dashboard</h1></header>\n<table>\n");
    for n in 0..12 {
        shared.push_str(&format!("<tr><td>Required field {n}</td><td>Enter the value for field {n}</td><td>Pending</td></tr>\n"));
    }
    let text = format!("Here are the requested two standalone templates with the same header and fields.\n## First page\n```html\n{shared}</table>\n```\n## Second page\n```html\n{shared}");
    assert!(super::repetition_cut(&text).is_none());
    let row = "| Item | Expected value | Pending confirmation |\n";
    assert!(super::repetition_cut(&row.repeat(80)).is_none());
    let json = format!("{{\"items\":[{}]}}", "{\"same\":true},".repeat(100));
    assert!(super::repetition_cut(&json).is_none());
}
