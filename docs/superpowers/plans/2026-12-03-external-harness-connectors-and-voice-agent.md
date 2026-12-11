# External Harness Connectors & Background Voice Agent Implementation Plan

> **For agentic workers:** Execute this plan task-by-task in order, verifying each unit with targeted Rust (`cargo test --lib`) and frontend (`npx vitest run`, `npm run typecheck`) checks before moving to the next task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn LocalLM into a T3 Code-style connector host for official external CLI harnesses (Claude Code, OpenAI Codex/ChatGPT, Google Gemini CLI) paired with a background-capable, hotkey-triggered Voice Agent (ChatGPT/Revoice style) that works even when the main window is hidden.

**Architecture:** A Rust connector engine (`external_harnesses.rs`) spawns official CLI subprocesses in streaming JSONL mode, maps their events directly onto LocalLM's existing `Channel<ChatEvent>` + SQLite message/run persistence, and preserves per-conversation external session IDs while bypassing LocalLM's native inference runtime. A deterministic local desktop action dispatcher (`desktop_actions.rs`) handles fast safe intents (opening YouTube/URLs, launching apps, switching harnesses, window visibility), while a background voice coordinator (`voice_agent.rs` + `tray.rs`) manages system tray hide-on-close, a `<5 ms` Unix-socket / single-instance hotkey trigger (`--voice-toggle`), native PipeWire/ALSA audio capture with RMS silence VAD, pluggable STT/TTS, desktop notifications, and full React settings & live voice HUD controls.

**Tech Stack:** Rust (`tauri` 2 with `tray-icon`, `tokio`, `serde`, `reqwest`, `rusqlite`, `process-wrap`, `image`), React 19 + TypeScript + Vitest + `@testing-library/react`, Linux Wayland/KDE Plasma 6 (`pw-record`/`arecord`, `spd-say`, `notify-send`, `xdg-open`, `gtk-launch`, `kwriteconfig6`), cross-platform macOS/Windows fallbacks.

## Global Constraints

- **Account safety:** Only invoke official CLI binaries (`claude`, `codex`, `gemini`) or official user-configured API endpoints. Never scrape consumer web sessions, never extract private Antigravity/Claude/ChatGPT OAuth tokens, and never spoof official client credentials.
- **No new external dependencies:** Use only crates already cached in `src-tauri/Cargo.lock` (`tauri` `tray-icon`, `image`, `tokio`, `reqwest`, `process-wrap`) and npm packages already in `package.json`.
- **Zero regressions to native harness:** Default `ExternalHarnessConfig.default_harness` starts as `Native` until the user selects an external harness so all existing native-runtime tests pass unchanged.
- **IPC contract invariant:** Every `invoke('<name>', ...)` added to `src/lib/api.ts` must be registered in `src-tauri/src/lib.rs`'s `generate_handler![...]` list so `tool_contract_regressions::every_frontend_invoke_resolves_to_a_registered_command` passes.
- **Removed homepage control rule:** Do not add any response-presentation selector (`Default (auto)` / Auto / Text / Visual) to the homepage or chat composer.
- **Semantic styling invariant:** All new CSS uses variables from `src/tokens.css`; zero hardcoded color literals in components or stylesheets.
- **Working tree preservation:** Never reset, stash, or clean pre-existing uncommitted work in the repository.

## Review Focus

1. **Shell/command injection via spoken transcripts or URLs:** Voice transcripts like `"open https://example.com; rm -rf ~"` or `"launch foo && touch /tmp/pwn"` must never be executed through a shell; URLs must allow only `http://`/`https://` and app launches must resolve strictly against allowlisted `.desktop` entries, aliases, or bare validated executable names.
2. **Orphaned CLI subprocesses on cancel or exit:** Cancelling a turn (`cancel_generation`) or quitting LocalLM from the tray must terminate the entire spawned `claude`/`codex`/`gemini` or audio recorder/TTS process tree cleanly with no lingering background processes.
3. **Malformed or partial JSONL / non-JSON CLI stderr:** External CLIs frequently print ANSI banners, warnings, or partial JSON frames; parsers must never panic, must surface stderr cleanly on non-zero exit, and must preserve any streamed text when a turn fails mid-flight.
4. **Partial `api` mocks in existing frontend tests:** `App.tsx` and `Chat.tsx` must guard optional new `api.*` helpers with `typeof api.foo === 'function'` so existing Vitest suites with minimal `api` mocks remain green.
5. **Wayland global hotkey reliability & headless background wake:** On KDE Wayland, closing the window must hide to tray when background mode is on, and triggering `locallm --voice-toggle` (or writing to `$XDG_RUNTIME_DIR/locallm-voice.sock`) must start/stop voice capture without popping open the main window.

