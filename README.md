# LM Code

LM Code is a desktop workspace for coding and knowledge work with connected CLI agents (ChatGPT, Antigravity, Claude, Gemini, Grok, OpenCode, GitHub Copilot, Cursor, Kiro, fx, Muse Code, Pi, and any agent that speaks ACP) and custom OpenAI/Claude-compatible API providers. Each connected agent account keeps its own profile, model catalog, and conversation sessions.

## Connect an account

1. Install a supported coding CLI such as the [ChatGPT coding CLI](https://developers.openai.com/codex/cli/) (`codex`), [Antigravity CLI](https://antigravity.google/docs/cli/reference/) (`agy`), Claude Code (`claude`), Gemini CLI (`gemini`), Grok CLI (`grok`), OpenCode (`opencode`), or [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) (`copilot`).
2. Open **Settings → Connected agents** in the desktop app.
3. Select an agent account. The primary profile can reuse an existing CLI sign-in.
4. Choose **Authorize** if sign-in is required and complete sign-in with the provider.
5. Use **Add account** to add additional isolated profiles (for example, Work and Personal). Additional Antigravity profiles currently require Linux.
6. Choose an account and model in the chat composer. You can chat immediately or scope conversations to a project folder for workspace tools.

Click the account name in the model picker to switch profiles, or choose **API providers** to use a configured HTTP API endpoint.

## Development

Install Node.js 22.13+ (24 recommended), Rust, and the platform's Tauri prerequisites. Windows requires the MSVC toolchain, Visual Studio C++ Build Tools, and Microsoft Edge WebView2. Linux requires WebKitGTK/GTK development files and Secret Service/D-Bus (`libdbus-1-dev`).

```sh
npm ci
npm run tauri dev
```

`npm run dev` starts a browser preview only. Credentials, persistence, connected CLI agents, live voice, and tool execution require the native desktop app.

## API providers

In **Settings → API providers**, choose **Add provider** to connect OpenAI Chat Completions, native OpenAI Responses, or native Claude Messages endpoints.

- Use **Test connection** to verify credentials and discover models with reported context/output limits.
- Manually entered model IDs and context limits survive catalog refreshes.
- API keys are encrypted locally with the encryption key stored in the OS credential vault (Windows Credential Manager, Linux Secret Service, or macOS Keychain).

## Chat, presentation & Live Voice

Type `/` in the composer to see the commands and skills of the connected agent, including those of the open project. ChatGPT (Codex) skills are also listed after `$`. The agent runs what you pick, so the lists differ between agents. OpenCode shows skills only, because its command line does not run its commands. Grok and organization-managed installations show no agent list. Type `@` to mention a project file.

Ask for a diagram, quiz, flashcards or an interactive math plot in any chat. For example, try `/simulate Projectile motion with speed, angle and gravity sliders`. Reopen saved work under **Settings → Saved visuals**. See [inline visuals](docs/KNOWLEDGE_WORKSPACE.md) for the drawing API and examples.

- **Settings → Chat** configures the default **Response presentation** (`Auto`, `Text`, or `Visual` using OpenUI Lang) and default API generation parameters (reasoning mode, temperature, top-p, max response tokens, and system prompt). The home and chat composers intentionally keep no response-mode selector.
- **Live Voice** (composer microphone button or `Alt+Shift+V`) opens an inline bidirectional voice session with ChatGPT Realtime or Gemini Live (Gemini Live works with or without a project folder).
- **Steer now** sends text to a running Codex turn. The send icon on a queued text message also steers that turn and preserves the current draft. If delivery is uncertain, review the paused queue before resending. **Stop and send** interrupts the current response and sends your follow-up first. **Queue follow-up** waits for the response to finish.
- Choose the default under **Settings → Chat → Messages while it works**. During a response, Enter uses that choice and Ctrl+Enter uses the other one. Shift+Enter inserts a line break.

## Reviewing and continuing work

- **View changes** below an answer opens its recorded patches in order. Select **Show in chat** on an edit to jump to the tool call that produced it. Missing patches and shell edits may leave gaps. Choose **Whole checkout** to see everything that changed while the turn ran, including shell commands. That comparison covers your own edits and other threads too, and skips ignored files. It needs a Git project and is kept for 30 days after the thread was last used. Switch to **Workspace changes** to stage or discard live Git changes.
- After an interrupted or failed response, choose **Check what changed** to compare the checkout with the start of that turn. LM Code never repeats the interrupted work by itself.
- **Changes → Compare** shows the commits on your branch since it left another branch.
- A source link in chat opens a read-only preview at the referenced line. Choose **Open in editor** to edit. Press Escape to dismiss the preview. Files with unsaved changes open in the existing editor.
- **Find in terminal** searches the active terminal buffer. Use Ctrl+F or Cmd+F, then Enter or Shift+Enter to navigate. Escape returns focus to the terminal.
- **Settings → Threads** can snooze a limited thread or send “Continue” once the provider reports a reset time. Automatic sending requires the thread to be open, the same failed run and account, and a clear composer. Review turns with tool activity manually.
- Pasting a recognized credential in the main chat, side chat or queue editor replaces it with `[redacted]`. Detection is best effort. Check the draft before sending.
- **Give commands a private value** in the command palette makes a credential available to shell commands in one LM Code chat for an hour. It stays in memory, and tool results show its name instead. A command can still encode it or send it elsewhere. Connected agents and MCP servers do not receive it.
- Use **Prepare agent handoff in draft** in the command palette to review recent excerpts, select another account and send. Side Chat also offers **Add last answer to main draft**.
- Choose **Thread group…** in a thread’s options to group related chats locally. Pin a group from its header. Collapsed groups show how many threads have pending input. Change the grouping from **Project view options**. **Thread details** shows subagent tasks, results and stop controls. Send a running subagent a message there. A background subagent that needs permission asks in its thread and continues without it after ten minutes.
- **Edit in a new thread** on an earlier message copies the history before it and puts the message in the draft. Files are not changed back. **Add excerpts from…** in the command palette quotes another thread in the draft.
- **Thread details** lists local addresses printed by open terminals. **Settings → Projects → Actions** can import commands from `lmcode.json` (`{"actions":[{"name":"Dev","command":"npm run dev"}]}`) and package.json.
- In **Settings → Issues** or **Pull requests**, open an item from the active chat’s project and select **Link to thread**. **Watch in thread** checks open PRs about every two minutes while LM Code is running and online, including in the tray. The account menu picks which signed-in GitHub CLI account acts for a project. Git pushes keep using your Git credentials. Choose **Investigate** on a failed check to prepare a chat draft. Under **Files changed**, **Guided review** walks through each file and hunk in a verified PR revision. Viewed marks are shared with **Full diff**. Chat drafts require a separate send.
- **Settings → Worktrees → Compare project changes** shows changes across selected projects. Each chat keeps its original workspace access.
- **Thread details → Other repositories** lets API models read and edit up to four more projects in one thread. If one repository fails, the edit is undone in the others. See [other repositories](docs/HARNESS_TOOLS.md#other-repositories).
- **Rewind files to before this message**, on a message you sent, undoes the file changes made since then in a Git project. Review the list first. See [rewinding](docs/SNAPSHOTS.md#rewinding-to-an-earlier-message).
- **Open in new window**, in a thread's menu, gives a thread its own window. Selecting it in the main window brings that window forward. Closing it does not stop a response.
- **Settings → Connected agents → Add account → More agents** adds agents from the public ACP registry, such as Gemini, Goose, Kimi and Qwen Code. **Custom ACP** runs a trusted ACP v1 executable of your own. Both start with your OS permissions. See [connected agents](docs/CONNECTED_AGENTS.md).
- [Scheduled tasks](docs/SCHEDULED_TASKS.md) start at a time, by cron, or when another service calls, each in a worktree of its own if you like.
- **[Sharing & access](docs/SHARING.md)** lets a paired phone or computer read threads, send messages and answer requests.
- **Continue elsewhere** in a thread's menu writes it to a file for another computer, with unpushed work if you like. **Settings → Environments** opens such files, and reaches LM Code on another computer [through SSH](docs/ENVIRONMENTS.md#other-computers).
- **Screenshot** in the message box's tools menu (Alt+Shift+S) opens your system's own screenshot tool and attaches what you choose.
- In the browser panel, [pick an element or record the page](docs/BROWSER.md). **Read aloud** under a reply uses the voice of your system.
- **Settings → Threads** sets the model for new threads, where they work, their names, when they settle and what the snooze menu offers. A project can have its own.

## Workspace panels & Thread details

Open the workspace panel to use:

- **Review** (`Ctrl+Shift+G`): Git status, unified or split diffs (configurable in **Settings → Diffs**), staging/unstaging, reviewed commits, branch creation/switching, and commit history.
- **Terminal** (``Ctrl+` ``): persistent integrated PTY shells scoped to the active project.
- **Files / Editor** (`Ctrl+P`): folder explorer, create/rename/delete, syntax-highlighted CodeMirror editor, find/replace, undo/redo, and `Ctrl+S` atomic save.
- **Browser** (`Ctrl+T`): pages and local servers beside the thread, with profiles, device sizes and a light or dark page. See [docs/BROWSER.md](docs/BROWSER.md).
- **Side Chat** (`Ctrl+Shift+S`): quick side-by-side thread with expandable tool logs, clipboard image paste, and one-click promotion to the main chat.

**[Search by meaning](docs/LOCAL_CODE_SEARCH.md)** finds code by description or identifier in the workspace file explorer. Enable it per project in **Settings → Context & memory**. Jina runs locally on CPU. Results stay out of chat unless you share them with a provider. The same guide covers project memory and Markdown notes.

**Thread details** (`Ctrl+Shift+B`) shows the active workspace, Git worktree controls, workspace snapshots and staged revert review, active subagents, and saved **Project scripts** that can be run directly in the integrated terminal or copied.

## Tools, permissions, skills & offline mode

- **Permissions**: Every conversation supports **Ask**, **Auto-approve reads**, and **Full access** modes, plus **Settings → Tools & permissions → Permission rules** (`deny`, `ask`, `allow` rules evaluated before the access mode; the last matching rule wins) and **Hooks**, commands of yours that can stop a call. See [docs/PERMISSIONS.md](docs/PERMISSIONS.md).
- **Connectors & Skills**: Connect remote or local stdio MCP servers in **Settings → Plugins → Connectors** and install pinned skill packages under **Skills** beside it.
- **Plugins**: Add ready-made bundles of MCP servers, skills and rules with one click in **Settings → Plugins**.
- **MCP servers**: Paste an address, a command or a JSON config in **Settings → Plugins → MCP servers** and connect it in one step.
- **Media**: Play video and sound, step through frames, cut, resize and export, and compare pictures in the **Media** panel (`Ctrl+Shift+M`). Uses the FFmpeg on your computer. See [docs/MEDIA.md](docs/MEDIA.md).
- **Command tools**: Author custom argv-based commands in **Settings → Plugins → Command tools** (supports quoted arguments with spaces and always asks for approval).
- **Repositories and issues** (**Settings → Pull requests / Issues / Source control**): review changes and checks, comment, approve, merge, check out and create pull requests, and triage issues on GitHub, GitLab, Forgejo, Bitbucket, Azure DevOps and others, with Linear and Jira as issue trackers. Stacked pull requests are shown together. Clone and publish repositories. See [docs/SOURCE_CONTROL_HOSTS.md](docs/SOURCE_CONTROL_HOSTS.md).
- **Devices**: an Android phone, an emulator or an iOS simulator beside your thread. See [docs/DEVICES.md](docs/DEVICES.md).
- **Your own monitoring**: numbers about answers for an OpenTelemetry receiver you run, off by default. See [docs/MONITORING.md](docs/MONITORING.md).
- **Prompt links**: an `lmcode://` address opens LM Code with a text for the message box, and never sends it. See [docs/PROMPT_LINKS.md](docs/PROMPT_LINKS.md).
- **Offline mode** (**Settings → Security**): Blocks remote MCP connectors, skill downloads, browser automation, and Gemini Live voice.
- **Environments** (**Settings → Environments**): which programs were found, their versions, and where LM Code looks for them. See [docs/ENVIRONMENTS.md](docs/ENVIRONMENTS.md).
- **Maintenance** (**Settings → Maintenance**): keep the computer awake while agents work, continue threads after a restart, clean up archived threads and worktrees, and compact the database.
- **Diagnostics** (**Settings → Maintenance → Diagnostics**): processes with their load, the app's log, failed responses, and a report without secrets.

## Enterprise edition (optional)

Companies can manage LM Code with their own server: policies, single sign-on,
data protection, audit, budgets, shared knowledge and an AI gateway. Personal
use needs none of it and contacts no such server.

- [Architecture](docs/ENTERPRISE_ARCHITECTURE.md), [deployment](docs/ENTERPRISE_DEPLOYMENT.md), [security](docs/ENTERPRISE_SECURITY.md)
- Guides for [administrators](docs/ENTERPRISE_ADMIN_GUIDE.md) and [members](docs/ENTERPRISE_USER_GUIDE.md)
- [Limitations](docs/ENTERPRISE_LIMITATIONS.md) and [test report](docs/ENTERPRISE_TEST_REPORT.md)

## Verification

```sh
npm run typecheck
npm test
npm run test:openui
npm run test:web-transport
cd src-tauri && cargo check --lib --tests
cd src-tauri && cargo test --lib
```
