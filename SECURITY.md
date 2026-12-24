# Security

Alpha tool without a security certification, a load-test agreement or a guarantee against every attack. The code applies the rules below; credentials, database grants, backups and platform access need setup in the real environment.

## Report a problem

Write privately to the repository owner, or use GitHub private vulnerability reporting when it is enabled. Give a minimal reproduction with synthetic data. Never include readings or credentials.

## Accounts and sessions

- Passwords have 15 to 128 characters and are stored as salted Argon2id (19 MiB, two iterations, one lane). Initial and reset passwords are random and must be changed before any other use.
- A session token has 256 random bits. The database stores only its SHA-256 hash. The cookie is HttpOnly and SameSite=Strict, and Secure with the `__Host-` prefix on HTTPS. It expires after eight hours. A password change, a reset or a disabled account ends the sessions.
- Every request for accounts, readings, reports, graphs and devices checks session, role and ownership on the server. Without a session only the sign-in, the time and the published meter configuration without notes are available. A report ID or a user ID in the request gives no access. Admins manage operator accounts and cannot read their reports.
- The `X-Meter-User` header stops a stale tab from saving under another account. It is a consistency check, not authentication.

## Requests

- Browser changes need `application/json` and the exact `APP_ORIGIN`. Cross-site requests are refused. SQL uses parameters. The server calculates totals, factors and units; it never trusts them from the client.
- Limits are counted in PostgreSQL, so all server instances share them. Keys are HMAC hashes made with `AUTH_SECRET`. A refused request gets 429 with `Retry-After`. These limits do not replace protection against floods.

| Per 15 minutes                            | Limit |
| ----------------------------------------- | ----- |
| Sign-in and password requests per IP      | 60    |
| Sign-in attempts per user name            | 10    |
| Password changes per account              | 10    |
| Reads of drafts, reports, accounts, cards | 600   |
| Graph reads                               | 120   |
| Draft saves                               | 180   |
| Report requests that change data          | 120   |
| Admin changes per account                 | 40    |
| **Read now** requests                     | 300   |
| Requests of an open gas page              | 3000  |

- The limits of the meter configuration are in [its document](docs/meter-configuration.md#requests), those of device uploads in the [IoT document](docs/iot.md#upload-interface).
- Permanent deletion of a meter card and publication of a meter configuration ask for the password again. Five failed attempts lock them for the rest of the 15-minute window.
- Meters and Gateways use their own bearer keys, never cookies. Only the hash checks an upload. A stored copy for a new download is sealed with AES-256-GCM. [Device keys](docs/iot.md#keys-and-files).

## Browser

- The build copies only the files listed in `scripts/assets.mjs`. Server code, SQL, tests, documents and environment files are not served. Unknown paths return 404.
- The Content Security Policy allows scripts, styles, connections and form submissions from the same origin only, and images also from `blob:`. Framing and MIME sniffing are blocked. User text is written with `textContent` or `value`, never as HTML.
- Old guest drafts stay in `localStorage` and are never uploaded by themselves. Drafts lie unencrypted in the browser. The tab copy is in `sessionStorage`; unsaved work of an account is also in `localStorage` until the server confirms it. Use separate browser or OS profiles on shared machines.
- A lost connection can delay the display of a sign-out; the server still refuses the ended session.

## Data and logs

- Development and production have separate databases, accounts and secrets. The server uses the restricted role `meter_app_runtime`; migrations and recovery use the maintenance connection.
- Never commit `DATABASE_URL`, `AUTH_SECRET`, device keys, password files, private headers, backups or readings. Replace a credential that appeared in an issue, chat, screenshot or log.
- The API logs server errors (status 500 and above) with request ID, status and a fixed code, and the result of the time request. The logs never hold bodies, cookies, passwords, SQL, raw errors or readings. Account and device actions are written to `meter_app.audit_events`.
- `/build-info.json` publishes version, commit, build time, source hash and the local-change flag.
- NTP is not authenticated. Do not use it for machine control or as a trusted audit clock. Database times come from the database server.
- Vercel Web Analytics counts root page views on Vercel production only and never gets account or reading data. [Analytics](docs/architecture.md#analytics).

## Checks before a release

1. `npm run verify` includes the secret check of tracked files and `npm run security:build` checks the deployed file list. The check knows selected patterns; it does not find every secret.
2. `npm run security:audit`, the integration tests on a disposable PostgreSQL database and both browser projects pass.
3. Read the headers and `/build-info.json` of the deployed preview and compare the commit.
4. Review changes of `scripts/assets.mjs` and of the runtime grants.

CI uses pinned actions, a read-only token and synthetic data. Dependabot opens weekly update requests; they need the same checks.

## Open before beta

Not verified for the real environment: multi-factor sign-in for platform administrators, rotation of credentials and device keys, restoration of a backup into a separate database, access rights of database and platform, and data retention. Stay on alpha until the owner has confirmed them. Every production migration or activation needs its own approval. [Deployment](docs/deployment.md).
