# Guardrails

Hard rules for every agent. Breaking one is a failed task, even if the code works.

## Secrets and private data

- Never print, log, commit or paste credentials: database URLs, session tokens, Vercel tokens, IoT device bearers (`iot_credentials.local.h` in the firmware repo), passwords or one-time keys.
- Private evidence, backups and maintenance scripts live in the git-ignored `.vercel/` folder. Never commit it, never quote its contents.
- Operational meter readings and source workbooks never go into Git, tests, docs or public PRs. Tests use synthetic data.
- Keep the owner's personal contact details out of commits, PRs, docs and requests to external services.
- Firmware images built with the private header contain the device key: do not upload or share them.

## Production

- Workers never connect to production. Only the coordinator may run a production migration, and only after the steps in [../skills/production-migration.md](../skills/production-migration.md) and explicit owner approval.
- Builds never migrate. Migrations are explicit commands.
- Integration tests use a disposable development database (`TEST_DATABASE_URL`), never production.

## Data preservation (from the unresolved missing-reading incident)

- Never rewrite raw readings, saved autosaves, report revisions, checkpoints, imported history or stored outputs.
- Missing data is never zero. Unavailable is not a measured zero.
- Any change to autosave, period navigation, imports, restore, graph sources or meter configuration needs before/after evidence on synthetic data and must not silently replace known observations.
- The original missing-reading incident is unresolved. Never claim it is fixed.

## Git

- No force push, no amend or rebase of pushed commits, no rewriting main, no deleting release branches, no replacing tags.
- Branch per task; PR into `main` (or into the active integration branch); merge only when the exact head passed the Quality gate (`gh pr merge --merge --match-head-commit <sha>`).
- Do not commit `package-lock.json` drift that is unrelated to the task (several worktrees carry a known local lockfile diff).

## Platform limits

- Vercel Hobby allows 12 serverless functions; 11 exist in `api/`. Do not add an `api/` file; extend an existing handler.
- Browser runtime stays dependency-free. No framework migration, no telemetry SDK, no new runtime package without an owner need.
- Public asset budget is enforced in `scripts/check.mjs`; raise it only by the measured size of new files, with a comment.

## Firmware machine (Windows, shared PlatformIO core)

- Only one PlatformIO build at a time in `%USERPROFILE%\.platformio`. Never interrupt a build that is installing packages.
- Never build a project with a different `espressif32` platform in the default core (the gas monitor uses `%USERPROFILE%\.platformio-gasflow`).
- Never erase flash on the station (it wipes settings, credentials and archives).

## Honesty

- Report what was verified and how. Do not claim CI, deployment or hardware success without reading the actual result.
- A worker's report is evidence to audit, not proof.
