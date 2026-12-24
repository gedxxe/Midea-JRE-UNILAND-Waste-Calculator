# Deployment

The site needs Node.js 22, PostgreSQL and one HTTPS origin. The built files and the API share this origin, and the site runs at its root path. Run it in one Node process on your own host, or on a platform that serves `dist` and runs the files in `api/`.

## Environment variables

Set values in the host environment or a private file. Never put secrets into Git, a build or a log. Development and production have separate databases, accounts and secrets. [.env.example](../.env.example) is the template.

### Required

- `APP_ORIGIN`: the exact origin that users open, with a port that is not the default one, without path and final slash. HTTPS; HTTP only for `localhost` and `127.0.0.1`. Redirect other host names to it. Vercel previews can leave it out and use `VERCEL_URL`.
- `DATABASE_URL`: connection of the restricted role `meter_app_runtime`.
- `AUTH_SECRET`: at least 32 random characters. Keep the same value when a database moves; otherwise stored device keys cannot be read again.

### Server and network

- `HOST`, `PORT`: address for `npm start`, default `127.0.0.1` and `3000`. Another `HOST` needs `APP_ORIGIN`.
- `METER_ENV_FILE`: file with variables for `npm start`. Variables of the shell win.
- `TRUSTED_PROXY=loopback`: for a proxy on the same machine. The last entry of `X-Forwarded-For` is then used for the sign-in limits, but only when the connection comes from this machine. Leave it unset on Vercel.
- `NTP_SERVERS`: up to four host names or IPv4 addresses, separated by commas. Default `time.cloudflare.com,time.google.com`. A LAN without internet needs a server that the API reaches.

### Database connection

- `DATABASE_MIGRATION_URL`: privileged connection for maintenance commands. Keep it out of the running application.
- `DATABASE_SSL`: `require` checks the certificate and is the default for every remote database. `disable` is the default on the same machine.
- `DATABASE_SSL_CA_FILE`: PEM file of a private CA.
- `DATABASE_SSL_ALLOW_INSECURE_LAN=1`: needed together with `DATABASE_SSL=disable` for a remote database. Others in the network can then read and change the traffic. Avoid it.

### Features

Off by default. Each needs its migration, grants and, in production, the approval of the owner.

