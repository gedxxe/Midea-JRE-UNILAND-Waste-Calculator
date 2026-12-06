# Skill: production database migration

Production is Neon PostgreSQL (production branch). The runtime uses the restricted role `meter_app_runtime`; migrations use a separate privileged maintenance connection kept only in local, git-ignored environment files. Never print either connection string.

## Preconditions

1. The migration PR is merged into `main` and its Quality gate passed on the exact merged commit.
2. The owner explicitly approved **this** migration in the current conversation.
3. Production serves a build that tolerates both the old and the new schema (migrations are additive and feature-gated).

## Procedure (coordinator only)

1. **Backup.** Read-only export of every application table, encrypted locally with Windows DPAPI, then decrypt-and-compare read-back. Store under `.vercel/backups/` (git-ignored). Earlier scripts live in `.vercel/` (for example the gas 013/014 backup and apply scripts); adapt them, do not commit them.
2. **Runner**: `npm run db:migrate` runs `scripts/database.mjs migrate`, which loads `.env.local` and uses `DATABASE_MIGRATION_URL` (falls back to `DATABASE_URL`). For production the coordinator's private apply script (for example `.vercel/gas-014-apply.mjs`) loads the production maintenance connection explicitly and wraps the runner with the checks below; adapt it for 015. `npm run db:check` verifies applied checksums.
3. **Apply in one transaction** with a lock timeout: snapshot hashes of all existing tables and grants before, run the migration through the repository migration runner (checksums and advisory lock), compare the snapshots after (must be unchanged except the new objects), verify checksums of all migrations and idempotence (second run is a no-op), verify restricted runtime grants (expected allow/deny list).
4. **Record** a private result file under `.vercel/` (for example `.vercel/gas-trend-014-result.json`) with counts and outcomes, no data.
5. **Verify the app**: production `/build-info.json`, the affected routes, and that feature flags stay off until the owner approves activation.

## Status of migrations

- 001-014 are applied in production (014 gas trend applied 2026-12-04 with backup and verification).
- 015 meter configuration exists on the integration branch `codex/v0.12.0-alpha` only. Not applied anywhere except disposable test databases. Needs owner approval after v0.12.0 is merged. Rollback warning: once the first configuration version is published, the 015 triggers reject draft writes from clients that do not send the matching `meterConfigVersion`; rolling the code back to v0.11.x after that blocks saves for affected periods. Roll forward instead, or keep the feature flag off and publish no version.