---

## File Structure

### Backend (`src-tauri/src/`)
- **Create `src-tauri/src/external_harnesses.rs`**: Harness types (`HarnessKind`, `HarnessConnectorSettings`, `ExternalHarnessConfig`, `HarnessDetectionStatus`, `HarnessTestResult`), PATH/common-dir CLI resolution, read-only auth detection, command builders for `claude`/`codex`/`gemini`, streaming JSONL parsers for all 3 CLIs, child process runner (`run_external_harness_turn`), SQLite config & session-ID persistence, and Tauri commands.
- **Create `src-tauri/src/desktop_actions.rs`**: Safe voice intent parser (`DesktopIntent`), curated site/search URL builder, `.desktop` + alias app resolver, non-shell `open_url` and `launch_app` executors, and comprehensive parser/safety unit tests.
- **Create `src-tauri/src/voice_agent.rs`**: `VoiceAgentConfig`, `VoiceStateSnapshot`, `VoicePhase`, `VoiceDiagnostics`, `VoiceShortcutInstallResult`, native PCM WAV encoder + RMS silence VAD detector, PipeWire/ALSA/ffmpeg capture controller, pluggable STT (`local-whisper`, `openai-whisper`, `gemini-audio`, `custom-command`, `browser`) and TTS (`system`, `openai-tts`, `browser`, `off`), markdown-to-speech summarizer, `notify-send` desktop notifications, Unix domain socket trigger daemon (`$XDG_RUNTIME_DIR/locallm-voice.sock`), KDE Plasma 6 / desktop shortcut installer, and Tauri commands.
- **Create `src-tauri/src/tray.rs`**: Tauri v2 system tray setup (RGBA icon via `image` crate), dynamic tray menu (`Talk now`, `Show LocalLM`, harness switcher, `Quit LocalLM`), hide-to-tray close handler, and clean app exit flag.
- **Modify `src-tauri/Cargo.toml`**: Add `"tray-icon"` feature to `tauri`.
- **Modify `src-tauri/src/main.rs`**: Fast-path CLI flag dispatcher (`--voice-toggle`, `--voice-start`, `--voice-stop`, `--voice-prompt`, `--voice-status`) over the Unix socket before GUI startup.
- **Modify `src-tauri/src/lib.rs`**: Register modules, add `voice_agent` & `quitting` fields to `AppState`, handle `--voice-*` flags in `tauri_plugin_single_instance`, start tray + voice socket listener + window close-to-tray hook in `setup`, clean up voice/external processes on `RunEvent::Exit`, and register all new commands in `generate_handler![]`.
- **Modify `src-tauri/src/chat.rs`**: Intercept `send_message_with_pending` when the conversation's effective harness is external (`ClaudeCode` / `Codex` / `GeminiCli`), routing straight to `external_harnesses::run_external_harness_turn`, and expose a reusable internal helper for background voice turns.
- **Modify `src-tauri/src/test_support.rs`**: Initialize new `AppState` fields for Rust integration tests.

### Frontend (`src/`)
- **Modify `src/lib/types.ts`**: Add TypeScript interfaces for external harnesses and voice agent.
- **Modify `src/lib/api.ts`**: Add IPC invoke wrappers and `onVoiceState` event listener.
- **Create `src/components/HarnessConnectorsSettings.tsx`**: T3 Code-style external harness management page (Claude Code, Codex/ChatGPT, Gemini CLI, LocalLM Native) with auto-detect, test, default selection, model/approval/path configuration, and session reset.
- **Create `src/components/VoiceAgentSettings.tsx`**: Background Voice Agent configuration page (background tray mode, hotkey + one-click Linux/KDE shortcut installer, STT/TTS backends, desktop quick actions + custom app aliases, live diagnostics, interactive test console).
- **Create `src/components/VoiceOrb.tsx`**: Compact live voice status pill/HUD displaying audio level meter, active harness, transcript, spoken reply preview, and one-click Talk/Stop toggle.
- **Create `src/voice-harnesses.css`**: Styles for Harness Connectors, Voice Agent settings, and VoiceOrb using exclusively `src/tokens.css` variables.
- **Modify `src/components/Sidebar.tsx`**, **`src/components/SettingsNavigation.tsx`**, **`src/components/TabDock.tsx`**: Register `'harnesses'` and `'voice-agent'` settings pages cleanly without breaking existing dock/navigation tests.
- **Modify `src/components/Chat.tsx`**, **`src/App.tsx`**: Surface External Harnesses in the model picker popover, treat configured external harnesses as `chatReady = true`, add composer microphone button + `Alt+Shift+V` shortcut, subscribe to `locallm://voice-state`, and render `VoiceOrb`.
- **Create Frontend Tests**: `src/components/HarnessConnectorsSettings.test.tsx`, `src/components/VoiceAgentSettings.test.tsx`, `src/components/VoiceOrb.test.tsx`.

