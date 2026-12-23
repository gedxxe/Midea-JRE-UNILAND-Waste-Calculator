# Current state

Last updated: 2026-12-23. Update this file at the end of every coordinator session.

## Update 2026-12-23 (Claude coordinator, firmware rc.14 and Gateway v0.3.1)

- Merged into `main`: Client `4.2.0-rc.14` (esp32-modbus-energy#64) and Gateway v0.3.1 (esp32-modbus-energy-gateway#11), both with green CI. The shared contract is the same file in all three repositories.
- rc.14 passed a bench run without a meter. Next: install it at `flow-02`, then `flow-01`, with one full hour of readings at each. The LoRa turn and records through the Gateway are not proven on hardware.
- v0.13.6-alpha (PR #179, Quick guide) is merged.
- Open for the owner: switch on the Gateway route on the intranet server and create a Gateway credential there.

## Update 2026-12-22 evening (Claude coordinator, v0.13.6-alpha)

- v0.13.5-alpha (PR #178, merge 092b640) is merged and runs on the intranet server; the owner confirmed it works there.
- Owner request: the Quick guide was unintuitive and outdated. `codex/v0.13.6-alpha` rebuilds it as a spotlight tour of the real Daily report (11 steps, three languages, read-only). Codex credits are exhausted; the coordinator implemented and audited it.

## Update 2026-12-22 (Claude coordinator, v0.13.5-alpha)

- The intranet server is primary since the Neon quota ran out on 2026-12-21; it runs v0.13.4-alpha (c114924). Merging `main` deploys there.
- Field report: operators on shared accounts could not change the After-production date. Reproduced on c114924: a newer account copy from another device raised Review sync, and the date silently returned to its previous value. Fixed on `codex/v0.13.5-alpha` (field merge, empty NTP-dated slots, immediate merged write, explicit message when a real conflict blocks a date change). Lessons are in [guardrails](../policies/guardrails.md).
- The same branch carries the header, footer and Grafana-style light chart changes. W5 (Codex) ran out of credits; the coordinator finished and audited it.
- Flow-01 and flow-02 images for the UNILAND gas meters are built; field flashing is not confirmed.

## Update 2026-12-16 (Claude coordinator, LoraExperimental v0.2.0)

- Branch `codex/v0.13.0-alpha` (0.13.0-alpha, LoRa Gateway support) is not merged. Owner approved deploying it to the IoT development project only.
- Development (`midea-jre-iot-dev`, Neon development branch): encrypted DPAPI backup with verified read-back first (`.vercel/iot-gateway-018-dev-backup.mjs`), then migrations 011 to 018 applied (development had only 001 to 010); second run applied nothing; all pre-existing table row counts unchanged. `IOT_GATEWAY_ENABLED=1` set on the development project and 0.13.0-alpha deployed; smoke: build-info 0.13.0-alpha, gateway and device endpoints answer 401 to invalid credentials.
- Production project, database and flags are untouched. Production activation of 018 needs its own owner approval after merge.
- Codex credits ran out during the v0.2.0 Gateway task; the coordinator finished it.
- Next: bench test with a Gateway card and a Power Meter card on development (Wi-Fi, then LoRa fallback, no duplicate readings).

## Production

- Website production: `0.12.4-alpha` (`9ab51a6`); `main` now `55c2697` (Playwright 1.65 test bump on top, no runtime change), `METER_CONFIG_ENABLED=true`, migration 015 applied. JRE configuration version 1 published by the owner (effective 2026-12-05 00:00 WIB, Indoor meters Direct). UNILAND still version 0.
- Firmware `main`: `4.2.0-rc.12` (`5a5d2c4`, gas trend store-and-forward ring in LittleFS, 120 s window, Read now clock offset). The installed station still runs rc.10; flash rc.12 when USB access is available, then run a Wi-Fi outage of at least 20 minutes and confirm the backlog drains (`/api/status` trendQueued, trendResent).

## Codex quota

Codex weekly limit exhausted until about 2026-12-10 15:05 WIB. The Claude coordinator does all work until then.

## Open work (2026-12-07)

| Item                                     | State                                                                                                    | Next                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Website #164 v0.12.4, #160, #138, #139   | merged                                                                                                   | Nothing. #139 needed a test-only fix: Playwright 1.65 rejects `toHaveValue` on `<option>`; use `toHaveJSProperty('value', ...)`.                                                                                                                                                                                                                                                                                 |
| Firmware rc.12 hardware acceptance       | not flashed                                                                                              | Needs USB access to the panel box.                                                                                                                                                                                                                                                                                                                                                                               |
| TLS keep-alive (firmware)                | not started                                                                                              | Needs hardware heap measurement first.                                                                                                                                                                                                                                                                                                                                                                           |
| Test unit on COM8 (Heltec, 8053E06FA87C) | rc.12, LittleFS formatted and mounted, Wi-Fi dual mode on Guest (NTP synced), no Modbus, not provisioned | Guest isolates clients: reach it only through its AP or serial. Never flash the flow-01 key onto it. Store-and-forward testing needs a flow meter and its own development/test source registration.                                                                                                                                                                                                              |
| Robustness backlog                       | open                                                                                                     | Archived meters keep their readings in storage on adoption (verified 2026-12-07), only a visual hint is open; flag-off path with published versions; remaining native confirm dialogs all guard destructive choices (logout unsynced, restore, conflict, delete, password reset), keep unless the owner asks; Read now server-side clock tolerance (tried and reverted in v0.12.2, needs a receipt-time design). |

Owner decisions this session: automatic adoption of the version in force (no confirmation), loading gate before the reading table renders, IoT stored slots by device capture time with receipt-time freshness, keep the Outdoor meter 3 blank-as-zero rule as is.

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

The owner's checkout `D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator` is on `main` at `55c2697` (fast-forwarded 2026-12-07); `git pull --ff-only` is safe (untracked/ignored files stay).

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

None.

## Housekeeping

- `%USERPROFILE%\.platformio\packages-moved-20261203` (old Arduino 2.0.17 framework backup) can be deleted once the owner agrees.
- Several worktrees carry an unrelated local `package-lock.json` diff; never commit it.
