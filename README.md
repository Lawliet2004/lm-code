# LM Code

LM Code is a desktop workspace for coding and knowledge work with connected CLI agents (ChatGPT, Antigravity, Claude, Gemini, Grok, OpenCode) and custom OpenAI/Claude-compatible API providers. Each connected agent account keeps its own profile, model catalog, and conversation sessions.

## Connect an account

1. Install a supported coding CLI such as the [ChatGPT coding CLI](https://developers.openai.com/codex/cli/) (`codex`), [Antigravity CLI](https://antigravity.google/docs/cli/reference/) (`agy`), Claude Code (`claude`), Gemini CLI (`gemini`), Grok CLI (`grok`), or OpenCode (`opencode`).
2. Open **Settings → Connected agents** in the desktop app.
3. Select an agent account. The primary profile can reuse an existing CLI sign-in.
4. Choose **Authorize** if sign-in is required and complete sign-in with the provider.
5. Use **Add account** to add additional isolated profiles (for example, Work and Personal). Additional Antigravity profiles currently require Linux.
6. Choose an account and model in the chat composer. You can chat immediately or scope conversations to a project folder for workspace tools.

Click the account name in the model picker to switch profiles, or choose **API providers** to use a configured HTTP API endpoint (hosted or local server such as `llama-server`, Ollama, or vLLM).

## Development

Install Node.js 22.13+ (24 recommended), Rust, and the platform's Tauri prerequisites. Windows requires the MSVC toolchain, Visual Studio C++ Build Tools, and Microsoft Edge WebView2. Linux requires WebKitGTK/GTK development files and Secret Service/D-Bus (`libdbus-1-dev`).

```sh
npm ci
npm run tauri dev
```

`npm run dev` starts a browser preview only. Credentials, persistence, connected CLI agents, live voice, and tool execution require the native desktop app.

## API providers

In **Settings → API providers**, choose **Add provider** to connect OpenAI Chat Completions, native OpenAI Responses, or native Claude Messages endpoints (hosted HTTPS APIs or local OpenAI-compatible servers).

- Use **Test connection** to verify credentials and discover models with reported context/output limits.
- Manually entered model IDs and context limits survive catalog refreshes.
- API keys are encrypted locally with the encryption key stored in the OS credential vault (Windows Credential Manager, Linux Secret Service, or macOS Keychain).

## Chat, presentation & Live Voice

Ask for a diagram, quiz, flashcards or an interactive math plot in any chat. For example, try `/simulate Projectile motion with speed, angle and gravity sliders`. Reopen saved work under **Settings → Saved visuals**. See [inline visuals](docs/KNOWLEDGE_WORKSPACE.md) for the drawing API and examples.

- **Settings → Chat** configures the default **Response presentation** (`Auto`, `Text`, or `Visual` using OpenUI Lang) and default API generation parameters (reasoning mode, temperature, top-p, max response tokens, and system prompt). The home and chat composers intentionally keep no response-mode selector.
- **Live Voice** (composer microphone button or `Alt+Shift+V`) opens an inline bidirectional voice session with ChatGPT Realtime or Gemini Live (Gemini Live works with or without a project folder).
- **Queueing**: submitting a message while the assistant is still generating queues follow-up messages in FIFO order.

## Workspace panels & Thread details

Open the workspace panel to use:

- **Review** (`Ctrl+Shift+G`): Git status, unified or split diffs (configurable in **Settings → Git**), staging/unstaging, reviewed commits, branch creation/switching, and commit history.
- **Terminal** (``Ctrl+` ``): persistent integrated PTY shells scoped to the active project.
- **Files / Editor** (`Ctrl+P`): folder explorer, create/rename/delete, syntax-highlighted CodeMirror editor, find/replace, undo/redo, and `Ctrl+S` atomic save.
- **Browser** (`Ctrl+T`): embedded browser panel synced with window zoom and overlay dialogs.
- **Side Chat** (`Ctrl+Shift+S`): quick side-by-side thread with expandable tool logs, clipboard image paste, and one-click promotion to the main chat.

**Thread details** (`Ctrl+Shift+B`) shows the active workspace, Git worktree controls, workspace snapshots and staged revert review, active subagents, and saved **Project scripts** that can be run directly in the integrated terminal or copied.

## Tools, permissions, skills & offline mode

- **Permissions**: Every conversation supports **Ask**, **Auto-approve reads**, and **Full access** modes, plus **Settings → Permission rules** (`deny`, `ask`, `allow` rules evaluated before the access mode; the last matching rule wins).
- **Web research**: Configure SearXNG or Google Custom Search in **Settings → Web Search**. `get_weather` retrieves Open-Meteo forecasts when given an explicit location.
- **Connectors & Skills**: Connect remote or local stdio MCP servers in **Settings → Connectors** and install pinned skill packages in **Settings → Skills**.
- **Plugin tools**: Author custom argv-based plugin commands in **Settings → Plugin tools** (supports quoted arguments with spaces and always asks for approval).
- **Offline mode** (**Settings → Security**): Blocks web research, page retrieval, weather lookups, remote MCP connectors, skill downloads, browser automation, and Gemini Live voice.
- **Diagnostics** (**Settings → Diagnostics**): Reports backend status, offline mode, connected agents, API providers, and active runs with a secret-free copyable summary.

## Verification

```sh
npm run typecheck
npm test
npm run test:openui
npm run test:web-transport
cd src-tauri && cargo check --lib --tests
cd src-tauri && cargo test --lib
```
