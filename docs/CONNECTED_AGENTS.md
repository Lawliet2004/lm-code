# Connected agents

**Settings → Connected agents** lists the agents on this computer. Each one runs its own program, with its own sign-in, models and settings.

| Agent | Program | Access | Second account |
| --- | --- | --- | --- |
| ChatGPT (Codex) | `codex` | several modes | own sign-in |
| Claude | `claude` | several modes | own sign-in |
| Grok | `grok` | several modes | own sign-in |
| Antigravity | `agy` | several modes | own sign-in |
| OpenCode | `opencode` | ask, automatic | own sign-in |
| GitHub Copilot | `copilot` | ask, full | own folder |
| Cursor | `cursor-agent` | ask, full | API key only |
| Kiro | `kiro-cli` | ask, full | API key only |
| fx | `fx` | ask, full | own sign-in |
| Muse Code | `muse` | ask, full | API key only |
| Pi | `pi` | full only | own sign-in |
| Custom ACP | yours | ask, full | depends on the agent |

- **Ask** shows each permission the agent requests. **Full access** answers them for you. The agent still sends its requests, so its own deny rules keep working. Kiro and fx are told their mode before your message. If an agent cannot be told to ask, your message is not sent.
- **Pi** has no permission requests, so LM Code does not offer to ask. LM Code connects to it through `pi-acp`, which `npx` downloads from npm the first time. For this reason Pi is never added by itself.
- Agents with **API key only** keep one sign-in per computer. A second account needs its own key under **Environment**.

## Agents from the registry

**Add account → More agents** shows the public [ACP registry](https://agentclientprotocol.com). LM Code reads the list only when you open it.

- An agent is a package that runs through `npx` or `uvx` with a fixed version, or a program that is downloaded into LM Code's data folder.
- A download with a checksum in the registry has to match it. The list says when a publisher gives none.
- Agents that LM Code connects to in its own way lead to that connection instead.
- **Update** appears when the registry has another version. Removing the account deletes its download.
- Most agents need a sign-in. If an agent asks for one, its page shows the ways it offers: in the browser, in a terminal, or with a key under **Environment**.

These agents come from their makers, not from LM Code, and run with your OS permissions. Offline mode stops the list and downloads. Under an organization, the agent `acp` and the download servers have to be allowed.

## For developers

- `drivers/cli_agents.rs` holds the agents that differ only in how they are started. A new one is a row in `spec`, a `ProviderDriverKind`, and its label, access modes and icon in the interface (`providerHub.ts`, `agentModes.ts`, `ProviderIcon.tsx`).
- The turn is shared by all ACP agents (`run_acp_turn` in `drivers/antigravity.rs`).
- A probe must never open a browser. An agent that would do so has a command in `signed_out` that is asked first.
- `acp_registry.rs` reads the registry. Treat every entry as untrusted: a package needs an exact version, and a program has to stay inside its own folder.
