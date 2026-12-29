# Test report

27 December 2026, Linux, on one computer. All data was synthetic. Databases were
disposable. Nothing contacted a real identity provider, AI provider, company
system or production server.

## Results

| Check | Result |
| --- | --- |
| `cd src-tauri && cargo check --lib` | Passed |
| `cd src-tauri && cargo test --lib` | 1203 passed, 0 failed, 26 ignored |
| `npm run typecheck` | Passed |
| `npx vitest run` | 1224 passed, 0 failed, 30 skipped |
| Policy core (`enterprise/crates/core`) | 48 passed |
| Server unit tests | 18 passed |
| Server API tests against PostgreSQL 18 | 40 passed |
| Desktop app joins, synchronizes and survives an outage, against the real server | 1 passed |
| Console against the real server (`live-check.sh console`) | 22 passed |
| Enterprise clippy, warnings as errors | Passed |
| Desktop clippy, warnings as errors | **Failed**, 5 findings outside the enterprise edition, see below |
| `node scripts/check-bundle.mjs` | Passed, 895,848 of 900,000 bytes |
| Container image, built completely from the official base images | Passed |
| Compose installation with that image and `postgres:18` (`deployment-check.sh`) | Passed, 7 steps |
| Offline bundle: create, verify, load, refuse a changed file | Passed |
| Kubernetes manifests against the 1.33 schemas | 13 of 13 valid |
| `cargo audit` in `enterprise` | No vulnerability apart from the documented exception, 1 warning |

Before this work the desktop suite had 1159 passed and 25 ignored tests, and the
frontend 1173 passed and 8 skipped. Every desktop test of that list still
exists and passes.

The desktop and frontend suites ran in parallel parts. The 30 skipped frontend
tests are 8 that were skipped before and the 22 console tests, which run in
`live-check.sh`. The desktop test against the real server counts among the
ignored ones and runs there too.

One existing test, `src/knowledge/visual/runtime.test.ts`, was interrupted once
by its own time limit while three suites and a lint run shared the processor.
It passed alone three times and in the complete run that is reported above.

### Findings of the desktop lint

These are in uncommitted work outside the enterprise edition and were not
changed: an unused function in `connectors.rs`, `document_index.rs` and
`external_editors.rs`, a complex type in `external_editors.rs`, and identical
branches in `verification_observer.rs`. The CI job "Backend" fails until they
are fixed.

## What the tests cover

| Area | Tests |
| --- | --- |
| Policy layers, conflicts, classification, commands | `core/src/evaluate_tests.rs` |
| Detection, redaction, encoded text, unreadable content | `core/src/dlp_tests.rs` |
| Organizations cannot reach each other, row-level security, migrations, master key | `tests/api/tenancy.rs` |
| Roles, team and project limits, last owner | `access.rs` |
| Single sign-on, PKCE, refresh, revocation, SCIM | `identity.rs`, with a local identity provider |
| Versions, second approver, rollback, signing keys | `policy.rs` |
| Audit chain, gaps, retention, webhooks, incidents, deletion | `audit.rs` |
| Gateway: formats, streams, refusals, fallback | `gateway.rs`, with a local provider |
| Parallel requests at a hard limit, single charging, approvals | `spending.rs` |
| Library, sharing, shared tasks | `library.rs` |
| Search access, removal, all source types | `knowledge.rs`, with local stand-ins |
| Enforcement in the app, personal use unchanged, damaged data, offline | `src-tauri/src/enterprise` |
| Screens for members, locks, questions, sharing | `src/enterprise/*.test.tsx` |
| Console: sign-in, rights, every page, main forms | `enterprise/admin/src/*.test.tsx` |
| Installation, TLS, limits of the containers, backup, restore, wrong key, shutdown | `deployment-check.sh` |

These tests found and fixed real mistakes, among them a missing file in the
image, a backup check that refused good backups, and a proxy setting that did
not start with a public certificate. A review at the end found that corrections
to a running agent were not inspected. They are now, and tests cover it.

## Not tested

- The look of the new screens. Previews in a browser were declined for this
  project, so nobody has seen them rendered. The tests check content,
  behaviour, labels and that every style exists.
- A certificate from a public authority. Only the proxy's configuration was
  checked for it.
- Windows and macOS, a cluster, load, and everything listed in
  [limitations](ENTERPRISE_LIMITATIONS.md).

## Repeat it

```bash
docker run -d --name lmcode-test-db -e POSTGRES_PASSWORD=synthetic-test-only -p 127.0.0.1:55432:5432 postgres:18
docker exec lmcode-test-db psql -U postgres -c "CREATE ROLE lmcode_test LOGIN CREATEDB PASSWORD 'synthetic-test-only'"
export LMCODE_TEST_DATABASE_URL=postgres://lmcode_test:synthetic-test-only@127.0.0.1:55432/postgres
export LMCODE_TEST_SUPERUSER_URL=postgres://postgres:synthetic-test-only@127.0.0.1:55432/postgres

cd enterprise && cargo test --workspace && cargo build && cd ..
(cd src-tauri && cargo test --lib)
npm run typecheck && npx vitest run

PSQL="docker exec lmcode-test-db psql -U postgres" enterprise/scripts/live-check.sh
docker build -f enterprise/Dockerfile -t lmcode-enterprise-server:0.1.0 . && enterprise/scripts/deployment-check.sh
```
