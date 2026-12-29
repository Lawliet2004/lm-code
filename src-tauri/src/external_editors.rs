//! Cross-platform detection and detached launching of external code editors / IDEs.

use crate::provider_hub::process::{
    candidate_search_dirs, find_in_dirs, is_executable_file, user_home_dir,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DetectedEditor {
    pub id: String,
    pub name: String,
    pub icon_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LaunchCommand {
    Binary {
        executable: PathBuf,
        args: Vec<String>,
    },
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    MacApp { app_path: PathBuf },
}

#[derive(Clone, Copy, Debug)]
struct EditorSpec {
    id: &'static str,
    name: &'static str,
    binaries: &'static [&'static str],
    desktop_ids: &'static [&'static str],
    desktop_names: &'static [&'static str],
    mac_apps: &'static [&'static str],
    windows_subpaths: &'static [&'static str],
    os_filter: Option<&'static str>,
}

const EDITOR_SPECS: &[EditorSpec] = &[
    EditorSpec {
        id: "vscode",
        name: "VS Code",
        binaries: &["code"],
        desktop_ids: &[
            "com.microsoft.vscode",
            "code",
            "visual-studio-code",
            "com.visualstudio.code",
        ],
        desktop_names: &["visual studio code"],
        mac_apps: &["Visual Studio Code.app"],
        windows_subpaths: &[
            "Programs\\Microsoft VS Code\\Code.exe",
            "Microsoft VS Code\\Code.exe",
            "Programs\\Microsoft VS Code\\bin\\code.cmd",
        ],
        os_filter: None,
    },
    EditorSpec {
        id: "vscode-insiders",
        name: "VS Code Insiders",
        binaries: &["code-insiders"],
        desktop_ids: &[
            "com.microsoft.vscodeinsiders",
            "code-insiders",
            "visual-studio-code-insiders",
        ],
        desktop_names: &[
            "visual studio code - insiders",
            "visual studio code insiders",
        ],
        mac_apps: &["Visual Studio Code - Insiders.app"],
        windows_subpaths: &[
            "Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe",
            "Microsoft VS Code Insiders\\Code - Insiders.exe",
        ],
        os_filter: None,
    },
    EditorSpec {
        id: "vscodium",
        name: "VSCodium",
        binaries: &["codium"],
        desktop_ids: &["com.vscodium.codium", "codium", "vscodium"],
        desktop_names: &["vscodium"],
        mac_apps: &["VSCodium.app"],
        windows_subpaths: &["Programs\\VSCodium\\VSCodium.exe", "VSCodium\\VSCodium.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "cursor",
        name: "Cursor",
        binaries: &["cursor"],
        desktop_ids: &["cursor", "com.todesktop.230313mzl4w4u92"],
        desktop_names: &["cursor"],
        mac_apps: &["Cursor.app"],
        windows_subpaths: &[
            "Programs\\cursor\\Cursor.exe",
            "Programs\\Cursor\\Cursor.exe",
            "Cursor\\Cursor.exe",
        ],
        os_filter: None,
    },
    EditorSpec {
        id: "windsurf",
        name: "Windsurf",
        binaries: &["windsurf"],
        desktop_ids: &["windsurf", "com.exafunction.windsurf"],
        desktop_names: &["windsurf"],
        mac_apps: &["Windsurf.app"],
        windows_subpaths: &["Programs\\Windsurf\\Windsurf.exe", "Windsurf\\Windsurf.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "kiro",
        name: "Kiro",
        binaries: &["kiro"],
        desktop_ids: &["kiro", "dev.kiro.kiro"],
        desktop_names: &["kiro"],
        mac_apps: &["Kiro.app"],
        windows_subpaths: &[
            "Programs\\Kiro\\Kiro.exe",
            "Programs\\kiro\\Kiro.exe",
            "Kiro\\Kiro.exe",
        ],
        os_filter: None,
    },
    EditorSpec {
        id: "zed",
        name: "Zed",
        binaries: &["zed", "zeditor"],
        desktop_ids: &["dev.zed.zed", "zed", "zeditor"],
        desktop_names: &["zed"],
        mac_apps: &["Zed.app", "Zed Preview.app"],
        windows_subpaths: &[
            "Programs\\Zed\\Zed.exe",
            "Programs\\Zed\\zed.exe",
            "Zed\\Zed.exe",
        ],
        os_filter: None,
    },
    EditorSpec {
        id: "trae",
        name: "Trae",
        binaries: &["trae"],
        desktop_ids: &["trae"],
        desktop_names: &["trae"],
        mac_apps: &["Trae.app"],
        windows_subpaths: &["Programs\\Trae\\Trae.exe", "Trae\\Trae.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "void",
        name: "Void",
        binaries: &["void"],
        desktop_ids: &["void", "com.voideditor.void"],
        desktop_names: &["void"],
        mac_apps: &["Void.app"],
        windows_subpaths: &["Programs\\Void\\Void.exe", "Void\\Void.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "positron",
        name: "Positron",
        binaries: &["positron"],
        desktop_ids: &["positron"],
        desktop_names: &["positron"],
        mac_apps: &["Positron.app"],
        windows_subpaths: &["Programs\\Positron\\Positron.exe", "Positron\\Positron.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "pearai",
        name: "PearAI",
        binaries: &["pearai"],
        desktop_ids: &["pearai"],
        desktop_names: &["pearai"],
        mac_apps: &["PearAI.app"],
        windows_subpaths: &["Programs\\PearAI\\PearAI.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "qoder",
        name: "Qoder",
        binaries: &["qoder"],
        desktop_ids: &["qoder"],
        desktop_names: &["qoder"],
        mac_apps: &["Qoder.app"],
        windows_subpaths: &["Programs\\Qoder\\Qoder.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "intellij-idea",
        name: "IntelliJ IDEA",
        binaries: &[
            "idea",
            "idea64",
            "idea.sh",
            "intellij-idea-ultimate",
            "intellij-idea-community",
            "intellij-idea-ce",
        ],
        desktop_ids: &[
            "jetbrains-idea",
            "jetbrains-idea-ce",
            "intellij-idea-ultimate",
            "intellij-idea-community",
            "com.jetbrains.intellij-idea-ultimate",
            "com.jetbrains.intellij-idea-community",
        ],
        desktop_names: &["intellij idea"],
        mac_apps: &[
            "IntelliJ IDEA.app",
            "IntelliJ IDEA CE.app",
            "IntelliJ IDEA Ultimate.app",
            "IntelliJ IDEA Community Edition.app",
        ],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "pycharm",
        name: "PyCharm",
        binaries: &[
            "pycharm",
            "pycharm64",
            "pycharm.sh",
            "pycharm-professional",
            "pycharm-community",
        ],
        desktop_ids: &[
            "jetbrains-pycharm",
            "jetbrains-pycharm-ce",
            "pycharm-professional",
            "pycharm-community",
            "com.jetbrains.pycharm-professional",
            "com.jetbrains.pycharm-community",
        ],
        desktop_names: &["pycharm"],
        mac_apps: &[
            "PyCharm.app",
            "PyCharm CE.app",
            "PyCharm Professional.app",
            "PyCharm Community Edition.app",
        ],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "webstorm",
        name: "WebStorm",
        binaries: &["webstorm", "webstorm64", "webstorm.sh"],
        desktop_ids: &["jetbrains-webstorm", "webstorm", "com.jetbrains.webstorm"],
        desktop_names: &["webstorm"],
        mac_apps: &["WebStorm.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "clion",
        name: "CLion",
        binaries: &["clion", "clion64", "clion.sh"],
        desktop_ids: &["jetbrains-clion", "clion", "com.jetbrains.clion"],
        desktop_names: &["clion"],
        mac_apps: &["CLion.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "goland",
        name: "GoLand",
        binaries: &["goland", "goland64", "goland.sh"],
        desktop_ids: &["jetbrains-goland", "goland", "com.jetbrains.goland"],
        desktop_names: &["goland"],
        mac_apps: &["GoLand.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "rustrover",
        name: "RustRover",
        binaries: &["rustrover", "rustrover64", "rustrover.sh"],
        desktop_ids: &[
            "jetbrains-rustrover",
            "rustrover",
            "com.jetbrains.rustrover",
        ],
        desktop_names: &["rustrover"],
        mac_apps: &["RustRover.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "phpstorm",
        name: "PhpStorm",
        binaries: &["phpstorm", "phpstorm64", "phpstorm.sh"],
        desktop_ids: &["jetbrains-phpstorm", "phpstorm", "com.jetbrains.phpstorm"],
        desktop_names: &["phpstorm"],
        mac_apps: &["PhpStorm.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "rubymine",
        name: "RubyMine",
        binaries: &["rubymine", "rubymine64", "rubymine.sh"],
        desktop_ids: &["jetbrains-rubymine", "rubymine", "com.jetbrains.rubymine"],
        desktop_names: &["rubymine"],
        mac_apps: &["RubyMine.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "rider",
        name: "Rider",
        binaries: &["rider", "rider64", "rider.sh"],
        desktop_ids: &["jetbrains-rider", "rider", "com.jetbrains.rider"],
        desktop_names: &["rider", "jetbrains rider"],
        mac_apps: &["Rider.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "datagrip",
        name: "DataGrip",
        binaries: &["datagrip", "datagrip64", "datagrip.sh"],
        desktop_ids: &["jetbrains-datagrip", "datagrip", "com.jetbrains.datagrip"],
        desktop_names: &["datagrip"],
        mac_apps: &["DataGrip.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "android-studio",
        name: "Android Studio",
        binaries: &["android-studio", "studio"],
        desktop_ids: &[
            "android-studio",
            "jetbrains-studio",
            "com.google.androidstudio",
        ],
        desktop_names: &["android studio"],
        mac_apps: &["Android Studio.app"],
        windows_subpaths: &["Android\\Android Studio\\bin\\studio64.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "fleet",
        name: "Fleet",
        binaries: &["fleet"],
        desktop_ids: &["jetbrains-fleet", "fleet"],
        desktop_names: &["fleet", "jetbrains fleet"],
        mac_apps: &["Fleet.app"],
        windows_subpaths: &["Programs\\Fleet\\Fleet.exe", "Fleet\\Fleet.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "sublime-text",
        name: "Sublime Text",
        binaries: &["subl", "sublime_text"],
        desktop_ids: &["sublime_text", "com.sublimetext.three", "sublime-text"],
        desktop_names: &["sublime text"],
        mac_apps: &["Sublime Text.app"],
        windows_subpaths: &[
            "Sublime Text\\subl.exe",
            "Sublime Text 3\\subl.exe",
            "Sublime Text\\sublime_text.exe",
        ],
        os_filter: None,
    },
    EditorSpec {
        id: "xcode",
        name: "Xcode",
        binaries: &[],
        desktop_ids: &[],
        desktop_names: &[],
        mac_apps: &["Xcode.app"],
        windows_subpaths: &[],
        os_filter: Some("macos"),
    },
    EditorSpec {
        id: "visual-studio",
        name: "Visual Studio",
        binaries: &["devenv"],
        desktop_ids: &[],
        desktop_names: &[],
        mac_apps: &[],
        windows_subpaths: &[],
        os_filter: Some("windows"),
    },
    EditorSpec {
        id: "lapce",
        name: "Lapce",
        binaries: &["lapce"],
        desktop_ids: &["dev.lapce.lapce", "lapce"],
        desktop_names: &["lapce"],
        mac_apps: &["Lapce.app"],
        windows_subpaths: &["Programs\\Lapce\\lapce.exe", "Lapce\\lapce.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "neovide",
        name: "Neovide",
        binaries: &["neovide"],
        desktop_ids: &["neovide"],
        desktop_names: &["neovide"],
        mac_apps: &["Neovide.app"],
        windows_subpaths: &["Programs\\Neovide\\neovide.exe", "Neovide\\neovide.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "nova",
        name: "Nova",
        binaries: &["nova"],
        desktop_ids: &[],
        desktop_names: &[],
        mac_apps: &["Nova.app"],
        windows_subpaths: &[],
        os_filter: Some("macos"),
    },
    EditorSpec {
        id: "eclipse",
        name: "Eclipse",
        binaries: &["eclipse"],
        desktop_ids: &["eclipse", "org.eclipse.java"],
        desktop_names: &["eclipse"],
        mac_apps: &["Eclipse.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "textmate",
        name: "TextMate",
        binaries: &["mate"],
        desktop_ids: &[],
        desktop_names: &[],
        mac_apps: &["TextMate.app"],
        windows_subpaths: &[],
        os_filter: Some("macos"),
    },
    EditorSpec {
        id: "bbedit",
        name: "BBEdit",
        binaries: &["bbedit"],
        desktop_ids: &[],
        desktop_names: &[],
        mac_apps: &["BBEdit.app"],
        windows_subpaths: &[],
        os_filter: Some("macos"),
    },
    EditorSpec {
        id: "pulsar",
        name: "Pulsar",
        binaries: &["pulsar"],
        desktop_ids: &["pulsar", "dev.pulsar_edit.pulsar"],
        desktop_names: &["pulsar"],
        mac_apps: &["Pulsar.app"],
        windows_subpaths: &["Programs\\Pulsar\\Pulsar.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "kdevelop",
        name: "KDevelop",
        binaries: &["kdevelop"],
        desktop_ids: &["org.kde.kdevelop", "kdevelop"],
        desktop_names: &["kdevelop"],
        mac_apps: &[],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "qtcreator",
        name: "Qt Creator",
        binaries: &["qtcreator"],
        desktop_ids: &["org.qt-project.qtcreator", "qtcreator"],
        desktop_names: &["qt creator"],
        mac_apps: &["Qt Creator.app"],
        windows_subpaths: &[],
        os_filter: None,
    },
    EditorSpec {
        id: "geany",
        name: "Geany",
        binaries: &["geany"],
        desktop_ids: &["geany", "org.geany.geany"],
        desktop_names: &["geany"],
        mac_apps: &[],
        windows_subpaths: &["Geany\\bin\\geany.exe"],
        os_filter: None,
    },
    EditorSpec {
        id: "lite-xl",
        name: "Lite XL",
        binaries: &["lite-xl"],
        desktop_ids: &["com.lite_xl.lite_xl", "lite-xl"],
        desktop_names: &["lite xl"],
        mac_apps: &["Lite XL.app"],
        windows_subpaths: &["Lite XL\\lite-xl.exe"],
        os_filter: None,
    },
];

#[derive(Clone, Debug, Default)]
pub(crate) struct DetectionEnv {
    pub search_dirs: Vec<PathBuf>,
    pub desktop_dirs: Vec<PathBuf>,
    pub mac_app_dirs: Vec<PathBuf>,
    pub extra_bin_dirs: Vec<PathBuf>,
    pub windows_roots: Vec<PathBuf>,
}

fn current_os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

fn spec_matches_os(spec: &EditorSpec) -> bool {
    match spec.os_filter {
        None => true,
        Some(target) => target == current_os(),
    }
}

fn push_unique_dir(dirs: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, dir: PathBuf) {
    if dir.as_os_str().is_empty() {
        return;
    }
    if seen.insert(dir.clone()) {
        dirs.push(dir);
    }
}

pub(crate) fn live_detection_env() -> DetectionEnv {
    let mut search_dirs = Vec::new();
    let mut search_seen = HashSet::new();
    for dir in candidate_search_dirs() {
        push_unique_dir(&mut search_dirs, &mut search_seen, dir);
    }

    #[allow(unused_mut)]
    let mut desktop_dirs = Vec::new();
    #[allow(unused_mut)]
    let mut desktop_seen = HashSet::new();
    #[allow(unused_mut)]
    let mut mac_app_dirs = Vec::new();
    #[allow(unused_mut)]
    let mut extra_bin_dirs = Vec::new();
    #[allow(unused_mut)]
    let mut windows_roots = Vec::new();

    if let Some(home) = user_home_dir() {
        #[cfg(target_os = "linux")]
        {
            push_unique_dir(
                &mut search_dirs,
                &mut search_seen,
                home.join(".local/zed.app/bin"),
            );
            push_unique_dir(
                &mut search_dirs,
                &mut search_seen,
                home.join(".local/share/JetBrains/Toolbox/scripts"),
            );
            push_unique_dir(
                &mut search_dirs,
                &mut search_seen,
                home.join(".local/share/flatpak/exports/bin"),
            );
            push_unique_dir(
                &mut desktop_dirs,
                &mut desktop_seen,
                home.join(".local/share/applications"),
            );
            push_unique_dir(
                &mut desktop_dirs,
                &mut desktop_seen,
                home.join(".local/share/flatpak/exports/share/applications"),
            );
        }
        #[cfg(target_os = "macos")]
        {
            mac_app_dirs.push(PathBuf::from("/Applications"));
            mac_app_dirs.push(home.join("Applications"));
            mac_app_dirs.push(home.join("Applications/JetBrains Toolbox"));
        }
        #[cfg(target_os = "windows")]
        {
            let _ = home;
        }
    } else {
        #[cfg(target_os = "macos")]
        mac_app_dirs.push(PathBuf::from("/Applications"));
    }

    #[cfg(target_os = "linux")]
    {
        for dir in ["/snap/bin", "/var/lib/flatpak/exports/bin"] {
            push_unique_dir(&mut search_dirs, &mut search_seen, PathBuf::from(dir));
        }
        for dir in [
            "/usr/local/share/applications",
            "/usr/share/applications",
            "/var/lib/flatpak/exports/share/applications",
            "/var/lib/snapd/desktop/applications",
        ] {
            push_unique_dir(&mut desktop_dirs, &mut desktop_seen, PathBuf::from(dir));
        }
        if let Ok(entries) = std::fs::read_dir("/opt") {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    extra_bin_dirs.push(p.join("bin"));
                    extra_bin_dirs.push(p);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for var in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(val) = std::env::var_os(var) {
                let root = PathBuf::from(val);
                if var == "LOCALAPPDATA" {
                    push_unique_dir(
                        &mut search_dirs,
                        &mut search_seen,
                        root.join("JetBrains\\Toolbox\\scripts"),
                    );
                }
                windows_roots.push(root);
            }
        }
    }

    DetectionEnv {
        search_dirs,
        desktop_dirs,
        mac_app_dirs,
        extra_bin_dirs,
        windows_roots,
    }
}

#[cfg(test)]
pub(crate) fn editor_catalog_ids() -> Vec<&'static str> {
    EDITOR_SPECS.iter().map(|spec| spec.id).collect()
}

fn split_desktop_exec_tokens(raw: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut has_token = false;
    let mut chars = raw.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_single {
            if ch == '\'' {
                in_single = false;
            } else {
                current.push(ch);
            }
            has_token = true;
            continue;
        }
        if in_double {
            if ch == '"' {
                in_double = false;
            } else if ch == '\\' {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            } else {
                current.push(ch);
            }
            has_token = true;
            continue;
        }
        match ch {
            '\'' => {
                in_single = true;
                has_token = true;
            }
            '"' => {
                in_double = true;
                has_token = true;
            }
            '\\' => {
                if let Some(next) = chars.next() {
                    current.push(next);
                    has_token = true;
                }
            }
            c if c.is_whitespace() => {
                if has_token {
                    tokens.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            other => {
                current.push(other);
                has_token = true;
            }
        }
    }
    if has_token {
        tokens.push(current);
    }
    tokens
}

pub(crate) fn parse_desktop_exec(exec_line: &str) -> Option<(String, Vec<String>)> {
    let tokens = split_desktop_exec_tokens(exec_line.trim());
    if tokens.is_empty() {
        return None;
    }
    let mut idx = 0usize;
    if tokens.get(idx).map(|s| s.as_str()) == Some("env") {
        idx += 1;
        while let Some(tok) = tokens.get(idx) {
            if tok.contains('=') && !tok.starts_with('-') && !tok.contains('/') {
                idx += 1;
            } else {
                break;
            }
        }
    }
    let program = tokens.get(idx)?.trim();
    if program.is_empty() {
        return None;
    }
    let rest: Vec<String> = tokens[idx + 1..]
        .iter()
        .filter(|arg| !matches!(arg.as_str(), "%i" | "%c" | "%k"))
        .map(|arg| arg.replace("%%", "%"))
        .collect();
    if rest.iter().any(|arg| arg == "--open-url") {
        return None;
    }
    Some((program.to_string(), rest))
}

pub(crate) fn build_launch_args(template_args: &[String], target: &Path) -> Vec<String> {
    let target_str = target.to_string_lossy();
    let mut replaced_any = false;
    let mut out = Vec::with_capacity(template_args.len() + 1);
    for arg in template_args {
        if matches!(arg.as_str(), "%f" | "%F" | "%u" | "%U") {
            out.push(target_str.to_string());
            replaced_any = true;
        } else if arg.contains("%f")
            || arg.contains("%F")
            || arg.contains("%u")
            || arg.contains("%U")
        {
            let expanded = arg
                .replace("%f", &target_str)
                .replace("%F", &target_str)
                .replace("%u", &target_str)
                .replace("%U", &target_str);
            out.push(expanded);
            replaced_any = true;
        } else {
            out.push(arg.clone());
        }
    }
    if !replaced_any {
        out.push(target_str.to_string());
    }
    out
}

fn resolve_program_path(program: &str, search_dirs: &[PathBuf]) -> Option<PathBuf> {
    let path = Path::new(program);
    if path.is_absolute() || program.contains('/') || program.contains('\\') {
        is_executable_file(path).then(|| path.to_path_buf())
    } else {
        find_in_dirs(program, search_dirs)
    }
}

#[derive(Clone, Debug)]
struct DesktopEntry {
    stem_lower: String,
    name_lower: String,
    executable: PathBuf,
    args: Vec<String>,
}

fn parse_desktop_file(path: &Path, search_dirs: &[PathBuf]) -> Option<DesktopEntry> {
    let stem = path.file_stem()?.to_string_lossy().to_ascii_lowercase();
    let content = std::fs::read_to_string(path).ok()?;
    let mut in_main_section = false;
    let mut entry_type: Option<String> = None;
    let mut no_display = false;
    let mut hidden = false;
    let mut terminal = false;
    let mut name: Option<String> = None;
    let mut try_exec: Option<String> = None;
    let mut exec: Option<String> = None;

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            if line == "[Desktop Entry]" {
                in_main_section = true;
            } else if in_main_section {
                break;
            }
            continue;
        }
        if !in_main_section {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim();
        match key {
            "Type" => entry_type = Some(value.to_string()),
            "NoDisplay" => no_display = value.eq_ignore_ascii_case("true"),
            "Hidden" => hidden = value.eq_ignore_ascii_case("true"),
            "Terminal" => terminal = value.eq_ignore_ascii_case("true"),
            "Name" if name.is_none() => name = Some(value.to_string()),
            "TryExec" => try_exec = Some(value.to_string()),
            "Exec" => exec = Some(value.to_string()),
            _ => {}
        }
    }

    if no_display || hidden || terminal {
        return None;
    }
    if let Some(kind) = entry_type {
        if kind != "Application" {
            return None;
        }
    }
    if let Some(try_path) = try_exec {
        resolve_program_path(&try_path, search_dirs)?;
    }
    let (program, args) = parse_desktop_exec(&exec?)?;
    let executable = resolve_program_path(&program, search_dirs)?;
    let name_lower = name?.to_ascii_lowercase();

    Some(DesktopEntry {
        stem_lower: stem,
        name_lower,
        executable,
        args,
    })
}

fn match_desktop_entry_score(spec: &EditorSpec, entry: &DesktopEntry) -> usize {
    let mut best = 0usize;
    for id in spec.desktop_ids {
        if entry.stem_lower == *id {
            best = best.max(1000 + id.len());
        } else if entry.stem_lower.starts_with(id)
            && matches!(
                entry.stem_lower.as_bytes().get(id.len()),
                Some(b'-') | Some(b'_')
            )
        {
            best = best.max(700 + id.len());
        }
    }
    for name in spec.desktop_names {
        if entry.name_lower == *name {
            best = best.max(900 + name.len());
        } else if entry.name_lower.starts_with(name)
            && matches!(
                entry.name_lower.as_bytes().get(name.len()),
                Some(b' ') | Some(b'-')
            )
        {
            best = best.max(500 + name.len());
        }
    }
    best
}

fn scan_desktop_matches(env: &DetectionEnv) -> HashMap<&'static str, LaunchCommand> {
    let mut matches: HashMap<&'static str, LaunchCommand> = HashMap::new();
    for dir in &env.desktop_dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("desktop"))
            .collect();
        paths.sort();

        for path in paths {
            let Some(entry) = parse_desktop_file(&path, &env.search_dirs) else {
                continue;
            };
            let mut best_spec: Option<&'static EditorSpec> = None;
            let mut best_score = 0usize;
            for spec in EDITOR_SPECS {
                if !spec_matches_os(spec) {
                    continue;
                }
                let score = match_desktop_entry_score(spec, &entry);
                if score > best_score {
                    best_score = score;
                    best_spec = Some(spec);
                }
            }
            if let Some(spec) = best_spec {
                matches
                    .entry(spec.id)
                    .or_insert_with(|| LaunchCommand::Binary {
                        executable: entry.executable,
                        args: entry.args,
                    });
            }
        }
    }
    matches
}

const JETBRAINS_WINDOWS_APPS: &[(&str, &str, &str)] = &[
    ("intellij-idea", "IntelliJ IDEA", "idea64.exe"),
    ("pycharm", "PyCharm", "pycharm64.exe"),
    ("webstorm", "WebStorm", "webstorm64.exe"),
    ("clion", "CLion", "clion64.exe"),
    ("goland", "GoLand", "goland64.exe"),
    ("rustrover", "RustRover", "rustrover64.exe"),
    ("phpstorm", "PhpStorm", "phpstorm64.exe"),
    ("rubymine", "RubyMine", "rubymine64.exe"),
    ("rider", "Rider", "rider64.exe"),
    ("datagrip", "DataGrip", "datagrip64.exe"),
];

fn match_mac_app_score(spec: &EditorSpec, file_name_lower: &str, stem_lower: &str) -> usize {
    let mut best = 0usize;
    for app_name in spec.mac_apps {
        let target = app_name.to_ascii_lowercase();
        if file_name_lower == target {
            best = best.max(1000 + target.len());
        }
    }
    for prefix in spec.desktop_names {
        if stem_lower == *prefix {
            best = best.max(900 + prefix.len());
        } else if stem_lower.starts_with(prefix)
            && matches!(
                stem_lower.as_bytes().get(prefix.len()),
                Some(b' ') | Some(b'-')
            )
        {
            best = best.max(500 + prefix.len());
        }
    }
    best
}

fn scan_mac_app_matches(app_dirs: &[PathBuf]) -> HashMap<&'static str, LaunchCommand> {
    let mut matches: HashMap<&'static str, LaunchCommand> = HashMap::new();
    for dir in app_dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir() && p.extension().and_then(|e| e.to_str()) == Some("app"))
            .collect();
        paths.sort();

        for path in paths {
            let Some(file_name) = path
                .file_name()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
            else {
                continue;
            };
            let Some(stem) = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_ascii_lowercase())
            else {
                continue;
            };
            let mut best_spec: Option<&'static EditorSpec> = None;
            let mut best_score = 0usize;
            for spec in EDITOR_SPECS {
                if !spec_matches_os(spec) {
                    continue;
                }
                let score = match_mac_app_score(spec, &file_name, &stem);
                if score > best_score {
                    best_score = score;
                    best_spec = Some(spec);
                }
            }
            if let Some(spec) = best_spec {
                matches
                    .entry(spec.id)
                    .or_insert(LaunchCommand::MacApp { app_path: path });
            }
        }
    }
    matches
}

fn find_windows_subpath(spec: &EditorSpec, roots: &[PathBuf]) -> Option<PathBuf> {
    for root in roots {
        for sub in spec.windows_subpaths {
            let candidate = root.join(sub);
            if is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    if let Some((_, folder_prefix, exe_name)) = JETBRAINS_WINDOWS_APPS
        .iter()
        .find(|(id, _, _)| *id == spec.id)
    {
        return find_jetbrains_windows_exe(roots, folder_prefix, exe_name);
    }
    None
}

fn find_jetbrains_windows_exe(
    roots: &[PathBuf],
    folder_prefix: &str,
    exe_name: &str,
) -> Option<PathBuf> {
    for root in roots {
        for base in [root.clone(), root.join("JetBrains")] {
            let Ok(entries) = std::fs::read_dir(base) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name();
                if path.is_dir() && name.to_string_lossy().starts_with(folder_prefix) {
                    let candidate = path.join("bin").join(exe_name);
                    if is_executable_file(&candidate) {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    None
}

fn find_spec_binary(spec: &EditorSpec, dirs: &[PathBuf]) -> Option<PathBuf> {
    for bin in spec.binaries {
        if let Some(found) = find_in_dirs(bin, dirs) {
            return Some(found);
        }
    }
    None
}

pub(crate) fn detect_editors_with(env: &DetectionEnv) -> Vec<(DetectedEditor, LaunchCommand)> {
    let mut mac_matches = scan_mac_app_matches(&env.mac_app_dirs);
    let mut desktop_matches = scan_desktop_matches(env);
    let mut combined_dirs = env.search_dirs.clone();
    combined_dirs.extend(env.extra_bin_dirs.iter().cloned());

    let mut result = Vec::new();
    for spec in EDITOR_SPECS {
        if !spec_matches_os(spec) {
            continue;
        }
        let launch = if let Some(bin_path) = find_spec_binary(spec, &env.search_dirs) {
            Some(LaunchCommand::Binary {
                executable: bin_path,
                args: Vec::new(),
            })
        } else if let Some(mac_cmd) = mac_matches.remove(spec.id) {
            Some(mac_cmd)
        } else if let Some(desktop_cmd) = desktop_matches.remove(spec.id) {
            Some(desktop_cmd)
        } else if let Some(win_path) = find_windows_subpath(spec, &env.windows_roots) {
            Some(LaunchCommand::Binary {
                executable: win_path,
                args: Vec::new(),
            })
        } else { find_spec_binary(spec, &combined_dirs).map(|extra_bin| LaunchCommand::Binary {
                executable: extra_bin,
                args: Vec::new(),
            }) };

        if let Some(cmd) = launch {
            result.push((
                DetectedEditor {
                    id: spec.id.to_string(),
                    name: spec.name.to_string(),
                    icon_id: spec.id.to_string(),
                },
                cmd,
            ));
        }
    }
    result
}

pub fn detect_editors_sync() -> Vec<DetectedEditor> {
    let env = live_detection_env();
    detect_editors_with(&env)
        .into_iter()
        .map(|(editor, _)| editor)
        .collect()
}

pub(crate) fn spawn_editor_command(launch: &LaunchCommand, target: &Path) -> Result<(), String> {
    let mut cmd = match launch {
        LaunchCommand::Binary { executable, args } => {
            let mut command = Command::new(executable);
            command.args(build_launch_args(args, target));
            command
        }
        LaunchCommand::MacApp { app_path } => {
            let mut command = Command::new("/usr/bin/open");
            command.arg("-a").arg(app_path).arg(target);
            command
        }
    };

    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP so .cmd/.bat launchers stay silent and detached.
        cmd.creation_flags(0x08000000 | 0x00000200);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not launch editor: {e}"))?;
    // Reap the launcher process asynchronously so Unix launchers do not accumulate as zombies.
    std::thread::Builder::new()
        .name("editor-reaper".into())
        .spawn(move || {
            let _ = child.wait();
        })
        .ok();
    Ok(())
}

fn cached_live_editors(force_refresh: bool) -> Vec<(DetectedEditor, LaunchCommand)> {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<(DetectedEditor, LaunchCommand)>)>>> =
        OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((at, list)) = guard.as_ref() {
                if at.elapsed() < Duration::from_secs(60) {
                    return list.clone();
                }
            }
        }
    }
    let env = live_detection_env();
    let detected = detect_editors_with(&env);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), detected.clone()));
    }
    detected
}

#[tauri::command]
pub async fn detect_editors() -> Result<Vec<DetectedEditor>, String> {
    tokio::task::spawn_blocking(|| {
        cached_live_editors(false)
            .into_iter()
            .map(|(editor, _)| editor)
            .collect()
    })
    .await
    .map_err(|e| format!("Editor detection failed: {e}"))
}

#[tauri::command]
pub async fn open_in_editor(
    state: tauri::State<'_, crate::AppState>,
    editor_id: String,
    path: String,
    root: Option<String>,
) -> Result<(), String> {
    let canonical =
        crate::workspace_ui::resolve_bound_workspace_target(&state, &path, root.as_deref())?;
    let requested_id = editor_id.trim().to_string();
    if requested_id.is_empty() {
        return Err("Select an editor first.".into());
    }

    tokio::task::spawn_blocking(move || {
        let detected = cached_live_editors(false);
        let found = detected
            .into_iter()
            .find(|(editor, _)| editor.id == requested_id);
        if let Some((_, launch)) = found {
            if spawn_editor_command(&launch, &canonical).is_ok() {
                return Ok(());
            }
        }
        // Cache miss or launcher moved/uninstalled: re-probe once before failing.
        let fresh = cached_live_editors(true);
        let (_, launch) = fresh
            .into_iter()
            .find(|(editor, _)| editor.id == requested_id)
            .ok_or_else(|| format!("The selected editor ({requested_id}) is not installed."))?;
        spawn_editor_command(&launch, &canonical)
    })
    .await
    .map_err(|e| format!("Could not open editor: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_executable(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        fs::write(&path, body).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        path
    }

    #[test]
    fn catalog_contains_expected_editors_and_unique_ids() {
        let ids = editor_catalog_ids();
        assert!(!ids.is_empty());
        for expected in [
            "vscode",
            "zed",
            "kiro",
            "intellij-idea",
            "cursor",
            "windsurf",
            "pycharm",
            "webstorm",
            "sublime-text",
        ] {
            assert!(
                ids.contains(&expected),
                "missing expected editor {expected}"
            );
        }
        let unique: std::collections::HashSet<&str> = ids.iter().copied().collect();
        assert_eq!(unique.len(), ids.len(), "duplicate editor ids in catalog");
    }

    #[test]
    fn detects_editors_from_search_dirs_and_deduplicates() {
        let temp = tempfile::tempdir().unwrap();
        let bin1 = temp.path().join("bin1");
        let bin2 = temp.path().join("bin2");
        fs::create_dir_all(&bin1).unwrap();
        fs::create_dir_all(&bin2).unwrap();

        #[cfg(windows)]
        let ext = ".cmd";
        #[cfg(not(windows))]
        let ext = "";

        make_executable(&bin1, &format!("code{ext}"), "#!/bin/sh\n");
        make_executable(&bin2, &format!("code{ext}"), "#!/bin/sh\n");
        make_executable(&bin1, &format!("zed{ext}"), "#!/bin/sh\n");
        make_executable(&bin2, &format!("kiro{ext}"), "#!/bin/sh\n");
        make_executable(&bin2, &format!("idea{ext}"), "#!/bin/sh\n");

        let env = DetectionEnv {
            search_dirs: vec![bin1, bin2],
            ..Default::default()
        };
        let detected = detect_editors_with(&env);
        let ids: Vec<&str> = detected.iter().map(|(e, _)| e.id.as_str()).collect();
        assert_eq!(ids, vec!["vscode", "kiro", "zed", "intellij-idea"]);
        assert_eq!(detected[0].0.name, "VS Code");
        assert_eq!(detected[1].0.name, "Kiro");
        assert_eq!(detected[2].0.name, "Zed");
        assert_eq!(detected[3].0.name, "IntelliJ IDEA");
    }

    #[test]
    fn parse_desktop_exec_handles_quotes_env_and_placeholders() {
        let (prog, args) = parse_desktop_exec(r#""/opt/Kiro/Kiro" --no-sandbox %F"#).unwrap();
        assert_eq!(prog, "/opt/Kiro/Kiro");
        assert_eq!(args, vec!["--no-sandbox", "%F"]);
        assert_eq!(
            build_launch_args(&args, Path::new("/tmp/my workspace")),
            vec!["--no-sandbox", "/tmp/my workspace"]
        );

        let (fp_prog, fp_args) = parse_desktop_exec(
            "env BAMF_DESKTOP_FILE_HINT=foo /usr/bin/flatpak run --file-forwarding com.visualstudio.code @@u %U @@",
        )
        .unwrap();
        assert_eq!(fp_prog, "/usr/bin/flatpak");
        assert_eq!(
            build_launch_args(&fp_args, Path::new("/tmp/repo")),
            vec![
                "run",
                "--file-forwarding",
                "com.visualstudio.code",
                "@@u",
                "/tmp/repo",
                "@@",
            ]
        );

        assert!(parse_desktop_exec("/usr/share/code/code --open-url %U").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn detects_linux_desktop_entries_and_ignores_hidden_terminal_and_url_handlers() {
        let temp = tempfile::tempdir().unwrap();
        let apps = temp.path().join("applications");
        let opt = temp.path().join("opt");
        fs::create_dir_all(&apps).unwrap();
        fs::create_dir_all(&opt).unwrap();

        let kiro_bin = make_executable(&opt, "kiro", "#!/bin/sh\n");
        let idea_bin = make_executable(&opt, "idea.sh", "#!/bin/sh\n");
        let zed_bin = make_executable(&opt, "zed", "#!/bin/sh\n");
        let code_bin = make_executable(&opt, "code", "#!/bin/sh\n");

        fs::write(
            apps.join("com.microsoft.VSCode.UrlHandler.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nNoDisplay=true\nName=VS Code URL\nExec={} --open-url %U\n",
                code_bin.display()
            ),
        )
        .unwrap();
        fs::write(
            apps.join("kiro.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nName=Kiro\nExec=\"{}\" --reuse-window %F\n",
                kiro_bin.display()
            ),
        )
        .unwrap();
        fs::write(
            apps.join("jetbrains-idea-custom.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nName=IntelliJ IDEA Ultimate\nExec={} %f\n",
                idea_bin.display()
            ),
        )
        .unwrap();
        fs::write(
            apps.join("dev.zed.Zed.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nName=Zed\nTryExec={}\nExec={} %U\n\n[Desktop Action NewWorkspace]\nExec={} --new %U\nName=Open a new workspace\n",
                zed_bin.display(),
                zed_bin.display(),
                zed_bin.display()
            ),
        )
        .unwrap();
        fs::write(
            apps.join("stale-cursor.desktop"),
            "[Desktop Entry]\nType=Application\nName=Cursor\nTryExec=/definitely/missing/cursor\nExec=/definitely/missing/cursor %F\n",
        )
        .unwrap();

        let env = DetectionEnv {
            desktop_dirs: vec![apps],
            ..Default::default()
        };
        let detected = detect_editors_with(&env);
        let ids: Vec<&str> = detected.iter().map(|(e, _)| e.id.as_str()).collect();
        assert_eq!(ids, vec!["kiro", "zed", "intellij-idea"]);

        let zed_launch = &detected[1].1;
        assert_eq!(
            zed_launch,
            &LaunchCommand::Binary {
                executable: zed_bin,
                args: vec!["%U".to_string()],
            }
        );
    }

    #[cfg(unix)]
    #[test]
    fn spawns_detected_editor_with_workspace_path_without_shell_interpolation() {
        let temp = tempfile::tempdir().unwrap();
        let bin = temp.path().join("bin");
        let workspace = temp.path().join("my workspace; echo pwned");
        let log = temp.path().join("invoked.txt");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&workspace).unwrap();

        let script = format!("#!/bin/sh\nprintf '%s' \"$1\" > \"{}\"\n", log.display());
        make_executable(&bin, "kiro", &script);

        let env = DetectionEnv {
            search_dirs: vec![bin],
            ..Default::default()
        };
        let detected = detect_editors_with(&env);
        let (_, launch) = detected.into_iter().find(|(e, _)| e.id == "kiro").unwrap();
        spawn_editor_command(&launch, &workspace).unwrap();

        for _ in 0..40 {
            if log.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        assert_eq!(
            fs::read_to_string(&log).unwrap(),
            workspace.to_string_lossy()
        );
    }

    #[test]
    fn vscode_insiders_desktop_entry_does_not_collide_with_vscode() {
        let temp = tempfile::tempdir().unwrap();
        let apps = temp.path().join("applications");
        let opt = temp.path().join("opt");
        fs::create_dir_all(&apps).unwrap();
        fs::create_dir_all(&opt).unwrap();

        let insiders_bin = make_executable(&opt, "code-insiders", "#!/bin/sh\n");
        fs::write(
            apps.join("code-insiders.desktop"),
            format!(
                "[Desktop Entry]\nType=Application\nName=Visual Studio Code - Insiders\nExec={} %F\n",
                insiders_bin.display()
            ),
        )
        .unwrap();

        let env = DetectionEnv {
            desktop_dirs: vec![apps],
            ..Default::default()
        };
        let detected = detect_editors_with(&env);
        let ids: Vec<&str> = detected.iter().map(|(e, _)| e.id.as_str()).collect();
        assert_eq!(ids, vec!["vscode-insiders"]);
    }

    #[test]
    fn mac_app_bundle_matching_prefers_exact_insiders_and_versioned_jetbrains() {
        let temp = tempfile::tempdir().unwrap();
        let apps = temp.path().join("Applications");
        fs::create_dir_all(apps.join("Visual Studio Code - Insiders.app")).unwrap();
        fs::create_dir_all(apps.join("IntelliJ IDEA 2025.1.app")).unwrap();
        fs::create_dir_all(apps.join("Kiro.app")).unwrap();

        let env = DetectionEnv {
            mac_app_dirs: vec![apps],
            ..Default::default()
        };
        let detected = detect_editors_with(&env);
        let ids: Vec<&str> = detected.iter().map(|(e, _)| e.id.as_str()).collect();
        assert_eq!(ids, vec!["vscode-insiders", "kiro", "intellij-idea"]);
    }
}
