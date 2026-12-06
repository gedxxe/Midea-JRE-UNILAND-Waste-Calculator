<!-- Historical worker spec as sent by the coordinator. Kept as a template and audit trail. -->

ROLE: W3, slice S-AUTH of the configurable power-meter redesign. Build the authorization + step-up + confirmation primitives that the config editor will use. Nothing else.

READ FIRST: agentic/workflows/meter-config-v0.12/contract.md (R6, I10, I11, workflow rules), then AGENTS.md "Accounts and database", docs/accounts.md, server/auth.js, server/password.js, server/http.js, server/auth-handlers.js, api/users.js, ui/accounts.js, ui/dialog-motion.js, i18n/catalog.js.

Branch `feat/mc-auth` from origin/codex/v0.12.0-alpha. PR into codex/v0.12.0-alpha (NOT main). Do not merge. No version bump.

BUILD:

1. server/meter-config-auth.js (new, pure-ish, no HTTP):
   - `isMeterConfigEditor(account)` -> true only when account.username === 'power-engineer' (exact, case-sensitive, after the existing normalization rules; document which), role === 'admin', active, and no pending required password change.
   - `assertMeterConfigEditor(session)` -> throws the existing HTTP error type with 403 code METER_CONFIG_FORBIDDEN otherwise (no detail about why).
   - `verifyMeterConfigStepUp(client, session, password, requestMeta)` -> re-verifies the password with server/password.js Argon2 against the CURRENT stored hash inside the caller's transaction/client; constant-time behaviour as existing login; per-account AND per-IP rate limit reusing the existing limiter (e.g. 5 failures / 15 min -> 429 METER_CONFIG_STEP_UP_LOCKED); writes an audit row for every attempt (success/failure) using the EXISTING audit table/writer in server/auth.js with new action names `meter_config_step_up_ok` / `meter_config_step_up_failed` (no password, no body). Wrong password -> 401 METER_CONFIG_STEP_UP_FAILED. Password must be re-entered on EVERY publish: no token, no caching.
   - Export a tiny helper the future publish route will call in this order: assertMeterConfigEditor -> body validation -> verifyMeterConfigStepUp -> mutation, all in one transaction.
2. Expose to the browser whether the current session may edit: add `canEditMeterConfig: boolean` to the existing session/me response (find where the session payload is built; additive field only; old clients ignore it). Never expose it as an authorization decision on the server.
3. ui/step-up-confirm.js (new, dependency-free) exporting `confirmMeterConfigChange({ title, summaryLines, warning }) -> Promise<{ password } | null>`:
   - Modal using the existing dialog motion/glass patterns: a clear WARNING sign (icon + amber/red heading) and the localized question "Are you sure you want to submit this change?" plus the summary lines (rendered with textContent only).
   - Password field (type=password, autocomplete="current-password", required), primary "Submit change" disabled until a password is typed, secondary "Cancel". Enter submits, Esc cancels, focus trap, focus returns to the opener, aria-modal, labelled/described by heading/warning.
   - The promise resolves with the password only on explicit submit; the dialog clears the field on close/cancel/identity change and never stores it (no storage, no globals, no logs).
   - A second function `showStepUpError(code)` maps METER_CONFIG_STEP_UP_FAILED / _LOCKED / FORBIDDEN to localized messages.
   - Translations in i18n (English default, Simplified Chinese, Indonesian), ordinary concise wording, no em dashes.
   - Respect reduced motion and data-panel-motion="off".
   - Add both new browser files to scripts/assets.mjs allowlist.
4. Tests:
   - Unit (tests/*.test.mjs, node test runner style used in repo): isMeterConfigEditor truth table (power-engineer admin active ok; other admin no; operator named power-engineer no; inactive no; pending password change no; username case variants no).
   - Integration (tests/integration, synthetic accounts, TEST_DATABASE_URL development DB): correct password ok + audit row; wrong password 401 + audit row; lockout after N failures 429; other admin 403; operator 403; session payload canEditMeterConfig true/false. Use a tiny test-only harness calling the helper directly; do NOT add a production route yet (S-DB adds the publish route).
   - Browser (Playwright, mocked): dialog opens with warning text in all 3 languages, Submit disabled until password typed, Esc cancels and resolves null, password field cleared on reopen, keyboard-only flow, screenshot desktop+mobile (paths in report, do not commit).
5. npm ci; npm run verify PASS; npm run test:integration PASS (if TEST_DATABASE_URL is not available in env, look for the documented local .env.local mechanism in docs/accounts.md; never use a production URL; if still unavailable, report it and run everything else); targeted e2e PASS.
   Rules: do not touch engine/schema/export/graph files, migrations, api routing beyond the session payload field. No secrets in output. Handover at ~5%: HANDOFF-auth.md (untracked) + worker_done partial.
   DELIVERABLE: worker_done with PR URL, head sha, file list, interface signatures, test PASS lines, screenshot paths, open risks.