---

## Tasks

### Task 1: External Harness Connectors Backend (`external_harnesses.rs`)

**Files:**
- Create: `src-tauri/src/external_harnesses.rs`
- Modify: `src-tauri/src/lib.rs` (declare module & register commands)

**Interfaces:**
- Produces:
  - `HarnessKind` (`Native`, `ClaudeCode`, `Codex`, `GeminiCli`)
  - `HarnessConnectorSettings`, `ExternalHarnessConfig`, `HarnessDetectionStatus`, `HarnessTestResult`, `ExternalEvent`
  - `load_config(&Store) -> Result<ExternalHarnessConfig, String>`
  - `save_config(&Store, &ExternalHarnessConfig) -> Result<(), String>`
  - `effective_harness(&Store, conversation_id: &str) -> Result<HarnessKind, String>`
  - `parse_claude_event(&str) -> Vec<ExternalEvent>`, `parse_codex_event(&str) -> Vec<ExternalEvent>`, `parse_gemini_event(&str) -> Vec<ExternalEvent>`
  - `build_cli_invocation(...) -> Result<CliInvocation, String>`
  - `run_external_harness_turn(...) -> Result<ExternalTurnOutcome, String>`
  - Tauri commands: `get_external_harness_config`, `save_external_harness_config`, `detect_external_harnesses`, `test_external_harness`, `get_conversation_harness`, `set_conversation_harness`, `clear_harness_session`

- [x] **Step 1: Write unit tests in `src-tauri/src/external_harnesses.rs`** covering:
  - Config defaults (`Native`), validation (reject control chars/NUL in executable/model/args), SQLite round-trip, and per-conversation override resolution.
  - CLI command construction for `claude` (fresh + `--resume`), `codex` (`exec --json` + `exec resume <id> --json`), and `gemini` (`-p ... --output-format stream-json` + `-r <id>`).
  - JSONL stream parsing for Claude Code (`system` init, `assistant` text + thinking + `tool_use`, `stream_event` delta, `user` `tool_result`, `result`), Codex (`thread.started`, `item.started`/`item.completed` for `agent_message`, `reasoning`, `command_execution`, `file_change`, `turn.completed`, `error`), and Gemini CLI (`init`, `message`, `tool_use`, `tool_result`, `result`), plus malformed non-JSON lines without panicking.
  - End-to-end subprocess execution using a temporary mock script emitting Codex/Claude/Gemini JSONL lines, verifying streamed text, tool events, saved `session_id`, and cancellation killing the subprocess.
- [x] **Step 2: Implement `src-tauri/src/external_harnesses.rs`** with `process-wrap` process-group cleanup (`kill_on_drop`), stdin prompt piping, bounded output buffering, and read-only auth detection.
- [x] **Step 3: Run targeted Rust tests**: `cd src-tauri && cargo test --lib external_harnesses` -> Expected: PASS.

### Task 2: Integrate External Harnesses into `chat.rs` Turn Pipeline

**Files:**
- Modify: `src-tauri/src/chat.rs`

**Interfaces:**
- Consumes: `external_harnesses::effective_harness`, `external_harnesses::run_external_harness_turn`
- Produces:
  - External harness dispatch inside `send_message_with_pending` (before local/provider inference assembly)
  - `pub(crate) async fn run_background_prompt(state: &AppState, conversation_id: String, prompt: String) -> Result<String, String>` for headless voice turns routed through the active harness

- [x] **Step 1: Add integration test in `src-tauri/src/external_harnesses.rs`** driving `chat::send_message_inner` with a configured mock external harness script and verifying user + assistant messages persist to SQLite, `ChatEvent` text/tool events stream on `Channel`, and the second turn receives `--resume` / `resume <session_id>`.
- [x] **Step 2: Wire external harness routing into `send_message_with_pending` and add `run_background_prompt` in `src-tauri/src/chat.rs`**.
- [x] **Step 3: Run tests**: `cd src-tauri && cargo test --lib external_harnesses` -> Expected: PASS.

