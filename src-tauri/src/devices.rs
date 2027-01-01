//! Phones beside a thread: Android devices and emulators through `adb`, and the iOS
//! simulators of a Mac through `simctl`. Both are the person's own developer tools.
//! Nothing is asked until the Device panel is open, or an API model got the device tools
//! of its thread, which are off unless the person turns them on.
use lmcode_enterprise_core::policy::ToolCategory;
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::process::Command;

#[path = "device_tools.rs"]
pub mod agent;

type R<T> = Result<T, String>;
const QUICK: Duration = Duration::from_secs(20);
const SLOW: Duration = Duration::from_secs(180);
const LARGEST_PICTURE: usize = 40_000_000;

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind { Android, Ios }
#[derive(Clone, PartialEq, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// The serial of `adb`, the ID of a simulator, or the name of an emulator that is off.
    id: String,
    name: String,
    detail: String,
    kind: Kind,
    /// `ready`, `off`, `starting` or `refused`, when the phone has not allowed this computer.
    state: &'static str,
    physical: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Devices { devices: Vec<Device>, android: bool, emulators: bool, ios: bool, problem: Option<String> }

#[derive(Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Action {
    Tap { x: u32, y: u32 },
    Swipe { x: u32, y: u32, to_x: u32, to_y: u32, ms: u32 },
    Text { text: String },
    Key { key: String },
    Rotate { landscape: bool },
    Dark { on: bool },
    Open { url: String },
    Install { path: String },
}

fn sdk(folder: &str, program: &str) -> Option<PathBuf> {
    use crate::provider_hub::process::resolve_binary;
    if let Some(found) = resolve_binary(Some(program), "") {
        return Some(found);
    }
    let named = ["ANDROID_HOME", "ANDROID_SDK_ROOT"].into_iter().filter_map(std::env::var_os).map(PathBuf::from);
    let usual = std::env::home_dir().into_iter().flat_map(|home| [home.join("Android/Sdk"), home.join("Library/Android/sdk"), home.join("AppData/Local/Android/Sdk")]);
    let file = format!("{program}{}", std::env::consts::EXE_SUFFIX);
    named.chain(usual).find_map(|sdk| resolve_binary(None, &sdk.join(folder).join(&file).to_string_lossy()))
}
fn adb() -> R<PathBuf> { sdk("platform-tools", "adb").ok_or_else(|| "Android’s adb was not found. Install the SDK Platform-Tools.".into()) }
fn simctl() -> Option<PathBuf> { cfg!(target_os = "macos").then(|| PathBuf::from("/usr/bin/xcrun")).filter(|path| path.exists()) }

fn command(program: &PathBuf, args: &[&str]) -> Command {
    let mut command = Command::new(program);
    command.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    command
}
async fn run(program: &PathBuf, args: &[&str], limit: Duration) -> R<Vec<u8>> {
    let done = tokio::time::timeout(limit, command(program, args).output()).await.map_err(|_| "The device did not answer in time.")?.map_err(|e| e.to_string())?;
    if done.status.success() {
        return Ok(done.stdout);
    }
    let said = String::from_utf8_lossy(if done.stderr.is_empty() { &done.stdout } else { &done.stderr }).trim().to_string();
    let line = said.lines().rfind(|line| !line.trim().is_empty()).unwrap_or("The device refused this.");
    Err(line.trim_start_matches("adb: ").trim_start_matches("error: ").chars().take(300).collect())
}
async fn text(program: &PathBuf, args: &[&str], limit: Duration) -> R<String> { Ok(String::from_utf8_lossy(&run(program, args, limit).await?).into_owned()) }

/// IDs become arguments, so nothing that reads like an option passes.
fn checked(id: &str) -> R<&str> {
    let fine = !id.is_empty() && id.len() <= 200 && !id.starts_with('-') && id.chars().all(|c| c.is_ascii_alphanumeric() || "._:-[]%".contains(c));
    fine.then_some(id).ok_or_else(|| "This device does not exist.".into())
}
/// The shell of the phone reads these words again.
fn quoted(text: &str) -> String { format!("'{}'", text.replace('\'', r"'\''")) }

