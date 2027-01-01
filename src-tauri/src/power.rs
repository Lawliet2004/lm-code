//! Whether the computer runs on its battery. Background checks slow down then.

/// `None` when there is no battery, or the system does not say.
#[cfg(target_os = "linux")]
fn on_battery() -> Option<bool> {
    from_folder(std::path::Path::new("/sys/class/power_supply"))
}
#[cfg(any(target_os = "linux", test))]
fn from_folder(folder: &std::path::Path) -> Option<bool> {
    let read = |path: std::path::PathBuf| std::fs::read_to_string(path).map(|text| text.trim().to_ascii_lowercase()).unwrap_or_default();
    let (mut plugged, mut battery, mut discharging) = (false, false, false);
    for entry in std::fs::read_dir(folder).ok()?.flatten() {
        let path = entry.path();
        match read(path.join("type")).as_str() {
            "mains" | "usb" => plugged |= read(path.join("online")) == "1",
            // A mouse has a battery as well.
            "battery" if read(path.join("scope")) != "device" => {
                battery = true;
                discharging |= read(path.join("status")) == "discharging";
            }
            _ => {}
        }
    }
    battery.then_some(discharging && !plugged)
}

#[cfg(target_os = "macos")]
fn on_battery() -> Option<bool> {
    let said = std::process::Command::new("/usr/bin/pmset").args(["-g", "batt"]).output().ok()?;
    from_pmset(&String::from_utf8_lossy(&said.stdout))
}
#[cfg(any(target_os = "macos", test))]
fn from_pmset(said: &str) -> Option<bool> {
    said.contains("InternalBattery").then(|| said.contains("'Battery Power'"))
}

#[cfg(windows)]
fn on_battery() -> Option<bool> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.ok()?;
    // 128 means that there is no battery, 255 that Windows does not know.
    (status.BatteryFlag < 128).then_some(status.ACLineStatus == 0)
}

#[tauri::command(async)]
pub fn power_source() -> Option<bool> {
    on_battery()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_computers_own_battery_counts() {
        let temp = tempfile::tempdir().unwrap();
        let put = |name: &str, fields: &[(&str, &str)]| {
            let folder = temp.path().join(name);
            std::fs::create_dir_all(&folder).unwrap();
            for (key, value) in fields {
                std::fs::write(folder.join(key), format!("{value}\n")).unwrap();
            }
        };
        assert_eq!(from_folder(temp.path()), None);
        put("hidpp_battery_0", &[("type", "Battery"), ("scope", "Device"), ("status", "Discharging")]);
        assert_eq!(from_folder(temp.path()), None);
        put("BAT0", &[("type", "Battery"), ("status", "Discharging")]);
        put("AC", &[("type", "Mains"), ("online", "0")]);
        assert_eq!(from_folder(temp.path()), Some(true));
        // Some batteries report it for a moment after the plug is in.
        put("AC", &[("type", "Mains"), ("online", "1")]);
        assert_eq!(from_folder(temp.path()), Some(false));
        assert_eq!(from_folder(&temp.path().join("none")), None);
    }

    #[test]
    fn a_mac_says_what_it_draws_from() {
        assert_eq!(from_pmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t84%; discharging"), Some(true));
        assert_eq!(from_pmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged"), Some(false));
        assert_eq!(from_pmset("Now drawing from 'AC Power'\n"), None);
    }
}