### Task 3: Desktop Quick-Action Dispatcher (`desktop_actions.rs`)

**Files:**
- Create: `src-tauri/src/desktop_actions.rs`

**Interfaces:**
- Produces:
  - `AppAlias { name: String, target: String }`
  - `DesktopIntent` (`OpenUrl`, `LaunchApp`, `SwitchHarness`, `ShowWindow`, `HideWindow`, `CancelActive`)
  - `parse_desktop_intent(transcript: &str, custom_apps: &[AppAlias]) -> Option<DesktopIntent>`
  - `validate_safe_url(raw: &str) -> Result<String, String>`
  - `resolve_linux_desktop_entry(query: &str, dirs: &[PathBuf]) -> Option<String>`
  - `execute_desktop_intent(...) -> Result<DesktopActionOutcome, String>`

- [x] **Step 1: Write unit tests in `src-tauri/src/desktop_actions.rs`** covering:
  - `"open youtube"`, `"search youtube for rust async"`, `"open github"`, `"open https://example.com"`, `"launch firefox"`, `"open vs code"`, `"switch harness to codex"`, `"switch to claude code"`, `"switch to gemini"`, `"show locallm"`, `"stop"`.
  - Security rejections: `"open javascript:alert(1)"`, `"open file:///etc/passwd"`, `"open youtube; rm -rf /"` (must not execute shell commands), custom alias injection checks.
  - `.desktop` file discovery in a temp fixture directory (`Name=`, `Exec=`, `NoDisplay=true` skipped).
- [x] **Step 2: Implement `src-tauri/src/desktop_actions.rs`** with direct OS invocation (`xdg-open`, `gtk-launch`, `open`, `cmd`) and zero shell interpolation.
- [x] **Step 3: Run tests**: `cd src-tauri && cargo test --lib desktop_actions` -> Expected: PASS.

### Task 4: Background Voice Agent, Audio Capture/VAD, STT/TTS & Trigger Daemon (`voice_agent.rs`)

**Files:**
- Create: `src-tauri/src/voice_agent.rs`

**Interfaces:**
- Produces:
  - `VoiceAgentConfig`, `VoiceStateSnapshot`, `VoicePhase`, `SttBackend`, `TtsBackend`, `VoiceDiagnostics`, `VoiceShortcutInstallResult`
  - `VoiceAgentManager` (held on `AppState`)
  - `encode_wav_pcm16(samples: &[i16], sample_rate: u32) -> Vec<u8>`
  - `SilenceDetector` (RMS speech onset + silence timeout state machine)
  - `format_spoken_summary(markdown: &str) -> String`
  - `voice_socket_path(data_dir: &Path) -> PathBuf`
  - `send_socket_trigger(data_dir: &Path, command: &str) -> Result<String, String>`
  - `start_trigger_listener(app: AppHandle, socket_path: PathBuf)`
  - Tauri commands: `get_voice_agent_config`, `save_voice_agent_config`, `get_voice_agent_state`, `voice_agent_diagnostics`, `voice_agent_toggle`, `voice_agent_start`, `voice_agent_stop`, `voice_agent_submit_text`, `voice_agent_submit_audio`, `install_voice_shortcut`

- [x] **Step 1: Write unit tests in `src-tauri/src/voice_agent.rs`** covering:
  - `VoiceAgentConfig` defaults, validation, and SQLite persistence round-trip.
  - `encode_wav_pcm16` RIFF/WAVE header integrity & byte length.
  - `SilenceDetector` state transitions (ignores initial ambient noise -> triggers speech onset -> detects end-of-utterance after silence threshold).
  - `format_spoken_summary` stripping fenced code blocks, markdown links, headings, and bounding spoken length cleanly.
  - Unix domain socket listener + client trigger round-trip (`toggle`, `status`, `prompt:...`) in a temp directory.
  - `voice_agent_submit_text` executing desktop quick actions (`open youtube` / `switch harness to codex`) and routing general requests to a mock external harness.
- [x] **Step 2: Implement `src-tauri/src/voice_agent.rs`** with PipeWire/ALSA capture, pluggable STT (`local-whisper`, `openai-whisper`, `gemini-audio`, `custom-command`), TTS (`spd-say`/`espeak-ng`/`piper`/`say`), `notify-send` alerts, Unix trigger daemon, and KDE Plasma 6 / XDG desktop shortcut installer.
- [x] **Step 3: Run tests**: `cd src-tauri && cargo test --lib voice_agent` -> Expected: PASS.

