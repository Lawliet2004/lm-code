# Hand-off: multi-account auth (remaining work)

Context: plan at `/home/papan/.gemini/antigravity/brain/31b59d0e-ece5-4c5e-b952-c7bb7280ef45/multi_account_plan.md`.
Do not reset, stash or clean the working tree (see AGENTS.md).

## Already done
- `provider_hub/types.rs`: `assign_isolated_profile` (non-primary Antigravity/Codex instances get a private dir in `normalized()`), duplicate `home_path`/`shadow_home_path` rejected in `validate()`, tests in `multi_account_tests`.
- `provider_hub/drivers/antigravity.rs`: isolated profiles set `AGY_ACP_FORCE_FILE_STORAGE=1`.
- `cargo test --lib provider_hub`: 35 passed.

## Remaining
1. UI: in `src/settings/providers/` show the isolated profile path and the signed-in email per instance (from the probe result) so accounts are distinguishable.
2. Backend: add a `logout_all_instances` Tauri command. For each enabled codex, antigravity and opencode instance call the driver's `run_logout`; skip Claude. Return a per-instance result list. Register it in `lib.rs` and add the `invoke` name in `src/lib/api.ts` (a test checks the names match).
3. Tests: Rust test for logout-all with a fake driver; vitest for the UI label.
4. Verify: `cd src-tauri && cargo test --lib provider_hub`, `npx vitest run`, `npm run typecheck`. `chat::*` tests need loopback TCP and fail in the sandbox, so ignore those.
5. Manual: add a second Antigravity account, confirm a different email shows, run logout-all, confirm every instance shows signed out.

## Open question
What exactly fails when adding a second Antigravity account? `config.rs::isolated_account_home` already isolates UI-created instances, so the original cause may be elsewhere.
