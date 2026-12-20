# Smart Meter Reading

Open **Smart Meter Reading** to see registered power and gas flow meters. Each section shows its card count. Power cards show the latest captured kWh and any supplied current. **Gas readings** opens live standard flow and hourly consumption. Uploaded data stays separate from operator tables, reports and graphs.

## Read a card

| Status       | Meaning                                                      |
| ------------ | ------------------------------------------------------------ |
| Connected    | Accepted device contact within 180 seconds                   |
| Offline      | The last device contact is older                             |
| Unverified   | No contact yet, or the status check failed                   |
| Disabled     | Uploads are disabled                                         |
| Live / Stale | Age of the sample, separate from device contact              |
| Meter silent | The gas watcher sees recent node contact but no fresh sample |

Open **Device details** for IDs, last contact, and capture and receipt times. A working HTTPS link can exist while the Modbus meter has no readings. The page shows stored values with up to three decimals and preserves measured zero. Missing readings stay empty. Late backfill keeps the newest capture on the card.

## Monitor and manage

- Operators can view non-removed sources owned by active admins at both factories, reload stored data and switch on Auto-sync. Admins can manage only their own sources. Personal legacy sources remain private.
- Power **Read now** requests a fresh Modbus sample through the next authenticated heartbeat. One request can be pending per source for up to 120 seconds. The cooldown is 10 seconds. Auto-sync reloads history every ten minutes, and lightweight checks continue through an already-pending request even with Auto-sync off.
- Choose **Add meter** and select the actual factory and profile. Device, meter and profile IDs are fixed after registration. Rename the card freely. Remove archives the source and disables uploads. Restore brings back the card. Replace its key to resume uploads.
- **Connection JSON** can be downloaded again and carries no key. The private firmware header includes the device key. From v0.12.6 (migration 017) a new or replaced key is stored sealed with a key derived from `AUTH_SECRET`, and **Private firmware header (.h)** on the card downloads the same header again, so a node can be reflashed with the same key. The download is owner-only, audited and allowed for active cards. Cards created before migration 017 have no stored key: use Replace key once when you are ready to reflash, because the old key stops working immediately. Rotating `AUTH_SECRET` makes stored keys unreadable; such cards also need Replace key. The quota is 100 sources per owner, including archived cards. Card management uses the shared 40-mutation/15-minute admin budget.

## Provision a pilot

1. Use a separate HTTPS development deployment, accounts and database. Set `APP_ORIGIN` to the browser origin and `IOT_PUBLIC_ORIGIN` to the origin reachable by your devices. Use the exact HTTPS origin without a path, query, trailing slash or explicit default port. Provisioning uses `/api/iot-ingest` for meters and `/api/iot-gateway` for the Gateway.
2. Register a source in the dashboard or run `node --env-file=.env.local scripts/iot-device.mjs create OWNER_UUID dev_source JRE meter_1 fort` on the maintenance connection. The CLI writes new keys privately under `.private/iot/`. Read existing key files from their original `.vercel/iot/` location. The CLI also supports rotate and revoke. Check the registry before retrying a lost creation response.
3. Place the private header in the firmware repository's `firmware/include/`. It carries `IOT_DEV_ENABLED`, `IOT_DEV_ENDPOINT`, `IOT_DEV_DEVICE_ID`, `IOT_DEV_METER_ID`, `IOT_DEV_METER_PROFILE` and `IOT_DEV_BEARER`. Use a CA the device trusts, a certificate that matches the endpoint host and a valid RTC time. Keep the header and key out of Git, URLs, screenshots and logs.
4. Check node status and the dashboard's newest capture against the physical meter. A heartbeat can work with an unmatched Modbus profile. A new PM5110 Delivered + Received source uses `schneider-pm5100-dr` (register 2704). Migrate a legacy Delivered-only `schneider-pm5100` binding by creating a new device ID with the confirmed profile and new header. Keep the old history. Other supported reference profiles include fort, habuer, acrel-adl400, acrel-acr and acrel-apm. A custom ID may be bound when the node implements the exact same profile.

