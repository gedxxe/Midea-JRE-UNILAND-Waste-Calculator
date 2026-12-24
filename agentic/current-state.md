# Current state

Last updated: 24 December 2026. Only what is true now and what is open. The coordinator replaces old facts at the end of every session; history is in `git log` and [CHANGELOG.md](../CHANGELOG.md).

## Website

- `main` is v0.13.10-alpha. Undo takes back only its own action (`A21`). v0.13.9-alpha corrected three ways to lose a stored reading (Historian record with blanks, full raw import with blanks, restore of a backup), device uploads that could occupy all database connections, and unlimited audit rows. An audit of security and reliability of all three repositories on 24 December found them.
- The operators use the intranet server since 21 December, when the Neon quota ran out. It takes each merge into `main` by itself. The owner confirmed v0.13.5-alpha there. Later versions are not confirmed: read `/build-info.json` in the office network.
- In work: nothing. The browser tests share their mocks in `tests/browser/fixtures.js`; use them for new tests.
- Only 273 bytes are left under the limit for public files in `scripts/check.mjs`. The next feature must raise it by its measured size.
- Meter configuration on Neon: migration 015 is applied, the flag is on, JRE has version 1 (effective 5 December 2026, 00:00 WIB), UNILAND has version 0.
- Migrations: the Neon development branch had 001 to 018 on 16 December. The level of the intranet database is not recorded here; read it before the next migration ([how](operations.md#production-migration)).
- Open pull requests: only Dependabot, #169 (`actions/setup-node` 7.2.0), #172 (`prettier` 3.10.3) and #173 (`@playwright/test` 1.66.1). Not reviewed.

## Devices

- `main` of the Client is 4.2.0-rc.15, with the documents of #67. `main` of the Gateway is v0.3.2, with the documents of #13. The corrections of the audit of 24 December are the next versions; read the open pull requests there. The shared contract is byte-equal in all three repositories.
- `flow-02` runs rc.14 since 23 December, 16:33. It stored the 17:00 hour from the real meter. Its arrival on the website was not seen, because the cable was unplugged.
- `flow-01` still has to be updated, with its own image. Read its version and look at its RS485 wiring first: a build before rc.9 cannot read a meter on Rev.5 wiring.
- rc.15 corrects the LoRa offer of stored hours after a storage fault. It has not run on a board.

## Next steps

1. Read the version on the intranet server and try one JRE date before 5 December 2026.
2. `flow-02`: see on the website that the 17:00 hour and the following hours arrived.
3. `flow-01`: update it, then observe one full hour of readings.
4. Gateway: prove a LoRa turn and the delivery of records on hardware, without duplicate readings.

## Waiting for the owner

- Switch on the Gateway route on the intranet server (`IOT_GATEWAY_ENABLED`) and create the Gateway's credential there.
- Decide on the three Dependabot updates.
- Allow deletion of `%USERPROFILE%\.platformio\packages-moved-20261203`, an old framework backup.
- Say whether the worktree `lumpfish` (branch `gedxxe/lumpfish`) is still needed. The coordinator did not create it.

## Open, not started

Website:

- The missing readings of October 2026 are not explained. Never call them solved.
- Undo disappears after a date change that ran before the autosave; the value stays in the left period.
- Archived meters keep their readings when a new configuration is adopted, but the page gives no hint of it.
- Not examined: the configuration flag is switched off after a version was published.
- Read now depends on the device clock. A tolerance on the server was tried in v0.12.2 and withdrawn; it needs a design by time of receipt.
- Longer intervals for gas heartbeat and live values would save TLS connections. This needs the owner and a firmware change.

Firmware (details in the Client repository):

- Live gas values reach the website only at times. Next: with a meter connected and the gas page open, record the live counters for five minutes and choose the correction from them.
- No long soak test. Each request opens a new TLS connection; keeping it open needs a heap measurement first.
- One restart by panic on rc.10 after about 125 s, cause unknown, not seen again.
- RS485 and the clock battery are not fully checked at the stations.

## Check this file

```sh
git fetch origin && git log --oneline -5 origin/main
gh pr list --state open
gh pr list -R gedxxe/esp32-modbus-energy --state open
gh pr list -R gedxxe/esp32-modbus-energy-gateway --state open
gh run list --workflow CI --limit 5
orca orchestration worker-list --environment local
git worktree list
```
