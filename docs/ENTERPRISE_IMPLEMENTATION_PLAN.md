# Enterprise edition: implementation plan

Created 27 December 2026. Progress is tracked in [ENTERPRISE_PROGRESS.md](ENTERPRISE_PROGRESS.md).

## What already exists and is reused

| Need | Existing code | How it is reused |
| --- | --- | --- |
| Tool authorization | `permission_rules::decide_for_agent_tool`, used by main chat, nested programs and subagents | The enterprise decision is applied to its result. The stricter of the two wins |
| Common tool dispatch | `AgentTool::call_with_execution_budget` | Second, independent check, so a caller that skips authorization is still refused |
| API inference | `inference::Backend::stream`, the only sender for chat, titles, subagents, visuals and probes | Provider, model, limit, DLP and budget checks run here |
| Connected agents | `provider_hub::runner::run_provider_turn` | Agent, account and approval-mode checks run before the process starts |
| User commands | The single `invoke_handler` closure in `lib.rs` | Command gate for terminal, export, connectors, plugins, skills and settings |
| Path rules | `permission_rules` path matching, `cap-std` scoped access | Protected paths use the same path resources |
| Credential storage | `vault.rs` (AES-256-GCM, key in the OS keychain) | Holds enterprise session tokens |
| HTTP policy | `http_client.rs` | Enterprise client uses the no-redirect policy |
| Settings | `src/settings/registry.ts`, `SettingsRouter.tsx`, `tokens.css` | Adds one Enterprise group. No parallel shell or theme |

## Layout

```text
enterprise/
  crates/core     Policy engine, DLP, classification, audit chain, signed bundles. No I/O.
  crates/server   Axum + PostgreSQL service, AI gateway, SCIM, SSO, jobs.
  admin/          Web administration console (React, shares src/tokens.css).
  deploy/         Compose, Kubernetes manifests (Kustomize), backup, offline bundle.
src-tauri/src/enterprise/   Desktop runtime: enrolment, sync, enforcement, audit outbox.
src/enterprise/             Desktop settings screens and prompts.
```

`core` is compiled into both the desktop app and the server. A policy simulated on the
server is therefore evaluated by the same code that enforces it on the device.

## Decisions

1. **Layers are never merged into one document.** Each applicable policy stays a layer.
   A request is evaluated against every layer and the most restrictive answer wins. A
   lower layer cannot loosen a higher one, and each refusal names the policy that caused it.
2. **Fail closed.** A managed installation whose policy is missing, invalid, expired or
   revoked gets a built-in safe-mode layer. It never becomes a personal installation.
3. **Users belong to one organization.** A person in two organizations has two user rows
   and two sessions. An identity provider in one tenant cannot assert an identity in another.
4. **Two tenant barriers.** Every query filters by organization, and PostgreSQL row-level
   security rejects rows from other tenants if a query forgets to.
5. **Opaque agents are restricted, not claimed.** Connected CLI agents make their own
   network calls. If a policy requires inspection or a control the agent cannot honour,
   managed use of that agent is refused.
6. **Personal mode pays one atomic load.** No file is created, no task is started and no
   request is made until a managed configuration or an enrolment exists.
7. **Secrets and content never enter audit events.** Events carry detector names, counts,
   hashes and identifiers.
8. **SAML goes through a broker.** Keycloak or another maintained broker terminates SAML
   and presents OpenID Connect. The server does not parse SAML assertions.

## Order of work

1. Core crate: policy, DLP, classification, protected paths, audit chain, bundles.
2. Server foundation: configuration, migrations, row-level security, sessions, RBAC, audit.
3. Phase 1 server: organizations, teams, devices, policies, providers, simulation, bundles.
4. Desktop runtime: managed configuration, enrolment, sync, enforcement, settings screens.
5. Phase 2: DLP hooks, protected files, classification, audit pipeline, incidents, SIEM.
6. Phase 3: OIDC, SCIM, custom roles, usage, budgets, administration console.
7. Phase 4: knowledge, shared resources, collaboration, gateway, deployment assets.
8. Threat model, guides, test report, limitations.

## Verification

- `cargo test` in `enterprise/` against a disposable PostgreSQL container.
- The four commands in `AGENTS.md`, compared with the baseline recorded before the work.
- Console component tests and a smoke test of the container image.

Live identity providers, SaaS knowledge sources, Kubernetes clusters, Windows and macOS are
not available in this environment. Their integrations are tested against local fixtures and
listed as unverified in [ENTERPRISE_LIMITATIONS.md](ENTERPRISE_LIMITATIONS.md).