- `IOT_ENABLED=1`, `IOT_MANUAL_REFRESH_ENABLED=1`, `IOT_GAS_ENABLED=1`, `IOT_GATEWAY_ENABLED=1`: [meters and Gateways](iot.md#switch-on). The last three need the first.
- `IOT_PUBLIC_ORIGIN`: HTTPS origin written into device files. [Address rules](iot.md#address-rules).
- `IOT_GAS_ROLLOVER_NM3`: size of the gas counter, default `100000000`. Change it only when the documents of the meter say so.
- `METER_CONFIG_ENABLED=true`: [versioned meter configuration](meter-configuration.md). The value is the word `true`, not `1`. Do not switch it off after a version was published: periods that use it can then not be saved, and their graphs answer 503.
- `WEB_ANALYTICS=off`: build without [analytics](architecture.md#analytics).

## Set up the database

Check twice which database the variables name. A command that finds only `DATABASE_URL` in the shell uses that one and ignores `DATABASE_MIGRATION_URL` of `.env.local`. For an existing one, make an [encrypted backup](#back-up-and-restore) first. Every production migration needs its own approval of the owner.

1. `npm ci`
2. Set `DATABASE_MIGRATION_URL` and run `npm run db:migrate -- --apply`. Expected: a JSON line with the applied files; a second run applies nothing. The command stops when an applied file was changed. Migrations are never part of a build or a start.
3. New database only: `node scripts/runtime-role.mjs --apply` creates `meter_app_runtime`. It reads the privileged connection from `DATABASE_URL` in a private `.env.local`, then writes both connections there. It never changes an existing role.
4. Compare the grants with the migration files. The script gives a new role the rights of all applied migrations. A role that existed before keeps its rights and gets more only from a new migration. [Rights for meters](iot.md#switch-on).
5. `npm run db:check` with the restricted `DATABASE_URL`. Expected: `Database connection succeeded.`
6. Create the first admin with `npm run admin:create -- USERNAME`. [Accounts](data.md).

## Build and run

```sh
npm ci
npm run build
npm start
```

- Put a proxy with HTTPS (Caddy, nginx, IIS) before the Node port and keep that port private. The proxy passes host and scheme and adds the client address as the last entry of `X-Forwarded-For`.
- The server reads `dist` once at the start. A build changes nothing for open pages until the restart, and a browser never mixes files of two versions. For an update, build first, apply the migrations, then restart. When `package-lock.json` changed on Windows, stop the server before `npm ci`: a running server locks a file of `node_modules`, `npm ci` then fails half way, and the next start fails until it has run again.
- A stop with Ctrl+C, Ctrl+Break or `SIGTERM` finishes the open requests, for 10 seconds at most. A service manager on Windows must send a console event and wait that long; a killed process stops at once.
- On a serverless platform, publish `dist`, run `api/` and copy the rewrites and headers of [vercel.json](../vercel.json).
- The certificate must name the host or IP address that clients use. For a private CA, install its long-lived root on every browser, Client and Gateway; then a renewed certificate needs no visit to the devices. Keep TLS verification on. PostgreSQL has its own certificate settings.
- USB commands for a private address or CA: `website-endpoint` on the Client ([manual](https://github.com/gedxxe/esp32-modbus-energy/blob/main/docs/MANUAL.md#private-website-endpoint)), `website-ca` and `wifi-enterprise` on the Gateway ([manual](https://github.com/gedxxe/esp32-modbus-energy-gateway/blob/main/docs/MANUAL.md#adaptive-gateway-uplink)).

![Fig. 10. Website on one server in the factory](figures/factory-server.svg)

Check after every deployment:

1. `/build-info.json` shows the expected version and commit, and `dirty` is not `true`.
2. A direct link such as `/app/monitoring` opens, and sign-in works through the HTTPS origin.
3. `/api/time` answers 200 with `"protocol":"NTP"`. A 503 means that no NTP server answered; look for `ntp.sync` in the log with status, source and attempts.
4. With meters switched on, a card gets a new contact.

## Back up and restore

1. Run `pg_dump` in custom format with the maintenance connection. Encrypt the file and limit who can read it and its key.
2. Keep `AUTH_SECRET` separately in protected storage. Note version, commit, applied migrations and row counts.
3. Decrypt the file, restore it with `pg_restore` into a separate database, compare the counts and check the grants. A backup counts only after this test.

## Release

1. Branch `codex/v0.MINOR.PATCH-alpha` from `main`. The version is in `package.json`; `package-lock.json`, the three labels in `README.md`, the milestone line in `AGENTS.md` and an entry in `CHANGELOG.md` must agree. `npm run check` tests this. Stay on alpha until the owner decides otherwise.
2. Run `npm run verify`, `npm run security:audit`, `npm run test:integration` with `TEST_DATABASE_URL` of a disposable database, and `npm run test:e2e`. The browser tests use one worker because they share the clipboard.
3. Open a pull request. The job **Quality gate** needs all of them on the exact commit; [what CI runs](../agentic/operations.md#release). Evidence is kept for seven days. Never weaken a test to pass it.
4. After the merge that the owner allowed, `main` is deployed by the connected hosts. Do the checks above on each.
5. Tag the head of the merged branch as `vX.Y.Z-alpha`, push the tag, then delete the branch. To get an old version: `git switch --detach vX.Y.Z-alpha`. Never move or delete a tag, force push or delete release history. The first baseline is v0.1.0-alpha at `8e5bb21aa97344dff5d1c29826f71566b6f870f2`.

GitHub settings to check: pull request and Quality gate required for `main`, conversations resolved, `main` and the version tags protected.

### Roll back

- Normal way: a pull request that reverts the change, with all checks.
- Urgent: return the host to the last checked deployment, test it, then revert in Git.
- A code rollback does not change the database. Before you go back behind a migration, check that the older code accepts the saved formats; the database refuses writes of older layouts on purpose. [Data](data.md).
- Do not roll back below v0.13.11-alpha while an account has two values for one shared shift reading. The older page cannot open that account. Correct forward instead, and ask operators to reload open pages.

For a fault report, note version, commit and source hash from `/build-info.json`, the browser and a synthetic example.

## Move to another host

The same steps apply from cloud to LAN and back. Only one deployment accepts writes at any time.

### Prepare

1. Choose the build for the target and note the build of the source. Try the restore and the open migrations in a separate database first.
2. Set `APP_ORIGIN` and `IOT_PUBLIC_ORIGIN` of the target. Use exactly the same `AUTH_SECRET`. Keep the target closed for users and devices.
3. Ask operators to save and to check the account time in the status pill. Unsaved work in a browser belongs to the old address and does not move with the database: download a backup file and keep the old browser profile.

### Freeze and copy

1. Stop all writes at the source: browsers, jobs, uploads, and requests that still run. Take the source offline if it cannot serve reads only. Note time and row counts.
2. Make the last encrypted backup, restore it into a new database at the target and compare row counts, migration records, some saved periods and some cards.
3. Run open migrations at the target with approval. Check the restricted role and set the flags. The source stays frozen.

### Move browsers and devices

1. Open the new address in the browsers, install the root CA if it is private, and sign in again.
2. Client: enter the full upload address of the card with USB `website-endpoint` and choose the private or the public CA. The key stays the same. Restart.
3. Gateway: download the credential file again from its card and upload it in the dashboard under **Website**. Set the CA with `website-ca` or `website-ca-clear`. Check card and pairing before you replace a key.

### Open or go back

1. Check the target as after every deployment. Compare known reports with an authorised account, let one test device send a heartbeat to its card, and check `sync` and the bindings of the Gateway.
2. Open the target for all, check saving and uploads, and help operators with unsaved work. Keep the source closed and the last backup for the agreed time.
3. To go back before real data was written: close the target, restore addresses, CA and routing, open the source, and check time, sign-in and a heartbeat.
4. To go back after real data was written: freeze the target, make an encrypted backup, and bring new reports, drafts and device records into agreement before the source accepts writes. If the database moves back, check first that the older code supports its schema and formats.

## What was tested

- **Vercel with Neon PostgreSQL:** root folder, Node.js 22, preset Other, commands and routes from `vercel.json`, deployment of `main` through Git.
- **Windows server in a factory LAN:** portable Node.js 22, PostgreSQL and Caddy on one machine. Caddy serves HTTPS with its own CA at an address with a port, for example `https://192.0.2.10:8443`, and `TRUSTED_PROXY=loopback` is set.

Not tested: other providers and proxies, a complete move in either direction, and the change of a root certificate on installed devices.