fn android_rows(list: &str) -> Vec<Device> {
    list.lines()
        .skip_while(|line| !line.starts_with("List of devices"))
        .skip(1)
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let (id, state) = (words.next()?, words.next()?);
            checked(id).ok()?;
            let model = words.find_map(|word| word.strip_prefix("model:")).unwrap_or(id).replace('_', " ");
            let state = match state { "device" => "ready", "unauthorized" | "no" => "refused", _ => "starting" };
            let physical = !id.starts_with("emulator-");
            Some(Device { id: id.into(), name: model, detail: if physical { "Phone".into() } else { "Emulator".into() }, kind: Kind::Android, state, physical })
        })
        .collect()
}
fn ios_rows(list: &serde_json::Value) -> Vec<Device> {
    let mut all: Vec<Device> = list["devices"].as_object().into_iter().flatten()
        .filter(|(runtime, _)| runtime.contains("iOS"))
        .flat_map(|(runtime, devices)| {
            let system = runtime.rsplit('.').next().unwrap_or_default().replacen('-', " ", 1).replace('-', ".");
            devices.as_array().into_iter().flatten().filter_map(move |one| {
                let id = checked(one["udid"].as_str()?).ok()?;
                let state = match one["state"].as_str()? { "Booted" => "ready", "Shutdown" => "off", _ => "starting" };
                Some(Device { id: id.into(), name: one["name"].as_str()?.into(), detail: system.clone(), kind: Kind::Ios, state, physical: false })
            })
        })
        .collect();
    all.sort_by_key(|one| (one.state != "ready", one.name.clone()));
    all
}

#[tauri::command]
pub async fn device_list() -> R<Devices> {
    crate::enterprise::guard::feature(ToolCategory::Computer)?;
    let mut found = Devices { devices: Vec::new(), android: false, emulators: false, ios: false, problem: None };
    if let Ok(adb) = adb() {
        found.android = true;
        match text(&adb, &["devices", "-l"], QUICK).await {
            Ok(list) => found.devices = android_rows(&list),
            Err(error) => found.problem = Some(error),
        }
        let mut running = Vec::new();
        for device in found.devices.iter_mut().filter(|device| !device.physical && device.state == "ready") {
            if let Ok(said) = text(&adb, &["-s", &device.id, "emu", "avd", "name"], QUICK).await {
                let name = said.lines().next().unwrap_or_default().trim().to_string();
                if !name.is_empty() && name != "OK" {
                    device.name = name.replace('_', " ");
                    running.push(name);
                }
            }
        }
        if let Some(emulator) = sdk("emulator", "emulator") {
            found.emulators = true;
            let names = text(&emulator, &["-list-avds"], QUICK).await.unwrap_or_default();
            found.devices.extend(names.lines().map(str::trim).filter(|name| checked(name).is_ok() && !running.iter().any(|one| one == name)).map(|name| Device {
                id: name.into(), name: name.replace('_', " "), detail: "Emulator".into(), kind: Kind::Android, state: "off", physical: false,
            }));
        }
    }
    if let Some(xcrun) = simctl() {
        if let Ok(list) = run(&xcrun, &["simctl", "list", "devices", "available", "--json"], QUICK).await {
            found.ios = true;
            found.devices.extend(ios_rows(&serde_json::from_slice(&list).unwrap_or_default()));
        }
    }
    Ok(found)
}

#[tauri::command]
pub async fn device_power(id: String, kind: Kind, on: bool) -> R<()> {
    crate::enterprise::guard::feature(ToolCategory::Computer)?;
    let id = checked(&id)?;
    match (kind, on) {
        (Kind::Ios, _) => {
            let xcrun = simctl().ok_or("iOS simulators need a Mac with Xcode.")?;
            run(&xcrun, &["simctl", if on { "boot" } else { "shutdown" }, id], SLOW).await.map(drop)
        }
        (Kind::Android, false) if id.starts_with("emulator-") => run(&adb()?, &["-s", id, "emu", "kill"], QUICK).await.map(drop),
        (Kind::Android, false) => Err("A phone is not turned off from here.".into()),
        (Kind::Android, true) => {
            let emulator = sdk("emulator", "emulator").ok_or("The Android emulator was not found.")?;
            let mut command = command(&emulator, &["-avd", id, "-no-window", "-no-boot-anim"]);
            command.stdout(Stdio::null()).stderr(Stdio::null());
            let mut child = crate::execution::managed_spawn(command).map_err(|e| format!("The emulator did not start: {e}"))?;
            // A wrong setup ends at once. Otherwise it runs until it is turned off or LM Code ends.
            if let Ok(ended) = tokio::time::timeout(Duration::from_secs(3), child.wait()).await {
                return Err(format!("The emulator ended at once{}. Start it in Android Studio to see why.", ended.ok().and_then(|status| status.code()).map(|code| format!(" ({code})")).unwrap_or_default()));
            }
            tauri::async_runtime::spawn(async move { let _ = child.wait().await; });
            Ok(())
        }
    }
}

