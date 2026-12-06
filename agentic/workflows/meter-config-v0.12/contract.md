# CONTRACT: configurable power-meter equipment (target v0.12.0-alpha)

Owner request (2026-12-05, binding). Replace the hardcoded JRE/UNILAND electricity equipment paradigm with a modular, versioned configuration, WITHOUT destroying or reinterpreting any existing data.

## Owner requirements (verbatim intent)

R1 Add power-meter readings from the website: pick an existing Equipment or create a new one; optional notes (blank allowed).
R2 Meter ratio per meter: exactly two choices: Direct (x1) or custom multiplier xN (N > 0, decimal allowed, e.g. x40, x1000, x0.16).
R3 Drag and drop to reorder equipment rows (and meters inside an equipment). Smooth macOS/React-like motion (spring/FLIP), not jerky; keyboard reorder alternative; reduced-motion respected.
R4 Blank reading template (pre-login and in app), raw copy output, final factory report copy, and the Excel row copy all follow the configuration. The Excel row layout is itself configurable in a settings/control panel (column mapping), no "magic".
R5 Rename existing equipment/meters. Graphs, monthly tables and data tables follow the configuration (parent table).
R6 Only the admin account with username exactly `power-engineer` may change configuration. Every submit requires password re-entry (step-up) AND a warning confirmation dialog ("Are you sure you want to submit this change?").
R7 Fix the table hover highlight bug: on hover only part of a multi-meter equipment row is highlighted (looks cut in half). Highlight must cover the whole equipment group cleanly with a smooth transition.

## Non-destructive invariants (any violation = reject)

I1 Never rewrite raw readings, saved autosaves, report revisions, checkpoints, imported history or stored outputs. Old stored outputs stay byte-identical.
I2 Configuration is VERSIONED and APPEND-ONLY. Each version has factory, version number, effective_from (WIB date+time, required, chosen by the editor), author, reason, document, document hash. A version never changes after publish. Periods use the version in force at their START reading time; this is the existing "mandatory meter-change clarification" rule made into UI: the editor must choose factory + effective date/time; never default to now silently.
I3 Version 0 per factory = the current built-in schema (schema.js + meter-activation + excel-row + graph-schema + worksheet mappings), generated from code. With version 0 every calculation, report text, raw export, blank template, Excel row, worksheet row, graph key and monthly value must be BYTE-IDENTICAL to today. This is proven by golden tests over both factories x all three modes (24 HOURS, AFTER PRODUCTION, NIGHT SHIFT), incl. existing deduction/net/floor/activation/inactive rules and legacy layouts 1-6/1-3.
I4 Stable identities: every equipment and every meter gets an immutable id. Seeded ids are deterministic from today's identity (equipment graph key r0..rN / legacyIndex, meter index). Names, order, notes and factors can change; ids never. Graph series and monthly rows key by id; legacy graph keys stay readable.
I5 No hard delete of equipment/meters that ever had data: "Archive" (hidden from new periods, still resolvable for old ones). Restore allowed.
I6 Existing advanced rules (deductMeters, netMeter, floorNetAtZero, meterReportFrom, zeroWhenUnavailable, allowInactive, MWh units, report numbering/spelling) are carried in the config document by id reference and keep working. Editing those rules in the UI is OUT of scope for v0.12.0 (show them read-only with a lock icon and plain explanation); the editor must refuse changes that would break a reference (e.g. archiving a meter another row deducts) with a clear message.
I7 Missing data is never zero; unit/precision/number parsing rules in AGENTS.md "Calculation rules to preserve" stay.
I8 Browser drafts keep positional arrays today. Do NOT change persisted draft/report formats unless unavoidable; if a new version changes order/slots, map by stable id exactly like meter-layout.js maps layouts today (each draft records the config version it was written with). Old clients writing an older version must be rejected like stale layouts are today.
I9 Feature flag METER_CONFIG_ENABLED (server env, default off). With the flag off or the tables absent, the app behaves exactly as today (built-in version 0). Migrations are explicit, additive, never a build step; production migration needs a fresh encrypted read-back-verified backup and the owner's explicit approval (Claude asks; workers never touch production).
I10 Vercel Hobby: 12 functions max, 11 exist in api/. Do not add an api/ file; extend an existing handler (preferred: api/users.js for admin config) with fixed routes and the existing http/origin/body/rate-limit helpers.
I11 Security: server re-checks username === 'power-engineer' AND role admin AND active AND no pending password change on every config mutation; step-up = password verified with server/password.js Argon2 within the same request (or a <=5 min single-purpose step-up token bound to session id, invalidated on logout/password change); rate-limited; audit row per attempt (success/failure, no password, no document body in logs). Reads of the resolved config are available to every authenticated user (operators need it to fill tables). Public pre-login blank template uses only the published config WITHOUT notes. OWNER DECISION 2026-12-05: equipment notes must never be shown or sent before login (public template endpoint/payload omits notes entirely); notes are visible only to authenticated users.
I12 Browser runtime stays dependency-free: drag and drop via Pointer Events + FLIP + CSS transforms (no library), with keyboard (Space to grab, arrows to move, Space to drop, Esc to cancel) and aria-live announcements.

## Data model (proposal; architect may refine with reasons)

- meter_app.meter_config_versions(factory text check in ('JRE','UNILAND'), version int, effective_from timestamptz, document jsonb, document_hash text, author_user_id, reason text, created_at, PK(factory,version), unique(factory,effective_from)); append-only trigger rejects UPDATE/DELETE; runtime role SELECT+INSERT only.
- meter_app.meter_config_audit(id, user_id, factory, action, outcome, created_at, request_meta) for step-up attempts and publishes.
- Document schema `meter-config/v1`: { factory, rows:[{ id, name, notes, unit, reportNo?, archived, graphKey, meters:[{ id, label, factor:{kind:'direct'}|{kind:'multiply', value:'40'} , archived }], rules:{...read-only legacy rules by id} }], excel:{ startColumn, columns:[{ kind:'equipment'|'blank'|'separator'|'utility'|..., ref }] }, graph:{ departments:[{ id, name, members:[equipmentId] }] } }. Factors stored as exact decimal strings.

## Workflow rules for every worker

- Base: latest origin/main of gedxxe/Midea-JRE-UNILAND-Waste-Calculator. Integration branch for the redesign: `codex/v0.12.0-alpha` (created by the first worker that needs it from origin/main). Each worker works on its own branch `feat/mc-<slice>` from the integration branch and opens a PR INTO `codex/v0.12.0-alpha`, never into main. Only Claude merges into the integration branch after audit; the final PR integration -> main happens at the end. Do not bump package.json version on slice branches (Claude bumps once at the end).
- Read AGENTS.md first (long; read Architecture, Accounts and database, Calculation rules, Verification). Node 22. `npm ci`, `npm run verify`, `npm run test:integration` needs TEST_DATABASE_URL (development only; ask if missing), `npm run test:e2e` after `npx playwright install chromium`.
- Never print secrets, never connect to production, never run migrations on production, no force push, no amend of pushed commits.
- Handover: if you reach ~5% of your remaining quota/context, STOP, write `HANDOFF-<slice>.md` in your worktree root (untracked, do not commit) with branch, last sha, done/remaining checklist, exact next command, open risks, then call worker_done with outcome partial and that file path.
- Report with worker_done: what changed (files), evidence (command + PASS lines), screenshots paths for UI, open risks.
