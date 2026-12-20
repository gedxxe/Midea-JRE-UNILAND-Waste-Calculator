# Deploy the website

The application needs Node.js 22, PostgreSQL and one HTTPS origin for the browser. Serve the built site and Node API at the same origin, with the site at the root path. Run Node on a host you manage or use a platform that serves the static build and runs the Node API handlers.

## Environment variables

Set values through your host's environment or a private configuration file. Keep secrets out of builds, logs and Git. Give development and production separate databases, accounts and secrets.

| Variable                          | Purpose                                                                                                                                                                                                                                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ORIGIN`                      | Exact origin users open, including any non-default port. Use HTTPS, with HTTP allowed only on localhost. Omit the path and trailing slash. Configure one origin and redirect any alternate browser hostname to it at the proxy. Example: `https://server.example` or `https://192.0.2.10:8443`.     |
| `DATABASE_URL`                    | PostgreSQL connection for the restricted runtime role.                                                                                                                                                                                                                                              |
| `DATABASE_MIGRATION_URL`          | Privileged PostgreSQL connection for maintenance only. Keep it out of the application runtime.                                                                                                                                                                                                      |
| `AUTH_SECRET`                     | Random server secret of at least 32 characters. Keep the exact value when moving a database between deployments so stored device keys can still be unsealed.                                                                                                                                        |
| `DATABASE_SSL`                    | `require` is the default for non-loopback connections and verifies the certificate. Use `disable` only for loopback, or with `DATABASE_SSL_ALLOW_INSECURE_LAN=1` for a non-loopback connection. Disabling TLS on a LAN is discouraged.                                                              |
| `DATABASE_SSL_CA_FILE`            | Path to a PEM CA file for a private PostgreSQL certificate. The runtime and maintenance process each need access when they use it.                                                                                                                                                                  |
| `DATABASE_SSL_ALLOW_INSECURE_LAN` | Set to `1` only when explicitly allowing `DATABASE_SSL=disable` on a non-loopback connection.                                                                                                                                                                                                       |
| `HOST`, `PORT`                    | Bind address and port for `npm start`. Default `127.0.0.1` and `3000`.                                                                                                                                                                                                                              |
| `METER_ENV_FILE`                  | Optional path to an environment file loaded by `npm start`.                                                                                                                                                                                                                                         |
| `TRUSTED_PROXY`                   | Set to `loopback` behind a same-machine reverse proxy. The app then trusts the rightmost `X-Forwarded-For` entry only from a loopback peer, so per-IP login limits apply to client IPs instead of the shared proxy address. Leave unset on Vercel.                                                  |
| `NTP_SERVERS`                     | Comma-separated list of up to four hostnames or IPv4 addresses for `/api/time`. Defaults to `time.cloudflare.com,time.google.com`. An offline LAN needs an NTP server the API can reach.                                                                                                            |
| `IOT_PUBLIC_ORIGIN`               | Exact HTTPS origin used in device provisioning. An explicit value can contain an IP or private hostname and a port. Devices using a private certificate chain need its long-lived root CA installed over USB. When this variable is unset, the fallback to `APP_ORIGIN` requires a public DNS name. |
| `IOT_ENABLED`                     | Set to `1` to enable meter ingestion and monitoring.                                                                                                                                                                                                                                                |
| `IOT_GATEWAY_ENABLED`             | Set to `1` to enable Gateway support with `IOT_ENABLED=1`.                                                                                                                                                                                                                                          |
| `METER_CONFIG_ENABLED`            | Set to `true` to enable versioned meter configuration.                                                                                                                                                                                                                                              |
| `IOT_MANUAL_REFRESH_ENABLED`      | Set to `1` to enable Read now for supported meters with `IOT_ENABLED=1`.                                                                                                                                                                                                                            |
| `IOT_GAS_ENABLED`                 | Set to `1` for the gas flow meter profile with `IOT_ENABLED=1`.                                                                                                                                                                                                                                     |

Feature flags default to off. Check the target schema and grants first and obtain explicit approval for production activation. [Meter deployment and firmware](iot.md).