/// What the screen shows now, as a PNG.
#[tauri::command]
pub async fn device_picture(id: String, kind: Kind) -> R<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(picture(&id, kind).await?))
}
async fn picture(id: &str, kind: Kind) -> R<Vec<u8>> {
    crate::enterprise::guard::feature(ToolCategory::Computer)?;
    let id = checked(id)?;
    let picture = match kind {
        Kind::Android => run(&adb()?, &["-s", id, "exec-out", "screencap", "-p"], QUICK).await?,
        Kind::Ios => run(&simctl().ok_or("iOS simulators need a Mac with Xcode.")?, &["simctl", "io", id, "screenshot", "--type=png", "-"], QUICK).await?,
    };
    // Some phones with several screens write a warning first.
    let start = picture.windows(8).take(2000).position(|part| part == b"\x89PNG\r\n\x1a\n").ok_or("The screen cannot be shown. It may be off or protected.")?;
    if picture.len() > LARGEST_PICTURE {
        return Err("The picture of this screen is too large.".into());
    }
    Ok(picture[start..].to_vec())
}

/// The words for `adb shell`.
fn android_shell(action: &Action) -> R<String> {
    Ok(match action {
        Action::Tap { x, y } => format!("input tap {x} {y}"),
        Action::Swipe { x, y, to_x, to_y, ms } => format!("input swipe {x} {y} {to_x} {to_y} {}", (*ms).clamp(50, 5000)),
        Action::Text { text } => {
            if text.is_empty() || text.len() > 2000 || !text.chars().all(|c| (' '..='~').contains(&c)) {
                return Err("Android’s input tool can only type English letters, numbers and signs.".into());
            }
            // `input` reads %s as a space, also where a person wrote it.
            format!("input text {}", quoted(&text.replace(' ', "%s")))
        }
        Action::Key { key } => {
            let code = match key.as_str() {
                "home" => 3, "back" => 4, "recents" => 187, "enter" => 66, "delete" => 67, "tab" => 61, "escape" => 111,
                "up" => 19, "down" => 20, "left" => 21, "right" => 22, "wake" => 224, "volumeUp" => 24, "volumeDown" => 25,
                _ => return Err("Unknown key.".into()),
            };
            format!("input keyevent {code}")
        }
        Action::Rotate { landscape } => format!("settings put system accelerometer_rotation 0 && settings put system user_rotation {}", u8::from(*landscape)),
        Action::Dark { on } => format!("cmd uimode night {}", if *on { "yes" } else { "no" }),
        Action::Open { url } => format!("am start -a android.intent.action.VIEW -d {}", quoted(&address(url)?)),
        Action::Install { .. } => return Err("Not a shell command.".into()),
    })
}
fn address(url: &str) -> R<String> {
    let parsed = reqwest::Url::parse(url.trim()).map_err(|_| "Enter a whole address, such as http://localhost:3000 or myapp://home.")?;
    if matches!(parsed.scheme(), "file" | "content" | "javascript" | "data" | "intent") || parsed.as_str().len() > 2000 {
        return Err("This kind of address cannot be opened on a device.".into());
    }
    Ok(parsed.to_string())
}
/// The port of an address on this computer, which a phone cannot reach by itself.
fn own_port(url: &str) -> Option<u16> {
    let url = reqwest::Url::parse(url.trim()).ok()?;
    matches!(url.host_str()?, "localhost" | "127.0.0.1").then(|| url.port_or_known_default()).flatten()
}

