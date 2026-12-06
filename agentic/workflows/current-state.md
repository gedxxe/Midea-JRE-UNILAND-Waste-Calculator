# Current state

Last updated: 2026-12-06 by the Claude coordinator before an account switch. Update this file at the end of every coordinator session.

## Production

- Website production: `0.11.72-alpha` at `6426d99` (verified at `https://midea-jre.vercel.app/build-info.json`).
- Database: migrations 001-014 applied. 015 not applied.
- Firmware station (installed in the panel box): runs `4.2.0-rc.10`. Firmware `main` is `4.2.0-rc.11` (`a5e37a0`), not flashed yet (no USB access since installation).

## Codex quota

Workers hit the 5-hour limit on 2026-12-06 around 10:15 WIB (reset about 14:42 WIB). Weekly limit was about 23 percent left. Specs must say "do not poll CI". The Claude coordinator account also ran low; the owner continues with another Claude account using [../prompts/new-auditor-session.md](../prompts/new-auditor-session.md).

## Workstream: configurable meters v0.12.0 ([meter-config-v0.12/](meter-config-v0.12/README.md))

Integration branch `codex/v0.12.0-alpha` head `6a5ed54` (contains #151 design, #150 S-AUTH, #153 S-CORE-A, #154 S-DB). It does NOT yet contain main's `6426d99` (#152 hover, v0.11.72). `feat/mc-core-b` already merged `origin/main` (commit `920becd`) but not the latest integration head `6a5ed54`. The integration branch has **no branch protection**: GitHub will not block a red merge into it, so always read `gh pr checks <n>` yourself before merging.

The editor files from #155 are not in `scripts/assets.mjs`; S-CORE-B must allowlist them or the lazily loaded editor 404s in production (see the S-CORE-B resume message).

Orca run: all these workers belong to run `run_867dd2920de1` (its title mentions an old gauge fix; ignore the name). A new coordinator session must first run `orca orchestration run-use --id run_867dd2920de1` so worker replies reach it. Two finished dispatches are still open and can be stopped as cleanup: `ctx_55ca106b9aeb` (mc-auth, done) and `ctx_e61ab2d0fb02` (hover-fix, done) with `orca orchestration worker-stop --dispatch <id>`.

| Worker         | Dispatch / terminal                                              | Worktree (under `C:/Users/Lenovo/orca/workspaces/Midea-JRE-UNILAND-Waste-Calculator/`) | State                                                                                                                                                                                                                                                                                                  | Next action                                                                                                                                                                                                                                                                                                                   |
| -------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-CORE-B       | `ctx_7bc9b988a467` / `term_8ca83bdf-e288-4632-ab5a-393c7e0eb2d5` | `mc-design` on `feat/mc-core-b`                                                        | Six step commits pushed (head `3bb0351`): engine, worksheet/Excel, raw/import by id, draft versions, graph ids, catalog wiring. 9 files uncommitted on disk. Stopped by quota.                                                                                                                         | After reset: "commit WIP, merge origin/codex/v0.12.0-alpha, finish steps 6-7 of [specs/w5-core-b.md](meter-config-v0.12/specs/w5-core-b.md), golden suite byte-identical, all gates, PR into codex/v0.12.0-alpha, do not poll CI."                                                                                            |
| Editor         | `ctx_2778aa54a292` / `term_591a1254-5f06-424e-9a6e-b95a3e3b7518` | `mc-editor` on `feat/mc-editor`                                                        | PR #155 head `f86a642` audited: logic OK, needed density fixes. **Its Quality gate FAILED** (mobile `tests/browser/meter-config-editor.spec.js:235`, pointer-drag reorder, run `47600622525`). Local commit `5410858` "Fit more equipment..." exists, not pushed; tests were running when quota ended. | After reset: "finish the density task (one-line equipment header, collapsible meters, search, expand/collapse all, wording 'Built-in configuration (version 0)', real JRE screenshots), rerun spec, push, report, do not poll CI." Then audit screenshots in `C:/Users/Lenovo/AppData/Local/Temp/midea-meter-config-editor/`. |
| S-DB follow-up | `ctx_a9e9e4c76614` / `term_1ead62bc-7006-44cd-8ca1-5a1b17323e45` | `mc-db` on `feat/mc-db` (3 uncommitted files)                                          | Adding author display name and reason to `GET ?meterConfig=versions` for editor sessions only. Stopped by quota.                                                                                                                                                                                       | After reset: "commit WIP to a new branch feat/mc-db-meta from origin/codex/v0.12.0-alpha (merge or cherry-pick your work), finish, tests for both audiences, PR, do not poll CI."                                                                                                                                             |

Safety snapshots (pushed 2026-12-06 without touching the worktrees, not reviewed, never merge them): `wip/mc-core-b-snapshot` (`897fba6`, the 9 uncommitted S-CORE-B files on top of `3bb0351`), `wip/mc-db-meta-snapshot` (`70fbde3`, the 3 S-DB follow-up files on top of `015a972`), `wip/mc-editor-snapshot` (`cdec2d7`, empty commit on top of the unpushed editor commit `5410858`). If the worktrees are lost (other machine, cleanup), recreate them exactly. Only for the lost-worktree case: run from the owner checkout `D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator` after `git fetch origin`, with `<path>` under `C:/Users/Lenovo/orca/workspaces/Midea-JRE-UNILAND-Waste-Calculator/` (for example `.../mc-core-b-restored`). `git branch -f feat/mc-editor` fails while the `mc-editor` worktree still exists. Then start a worker in the restored folder with `--worktree path:<path>` and the resume message.

```sh
git fetch origin
# S-CORE-B: real branch plus the uncommitted files, left uncommitted
git worktree add <path> feat/mc-core-b && cd <path> && git checkout origin/wip/mc-core-b-snapshot -- . && git reset -q
# S-DB follow-up: start the new branch, then take the 3 files
git worktree add -b feat/mc-db-meta <path> origin/codex/v0.12.0-alpha && cd <path> && git checkout origin/wip/mc-db-meta-snapshot -- server/meter-config-handlers.js server/meter-config-store.js tests/integration/meter-config.test.mjs
# Editor: the unpushed commit 5410858 is the parent of the snapshot
git branch -f feat/mc-editor origin/wip/mc-editor-snapshot~1 && git worktree add <path> feat/mc-editor
```

Delete the `wip/*` branches after the real PRs merge.

Ready-to-send resume bodies for these three workers: [meter-config-v0.12/resume-messages.md](meter-config-v0.12/resume-messages.md).

Merge order into integration: editor (#155) and S-DB follow-up in any order, then S-CORE-B last (it wires the editor entry point). Then the finish line in [meter-config-v0.12/README.md](meter-config-v0.12/README.md#finish-line).

## Workstream: IoT gas live upload ([iot-gas-live.md](iot-gas-live.md))

Website `0.11.71` holds the last live value (greyed) instead of dropping to "--". Firmware rc.11 adds live-path counters to find why live samples arrive intermittently; needs a USB flash and 5-minute observation when the owner has access.

## Verify this file in two minutes

```sh
gh pr list -R gedxxe/Midea-JRE-UNILAND-Waste-Calculator --state open
gh pr list -R gedxxe/esp32-modbus-energy --state open
git -C "D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator" ls-remote origin main codex/v0.12.0-alpha 'refs/heads/feat/mc-*'
orca orchestration worker-list --environment local      # dispatch states (ready/working/succeeded)
curl -s https://midea-jre.vercel.app/build-info.json      # production version and commit
for w in mc-design mc-editor mc-db; do git -C "C:/Users/Lenovo/orca/workspaces/Midea-JRE-UNILAND-Waste-Calculator/$w" status --short; done
```

## Local worktrees (website, under `C:/Users/Lenovo/orca/workspaces/Midea-JRE-UNILAND-Waste-Calculator/`)

| Worktree                                                                                                                                                    | Branch                                                | Status                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| `mc-design`                                                                                                                                                 | `feat/mc-core-b`                                      | ACTIVE: S-CORE-B, uncommitted work.                                   |
| `mc-editor`                                                                                                                                                 | `feat/mc-editor`                                      | ACTIVE: editor, unpushed commit `5410858`.                            |
| `mc-db`                                                                                                                                                     | `feat/mc-db`                                          | ACTIVE: S-DB follow-up, uncommitted work.                             |
| `agentic-docs`                                                                                                                                              | `docs/agentic-workspace`                              | This documentation PR #156.                                           |
| `mc-auth`, `hover-fix`, `gas-live-fix` (`gedxxe/gas-live-fix`), `gas-trend-api`, `gas-trend-ui`, `gauge-dot-v0-11-69`, `gas-disabled-503`, `web-ui-v011164` | merged release branches                               | Finished; safe to remove only after confirming `git status` is clean. |
| `main` (Orca coordinator worktree)                                                                                                                          | `gedxxe/main` at `34dadf0`                            | Old; carries a local lockfile diff. Not used for work.                |
| `lumpfish`, `prawn`                                                                                                                                         | `gedxxe/lumpfish`, `gedxxe/fix-after-production-date` | Not created by the coordinator. Ask the owner before touching.        |

The owner's checkout `D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator` is on `main` at `8cb355b`, behind `origin/main`; `git pull --ff-only` is safe (untracked/ignored files stay).

## Release history behind the current state (website)

`0.11.66` header and meter header polish; `0.11.67` gauge sweep and nav hover; `0.11.68` disabled gas feature returns 503; `0.11.69` gauge stray dot fix; `0.11.70` automatic gas live, five-minute trend chart, hourly table, migration 014 (applied); `0.11.71` hold last live gas value greyed; `0.11.72` equipment-group hover highlight. Details: `CHANGELOG.md`.

## Coordinator scratch files

The previous coordinator's scratch folder (Windows temp) is not durable. Everything needed from it (contract, amendments, worker specs, handoff notes) is copied into this folder. Claude memory notes on this machine (`~/.claude/projects/.../memory/`) summarise the team workflow and point here.

## Backlog

Everything else that is open, deferred or waiting on the owner: [backlog.md](backlog.md).

## Documentation PRs

- Website #156 `docs/agentic-workspace` (this folder). Until it merges, `agentic/` exists only on that branch: work from the `agentic-docs` worktree or read files with `git show origin/docs/agentic-workspace:agentic/<file>`.
- Firmware #59 merged (`57e939f`); firmware follow-up fixes in #60.
- After both merge, run `git pull --ff-only` in both owner checkouts (the website checkout is at `8cb355b` and has no `agentic/` until then).

## Open PRs not ours

Dependabot #138 (prettier 3.10.1) and #139 (@playwright/test 1.65.2). Leave until v0.12.0 lands; #139 failed CI before.

## Housekeeping

- `%USERPROFILE%\.platformio\packages-moved-20261203` (old Arduino 2.0.17 framework backup) can be deleted once the owner agrees.
- Several worktrees carry an unrelated local `package-lock.json` diff; never commit it.
