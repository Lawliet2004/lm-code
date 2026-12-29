# Enterprise edition: architecture

## Three ways to run LM Code

| Mode | What it needs | How it starts |
| --- | --- | --- |
| Personal | Nothing | The default. No server, no account, no extra files |
| Managed | A server that someone else operates for you | Join in Settings, or a managed file on the device |
| Self-hosted | Your own server ([deployment](ENTERPRISE_DEPLOYMENT.md)) | The same |

Managed and self-hosted run the same server program. The desktop app does not
distinguish between them. There is no LM Code cloud service that either needs.

```mermaid
flowchart LR
  subgraph Device
    UI[Window] --> RT[Rust backend]
    RT --> G{Enterprise checks}
    G --> Tools
    G --> Agents[Connected agents]
    G --> Q[(Event queue)]
  end
  subgraph Your server
    API[API and console] --> DB[(PostgreSQL)]
    GW[AI gateway] --> DB
    Jobs --> DB
  end
  G -- API models --> P[AI providers]
  Agents -- own connection --> P
  G -- approved models --> GW --> P
  RT <-- signed policy --> API
  Q -- events and usage --> API
  Jobs --> S[SIEM, webhooks]
  Jobs --> K[Knowledge sources]
  IdP[Identity provider] <--> API
```

## Parts

| Path | Content |
| --- | --- |
| `enterprise/crates/core` | Policy engine, content inspection, classification, event hashing, signed bundles. It performs no input or output |
| `enterprise/crates/server` | HTTP API, SSO, SCIM, gateway, background jobs. Axum, sqlx, PostgreSQL |
| `enterprise/admin` | Administration console. React, served by the server |
| `enterprise/deploy` | Compose, Kubernetes, backup, offline bundle |
| `src-tauri/src/enterprise` | Desktop runtime: joining, synchronization, enforcement |
| `src/enterprise` | Screens that the console and the desktop settings share |

`core` is compiled into the app and into the server. The console's policy
simulation therefore runs the code that also enforces the policy.

## Main decisions

1. **Policies stay separate layers.** They are never merged into one document.
   Every layer that applies judges each request, and the strictest answer wins.
   A refusal can name the policy that caused it.
2. **A managed device fails closed.** If the policy is missing, invalid,
   expired or revoked, a built-in restrictive layer applies. Only an explicit
   "Leave organization" returns a device to personal use.
3. **An account belongs to one organization.** A person in two organizations
   has two accounts and two sessions. A device can join both and switch.
4. **Two barriers between tenants.** Every query filters by organization.
   PostgreSQL row-level security also refuses foreign rows, so a forgotten
   filter returns nothing. The server refuses to start with a database role
   that skips row-level security.
5. **No claims about opaque traffic.** Connected CLI agents make their own
   connections. If a policy needs something that LM Code cannot enforce on an
   agent, the agent does not start, unless an administrator accepts the gap.
6. **Personal use costs one atomic load** per check, and one status call when
   the window opens. No database, task or request is created.
7. **SAML ends at a broker** such as Keycloak, which speaks OpenID Connect to
   the server. The server parses no SAML.

## Where the desktop app checks

| Path | Code | Checked |
| --- | --- | --- |
| Main chat, side chat, subagents, titles, visual answers, scheduled tasks, automations | `inference.rs`, `Backend::stream` | Provider, account, model, limits, content, classification, budget |
| Model lists and connection tests | `providers.rs` | Provider and endpoint |
| Connected agents, also in background and scheduled runs | `provider_hub/runner.rs` | Agent, account type, approval mode, content of the message, budget |
| Live Voice and dictation | `live_voice.rs`, `voice_agent/dictation.rs` | Service, account. Refused when content must be inspected |
| Every tool call | `permission_rules.rs`, and again directly before it runs in `connectors.rs` and `harness.rs` | Category, tool, command, host, connector, paths, classification, arguments |
| Terminal, exports, Git panel, editor, plugins, hooks, schedules | `invoke_handler` in `lib.rs` | Feature and paths |
| Connectors | `connectors.rs` | Connector name and host |

The organization's decision is combined with the user's own permission rules
and the stricter one wins. Full access does not change that.

## Data of the server

```mermaid
erDiagram
  organizations ||--o{ users : has
  organizations ||--o{ teams : has
  teams ||--o{ teams : contains
  teams ||--o{ projects : owns
  users ||--o{ team_members : joins
  users ||--o{ project_members : joins
  users ||--o{ role_assignments : holds
  roles ||--o{ role_assignments : grants
  users ||--o{ devices : uses
  users ||--o{ sessions : opens
  policies ||--o{ policy_versions : has
  policies ||--o{ policy_assignments : "applies to"
  organizations ||--o{ audit_events : records
  users ||--o{ incidents : causes
  providers ||--o{ models : offers
  budgets ||--o{ budget_periods : counts
  budget_periods ||--o{ budget_holds : reserves
  knowledge_sources ||--o{ knowledge_documents : contains
  knowledge_documents ||--o{ knowledge_chunks : "is split into"
  resources ||--o{ resource_versions : has
  shares ||--o{ comments : has
  shares ||--o{ reviews : asks
```

Five migrations in `enterprise/crates/server/migrations` create 52 tables:
identity, policy and audit, usage and budgets, knowledge and collaboration, and
row-level security for all of them. They only move forward.

## Data of the device

| Place | Content |
| --- | --- |
| Operating system credential store | Key of the encrypted vault that holds the session |
| `enterprise.sqlite` in the app's data folder | Joined organizations, last policy, waiting events and usage, conversation levels, installed resources |
| Managed file ([guide](ENTERPRISE_ADMIN_GUIDE.md#manage-devices-with-a-file)) | Organization, trusted keys, optional policy |

The enterprise database is separate from the personal one. Conversations
remember their organization, and other organizations do not show them.

## API

- All paths start with `/v1`. A change that breaks clients gets a new prefix.
- `GET /v1/capabilities` returns the version, the policy format and the list
  of features, so a client can ask before it uses something.
- Bodies are JSON with camelCase names. Unknown fields are refused in requests
  that change something.
- Browsers use a cookie plus the header `x-lmcode-request: 1`. Devices and
  keys use `Authorization: Bearer`.
- Errors have one shape. `rule` names the policy setting, if there is one:

```json
{ "error": { "code": "policy_denied", "message": "…", "rule": "providers.allowed" } }
```

| Area | Paths |
| --- | --- |
| Sign-in | `/v1/auth/*`, `/v1/me` |
| Organization | `/v1/organization`, `/v1/members`, `/v1/teams`, `/v1/projects`, `/v1/roles`, `/v1/devices` |
| Rules | `/v1/policies`, `/v1/policy/*`, `/v1/providers`, `/v1/models` |
| Evidence | `/v1/audit*`, `/v1/incidents`, `/v1/security`, `/v1/evidence`, `/v1/webhooks` |
| Money | `/v1/usage*`, `/v1/prices`, `/v1/budgets*`, `/v1/approvals` |
| Shared work | `/v1/knowledge/*`, `/v1/resources`, `/v1/shares`, `/v1/runs`, `/v1/notifications` |
| Standards | `/scim/v2`, `/gateway/v1` |
| Operation | `/healthz`, `/readyz`, `/metrics` |
