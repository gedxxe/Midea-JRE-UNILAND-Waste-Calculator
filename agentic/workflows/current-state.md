# Current state

Last updated: 2026-12-06 by the Claude coordinator before an account switch. Update this file at the end of every coordinator session.

## Production

- Website production: `0.11.72-alpha` at `6426d99` (verified at `https://midea-jre.vercel.app/build-info.json`).
- Database: migrations 001-014 applied. 015 not applied.
- Firmware station (installed in the panel box): runs `4.2.0-rc.10`. Firmware `main` is `4.2.0-rc.11` (`a5e37a0`), not flashed yet (no USB access since installation).

## Codex quota

Workers hit the 5-hour limit on 2026-12-06 around 10:15 WIB (reset about 14:42 WIB). Weekly limit was about 23 percent left. Specs must say "do not poll CI".

## Workstream: configurable meters v0.12.0 ([meter-config-v0.12/](meter-config-v0.12/README.md))

Integration branch `codex/v0.12.0-alpha` head `6a5ed54` (contains #151 design, #150 S-AUTH, #153 S-CORE-A, #154 S-DB). It does NOT yet contain main's `6426d99` (#152 hover, v0.11.72); S-CORE-B merges `origin/main` itself.

| Worker         | Dispatch / terminal                      | Worktree (under `C:/Users/Lenovo/orca/workspaces/Midea-JRE-UNILAND-Waste-Calculator/`) | State                                                                                                                                                                                 | Next action                                                                                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-CORE-B       | `ctx_7bc9b988a467` / `term_8ca83bdf-...` | `mc-design` on `feat/mc-core-b`                                                        | Six step commits pushed (head `3bb0351`): engine, worksheet/Excel, raw/import by id, draft versions, graph ids, catalog wiring. About 10 files uncommitted on disk. Stopped by quota. | After reset: "commit WIP, merge origin/codex/v0.12.0-alpha, finish steps 6-7 of [specs/w5-core-b.md](meter-config-v0.12/specs/w5-core-b.md), golden suite byte-identical, all gates, PR into codex/v0.12.0-alpha, do not poll CI."                                                                                            |
| Editor         | `ctx_2778aa54a292` / `term_591a1254-...` | `mc-editor` on `feat/mc-editor`                                                        | PR #155 head `f86a642` audited: logic OK, needed density fixes. Local commit `5410858` "Fit more equipment..." exists, not pushed; tests were running when quota ended.               | After reset: "finish the density task (one-line equipment header, collapsible meters, search, expand/collapse all, wording 'Built-in configuration (version 0)', real JRE screenshots), rerun spec, push, report, do not poll CI." Then audit screenshots in `C:/Users/Lenovo/AppData/Local/Temp/midea-meter-config-editor/`. |
| S-DB follow-up | `ctx_a9e9e4c76614` / `term_1ead62bc-...` | `mc-db` on `feat/mc-db` (3 uncommitted files)                                          | Adding author display name and reason to `GET ?meterConfig=versions` for editor sessions only. Stopped by quota.                                                                      | After reset: "commit WIP to a new branch feat/mc-db-meta from origin/codex/v0.12.0-alpha (merge or cherry-pick your work), finish, tests for both audiences, PR, do not poll CI."                                                                                                                                             |

Ready-to-send resume bodies for these three workers: [meter-config-v0.12/resume-messages.md](meter-config-v0.12/resume-messages.md).

Merge order into integration: editor (#155) and S-DB follow-up in any order, then S-CORE-B last (it wires the editor entry point). Then the finish line in [meter-config-v0.12/README.md](meter-config-v0.12/README.md#finish-line).

## Workstream: IoT gas live upload ([iot-gas-live.md](iot-gas-live.md))

Website `0.11.71` holds the last live value (greyed) instead of dropping to "--". Firmware rc.11 adds live-path counters to find why live samples arrive intermittently; needs a USB flash and 5-minute observation when the owner has access.

## Documentation PRs

- Website #156 `docs/agentic-workspace` (this folder) and firmware #59 `docs/agentic-workspace` (firmware `agentic/`). Merge when their checks pass on the exact head.

## Open PRs not ours

Dependabot #138 (prettier 3.10.1) and #139 (@playwright/test 1.65.2). Leave until v0.12.0 lands; #139 failed CI before.

## Housekeeping

- `%USERPROFILE%\.platformio\packages-moved-20261203` (old Arduino 2.0.17 framework backup) can be deleted once the owner agrees.
- Several worktrees carry an unrelated local `package-lock.json` diff; never commit it.