## Database setup

Use a separate maintenance environment for the following commands. Confirm the target database before applying migrations and take an encrypted, read-back-verified backup of any existing data. Obtain explicit approval before migrating production.

```sh
npm ci
npm run db:migrate -- --apply
```

Set `DATABASE_MIGRATION_URL` in the maintenance environment before running the migration. Migrations are explicit operations. Keep them out of build and startup commands.

For a new database, [scripts/runtime-role.mjs](../scripts/runtime-role.mjs) provisions the base `meter_app_runtime` role after the base tables exist. Its one-time `--apply` command reads the initial privileged connection from `DATABASE_URL` in a private `.env.local` and writes separate runtime and maintenance URLs there. Keep that file in a private maintenance checkout. If the role already exists, verify its grants using the migration SQL and the [account setup guide](accounts.md). Review feature grants, especially if a migration ran before the runtime role existed. Set only the restricted connection as `DATABASE_URL` in the runtime and run `npm run db:check` with that connection. Follow [account setup](accounts.md) to create the initial admin.

## Build and run

```sh
npm ci
npm run build
npm start
```

`npm start` serves the built site and APIs on the configured address. Put an HTTPS reverse proxy such as Caddy, nginx or IIS in front of the loopback listener. Forward the original host and scheme and have the proxy supply the client IP as the rightmost `X-Forwarded-For` entry. Keep the Node port private. For a serverless deployment, publish `dist` and route requests using the [workspace paths](navigation.md) and the handlers in `api/`.

Use a certificate whose subject alternative name matches the hostname or IP clients use. For a private CA, install its root in the browser client's trust store and provision it over USB on the Client and Gateway. Use a long-lived root CA so leaf renewal can happen without updating each device. Issue the leaf with that root's certificate chain and keep TLS verification enabled. The proxy's trust chain and PostgreSQL's trust chain are configured separately.

The Client's USB `website-endpoint` command and the Gateway's USB `website-ca` and `wifi-enterprise` commands require v0.3.0 (LoraExperimental) firmware images or later. [Client USB endpoint guide](https://github.com/gedxxe/esp32-modbus-energy/blob/LoraExperimentalv0.3.0/docs/MANUAL.md#private-website-endpoint) · [Gateway commissioning guide](https://github.com/gedxxe/esp32-modbus-energy-gateway/blob/LoraExperimentalv0.3.0/docs/COMMISSIONING.md).

Check `/build-info.json`, a direct link to a workspace page and sign-in through the HTTPS origin. Verify that `/api/time` returns a successful NTP sample from the deployed API, including on a LAN with no internet. Confirm receipt of a heartbeat if IoT is enabled. Vercel Web Analytics loads only on Vercel production. Self-hosted builds omit it. [Analytics](analytics.md).

## Back up and restore

Use PostgreSQL `pg_dump` in custom format with the maintenance connection. Store the archive encrypted and restrict access to both the archive and its decryption key. Keep `AUTH_SECRET` separately in protected storage. Record the source build, migration state and row counts. Test decryption and `pg_restore` into an isolated database, compare its counts and verify the intended runtime grants. Include this restore test before a move or migration. [Moving deployments](moving-deployments.md).

## Tested deployment examples

- **Vercel with Neon PostgreSQL.** Use the repository root, Node.js 22, the Other framework preset and the commands and routes in [vercel.json](../vercel.json). The tested public example used Git integration to deploy `main`. Set the production origin and runtime database connection on the platform and run migrations separately.
- **Windows server on a factory LAN.** The tested setup used portable Node.js 22, PostgreSQL and Caddy on the same server. Caddy terminated HTTPS with its internal CA at an IP and port, for example `https://192.0.2.10:8443`, and forwarded to the loopback Node listener. Trust the Caddy root on each client and set `TRUSTED_PROXY=loopback`.

These examples describe two tested setups. The checks for this guide use repository code and local verification. They do not test other providers or proxies, a live move in either direction, or certificate rollover on physical meter devices.
