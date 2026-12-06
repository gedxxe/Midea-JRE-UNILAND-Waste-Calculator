# Backlog and open owner decisions

Everything known to be unfinished, deferred or waiting on the owner, across both repositories. Move an item to `current-state.md` when someone starts it; delete it when it is done and recorded.

## Waiting on the owner

| Item                                                                                | What is needed                                                                                    | Where                                                                    |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Production migration 015 (configurable meters)                                      | Explicit approval after v0.12.0 is merged to main                                                 | [../skills/production-migration.md](../skills/production-migration.md)   |
| Enable `METER_CONFIG_ENABLED` in production                                         | Separate approval after 015                                                                       | [meter-config-v0.12/README.md](meter-config-v0.12/README.md#finish-line) |
| First real configuration version                                                    | Owner as `power-engineer` publishes with the editor; verify reports, Excel row, templates, graphs | same                                                                     |
| Flash firmware rc.11 on the installed station                                       | USB access to the panel box                                                                       | firmware repo `agentic/workflows/iot-gas-live.md`                        |
| Delete `%USERPROFILE%\.platformio\packages-moved-20261203`                          | Owner yes                                                                                         | housekeeping                                                             |
| Dependabot #138 (prettier 3.10.1), #139 (@playwright/test 1.65.2, failed CI before) | Decide after v0.12.0 lands                                                                        | GitHub                                                                   |

## Website, not started

- Import validation gap (from `AGENTS.md`): a JRE blank template with only `Air Compressor Flow` filled returns `IMPORT_EMPTY` because the importer checks electricity slots only. Fix with atomic Apply/Undo and opposite-observation preservation tests.
- The original production missing-reading incident remains unresolved and must never be described as fixed.
- Optional: lengthen website gas heartbeat/live intervals (for example heartbeat 30 s, live 5 s) to reduce TLS handshakes; needs an owner decision and a firmware counterpart.
- Unknown local worktrees `lumpfish` (`gedxxe/lumpfish`) and `prawn` (`gedxxe/fix-after-production-date`) were not created by the coordinator. Ask the owner before touching them.

## Firmware, deferred with reasons

- Intermittent gas live upload: investigate with rc.11 counters (firmware `agentic/workflows/iot-gas-live.md`).
- Reliability items from the factory audit (not implemented): HTTPS opens a new TLS handshake per request (heartbeat every 15 s, live every 2 s while watched) -> consider connection reuse; a 401/403 from the website latches uploads until reboot -> consider a recoverable latch; long soak test not done; RS485 and RTC battery commissioning checks on site.
- Bloat audit (not applied): about 9.7 KB RAM in the idle wire-v1 LoRa service (not lazy because the worker publishes the settings view; removal judged unsafe), about 52 KB flash in OLED packet de-duplication (flash is not the constraint). Only the diagnostic log copies were removed (rc.10).
- One unexplained panic on rc.10 at about 125 s uptime; not reproduced since.
