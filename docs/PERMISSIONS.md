# Tool permissions

Each conversation has a **Permissions** selector above the chat:

| Mode | Behavior |
| --- | --- |
| Ask for approval | Every selected tool action requires an Allow once or Deny decision. |
| Auto-approve reads | Built-in workspace `read_file` and `list_files` run automatically. Writes, local code, skill package reads and all connector calls still ask. |
| Full access | Selected enabled tools run automatically, including local code and connector actions, except stricter per-tool “always ask” overrides. |

Denying a request blocks further tool use for the remainder of that turn, including other calls in the same batch. The model may still give a written response. A new message starts a fresh turn.

## Local code search

[Search by meaning](LOCAL_CODE_SEARCH.md) runs from the desktop file explorer. Only **Enable local index** grants permission to scan that project. Installing Jina alone leaves indexing off. The worker checks workspace file access, organization policy and permission rules for `workspace_read_file`, `workspace_search_content` and `workspace_semantic_search`. The last name identifies a permission check and is unavailable to agents. Background scans skip paths that require approval. Search rereads files before returning snippets and omits changed, missing and restricted content.

Use **Disable and clear** in General settings to revoke the grant and remove cached terms and vectors. Pausing updates leaves the index available for local searches. Keep the app data directory private.

Sharing with a model is a separate permission under **Settings → General → Share with a model**. Code search, ranked facts, summaries and notes are each off until you turn them on for one project and one provider. Changing the provider's address or replacing the project folder turns them off. If a failed request already contains notes or summaries you have since stopped sharing, retrying it is refused.

A connected notes folder is read-only and is never added to the agent's workspace. Workspace permission rules and organization policy also apply to it. Writing a note needs **Allow exports from memory** for that folder and a confirmation for each note.

## Permission rules

The access mode decides the calls that no rule matched. A rule is your explicit instruction and is evaluated **first**:

| Effect | Meaning |
| --- | --- |
| `allow` | The call runs without a prompt. |
| `ask` | The call always prompts, even under Full access. |
| `deny` | The call is refused, even under Full access. |

Rules are stored under **Settings → Permission rules**. Each rule pairs an action with a resource:

| Action | Resource | Example |
| --- | --- | --- |
| `command` | A shell command | `cargo test*` allows `cargo test` and `cargo test --all`. A trailing ` *` also matches the bare command. |
| `path` | A workspace path | `src/**` matches every file under `src`; `**/*.env` matches a `.env` at any depth. Folders above the project do not count; start with `/` or `~` to name one. |
| `tool` | A tool name | `shell_run*` covers the shell family. |
| `host` | A web host | `*.example.com` matches `api.example.com` but not `example.com`. |

The **last matching rule wins**. A rule that names a tool which always asks for approval does not override that: the tool still prompts.

A shell line is judged command by command:

- An **allow** covers only what it names. `npm test*` does not allow `npm test && rm -rf ~`, `npm test $(…)`, `npm test > file` or a variable such as `NODE_OPTIONS=…` in front. Going to a folder of the project first (`cd web && npm test`), silencing output (`2>&1`, `>/dev/null`) and settings such as `CI=1` are fine. To allow a chain, write the whole chain as the pattern. `*` alone allows everything.
- An **ask** or **deny** finds its command anywhere in the line, also behind `&&` or a pipe, inside `$(…)` or `bash -c '…'`, and started with `sudo`, `env` or a full path. `git push*` also finds `git -C app push`.

**Connected agents** are answered by the same rules whenever they ask. An allowance answers for you, a refusal says no, and a question reaches you even in full access for the agents that still ask there (Copilot, Cursor, Kiro, Fx, Muse and others that use the Agent Client Protocol). Claude, Codex and Antigravity do not ask in their own full access mode, so a rule cannot stop them there. Rules about tools use the agent's own names, such as `mcp__github__*` in Claude. An organization's policy still decides first.

Rules can only ever come from your saved settings. Model output can never create, widen or remove a rule. **Make a rule…** on a request opens the rules page with a suggestion. It counts once you save it there.

