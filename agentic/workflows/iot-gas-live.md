# Workstream: IoT gas live upload

## Facts established (2026-12-04)

- Station: Heltec WiFi LoRa 32 V3.4 (ESP32-S3) with firmware Energy Station; gas turbine flow meter over RS485 (Modbus RTU slave 1, 9600 8N1, FC03 register 0, 12 words). Website card `flow-01` "Building A LPG Flow".
- Root cause of the original "Unverified" status: HTTPS heartbeat ran out of TLS heap. Fixed in firmware rc.7 (asymmetric and dynamic Mbed TLS buffers, linker wraps via `tools/pio_tls_wrap.py`, Wi-Fi RX buffer cap). The station now heartbeats with HTTP 200.
- Root cause of "no Modbus reading": GPIO47/48 do not work on this board. Rev.5 wiring (TX GPIO42, RX GPIO40, DE+/RE GPIO41 with 10 k pull-down) is the firmware default since rc.9.
- Website live path (v0.11.70+): the page polls `GET /api/iot-watch` every 2 s and renews a 45 s viewer lease every 20 s; the heartbeat ACK returns `live_until_utc` (JSON number, Unix seconds) and `live_interval_seconds`; the firmware posts a live sample every 2 s while the lease is active. Operators may renew the lease for the admin fleet (read-only). Verified correct by code and integration tests.
- Firmware only sends samples younger than 3.5 s (`FRESH_MS`, `firmware/include/flow_settings.h`), rechecked at 5 s before HTTPS (`GAS_LIVE_MAX_AGE_MS`) and opens a new TLS connection per POST.

## Open issue

Live samples reach the website intermittently ("Captured 9 s ago", then stale). Not yet proven whether samples are dropped for age, the lease is missed, or TLS time per POST is too long.

- Website `0.11.71`: holds the last accepted values greyed with age/badge instead of "--" (owner decision 2026-12-04).
- Firmware `4.2.0-rc.11` (`main` `a5e37a0`): adds `/api/status` counters for the live path (lease deadline, attempts, accepted, dropped by reason, last HTTP) and serial log lines, plus correct crash attribution (old core dumps are labelled as a different ELF).

## Next step (needs the owner and USB)

1. Flash rc.11 to the station over USB (PlatformIO Upload from the firmware repo; first build after the esp-dl pin rebuilds the SDK once, about 35 minutes; never interrupt).
2. With the website gas page open, read the live counters for 5 minutes (serial or `/api/status` from the station network).
3. Decide the fix from the counters (for example keep-alive / connection reuse, sample-age budget, lease timing). Firmware details: `agentic/` in the firmware repository.
