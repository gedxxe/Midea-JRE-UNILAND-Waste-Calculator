# Smart Meter Reading

ESP32 nodes read power and gas meters and send the values over HTTPS, directly or through a LoRa Gateway. The page **Smart Meter Reading** shows them. This monitoring is separate from the operator reports: device values never fill tables, autosaves, graphs or reports.

![Fig. 9. Paths of the meter data](figures/iot-paths.svg)

One card stands for one meter with a fixed device ID, meter ID and profile. The card stays the same on Wi-Fi and LoRa. Both paths store an event once. The binding contract with the firmware is [LoraExperimental v0.2.0](iot/WEBSITE_CONTRACT_V0_2_0.md); keep this file equal in the three repositories. Firmware work belongs into [the Client repository](https://github.com/gedxxe/esp32-modbus-energy) and [the Gateway repository](https://github.com/gedxxe/esp32-modbus-energy-gateway); do not copy their GPL code here.

## Read a card

| Status                    | Meaning                                                                   |
| ------------------------- | ------------------------------------------------------------------------- |
| Connected                 | Accepted contact of the device in the last 180 seconds                    |
| Connected through Gateway | No direct contact, but its Gateway heard the node in the last 180 seconds |
| Offline                   | The last contact is older                                                 |
| Unverified                | No contact yet, or the status check failed                                |
| Disabled                  | Uploads are switched off                                                  |
| Live / Stale              | Age of the sample, separate from the contact                              |
| Meter silent              | The node has recent contact but the gas meter gives no value              |

- **Unverified** on a new card means that the server never received an accepted message for it. A plain GET on the upload address proves only the route and never makes a card green.
- **Connected through Gateway** comes from the `sync` of the Gateway, not from an upload. It needs a binding, an active Gateway with a fresh `sync` and the fingerprint of the card. It is not a new reading: Live or Stale still follows the sample. **Device details** shows when the Gateway last heard the node. Read now stays off, because a Gateway does not forward requests to a node.
- A node can be Connected while its Modbus meter gives nothing. Missing readings stay empty and a measured zero stays zero.
- The page shows at most three decimals. The stored text is exact. **Device details** shows IDs, location, capture and receipt times, and the times of the last Wi-Fi and LoRa upload.
- The capture time of the device decides the stored slot. Freshness uses the receipt time of the server, so a device clock that is some seconds or minutes wrong does not make a card stale. Late uploads fill their own slot and do not replace a newer value on the card.
- Gas cards update by themselves while the page is open. When uploads pause, the gauge and values turn grey with their age until a new sample arrives or the account changes. Before the first flow value they show `--`.
- The gauge goes from 0 to a full scale in steps of 1, 2, 5 from 50 Nm³/h, like the display of the station. It changes up after 3 new samples over 4 s and down after 5 over 30 s, so a flow of 49 to 51 does not switch the scale. `iot-gauge.js` holds the rule. The gauge changes no reading.
- Gas history: consumption for each hour and an hourly table for 24 h, 7 d or 14 d, and the flow rate in steps of five minutes for 6 h, 24 h, 7 d or 14 d. Gaps stay gaps.

## Who may do what

- Admins manage their own cards and Gateways only. Operators see the cards that are not removed and the active Gateways of active admins in both factories, can reload and use Auto-sync, and keep gas cards live. They cannot change cards, request **Read now** or download files. A card owned by an operator account is private to it.
- **Read now** (power meters, admin): the request waits for the next heartbeat of a connected node and ends with a newly measured value. One request for each card, valid for 120 seconds, 10 seconds between requests. The website cannot call a node by itself.
- Auto-sync reloads the history every ten minutes. A waiting Read now is checked until it ends, also with Auto-sync off.
- **Add meter** needs factory, device ID, meter ID and profile, which cannot be changed later. Name and location can. One admin can own 100 cards and 100 Gateways, removed ones included. Admin changes share a limit of 40 in 15 minutes.
- **Remove** archives a card and stops its uploads; the readings stay. **Restore** brings it back disabled; **Replace key** starts uploads again. A new ID that belongs to a removed card is refused with a hint to that card.
- **Delete permanently** exists for removed cards only. It asks for the exact device ID and the password, deletes the card with all its readings and frees the ID. Reports and other cards are not touched.

## Keys and files

- Each card and each Gateway has its own bearer key. The database checks uploads with a SHA-256 hash. A copy sealed with a key derived from `AUTH_SECRET` allows a new download; the page never shows the key again.
- **Private firmware header (.h)** contains the key and is the same at each download, so a node can be flashed again. **Connection JSON** has no key. Downloads of keys are for the owner, for active cards, and are recorded in the audit log.
- Cards from before migration 017 have no stored key. Use **Replace key** once, when you are ready to flash the node: the old key stops at once. The same is needed after a change of `AUTH_SECRET`.
- Never put a header, credential file or key into Git, a URL, a screenshot or a log.

## Connect a meter over Wi-Fi

1. Use a development deployment with its own database first. Set `IOT_PUBLIC_ORIGIN` to the HTTPS origin that the devices reach, without path or final slash.
2. Add the meter on the page. Choose the profile that the firmware uses: `fort`, `habuer`, `acrel-adl400`, `acrel-acr`, `acrel-apm`, `schneider-pm5100-dr` or `gas-turbine`. Another ID works only when the node has exactly this profile.
3. Download the private header, save it as `iot_credentials.local.h` in `firmware/include/` of the Client repository and build. It defines `IOT_DEV_ENABLED`, `IOT_DEV_ENDPOINT`, `IOT_DEV_DEVICE_ID`, `IOT_DEV_METER_ID`, `IOT_DEV_METER_PROFILE` and `IOT_DEV_BEARER`.
4. The node needs a correct clock and must trust the certificate of the website. For a private CA, or to change the address of a built node, use the USB command `website-endpoint`. Images from before 20 December 2026 cannot store an address. [Client manual](https://github.com/gedxxe/esp32-modbus-energy/blob/main/docs/MANUAL.md#private-website-endpoint).
5. Expected result: the card changes to Connected within three minutes. Compare the newest value with the display of the meter.

Use `schneider-pm5100-dr` (register 2704, Delivered + Received) for a PM5110. The older `schneider-pm5100` counts Delivered only and stays for existing cards. To change a profile, create a new device ID with a new key and keep the old history. Never rename old readings into a new profile.

Without the page: `node --env-file=.env.local scripts/iot-device.mjs create OWNER_UUID dev_source JRE meter_1 fort` on the maintenance connection creates a card. `rotate` takes the same arguments, `revoke` needs owner and device ID. New keys are written to `.private/iot/`; older ones may be in `.vercel/iot/`. The file is removed when the database refuses the card. This way stores no copy for a later download. Look at the registry before you repeat a command whose answer was lost.

### Address rules

`IOT_PUBLIC_ORIGIN` may contain an IPv4 address, a private host name and a port, for example `https://192.0.2.10:8443`. Without it, `APP_ORIGIN` is used and must be a public DNS name on the default port. HTTP, `localhost` and IPv6 addresses are always refused. The address must not ask for a deployment login.

## Connect a Client through a Gateway

1. Create or open the card of the meter, with the IDs of the Client's Wi-Fi header, and set the location.
2. Choose **Add Gateway**, enter ID, name and location, and download `gateway_credentials.json`. Upload it in the Gateway dashboard under **Website**. The Gateway needs Wi-Fi access to the website; for a private CA use its USB command `website-ca`, and `website-ca-clear` to return to public CAs. Gateway images from before commit `86098a3` accept no port in the address. [Gateway manual](https://github.com/gedxxe/esp32-modbus-energy-gateway/blob/main/docs/MANUAL.md#adaptive-gateway-uplink).
3. In the Gateway dashboard choose **Add Client** and pick the card. Download the LoRa file from the meter card and import it into the Client.
4. Expected result: the Gateway card lists the node with name, location, signal and a matching fingerprint. The fingerprint is pending until the node has reported it. A different fingerprint means that the node carries the identity of another card.

A Gateway serves only cards of the same owner, and a card belongs to one node. After **Replace key** upload the new file. A restored Gateway stays disabled until then. The admin card shows rejected, quarantined, lost and not admitted records. How the Gateway repeats, holds or releases a record is in [section 10 of the contract](iot/WEBSITE_CONTRACT_V0_2_0.md).

## Upload interface

`POST /api/iot-ingest` with `Content-Type: application/json`, `X-Device-ID` and `Authorization: Bearer <key>`. At most 16 KiB and 120 requests a minute for each card. `POST /api/iot-gateway` takes the actions `sync`, `bind`, `unbind` and `ingest`, at most 600 requests a minute for each Gateway. `iot-contract.js` holds all checks and limits.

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

### Rules for every event

- Times are UTC with whole seconds and `Z`. Times before 2024 or more than five minutes ahead are refused.
- Readings are decimal strings with at most six decimals, never numbers. Leave out what was not measured. Unknown fields, a mix of power and gas fields, and IDs that differ from the card are refused. IDs have 1 to 64 letters, digits, `_` or `-` and start with a letter or digit.
- An event is identified by device ID and event ID. Send the same bytes again after a lost answer.

| Answer                            | Meaning for the node                                                           |
| --------------------------------- | ------------------------------------------------------------------------------ |
| 201, 200 with the same `event_id` | Stored, or already stored. Only now remove it from the memory of the node      |
| 400, 403, 409                     | Wrong content, wrong card, or an event ID with other content. Needs correction |
| 401                               | Wrong or replaced key, or a disabled card                                      |
| 425 (Gateway only)                | The capture time is in the future. Wait for `Retry-After`                      |
| 429, 503, no answer               | Repeat later with growing pauses and `Retry-After`                             |

The upload must never block the Modbus reading or the schedule of the node. TLS verification stays on.

### Power meters

- `active_energy_kwh` is the cumulative primary energy. The firmware has applied CT and PT once; the website multiplies nothing.
- Current is optional: `current_a`, or the measured ones of `current_l1_a`, `current_l2_a`, `current_l3_a`, not both forms. The website builds no sum or mean.
- `checkpoint` at 06:00, 06:30, 07:00, 07:30, 08:00, 17:00, 17:30, 18:00, 18:30 and 19:00 WIB. It starts at or after the target, ends within five seconds of it and lasts at most two seconds. A missed checkpoint is not sent later with a new value.
- `telemetry` every 600 seconds without `scheduled_at` and `started_at`.
- `heartbeat` every 60 seconds with `schema_version`, `event_type` and the three IDs, also without a meter value. It creates no reading. The answer can contain `refresh_after_utc` for Read now.

### Gas meters

The profile `gas-turbine` reads Modbus slave 1, 9600 baud, 8N1, function 3, 12 words from register 0 as Float32 CDAB: temperature, pressure, actual flow, standard flow, total high, total low. The volume is high × 100 + low in Nm³ at 101.325 kPa and 293.15 K. The menu of the meter decides which pressure it shows.

`standard_volume_nm3` is required. Optional are `standard_flow_nm3h`, `actual_flow_m3h`, `pressure_kpa` and `temperature_c`, which may be negative.

- **Hour:** `checkpoint` with ID `gas_YYYYMMDDTHHZ` and the full UTC hour in `scheduled_at`, captured within two seconds of the start and five seconds of the hour. It is kept without limit. Consumption is the difference of two hours that follow each other. A smaller counter counts as a rollover only from above 90 % to below 10 % of `IOT_GAS_ROLLOVER_NM3` (default 100,000,000). Every other fall and every missing hour is a gap.
- **Five minutes:** `trend` with ID `gast_YYYYMMDDTHHMMZ`, captured in the first 120 seconds of the slot, with `standard_flow_nm3h`. The website keeps 14 days and accepts late ones for as long; older ones get 409 `TREND_EXPIRED`.
- **Live:** `live` with optional `alarms` (`pressure_low`, `pressure_high`, `flow_high`, `link_lost`). Only the newest sample is stored, never a history. The firmware sends only samples younger than 3.5 seconds.
- **Watch:** an open page renews a watch of 45 seconds every 20 seconds with `POST /api/iot-watch` and reads the newest sample about every 2 seconds. Heartbeats, every 15 seconds for gas, answer with `live_until_utc` (Unix seconds) and `live_interval_seconds` 2 while somebody watches. Closing or hiding the page or changing the account ends it.
- **Stale** begins after three live intervals plus five seconds. **Meter silent** means contact within the last 45 seconds.

`GET /api/iot-watch?device_id=…` gives the newest sample. `&hours=24|168|336` gives hours, `&trend=6|24|168|336` gives the flow rate.

Open question from December 2026: live samples of an installed station arrived with gaps. The cause was not proven. Compare the counters of the live path in `/api/status` of the station (attempts, accepted, dropped with reason) with an open page for five minutes before you change an interval here.

## Switch on

All flags are off by default and belong to the server. Each needs its migration and grants first, and production needs the approval of the owner for each step.

| Flag                         | Value | Migrations                                                                           |
| ---------------------------- | ----- | ------------------------------------------------------------------------------------ |
| `IOT_ENABLED`                | `1`   | 009 cards and events; 011 names and archive; 016 permanent deletion; 017 sealed keys |
| `IOT_MANUAL_REFRESH_ENABLED` | `1`   | 010 Read now requests                                                                |
| `IOT_GAS_ENABLED`            | `1`   | 013 live sample and watch; 014 five-minute history                                   |
| `IOT_GATEWAY_ENABLED`        | `1`   | 018 Gateways, bindings, transport; 019 diagnostics. Needs both                       |

The last three also need `IOT_ENABLED=1`. Without 011, 014, 016 or 017 only their function is missing.

Rights of `meter_app_runtime`: migrations 010 to 019 grant their own when the role exists. `scripts/runtime-role.mjs` gives a role that it creates later the same rights. Migration 009 grants nothing by itself; the script gives SELECT and INSERT on `iot_devices` and `iot_readings`, and UPDATE on `hits`, `window_start`, `last_received_at`, `token_hash` and `active` of `iot_devices`. The role must not change IDs, owners or stored events and must not delete them; deletion of a card runs through the function `iot_purge_device` only. A role that was created by hand after a migration needs the grants from the SQL file.

1. Follow the [migration steps](data.md) with a verified encrypted backup.
2. Migration 018 takes a lock on the card registry. It waits at most five seconds for the lock, then stops without a change. While it holds the lock, uploads and card queries wait. Measure this on a copy with synthetic cards and choose a quiet time.
3. Keep the flag off, check the migration state and that Wi-Fi cards still receive data, then set the flag.
4. Test with synthetic events: repeated event, changed event, wrong key, replaced key, limits, late event. Check that the operator tables did not change.
5. For a Gateway, test on hardware: Wi-Fi, loss of Wi-Fi, LoRa, return to Wi-Fi, with one card and one stored row for each event. Check values, scaling and counter rollover on the real meter separately.

To go back, switch the flag off and return to an older website version if needed. Keep the tables and the trigger that reserves IDs. Removing Gateway data needs its own decision.