## Saved keys

API keys, access tokens and private variables of agents are encrypted on this computer. Instead of the key you can save a [1Password](https://developer.1password.com/docs/cli/) reference such as `op://Private/OpenAI/credential`. LM Code then asks 1Password's program `op` when the key is needed and keeps the answer in memory for five minutes. It never writes the key to disk. `op` has to be installed and signed in, or have a service account token in its environment.

**Try it** on the same page says what would happen to a command, path, tool or host in each mode, and which rule decides. An absolute path rule holds for a folder under every name it has, also through a link.

## Hooks

**Settings → Hooks** runs a command of yours around a tool. One that runs before a tool and exits with 2 stops the call, and the model reads what it printed. One that runs afterwards can add a note. **Try** runs a hook with an example call before you rely on it.

A guard that cannot run never lets a call through unseen: when the list of hooks cannot be read, or the project folder was moved or replaced, the call is refused. A hook that fails or takes too long is reported and does not stop the call. A thread without a folder runs no hooks.

New conversations inherit your last explicitly selected permission mode and tools, including after restarting the app. A saved conversation keeps its own mode. With no saved preference, the default is Ask for approval. On upgrade, older remembered tool defaults inherit the most recently saved conversation's mode once. Changing modes during generation is disabled: stop the response before changing permissions.

Connected agents use their own CLI sessions, tools and approval settings. What they ask is answered by your permission rules first. LM Code checks that the requested account matches the conversation before staging a turn and again after queueing. A mismatch stops the request.

LM Code remembers connected services across restarts. Opening Tools or Connectors reconnects saved services. Sending an API request reconnects only the saved services selected for that request. Opening a connected agent chat or typing a draft does not start these services. Disconnecting keeps a service off on later restarts. Reconnection uses existing credentials without opening a sign-in flow; expired authorization or an unavailable service leaves it disconnected with an explanation in Connectors. Active skill selections also persist across chats and restarts.

Full access changes approval behavior, not tool selection. It does not install tools, enable connectors, supply account credentials, or remove schema checks, workspace file boundaries, output limits, cancellation and timeouts. Local execution runs with your account's filesystem and network permissions and is not sandboxed. Bash and Python each have an optional “always ask” policy that requires code review even in Full access. Python file approval snapshots the exact source; a changed file is rejected before execution. Approval shows the effective working directory. Memory limits (Linux only) bound each process's address space, not its permissions or total descendant memory.

Auto-approve reads uses an explicit native policy, not an AI reviewer. Tool descriptions and server-provided claims do not grant automatic approval. Skills and model messages cannot change the conversation's permission mode.

Every tool audit records its permission mode, allow/deny decision, authorization source, arguments and result. An automatically approved operation can still fail; approval is not a success guarantee.

Activating one or more skills enables one shared `skills_read_file` tool and adds their package file lists to the model's instructions. This consumes one of the 32 tool slots. It can only read verified text files from skills active at the start of that turn. It cannot execute scripts. Ask and Auto-approve reads both prompt for package reads; Full access allows them without prompts. Deactivate all skills to remove this tool.

Daytona cloud code is separately selectable after saving a key and consumes one tool slot. Ask and Auto-approve reads both require approval before sandbox creation. The approval shows the submitted code and explains that cloud usage may incur charges. Full access permits selected Daytona calls without prompts. Workspace files are not uploaded automatically. Credential changes are refused during a model operation so the selected credential cannot change while approval is pending.

## Browser and computer automation

Browser and Computer are explicit, disabled-by-default capabilities configured in Browser use and Computer use settings and selected per conversation. Node.js interpreter setup is in Execution. Every action, including screenshot and pointer reads, asks under Ask and Auto-approve reads. Full access runs selected actions without prompts. They use the ordinary tool audit and cancellation path. Screenshots are conversation-owned image artifacts and may enter a configured vision model's input. Browser profiles are isolated per conversation; native desktop actions affect the primary monitor and focused application. See [automation setup and platform limits](AUTOMATION.md).
