# Coordinator amendments to docs/meter-config-design.md (on the integration branch) (binding, override the doc where they differ)

Status 2026-12-06: PR #150 (S-AUTH), #151 (design), #153 (S-CORE-A) and #154 (S-DB) are merged into `codex/v0.12.0-alpha`; the "not merged yet" wording below is historical.

A1 S-AUTH is already implemented (PR #150, branch feat/mc-auth). Use ITS real interfaces, not the names in design §9:

- server/meter-config-auth.js: isMeterConfigEditor(account), assertMeterConfigEditor(session) -> 403 METER_CONFIG_FORBIDDEN, verifyMeterConfigStepUp(client, session, password, {ip, env}) -> 401 METER_CONFIG_STEP_UP_FAILED / 429 METER_CONFIG_STEP_UP_LOCKED, withMeterConfigPublish(database, session, requestMeta, { validate, mutate }) (one transaction: guard -> validate() returning {password, change} -> step-up -> SAVEPOINT -> mutate(client, change); rejected publish keeps audit + failure counter).
- ui/step-up-confirm.js: confirmMeterConfigChange({ title, summaryLines, warning }) -> Promise<{password}|null>, showStepUpError(code).
- Session payload already carries canEditMeterConfig.
  Password is re-entered on EVERY publish. Never store it.
  A2 Owner decisions (2026-12-05): equipment notes are never sent before login (public projection omits the notes key at every depth). Effective-date floor: first configurable boundary 2026-12-05T00:00+07:00; each new version strictly later than the factory's latest; back-dating allowed only within that range with preview + warning.
  A3 JRE v0 Excel = the CURRENT code (E:BA, AR separator, AP Utility Area), not the older AGENTS.md text. Update AGENTS.md/docs/meter-rules.md wording in S-CORE to match the code.
  A4 Excel mapping editor scope for v0.12.0 (owner wants it fully adjustable): every column position is editable (move, insert blank, remove/blank, separator), including utility, T1-T4, air flow/ratio and water columns; what is LOCKED is the SOURCE TYPE of special columns (a utility column can move but cannot be re-pointed to an equipment). Equipment columns can be re-pointed to any active equipment of that factory with compatible unit. No guessed mapping: new equipment gets no Excel column until the editor maps it.
  A5 Archived equipment in graphs/monthly: visible in history ranges where it has data or when previously selected; blank for new periods.
  A6 Editor bundle is lazy-loaded (dynamic import only for power-engineer). Asset budget may rise by the measured size of the new files only; document the measured number in scripts/check.mjs comment.
  A7 Slice plan (each worker has exclusive files per design §9, with these changes):
- S-CORE is split. S-CORE-A (W5): meter-config.js (pure model: buildBuiltinMeterConfig, createMeterConfigResolver, getMeterConfig, validateMeterConfig, remapMeterDraft, canonical hash), meter-config-seed.js, tests/fixtures/meter-config-v0.json, tests/meter-config-golden.test.mjs (golden fixtures captured from the UNCHANGED base FIRST, committed before any consumer change), tests/meter-config-remap.test.mjs, tests/meter-config-validate.test.mjs. S-CORE-A changes NO consumer file. S-CORE-B (later worker) refactors consumers after S-CORE-A merges.
- S-DB (W4) may start immediately: until S-CORE-A merges, import the validator/resolver through a thin adapter server/meter-config-model.js that re-exports from ../meter-config.js once available; write integration tests with a synthetic minimal document and switch to the real validator after S-CORE-A merges (coordinator will tell you).
- S-UI-EDITOR (W6) may start immediately against the documented interfaces with an in-memory catalog fixture; wire to the real client/validator after S-CORE-A merges.
  A8 Every PR targets codex/v0.12.0-alpha. No version bump. Coordinator (Claude) audits and merges.
