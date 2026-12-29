# Policies

A policy is a set of rules with a name and versions. It does nothing until a
version is published and the policy is assigned.

## Which policies apply

A policy can be assigned to the organization, a department, a team, a project,
a user or a device. A managed file on the device can add another one. All of
them apply at the same time, and **the most restrictive rule wins**:

- *Deny* wins over *Ask*, and *Ask* wins over *Allow*.
- The smaller limit wins.
- Something must be in every list of allowed items, and in no list of blocked
  items.

So a team policy can tighten the organization's rules but never loosen them.
To give one group more freedom, assign the strict policy to the other groups
instead of the whole organization.

A project policy applies when the open folder belongs to the project. LM Code
compares the folder name and the Git remotes with the matchers of the project.
If it cannot tell which folder is meant, the rules of **every** project of the
user apply.

## Life of a version

1. **Draft.** Edit in the form or as JSON. The console checks it and shows
   conflicts with the other policies.
2. **Publish.** A published version never changes. With "Someone other than the
   author must publish", a second person has to do it.
3. **Roll back.** This publishes an earlier content as a new version. Version
   numbers only go up, because devices refuse an older policy.

The console compares versions, shows who changed what, imports and exports
JSON, and shows which devices use the current policy.

- **Effective policy** shows what applies to a person, device and project, and
  where each value comes from.
- **Simulation** answers for one request or tool, before you publish. It can
  test a draft.

## Rules

| Section | Controls |
| --- | --- |
| `providers` | Allowed and blocked providers, endpoints, account types, personal accounts, custom providers, local models, external processing, internal gateways, fallback, limits for each provider |
| `models` | Allowed and blocked models, context and output limits |
| `agents` | Allowed connected agents, widest approval mode, accepted gaps |
| `tools` | Widest access mode, 22 tool types, single tools, commands, web hosts, connectors, plugins, skills |
| `attachments` | Images and files |
| `dlp` | Content inspection, see [ENTERPRISE_DLP.md](ENTERPRISE_DLP.md) |
| `files` | Protected files |
| `classification` | Levels and where each level may go |
| `offline` | How long a cached policy is good, and what happens then |
| `spending` | Providers that report no usage, and paid requests without a budget check |
| `audit` | Stop work when events cannot be recorded |
| `device` | Leaving the organization, oldest allowed app version |

Provider names are `local`, `api:<name>` such as `api:openai`,
`agent:<name>` such as `agent:claude`, `voice:<service>`, and `gateway:<name>`
on the server. `*` matches any text in names, models, hosts and commands.

```json
{
  "schema": "lmcode.policy/1",
  "providers": { "allowed": ["api:anthropic", "local"], "personalAccounts": "deny" },
  "models": { "allowed": ["claude-*"], "maxOutputTokens": 16000 },
  "tools": {
    "maxAccessMode": "autoApproveReads",
    "categories": { "computer": "deny", "gitWrite": "ask" },
    "commands": [{ "pattern": "curl *", "effect": "deny" }]
  },
  "dlp": { "detectors": { "privateKey": "block", "apiKey": "redact" }, "uninspectable": "confirm" },
  "files": { "groups": { "envFiles": "deny", "sshKeys": "deny" } },
  "offline": { "maxAgeHours": 72, "whenExpired": "blockExternal" }
}
```

A rule for commands compares text. It is not a sandbox: a script can do what
a blocked command does. Deny the tool type if that matters.

## Templates

Standard enterprise, Restricted development, Financial services, Healthcare
organizations, Internal AI only, Offline development, Read-only contractors.
Each one names what you have to check or fill in. A template is a starting
point and **does not make you compliant** with any law or standard.

## Connected agents

Codex, Claude Code and the other agents are separate programs. They contact
their provider themselves, and they receive the user's message exactly as
written. LM Code can decide whether an agent starts, with which account type
and in which approval mode.

| Agent | What a policy can enforce |
| --- | --- |
| Claude Code | Approval mode. Shell, code, file changes, Git changes, web, subagents, connectors and package installation are removed from the session with Claude's own options |
| Codex | Approval mode. In read-only mode the operating system's sandbox stops file changes |
| Antigravity | Approval mode only |
| Grok | Read-only mode only. Other limits cannot be set, so it is refused |
| OpenCode | No approval limit. It is refused when a policy sets one |

A correction that the user sends while an agent works is checked like the first
message, under the policy of that moment. If the policy has become stricter since
the turn started, the user has to stop it and send a new message.

If a rule cannot be enforced, the agent is refused and the message says why.
Add the agent to `agents.acceptUnenforced` to accept the gap. This applies to
content inspection as well: LM Code checks the user's message, but not what the
agent reads and sends later.

## How a policy reaches a device

| Way | Use |
| --- | --- |
| Server | The normal way. Devices check every five minutes |
| Managed file with a server address | Set by device management. The user signs in and cannot leave |
| Managed file with a policy | For devices without a network. Download it in **Deployment**, or with `GET /v1/policy/export-bundle` |

Every policy bundle is signed with the organization's Ed25519 key. It names the
organization, the user and device it is for, a revision and an end time. A
device refuses a bundle with a wrong signature, for someone else, or older than
the one it has. A key change is signed by the previous key, so devices follow it.

## When something is wrong

| Situation | What still works |
| --- | --- |
| Server not reachable | Everything, under the stored policy, until `maxAgeHours` (72 hours if not set) |
| Policy too old | `blockExternal`: local models and tools. `blockAll`: nothing |
| Policy missing, damaged or signed wrongly | No model, agent or tool |
| Device or account revoked | No model, agent or tool |
| App older than the policy allows | No model, agent or tool |
| Clock set back | The latest time seen counts |

Settings, conversations and "Leave organization" (if allowed) stay available.
