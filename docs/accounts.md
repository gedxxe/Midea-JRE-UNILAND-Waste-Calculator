# Accounts and historian

## Set up development

1. Create an isolated development database. Set `DATABASE_URL`, a random `AUTH_SECRET` of at least 32 characters and the exact `APP_ORIGIN` in `.env.local`. Use a separate `TEST_DATABASE_URL` for integration. Test and production deployments get separate database accounts and secrets. [Deployment variables](deployment.md#environment-variables).
2. Run `npm ci` and follow [database setup](deployment.md#database-setup). Use `DATABASE_MIGRATION_URL` for privileged work. Keep this URL out of the app runtime.
3. Run `npm run admin:create -- example-admin`. Read the temporary password in .admin-setup.local.txt privately, change it on first sign-in and remove the file.
4. In the workspace account menu, open **Manage accounts** to provision operators. A temporary password appears once. Share it privately. Required password changes keep the workspace closed.

## Restrict runtime access

`node scripts/runtime-role.mjs --apply` provisions and verifies the base runtime role in the intended environment. Keep USAGE on `meter_app`. Grant SELECT/INSERT/UPDATE on users, reports, working drafts and period autosaves. Also allow DELETE on sessions and rate limits. Report revisions and audit events use SELECT/INSERT. Import history tables are read-only. Review feature-specific grants before activation. [Meter grants](iot.md).

The app checks every request for session, immutable owner UUID and role. Admins manage accounts. Reports and saved drafts remain private to their owner. Sessions expire after eight hours and are revoked on password reset/change or disable. Tokens are stored as hashes. Rate-limit and expired-session cleanup is available through `node scripts/database.mjs cleanup`.

Meter configuration editing requires an active admin whose stored username is exactly `power-engineer` and whose password change is complete. Account creation and sign-in trim whitespace and lowercase usernames. The editor check uses the stored name as-is. The session response's `user.canEditMeterConfig` is a display hint. Publishing must use `withMeterConfigPublish`, which checks access, validates the submission, and verifies the current password before applying the change in one transaction. Each publish requires a fresh password. Five failed verifications per account or per IP exhaust that scope's 15-minute rate-limit window. The existing audit log records password verification outcomes, including lockouts, without the password or configuration contents.

## Restore or inspect

Use Historian to view working copies and stored checkpoint revisions. Loading an old checkpoint opens an editable copy with current calculations. The original revision stays intact. See [autosave and recovery](autosave.md).

For privileged recovery, securely archive the old local credentials file and run `node scripts/database.mjs reset-admin example-admin --apply`. This creates a temporary password and revokes existing sessions. Recheck the target connection before running it.

Migrations record a SHA-256 checksum and run under a transaction and advisory lock. A repeat with the same content is a no-op. Add a new migration for a change. See [release and rollback](releases.md) for production approval, private backup and rollout.