#[tauri::command]
pub async fn device_do(id: String, kind: Kind, action: Action) -> R<()> {
    crate::enterprise::guard::feature(ToolCategory::Computer)?;
    let id = checked(&id)?;
    if let Action::Install { path } = &action {
        let file = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
        let end = file.extension().and_then(|end| end.to_str()).unwrap_or_default().to_ascii_lowercase();
        let name = file.to_string_lossy().into_owned();
        return match kind {
            Kind::Android if end == "apk" => run(&adb()?, &["-s", id, "install", "-r", &name], SLOW).await.map(drop),
            Kind::Ios if end == "app" => run(&simctl().ok_or("iOS simulators need a Mac with Xcode.")?, &["simctl", "install", id, &name], SLOW).await.map(drop),
            Kind::Android => Err("Choose an .apk file.".into()),
            Kind::Ios => Err("Choose an .app built for the simulator.".into()),
        };
    }
    match kind {
        Kind::Android => {
            let adb = adb()?;
            if let Action::Open { url } = &action {
                if let Some(port) = own_port(url) {
                    let port = format!("tcp:{port}");
                    run(&adb, &["-s", id, "reverse", &port, &port], QUICK).await?;
                }
            }
            run(&adb, &["-s", id, "shell", &android_shell(&action)?], QUICK).await.map(drop)
        }
        Kind::Ios => {
            let xcrun = simctl().ok_or("iOS simulators need a Mac with Xcode.")?;
            match &action {
                Action::Dark { on } => run(&xcrun, &["simctl", "ui", id, "appearance", if *on { "dark" } else { "light" }], QUICK).await.map(drop),
                Action::Open { url } => run(&xcrun, &["simctl", "openurl", id, &address(url)?], QUICK).await.map(drop),
                _ => Err("Apple’s tools cannot tap or type in a simulator. Use the Simulator app for that.".into()),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devices_are_read_from_what_the_tools_print() {
        let list = "* daemon started successfully\nList of devices attached\nemulator-5554          device product:sdk model:sdk_gphone64 device:emu transport_id:1\nR5CT30 unauthorized usb:1-2\n192.168.1.9:5555 device model:Pixel_8\nX9 no permissions; see http\n-rf device\nR7 offline\n\n";
        let rows: Vec<_> = android_rows(list).into_iter().map(|one| (one.id, one.name, one.state, one.physical)).collect();
        assert_eq!(rows, [
            ("emulator-5554".into(), "sdk gphone64".into(), "ready", false),
            ("R5CT30".into(), "R5CT30".into(), "refused", true),
            ("192.168.1.9:5555".into(), "Pixel 8".into(), "ready", true),
            ("X9".into(), "X9".into(), "refused", true),
            ("R7".into(), "R7".to_string(), "starting", true),
        ]);
        let ios = ios_rows(&serde_json::json!({ "devices": {
            "com.apple.CoreSimulator.SimRuntime.iOS-19-1": [{ "udid": "A-1", "name": "iPhone 17", "state": "Shutdown" }, { "udid": "A-2", "name": "iPhone Air", "state": "Booted" }],
            "com.apple.CoreSimulator.SimRuntime.watchOS-12-0": [{ "udid": "W", "name": "Watch", "state": "Booted" }] } }));
        assert_eq!(ios.iter().map(|one| (one.id.as_str(), one.detail.as_str(), one.state)).collect::<Vec<_>>(), [("A-2", "iOS 19.1", "ready"), ("A-1", "iOS 19.1", "off")]);
    }

    #[test]
    fn what_a_person_types_stays_one_word_for_the_phone() {
        let shell = |action: serde_json::Value| android_shell(&serde_json::from_value(action).unwrap());
        assert_eq!(shell(serde_json::json!({ "do": "text", "text": "it's; rm -rf $HOME" })).unwrap(), r"input text 'it'\''s;%srm%s-rf%s$HOME'");
        assert!(shell(serde_json::json!({ "do": "text", "text": "a\nb" })).is_err());
        assert!(shell(serde_json::json!({ "do": "key", "key": "3; reboot" })).is_err());
        assert_eq!(shell(serde_json::json!({ "do": "swipe", "x": 1, "y": 2, "toX": 3, "toY": 4, "ms": 9 })).unwrap(), "input swipe 1 2 3 4 50");
        assert_eq!(shell(serde_json::json!({ "do": "open", "url": "myapp://a/b?c='d'&e=1" })).unwrap().matches("&e").count(), 1);
        assert!(shell(serde_json::json!({ "do": "open", "url": "file:///sdcard/x" })).is_err());
        for id in ["", "-s", "a b", "a;b", "$(x)"] {
            assert!(checked(id).is_err(), "{id}");
        }
        assert_eq!((own_port("http://localhost:3000/x"), own_port("https://example.com"), own_port("http://127.0.0.1")), (Some(3000), None, Some(80)));
    }
}
