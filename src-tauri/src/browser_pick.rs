//! Points at elements of a page in the browser panel and brings back what they
//! are: the selector, the component and file that made them, their look and text.
use crate::inspector_browser as browser;
use serde_json::Value;
use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const PICK: &str = include_str!("browser_pick.js");
/// `0` while the person is still looking, `null` when the page knows nothing of it.
const TAKE: &str = "(function(){var k=Symbol.for('lmcode.pick'),p=window[k];if(!p)return null;if(p.answer===undefined)return 0;delete window[k];return p.answer})()";
const END: &str = "(function(){var k=Symbol.for('lmcode.pick'),p=window[k];if(p){p.stop();delete window[k]}})()";
const LONGEST: Duration = Duration::from_secs(180);
static TURN: AtomicU64 = AtomicU64::new(0);

/// A page can answer anything. Only what is known is passed on, and never too much.
fn checked(answer: &Value) -> Vec<Value> {
    fn short(value: &Value, most: usize) -> Value {
        Value::String(value.as_str().unwrap_or_default().chars().filter(|c| !c.is_control()).take(most).collect())
    }
    let box_of = |value: &Value| {
        let mut out = serde_json::Map::new();
        for side in ["x", "y", "width", "height"] {
            out.insert(side.into(), value[side].as_f64().filter(|n| n.abs() < 1e6).unwrap_or(0.0).into());
        }
        Value::Object(out)
    };
    answer.as_array().into_iter().flatten().take(5).map(|one| {
        let mut out = serde_json::Map::new();
        for (field, most) in [("tag", 60), ("name", 80), ("selector", 400), ("text", 240), ("role", 40), ("label", 160), ("source", 400), ("html", 1600)] {
            out.insert(field.into(), short(&one[field], most));
        }
        out.insert("components".into(), one["components"].as_array().into_iter().flatten().take(5).map(|name| short(name, 100)).collect());
        out.insert("styles".into(), Value::Object(one["styles"].as_object().into_iter().flatten().filter(|(name, _)| name.len() < 40 && name.bytes().all(|c| c.is_ascii_lowercase() || c == b'-')).take(20).map(|(name, value)| (name.clone(), short(value, 160))).collect()));
        out.insert("box".into(), box_of(&one["box"]));
        out.insert("view".into(), box_of(&one["view"]));
        Value::Object(out)
    }).collect()
}

/// Waits until elements are chosen. Nothing chosen is an empty list, also when `cancel` ends it.
#[tauri::command]
pub async fn browser_pick(app: AppHandle, label: String, cancel: Option<bool>) -> Result<Vec<Value>, String> {
    let turn = TURN.fetch_add(1, Ordering::AcqRel) + 1;
    if cancel == Some(true) {
        let _ = browser::ask_page(&app, &label, END).await;
        return Ok(Vec::new());
    }
    let begun = Instant::now();
    browser::ask_page(&app, &label, PICK).await?;
    // Escape and the arrow keys belong to the page now.
    if let Some(view) = browser::view_of(&app, &label) {
        let _ = view.set_focus();
    }
    while TURN.load(Ordering::Acquire) == turn && begun.elapsed() < LONGEST {
        tokio::time::sleep(Duration::from_millis(110)).await;
        match browser::ask_page(&app, &label, TAKE).await {
            Ok(Value::Null) => browser::ask_page(&app, &label, PICK).await.map(|_| ())?,
            Ok(answer) if answer.is_array() => {
                // The window around the page has a view of the same name.
                if let Some(main) = browser::view_of(&app, &label).and_then(|view| app.get_webview(view.window().label())) {
                    let _ = main.set_focus();
                }
                return Ok(checked(&answer));
            }
            Ok(_) => {}
            Err(error) if browser::view_of(&app, &label).is_none() => return Err(error),
            Err(_) => {}
        }
    }
    let _ = browser::ask_page(&app, &label, END).await;
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_page_cannot_answer_with_more_than_was_asked() {
        let long = "x".repeat(9000);
        let list = checked(&json!([{"tag":"button","selector":"#pay\u{0007}","html":long,"components":["Pay",7,"Cart"],"source":"src/Pay.tsx:4","styles":{"color":"red","evil\nname":"x"},"box":{"x":1,"y":2,"width":3e9,"height":4},"other":"x"},{},{},{},{},{}]));
        assert_eq!(list.len(), 5);
        assert_eq!(list[0]["html"].as_str().unwrap().len(), 1600);
        assert_eq!((&list[0]["selector"], &list[0]["components"], &list[0]["styles"]), (&json!("#pay"), &json!(["Pay", "", "Cart"]), &json!({"color":"red"})));
        assert_eq!((&list[0]["box"]["width"], list[0].get("other")), (&json!(0.0), None));
        assert!(checked(&json!("text")).is_empty() && checked(&json!([])).is_empty());
    }
}
