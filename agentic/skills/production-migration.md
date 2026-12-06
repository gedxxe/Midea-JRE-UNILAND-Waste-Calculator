# Skill: production database migration

Production is Neon PostgreSQL (production branch). The runtime uses the restricted role `meter_app_runtime`; migrations use a separate privileged maintenance connection kept only in local, git-ignored environment files. Never print either connection string.

## Preconditions

1. The migration PR is merged into `main` and its Quality gate passed on the exact merged commit.
2. The owner explicitly approved **this** migration in the current conversation.
3. Production serves a build that tolerates both the old and the new schema (migrations are additive and feature-gated).

## Procedure (coordinator only)

1. **Backup.** Read-only export of every application table, encrypted locally with Windows DPAPI, then decrypt-and-compare read-back. Store under `.vercel/backups/` (git-ignored). Earlier scripts live in `.vercel/` (for example the gas 013/014 backup and apply scripts); adapt them, do not commit them.
2. **Apply in one transaction** with a lock timeout: snapshot hashes of all existing tables and grants before, run the migration through the repository migration runner (checksums and advisory lock), compare the snapshots after (must be unchanged except the new objects), verify checksums of all migrations and idempotence (second run is a no-op), verify restricted runtime grants (expected allow/deny list).
3. **Record** a private result file under `.vercel/` (for example `.vercel/gas-trend-014-result.json`) with counts and outcomes, no data.
4. **Verify the app**: production `/build-info.json`, the affected routes, and that feature flags stay off until the owner approves activation.

## Status of migrations

- 001-014 are applied in production (014 gas trend applied 2026-12-04 with backup and verification).
- 015 meter configuration exists on the integration branch `codex/v0.12.0-alpha` only. Not applied anywhere except disposable test databases. Needs owner approval after v0.12.0 is merged.
