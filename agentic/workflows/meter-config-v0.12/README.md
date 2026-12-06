# Workstream: configurable power meters (v0.12.0-alpha)

Owner request (2026-12-05): replace the hardcoded JRE/UNILAND electricity equipment with a modular, versioned configuration without destroying existing data. Equipment can be added (new or existing name) with optional notes; each meter ratio is Direct or a custom multiplier xN; equipment and meters reorder by smooth drag and drop; templates, report copy, raw copy and a configurable Excel column mapping follow the configuration; renames flow into graphs and tables. Only the admin account `power-engineer` may change it, with password re-entry and a warning confirmation on every submit. A hover highlight bug in the reading table was fixed separately (v0.11.72).

## Documents

| File                                                                                                                                        | Purpose                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [contract.md](contract.md)                                                                                                                  | Binding requirements R1-R7, non-destructive invariants I1-I12, data model, worker rules.                                                                                     |
| [amendments.md](amendments.md)                                                                                                              | Coordinator decisions that override the design doc (A1-A8): real S-AUTH interfaces, owner decisions, Excel scope, slice split.                                               |
| `docs/meter-config-design.md` on branch `codex/v0.12.0-alpha` (read with `git show origin/codex/v0.12.0-alpha:docs/meter-config-design.md`) | Architect's detailed design: consumer inventory, persistence and remapping, version-0 generator, resolver, migration 015, API, validator, golden test plan, slice ownership. |
| [specs/](specs/)                                                                                                                            | The exact worker specs sent, one per slice (audit trail and templates).                                                                                                      |
| [../current-state.md](../current-state.md)                                                                                                  | Live status of every slice.                                                                                                                                                  |

## Architecture in one page

- **Versioned, append-only configuration** per factory in `meter_app.meter_config_versions` (migration 015). Version 0 is generated from today's code (`buildBuiltinMeterConfig`) and is never stored. Each new version needs an effective-from WIB date and time (floor 2026-12-05 00:00, strictly after the previous version) and a reason.
- **Resolution by period start**: `createMeterConfigResolver(catalog).resolve(factory, startWIB)`. A period always uses the version in force at its start reading; stored outputs never change.
- **Stable ids**: `JRE:r12`, `JRE:r12:m2` for seeded rows/meters; `row:<uuid>` / `meter:<uuid>` for new ones. Names, order, notes and factors change; ids never do. Graph keys map legacy `rN`/`wN` aliases to ids.
- **Drafts stay positional** and carry `meterConfigVersion` (absent = v0). `remapMeterDraft` maps by id only on a real edit; archived meters keep their values in hidden slots. A database trigger rejects writes whose version does not match the period start (stale-writer fence).
- **Feature flag** `METER_CONFIG_ENABLED` (server env, default off). Off or tables missing = exactly today's behaviour.
- **API** inside the existing `api/users.js` (no new serverless function): `GET ?meterConfig=versions` (signed-in, full), `GET ?meterConfig=public&at=` (no notes, no DB when flag off), `POST action=meterConfigValidate`, `POST action=meterConfigPublish` (through `withMeterConfigPublish`: guard, validate, Argon2 password step-up, insert, audit, one transaction).
- **Golden baseline**: `tests/meter-config-golden.test.mjs` + `tests/fixtures/meter-config-golden/` were captured from unchanged code. They are the law: every consumer refactor must keep them byte-identical.

## Slices and owners

| Slice        | What                                                          | Branch / PR                 | Status                                                                                  |
| ------------ | ------------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------- |
| W1 design    | Inventory and design doc                                      | `feat/mc-design` #151       | Merged into integration                                                                 |
| W2 hover     | Table hover highlight, v0.11.72                               | `codex/v0.11.72-alpha` #152 | Merged into main, live                                                                  |
| W3 S-AUTH    | `power-engineer` guard, step-up, confirm dialog               | `feat/mc-auth` #150         | Merged into integration                                                                 |
| W5 S-CORE-A  | Pure model, seed, resolver, validator, remap, golden baseline | `feat/mc-core-a` #153       | Merged into integration                                                                 |
| W4 S-DB      | Migration 015, store, routes, stale-writer fences             | `feat/mc-db` #154           | Merged into integration                                                                 |
| W6 editor    | Config panel UI, drag and drop, Excel mapping, publish flow   | `feat/mc-editor` #155       | Merged into integration (#155)                                                          |
| W4 follow-up |                                                               | `feat/mc-db-meta` #157      | Merged into integration                                                                 |
| W5 S-CORE-B  |                                                               | `feat/mc-core-b` #158       | Merged into integration (server wiring and asset allowlist finished by the coordinator) |

Exact heads and next actions: [../current-state.md](../current-state.md).

## Finish line

1. Done: S-CORE-B, editor and the W4 follow-up are merged into `codex/v0.12.0-alpha` after audit and green CI (the integration branch is not protected: read `gh pr checks` yourself). Confirm the editor files are allowlisted in `scripts/assets.mjs` and that a production build loads the editor for `power-engineer` (no 404).
2. On the integration branch: bump to `0.12.0-alpha` (package.json, lock, README x3, AGENTS milestone, CHANGELOG), add a concise "Configurable meters" section to `AGENTS.md`, update `docs/meter-rules.md` Excel wording (JRE E:BA).
3. Full gates (verify, integration, full e2e), PR `codex/v0.12.0-alpha` -> `main`, audit, merge on green, verify production `build-info.json`. The feature flag stays off.
4. Ask the owner to approve production migration 015 (procedure in [../../skills/production-migration.md](../../skills/production-migration.md)), then, separately, to turn on `METER_CONFIG_ENABLED`.
5. With the owner, publish the first real version through the editor as `power-engineer` and check report, Excel row, templates and graphs.
