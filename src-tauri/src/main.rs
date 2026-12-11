// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if let Some(code) = tauri_app_lib::voice_agent::try_handle_cli_trigger_args(&args) {
        std::process::exit(code);
    }
    tauri_app_lib::run()
}
