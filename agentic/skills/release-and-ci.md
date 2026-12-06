# Skill: release, CI and deploy (website)

Full rules: `docs/releases.md` and `AGENTS.md` "Verification and release work". This is the short operational recipe.

## Versions and branches

- `package.json` is the only version source. Keep `package-lock.json`, the three README labels, the `AGENTS.md` milestone line and `CHANGELOG.md` in sync; `scripts/check.mjs` enforces README/AGENTS.
- Alpha patch line: `0.11.71-alpha` -> `0.11.72-alpha`. Milestones (for example `0.12.0-alpha` for configurable meters) need a clear scope; never move to beta without the owner.
- Release branch: `codex/v<version>`. Large features use an **integration branch** (for example `codex/v0.12.0-alpha`) with slice branches `feat/<slice>` merged into it after audit; the final PR integration -> main bumps the version once.

## Local gates (Node 22)

```sh
npm ci
npm run verify              # security check, source checks, prettier, unit tests, build
npm run test:integration    # needs TEST_DATABASE_URL to a disposable development DB, never production
npx playwright install chromium && npm run test:e2e   # one worker; tests share the clipboard
```

Prettier checks Markdown too: run `npx prettier --write <files>` on new docs.

## CI

- Workflow `CI` runs on every pull request and on pushes to main. Job "Quality gate" takes about 30-40 minutes (unit, integration with Postgres service, about 500 browser cases). Vercel preview checks run separately.
- Watch once in the background and end the turn: `gh pr checks <n> -R gedxxe/Midea-JRE-UNILAND-Waste-Calculator --watch --interval 120`.
- On failure: `gh run view <run-id> --log-failed`, fix the real cause, never weaken assertions.

## Merge and deploy

```sh
gh pr merge <n> -R gedxxe/Midea-JRE-UNILAND-Waste-Calculator --merge --match-head-commit <audited sha>
```

Merging into `main` deploys production through Vercel. Verify:

```sh
curl -s https://midea-jre.vercel.app/build-info.json   # version and commit must match
```

## Rollback

Revert PR through the normal checks, or roll back to the last verified Vercel deployment and reconcile with a revert PR. Code rollback never touches the database; check migration fences before rolling back past a migration (see `docs/releases.md`).
