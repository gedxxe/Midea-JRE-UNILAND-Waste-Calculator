# Current state

Last updated: 25 December 2026. Only what is true now and what is open. The coordinator replaces old facts at the end of every session; history is in `git log` and [CHANGELOG.md](../CHANGELOG.md).

## Website

- `main` is v0.13.16-alpha. The versions since v0.13.13-alpha correct 12 defects of the autosave, most of them a reading that became blank or wrong while the page said Saved. Random tests with two devices found them. Operators must reload open pages to get the correction. The second audit of security and reliability on 24 December is v0.13.11-alpha: do not roll back below that version while an account has two values for one shared shift reading ([deployment](../docs/deployment.md)).
- The operators use the intranet server since 21 December, when the Neon quota ran out. It takes each merge into `main` by itself. v0.13.10-alpha was read there on 24 December. Later versions are not confirmed: read `/build-info.json` in the office network. Vercel serves v0.13.11-alpha.
- In work: nothing. The browser tests share their mocks in `tests/browser/fixtures.js`; use them for new tests.
- Only 273 bytes are left under the limit for public files in `scripts/check.mjs`. The next feature must raise it by its measured size.
- Meter configuration on Neon: migration 015 is applied, the flag is on, JRE has version 1 (effective 5 December 2026, 00:00 WIB), UNILAND has version 0.
- Migrations: the Neon development branch had 001 to 018 on 16 December. The level of the intranet database is not recorded here; read it before the next migration ([how](operations.md#production-migration)).

## Devices

- `main` of the Client is 4.2.0-rc.17, `main` of the Gateway is v0.3.4. Neither version has run on a board. The shared contract is byte-equal in all three repositories.
- `flow-02` runs rc.14 since 23 December, 16:33. It stored the 17:00 hour from the real meter. Its arrival on the website was not seen, because the cable was unplugged.
- `flow-01` runs rc.14 since 24 December, 18:21, and showed a value of the real meter on its display. A full hour with this version and the arrival of older hours on the website were not seen.
- Both stations still have to be updated from rc.14 to rc.17, each with its own private image.

## Next steps

1. Try one JRE date before 5 December 2026 on the intranet server.
2. `flow-02`: see on the website that the 17:00 hour and the following hours arrived.
3. `flow-01`: see on the website that the 19:00 hour of 24 December and the older hours arrived.
4. Gateway: prove a LoRa turn and the delivery of records on hardware, without duplicate readings.

## Waiting for the owner

- Switch on the Gateway route on the intranet server (`IOT_GATEWAY_ENABLED`) and create the Gateway's credential there.
- The meter page with the filter **Scheduled** reads the whole history of cards without checkpoints, up to 2 s for each request with two years of data. An index removes this: `CREATE INDEX ON meter_app.iot_readings(device_id, captured_at DESC) WHERE event_type='checkpoint'`. It is a migration.
- Rounding in the copied JRE report: a result that ends in exactly half of the last digit goes down in some cases and up in others (1.595 gives 1.59, 1.125 gives 1.13). Shall a half always go up in new reports? Stored reports stay as they are (`C10`).
- Sign-in limit (`S8`): ten wrong passwords for a known name block that name for up to 15 minutes, also with the right password. A design that counts per name and address exists and is not built.

- Graph of a combined period and Outdoor meter 3 (`J8`): both readings of the combined period exist, but the reading of a day in the middle is blank. The graph and the monthly table then show the single days, which count this meter as zero. Its part is missing from Outdoor and added to Window. Shall these two show as unavailable for such days, or stay as they are? Copied reports are not affected.
- Meter added at a time inside a day (`M9`): when the operator moves a shift start back over that time, the reading of the added meter at the end of the same shift is removed, and the blank is saved. **Undo** returns it. Start times at 00:00 avoid it. Shall the reading stay?

## Open, not started

Website:

- The missing readings of October 2026 are not explained. Never call them solved.
- When `METER_CONFIG_ENABLED` is switched off after a version was published, a save shows **Not saved**, but a page that opens such an account still says that the account cannot be reached. Do not switch it off.
- Low: a Historian record is opened while another device has a newer value for the same reading. When the record equals the copy that this page last confirmed, the newer value stays without a question. Both values remain in the Historian.
- Low: a write gets no answer, the operator types the old value again and reloads the page before the next write. The other value returns. A correction needs a new field in the stored browser copy.
- When After production and Night hold different values for the shared reading, changing the shift time and changing it back gives Night the value of After production. **Undo** returns it.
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
