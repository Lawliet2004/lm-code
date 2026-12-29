//! Deterministic JSON used for hashing and signing.
//!
//! `serde_json` may keep insertion order when another crate enables
//! `preserve_order`, so keys are sorted here instead of relying on the map type.

use serde_json::Value;
use sha2::{Digest, Sha256};

pub fn to_string(value: &Value) -> String {
    let mut out = String::new();
    write(value, &mut out);
    out
}

fn write(value: &Value, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_unstable();
            out.push('{');
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String(key.clone()).to_string());
                out.push(':');
                write(&map[key], out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write(item, out);
            }
            out.push(']');
        }
        other => out.push_str(&other.to_string()),
    }
}

pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes.iter().fold(String::new(), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

pub fn sha256_hex(bytes: impl AsRef<[u8]>) -> String {
    hex(&Sha256::digest(bytes.as_ref()))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn key_order_does_not_change_the_output() {
        let left = super::to_string(&json!({"b":1,"a":{"d":[1,2],"c":"x\"y"}}));
        let right = super::to_string(&serde_json::from_str(r#"{"a":{"c":"x\"y","d":[1,2]},"b":1}"#).unwrap());
        assert_eq!(left, right);
        assert_eq!(left, r#"{"a":{"c":"x\"y","d":[1,2]},"b":1}"#);
    }
}
