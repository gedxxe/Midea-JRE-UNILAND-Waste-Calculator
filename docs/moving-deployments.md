# Move a deployment

Use the same procedure when moving from cloud hosting to a LAN server or back. Choose one deployment to receive writes during the move.

## Prepare the destination

1. Choose the destination build and record the source build from `/build-info.json`. Rehearse the restore and any pending migrations in an isolated database. Verify runtime grants and check that browsers and devices can reach the intended HTTPS endpoints.
2. Set the destination `APP_ORIGIN` to the exact origin browsers will open and set `IOT_PUBLIC_ORIGIN` to the HTTPS origin devices will use. Use the same `AUTH_SECRET` byte for byte as the source. A different secret prevents stored device and Gateway keys from being unsealed. Keep the destination closed to ordinary users and devices during preparation. [Deployment variables and TLS](deployment.md).
3. Have operators save and confirm account sync before the freeze. Ask anyone with queued work to keep a private recovery copy and retain the old browser profile. Browser storage is scoped to the origin, so local-only drafts and queued edits do not follow the database.

## Freeze, back up and restore

1. Freeze writes on the source at the deployment boundary. Stop or block browser mutations, background jobs and device ingest or sync, including requests already in flight. If the app cannot safely serve read-only traffic, take it offline. Record the cutover time and source row counts after writes have stopped.
2. Take a final encrypted `pg_dump` backup with the maintenance connection. Read back the archive, restore it to a fresh destination database and compare per-table row counts, migration records and representative saved periods and device records. Keep the backup and validation evidence private. [Backup procedure](deployment.md#back-up-and-restore).
3. Apply any pending migrations separately with `npm run db:migrate -- --apply` and the destination `DATABASE_MIGRATION_URL`, with explicit approval for production migrations. Review expected changes, verify the restricted `DATABASE_URL` and configure the intended feature flags. Keep the source frozen.

## Point clients and devices at the destination

1. Direct browsers to `APP_ORIGIN`. Install the target root CA on browser clients if the proxy uses a private CA. Ask operators to sign in again after opening the new origin.
2. For the Client, use USB `website-endpoint` with the full ingest URL from the destination card. This command requires a v0.3.0 (LoraExperimental) firmware image or later. At the CA prompt, enter the destination root CA for a private chain or select the built-in public CA bundle as directed by the firmware. Preserve the existing device key and restart. [Client USB endpoint guide](https://github.com/gedxxe/esp32-modbus-energy/blob/LoraExperimentalv0.3.0/docs/MANUAL.md#private-website-endpoint).
3. For a Gateway, download the credential file as the owner from the restored card and upload it in the Gateway dashboard's **Website** tab. The download gives the configured endpoint and existing key where a sealed copy is available. A credential endpoint with an explicit port such as `:8443` requires a Gateway image built from esp32-modbus-energy-gateway `LoraExperimentalv0.3.0` at commit 86098a3 or later. Older Gateway images accept only the default HTTPS port. Use USB `website-ca` to install the destination root CA for a private chain or `website-ca-clear` to restore the built-in public CA bundle. These USB commands require a v0.3.0 (LoraExperimental) firmware image or later. Check the card and pairing before replacing any key. [Gateway commissioning guide](https://github.com/gedxxe/esp32-modbus-energy-gateway/blob/LoraExperimentalv0.3.0/docs/COMMISSIONING.md) · [Website Gateway setup](iot.md).

## Validate and open

Verify the build identity and a successful `/api/time` NTP response from the new origin. Sign in with an authorized account and inspect expected reports. If IoT is enabled, let a test device send an authenticated heartbeat and confirm its receipt on the existing card. For a Gateway deployment, verify sync and the expected bindings before opening ingest to the remaining fleet.

Open the destination to ordinary traffic after those checks. Confirm account writes and device delivery there, and help operators reconcile any queued browser work. Keep the source read-only or offline until the move is confirmed. Retain the final encrypted backup according to your retention policy.

## Roll back

If the destination has accepted only disposable test writes, close it to traffic, restore the old routing and device endpoint and trust settings, then reopen writes on the old deployment. Verify `/api/time`, sign-in and an IoT heartbeat there.

If the destination has accepted operational writes, freeze it and take an encrypted backup first. Reconcile new reports, drafts and device records before opening the source for writes. If you need to move the destination database back, confirm that the old application supports its schema and saved formats, then follow the freeze, restore and verification steps in reverse. Keep one writable deployment throughout the rollback.
