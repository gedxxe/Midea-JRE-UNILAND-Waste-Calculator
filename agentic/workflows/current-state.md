# Current state

Last updated: 2026-12-06 evening by the Claude coordinator (v0.12.0-alpha release prepared). Update this file at the end of every coordinator session.

## Production

- Website production: `0.12.0-alpha` at `a47a006` (verified at `https://midea-jre.vercel.app/build-info.json`). `METER_CONFIG_ENABLED=true` set in Vercel Production on 2026-12-06 with owner approval and redeployed (`dpl_47FQMqm4hGPbwBe4LK86wwwkH7NR`, same commit); the public route reports `enabled: true`, version 0 for both factories and no notes; editor assets serve 200; unauthenticated version reads return 401.
- Database: migrations 001-015 applied. 015 (meter configuration) applied 2026-12-06 20:28 WIB with owner approval after a fresh encrypted, read-back-verified backup (`.vercel/backups/meter-config-015-before-1796563716505.dpapi`); 16 application tables and existing grants compared unchanged inside the transaction, 15 checksums, idempotence and restricted runtime permissions verified. Private result: `.vercel/meter-config-015-result.json`.
- Firmware station (installed in the panel box): runs `4.2.0-rc.10`. Firmware `main` is `4.2.0-rc.11` (`a5e37a0`), not flashed yet (no USB access since installation).

## Codex quota

The Codex **weekly** limit is exhausted until about 2026-12-10 15:05 WIB. The owner chose to let Claude finish the remaining work itself. Do not start Codex workers before the reset; ask the owner how to proceed after it.

## Workstream: configurable meters v0.12.0 ([meter-config-v0.12/](meter-config-v0.12/README.md))

All slices are merged into the integration branch `codex/v0.12.0-alpha`: #151 design, #150 S-AUTH, #153 S-CORE-A, #154 S-DB, #157 S-DB metadata, #155 editor, #158 S-CORE-B (consumers, server persistence of published versions, editor assets). The version bump to `0.12.0-alpha` is the last commit on that branch.

All Codex dispatches for this run are finished or stopped (`run_867dd2920de1`). The `wip/*` snapshot branches are obsolete and can be deleted.

Next actions, in order:

1. Done: v0.12.0-alpha merged to main (#159) and live with the flag off.
2. Done: production migration 015 applied (owner approval 2026-12-06).
3. Done: `METER_CONFIG_ENABLED=true` in production (owner approval 2026-12-06), verified.
4. Next, with the owner: sign in as `power-engineer`, open account menu -> Meter configuration, publish a first small version (effective on or after 2026-12-05 00:00 WIB), and check the reading table, report preview, Excel row, blank templates (no notes before login) and graphs on desktop and mobile.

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

- Website #156 merged (`3fecb5a`).
- Firmware #59 merged (`57e939f`); firmware follow-up fixes in #60.
- Firmware #60 merged. Both owner checkouts were fast-forwarded.

## Open PRs not ours

Dependabot #138 (prettier 3.10.1) and #139 (@playwright/test 1.65.2). Leave until v0.12.0 lands; #139 failed CI before.

## Housekeeping

- `%USERPROFILE%\.platformio\packages-moved-20261203` (old Arduino 2.0.17 framework backup) can be deleted once the owner agrees.
- Several worktrees carry an unrelated local `package-lock.json` diff; never commit it.
