# Skill: environments, configuration and private files

Names only. Values live in local git-ignored files or in Vercel project settings; never print them.

## Local environment files (git-ignored)

These files and `.vercel/` exist only in the owner's checkout `D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator`. Orca worktrees do not have them; run maintenance scripts from the owner checkout.

| File                    | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.env.local`            | Development: `DATABASE_URL` (Neon development branch), `AUTH_SECRET`, `APP_ORIGIN`, IoT flags for local testing. `DATABASE_MIGRATION_URL` when present. Integration tests need `TEST_DATABASE_URL` (privileged development or disposable database) and `TEST_RUNTIME_DATABASE_URL` (the restricted runtime role on that database); they are not stored in `.env.local` today. The coordinator supplies them to a worker for one run, development only, never production. See `docs/accounts.md`. |
| `.env.preview.local`    | Values pulled for preview builds (preview login stays unconfigured by policy).                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `.env.production.local` | Production values pulled for maintenance only. Contains the production connection; used only by the coordinator for approved migrations/backups.                                                                                                                                                                                                                                                                                                                                                 |
| `.env.example`          | Tracked template with names only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Server environment variables (read in `server/`, `api/`, `scripts/`)

| Name                                                                      | Meaning                                                                                                                             |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                            | Runtime connection (restricted role `meter_app_runtime` in production).                                                             |
| `DATABASE_MIGRATION_URL`                                                  | Privileged maintenance connection for migrations; never set in the runtime.                                                         |
| `AUTH_SECRET`, `APP_ORIGIN`                                               | Session signing and exact origin checks.                                                                                            |
| `IOT_ENABLED`                                                             | Power-meter IoT ingestion and pages.                                                                                                |
| `IOT_MANUAL_REFRESH_ENABLED`                                              | Read-now requests (migration 010).                                                                                                  |
| `IOT_GAS_ENABLED`, `IOT_GAS_ROLLOVER_NM3`                                 | Gas flow meter profile (migrations 013/014).                                                                                        |
| `IOT_PUBLIC_ORIGIN`                                                       | Stable origin written into device provisioning files.                                                                               |
| `METER_CONFIG_ENABLED`                                                    | Configurable meters (v0.12.0, migration 015). Must be the string `true` to enable. Default off. Not yet set anywhere in production. |
| `WEB_ANALYTICS`, `VERCEL_*`, `GITHUB_SHA`, `PORT`, `METER_SKIP_LOCAL_ENV` | Build identity, analytics and local server switches.                                                                                |

## Hosting and databases

- Vercel project `midea-jre` (production `https://midea-jre.vercel.app`, follows `main`) and a separate development project `midea-jre-iot-dev`. Hobby plan: 12 serverless functions maximum.
- Neon PostgreSQL: separate development and production branches. Integration tests only against development/disposable databases.

## Private maintenance folder `.vercel/` (git-ignored, website repository root)

Holds coordinator-only evidence and one-off scripts. Naming pattern: `<topic>-<migration>-backup.mjs`, `<topic>-<migration>-apply.mjs`, `<topic>-<migration>-result.json`, `<topic>-preservation-backup.json`, plus logs. Latest examples: `gas-014-backup.mjs`, `gas-014-apply.mjs`, `gas-trend-014-result.json`; earlier `gas-013-*`, `iot-card-011-*`. Encrypted backups (Windows DPAPI, readable only by this Windows user) live in `.vercel/backups/*.dpapi`. Never commit, upload or quote these files. Some `.vercel/run-integration-*.mjs` helpers also read `.env.production.local`: never hand `.vercel/` scripts to workers. A new Windows user or machine cannot decrypt the DPAPI backups.

## Firmware secrets

`firmware/include/iot_credentials.local.h` in the firmware repository (git-ignored) holds the device bearer for `flow-01`. The website side stores only a hash. Downloaded connection JSON files for devices contain no bearer.
