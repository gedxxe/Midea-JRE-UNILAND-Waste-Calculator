# Security checks

## Keep environments separate

Use independent database credentials and secrets for production and development. Keep migrations and recovery on the maintenance connection. Use the restricted runtime role for the APIs. Keep development workloads synthetic.

Web sessions use HttpOnly and SameSite=Strict cookies, with Secure on HTTPS. The server checks ownership and roles on every protected request. Meter devices use separate source-bound bearer credentials. Review [account permissions](accounts.md) and [meter transport](iot.md).

## Before a release

Run `npm run security:audit` and `npm run verify`, the isolated PostgreSQL integration suite and both browser projects. Review the asset allowlist and build secret scan. Examine actual preview headers and confirm its commit. Keep operational readings, keys, database URLs, private headers, backups and restoration evidence outside Git and public build paths.

## Before production activation or beta

Review administrator MFA, device key rotation and backup restoration in the actual environment. Confirm database and platform access controls and define retention. Use an encrypted archive and verify recovery into a separate database. Obtain approval for each planned production migration or activation. See [release and rollback](releases.md).
