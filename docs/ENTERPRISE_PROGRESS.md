# Enterprise edition: progress

Updated 27 December 2026. The plan is in
[ENTERPRISE_IMPLEMENTATION_PLAN.md](ENTERPRISE_IMPLEMENTATION_PLAN.md), exact
results are in [ENTERPRISE_TEST_REPORT.md](ENTERPRISE_TEST_REPORT.md).

"Verified" means that automated tests passed on one Linux computer. "Stand-in"
means that the other side was a local test server, not the real service.

| Phase | Part | State |
| --- | --- | --- |
| 1 | Organizations, teams, departments, projects, members, devices | Verified |
| 1 | Policies: layers, versions, rollback, simulation, conflicts, templates | Verified |
| 1 | Distribution: server, managed file, signed bundles, offline store | Verified on Linux |
| 1 | Providers, models, agents, voice | Verified with stand-ins |
| 1 | Tools, also under Full access | Verified |
| 1 | Settings pages and locks | Verified by component tests, not seen rendered |
| 2 | Content inspection, protected files, classification | Verified |
| 2 | Audit chain, delivery, incidents, dashboard, evidence, deletion | Verified, SIEM with a stand-in |
| 3 | OpenID Connect, SCIM, sessions | Verified with stand-ins |
| 3 | SAML | Through a broker. Not tried with one |
| 3 | Roles, custom roles, history | Verified |
| 3 | Usage, prices, budgets, approvals, forecast, unusual spending | Verified, also in parallel |
| 3 | Administration console, 19 pages | Verified against the real server, not seen rendered |
| 4 | Knowledge: 7 source types, 3 search methods, quality tests | Verified with stand-ins |
| 4 | Library, sharing, comments, reviews, shared tasks | Verified |
| 4 | AI gateway | Verified with a stand-in |
| 4 | Compose, backup, restore, offline bundle | Verified |
| 4 | Kubernetes | Manifests validated. Not tried in a cluster |

## Open

Everything that remains is listed in
[ENTERPRISE_LIMITATIONS.md](ENTERPRISE_LIMITATIONS.md): live verification with
real services, other operating systems, load, and an independent review.
