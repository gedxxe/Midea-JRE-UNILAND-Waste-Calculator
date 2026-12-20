# Release and rollback

## Prepare a release

1. Start a `codex/v0.MINOR.PATCH-alpha` branch from current main. Match package.json, package-lock.json, the three README labels, AGENTS and CHANGELOG.
2. Run `npm ci`, `npm run security:audit`, `npm run verify`, `npm run test:integration` against a disposable test database, and `npm run test:e2e`. Keep one browser worker because tests share the system clipboard. CI allows 60 minutes and retains evidence for seven days.
3. Open a PR and verify **Quality gate** on the exact commit. Check the build identity at `/build-info.json` on the test deployment and check real NTP through `/api/time`. Use the target deployment's release procedure after the owner merges to main, then check the deployed build and operator workflow.
4. Tag a tested milestone and keep the matching release branch. Preserve the original v0.1.0-alpha baseline at `8e5bb21aa97344dff5d1c29826f71566b6f870f2`. Keep historical tags immutable. Version increases follow the current alpha line.

Review repository settings for required PRs, required Quality gate, resolved conversations and protected main, release branches and tags. See [deployment](deployment.md) for platform setup and [moving deployments](moving-deployments.md) for database and endpoint changes. Historical changes are recorded in [CHANGELOG](../CHANGELOG.md) and [AGENTS](../AGENTS.md).

## Roll back

Use a revert PR and run the normal checks. For an urgent deployment issue, roll back to the last verified deployment, check its build identity and operator workflow, then reconcile Git with a revert PR. Keep main history intact.

Migrations run separately with `npm run db:migrate -- --apply` through the maintenance connection after an encrypted, read-back-verified backup and explicit approval. Review runtime grants and saved-data preservation before activation. Code rollback keeps the database intact. Use a compatible release for protected saved formats. [Accounts and database](accounts.md).

## Diagnose a failure

Record the build version, commit, source hash, browser and a synthetic reproduction. For time failures, inspect `ntp.sync` status, source, attempts and duration. The service returns an explicit failure if NTP is unavailable. The clock display labels its fallback.