### Task 5: System Tray, Hide-to-Tray, Single-Instance CLI & `AppState` Wiring (`tray.rs`, `lib.rs`, `main.rs`, `Cargo.toml`)

**Files:**
- Create: `src-tauri/src/tray.rs`
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/src/main.rs`
- Modify: `src-tauri/src/lib.rs`
- Modify: `src-tauri/src/test_support.rs`

**Interfaces:**
- Consumes: `voice_agent::*`, `external_harnesses::*`
- Produces:
  - System tray menu (`Talk now`, `Show LocalLM`, harness selection items, `Quit LocalLM`)
  - Window `CloseRequested` hide-to-tray behavior when `keep_running_in_background` is enabled
  - `quit_app` Tauri command
  - Fast CLI flag dispatch in `main.rs` (`--voice-toggle`, `--voice-start`, `--voice-stop`, `--voice-prompt`, `--voice-status`) and single-instance fallback in `lib.rs`

- [x] **Step 1: Enable `tray-icon` feature in `src-tauri/Cargo.toml`** and create `src-tauri/src/tray.rs` (decoding `icons/32x32.png` via the existing `image` crate into `tauri::image::Image::new_owned`).
- [x] **Step 2: Wire `AppState`, `main.rs`, `lib.rs` (including all new Tauri commands in `generate_handler![]`), and `test_support.rs`**.
- [x] **Step 3: Run Rust checks & tests**: `cd src-tauri && cargo test --lib external_harnesses && cargo test --lib desktop_actions && cargo test --lib voice_agent && cargo test --lib tool_contract_regressions` -> Expected: PASS.

### Task 6: Frontend Types, API Bindings & Settings/Voice UI

**Files:**
- Modify: `src/lib/types.ts`
- Modify: `src/lib/api.ts`
- Create: `src/components/HarnessConnectorsSettings.tsx`
- Create: `src/components/VoiceAgentSettings.tsx`
- Create: `src/components/VoiceOrb.tsx`
- Create: `src/voice-harnesses.css`
- Modify: `src/components/Sidebar.tsx`, `src/components/SettingsNavigation.tsx`, `src/components/TabDock.tsx`
- Modify: `src/components/Chat.tsx`, `src/App.tsx`

**Interfaces:**
- Consumes: all Tauri commands registered in Task 1, Task 4, Task 5
- Produces:
  - `HarnessConnectorsSettings` (`page === 'harnesses'`)
  - `VoiceAgentSettings` (`page === 'voice-agent'`)
  - `VoiceOrb` floating HUD
  - External Harness section inside `Chat.tsx` model picker + composer voice button + `Alt+Shift+V` shortcut

- [x] **Step 1: Update `src/lib/types.ts` and `src/lib/api.ts`** with full types, invoke methods, and `onVoiceState` listener.
- [x] **Step 2: Build `HarnessConnectorsSettings.tsx`, `VoiceAgentSettings.tsx`, `VoiceOrb.tsx`, and `voice-harnesses.css`** using strictly `src/tokens.css` variables.
- [x] **Step 3: Wire navigation (`Sidebar.tsx`, `SettingsNavigation.tsx`, `TabDock.tsx`) and chat/global integration (`Chat.tsx`, `App.tsx`)**, guarding all new `api.*` calls with `typeof api.x === 'function'`.
- [x] **Step 4: Run `npm run typecheck` and `cd src-tauri && cargo test --lib every_frontend_invoke_resolves_to_a_registered_command`** -> Expected: PASS.

### Task 7: Frontend Component Tests & Full Verification Suite

**Files:**
- Create: `src/components/HarnessConnectorsSettings.test.tsx`
- Create: `src/components/VoiceAgentSettings.test.tsx`
- Create: `src/components/VoiceOrb.test.tsx`

- [x] **Step 1: Write Vitest tests** covering:
  - `HarnessConnectorsSettings`: renders Claude Code / Codex / Gemini CLI / LocalLM Native cards, shows detection/account-safety status, switches default harness, saves model & approval settings, tests connector.
  - `VoiceAgentSettings`: toggles background tray mode, configures hotkey & calls `installVoiceShortcut`, changes STT/TTS backend, adds custom app alias, submits test voice command.
  - `VoiceOrb`: hidden when idle, displays active harness, audio level meter, transcript, reply, and invokes Stop when clicked.
- [x] **Step 2: Run full verification suite**:
  - `npm run typecheck`
  - `npx vitest run`
  - `cd src-tauri && cargo test --lib`
  - Verify zero regressions across all existing and new tests.