[Firmware HTTPS guide](https://github.com/gedxxe/esp32-modbus-energy/blob/LoraExperimentalv0.3.0/docs/MANUAL.md#private-website-endpoint) · [Profiles](https://github.com/gedxxe/esp32-modbus-energy/blob/main/firmware/lib/FortMeter/src/MeterProfiles.h).

Set `IOT_PUBLIC_ORIGIN` explicitly to provision an IPv4 literal, single-label hostname, `.local` or `.internal` hostname, or origin with a non-default port. For example, `IOT_PUBLIC_ORIGIN=https://192.0.2.10:8443` carries port `8443` into the meter header, Connection JSON and Gateway credentials. If the variable is unset or empty, provisioning uses `APP_ORIGIN` with the public DNS and default HTTPS port requirements. Provisioning always rejects HTTP, localhost and IPv6 literals. The devices must be able to resolve and reach the origin directly through the reverse proxy without a deployment login.

The USB `website-endpoint` command requires a v0.3.0 LoraExperimental firmware image. An explicit Gateway endpoint port such as `:8443` requires a Gateway image built from commit `86098a3` or a later commit on the `LoraExperimentalv0.3.0` branch of `esp32-modbus-energy-gateway`.

## Pair a Client through a Gateway

1. In **Smart Meter Reading**, an admin creates or opens the Client's Power or Flow meter card. Use the device and meter IDs already configured in the Client's Wi-Fi header. Set the location on the card.
2. Select **Add Gateway**, enter its ID, name and location, and upload the downloaded `gateway_credentials.json` in the Gateway dashboard's **Website** tab. Keep the file private. The Gateway must reach the configured HTTPS origin over Wi-Fi.
3. In the Gateway dashboard, choose **Add Client** and select the existing meter card. Assign the node, then download the Client LoRa file from the meter card and import it into that Client. This pairs the existing card with the assigned node.
4. Check the Gateway card for the node's name, location, signal and matching fingerprint. An absent fingerprint stays pending until the Gateway reports one. Check the meter card's active transport and both received times under **Device details**.

Operators can see active shared Gateway and meter cards. The owning admin can manage the Gateway, unbind its nodes, and re-download the private files. After replacing a Gateway key, upload the newly downloaded file to restore the connection. Restoring a removed Gateway leaves it disabled until its key is replaced.

### Maintainer rollout

Review the [LoraExperimental v0.2.0 contract](iot/WEBSITE_CONTRACT_V0_2_0.md) and migration 018. Keep `IOT_GATEWAY_ENABLED` off until the schema and restricted grants are in place and production activation is approved. Use `IOT_PUBLIC_ORIGIN` for the public HTTPS endpoint. Gateway requests use a separate bearer and a per-Gateway budget. Verify Wi-Fi delivery, a switch to Gateway LoRa, and return to Wi-Fi with the same card and one stored row per event. Check the fingerprint against the Client that owns the Wi-Fi header.

## Enable and verify

Review migrations 009 (registry and events), 010 (read requests), 011 (card metadata) and 013 (one live row and watch deadline per gas source). Set the corresponding server-only flags `IOT_ENABLED`, `IOT_MANUAL_REFRESH_ENABLED` and `IOT_GAS_ENABLED` only after the target schema and restricted grants are ready. Migration 011 adds `display_name` and `archived_at`. Migration 017 adds `token_sealed` for re-downloadable firmware headers, with runtime UPDATE on that column only. Migration 016 adds `meter_app.iot_purge_device(text, uuid)`, the only way the runtime role can permanently delete an archived card and its observations; the API also requires the typed device ID and the admin password. Pre-011 deployments retain basic reads, creation and key management. Keep `IOT_GAS_ROLLOVER_NM3` at its default unless the node uses a different documented modulus.

Use SELECT/INSERT for the event and registry tables, and column-limited registry updates for `hits`, `window_start`, `last_received_at`, `token_hash`, `active`, `display_name` and `archived_at`. The live and watch tables need SELECT/INSERT, plus UPDATE on `captured_at`, `received_at`, `readings`, `alarms` (live) and `live_until` (watch). Preserve request timestamp grants. Keep maintenance privileges, ID updates, history updates and deletes outside the runtime role.

Get owner approval for the target environment, then create an encrypted backup and verify read-back. Review the checksums, grants and unchanged operator data. Test retry, revocation, expiry, rate limits, old captures and no operator-data writes with synthetic records. Verify actual capture time, scaling and gas rollover separately on approved hardware. [Release procedure](releases.md).

## Gas wire and chart

The `gas-turbine` profile uses Modbus slave 1, 9600 baud, 8N1, FC03 and 12 words from PDU 0 with Float32 CDAB. Values are temperature, pressure, actual flow, standard flow, total high and total low. Standard volume is high × 100 + low in Nm³. Standard conditions are 101.325 kPa and 293.15 K. The device menu determines pressure type.

Gas uses schema version 1 and the same ingest headers. Send `standard_volume_nm3` as a decimal string with up to six fractional digits. Optional strings are `standard_flow_nm3h`, `actual_flow_m3h`, `pressure_kpa` and `temperature_c`; temperature accepts a minus sign. Omit unavailable optional fields. Mixing gas and power fields returns 400.

- Heartbeat uses the existing body and acknowledges `heartbeat_interval_seconds: 15`. An active watch adds epoch-seconds `live_until_utc` and `live_interval_seconds: 2`.
- Hourly checkpoints use `gas_YYYYMMDDTHHZ`, the whole UTC hour as `scheduled_at`, and `quality: "valid"`. Start at or after the hour. Capture within two seconds of starting and five seconds of the hour. Durably keep samples until a matching 200/201 response. Missing hours stay gaps.
- Live events use `event_type: "live"`, `captured_at`, `quality: "valid"` and gas readings. Optional alarms are `pressure_low`, `pressure_high`, `flow_high` and `link_lost`. Send samples less than 3.5 seconds old while the watch lease is active. The HTTP 200 response contains `event_type`, `device_id`, `live_until_utc` and `live_interval_seconds`. Equal or newer captures update the latest row.
- The visible gas card POSTs only `device_id` to `/api/iot-watch` about every 20 seconds. Each renewal grants 45 seconds. GET polls the latest sample roughly every two seconds and returns `contact_at`. The stale threshold is three live intervals plus five seconds. A stale sample with contact within three gas heartbeats shows **Meter silent**. Close, hide or switch account to stop renewal.
- Each gas card shows a standard-flow gauge like the firmware OLED, from 0 to full scale with the needle stopped at the ends. Active cards show `--` before the first standard-flow reading. Stale and silent cards hold the last live sample in grey with its age for the page/account session. The gauge uses the live watch above. `iot-gauge.js` picks the full scale in 1-2-5 steps from 50 Nm³/h. Moving up needs 3 consecutive new captures over 4 s and moving down needs 5 over 30 s. A sample back in range, a repeated capture or a stale gap restarts the count.
- The hourly chart uses consecutive UTC checkpoints in WIB for the selected local day or last 24 completed hours. A fall rolls over only from above 90% to below 10% of the configured modulus (default 100,000,000 Nm³). Missing endpoints and other falls leave gaps.

## Power wire v1

Headers: `Content-Type: application/json`, `X-Device-ID: <registered source ID>`, `Authorization: Bearer <private source key>`.

```json
{
  "schema_version": 1,
  "event_id": "boot_4_checkpoint_20261105_0800",
  "device_id": "dev_source",
  "meter_id": "meter_1",
  "meter_profile": "fort",
  "event_type": "checkpoint",
  "scheduled_at": "2026-11-05T01:00:00Z",
  "started_at": "2026-11-05T01:00:01Z",
  "captured_at": "2026-11-05T01:00:02Z",
  "readings": { "active_energy_kwh": "123.000001" },
  "quality": "valid"
}
```

All times are strict UTC ISO seconds ending in Z. Values above are synthetic. Energy is cumulative **primary kWh**, already normalized by firmware with CT/PT applied once, sent as a nonnegative decimal **string** with up to six decimal places. No extra multiplication occurs on the website. The same format applies to optional current values. Send either `current_a` for one explicitly identified current channel, or `current_l1_a`, `current_l2_a`, `current_l3_a` for measured phases; do not send both forms. Missing phases are omitted, never fabricated. The website does not sum phases or infer an average. These values are instantaneous sampled current, not cumulative energy. Old kWh-only payloads remain accepted. IDs use 1–64 ASCII letters/digits/underscore/hyphen, beginning with a letter/digit. Unknown fields/metrics, invalid dates, future timestamps more than five minutes ahead, invalid/missed quality, and mismatched registered identity are rejected.

Checkpoint schedule verified from the reference firmware: 06:00, 06:30, 07:00, 07:30, 08:00; 17:00, 17:30, 18:00, 18:30, 19:00 WIB. A sample starts at/after the scheduled target and finishes within five seconds, with at most two seconds between start/capture. Do not send a late value for a missed checkpoint. For `telemetry`, omit `scheduled_at` and `started_at`; keep the actual `captured_at`. Voltage, frequency and reactive energy are not accepted by this contract.

Firmware should upload from a separate bounded task/queue, never block Modbus/RTC checkpoint acquisition on HTTP. Preserve checkpoints and a persistent outbox locally before transmission; acknowledge/remove from the outbox only after 200/201 **and** a matching returned event ID. On timeout/503 retry the same event with bounded exponential backoff/jitter. Honor 429 Retry-After. Stop/review 400/403/409 payload or binding errors; 401 requires credential repair. Do not disable TLS verification or embed website account passwords, Neon credentials or keys in firmware Git history. Review/replace any public default recovery-AP credentials before connecting a field device.

Heartbeat is an authenticated `event_type: "heartbeat"` with schema version and the same device/meter/profile fields. Power heartbeat normally runs every 60 seconds, even without a meter sample. Normal live telemetry runs at most once per 600 seconds after acceptance. The authenticated heartbeat ACK can include `refresh_after_utc` for a power Read now request. Keep heartbeat receipts distinct from durable event acknowledgments.

Ingest accepts up to 16 KiB and 120 authenticated attempts per minute per source. Event identity is device ID plus event ID. Identical canonical retries return 200, new accepted events return 201 and changed payloads reusing an ID return 409. Keep original payloads through retry and reboot. Only SHA-256 hashes of bearer keys are stored.

## Gateway rollout and migrations 018–019

Stage the website with IOT_GATEWAY_ENABLED unset or set to 0. Confirm that Wi-Fi cards still ingest and
display data in that configuration. Check that migration 017 is in place and rehearse migration 018
on a populated synthetic registry. Measure the time spent holding the device-registry lock and
check Wi-Fi ingest latency during the rehearsal before scheduling the production change.

Apply the numbered migrations through the standard runner in a low-traffic window. Migration 018
uses a five-second PostgreSQL `lock_timeout` for lock acquisition. Once acquired, the device
registry lock can remain held through unique-index creation, the shared ID backfill and commit.
During that interval, Wi-Fi ingest and card queries can queue. If the rehearsal exceeds the
service window, plan an online migration before activating the feature. A lock timeout aborts the
transaction and rolls back the migration. Check for conflicting activity before retrying through
the runner, which tracks applied names and checksums.

Apply additive migration 019 for sync diagnostics through the same runner before Gateway activation. After both migrations commit, keep the flag off while verifying migration state and the Wi-Fi path. Enable the
flag only after approval and explicit Gateway and Client verification. To roll back after commit,
turn the flag off and revert the website release if needed. Retain the additive schema and its
ID-reservation trigger. Any removal of Gateway state requires a separate data-preservation decision.
