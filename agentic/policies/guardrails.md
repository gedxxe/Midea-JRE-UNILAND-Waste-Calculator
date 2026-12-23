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

## Autosave and period navigation (lessons from 2026-12-22)

These bugs reached operators more than once. Check every rule before touching autosave, dates or period navigation.

- A sync conflict blocks moving to another period. Never let that fail silently: if a date or period change is refused, the operator must see why (message and the sync menu), and the date field must show the date the data actually has.
- On shared operator accounts, another device saves constantly. A newer account copy is normal, not a conflict. Merge field by field against the copy this tab last confirmed; stop only for the same reading changed differently, a deleted account copy, or no confirmed copy to compare.
- Slots the operator never touched still change on their own: NTP dates empty slots at sign-in, and shared readings are seeded across modes. A merge must treat an empty, locally dated slot as unchanged, never as a competing edit.
- Undated readings exist only in the workspace row (they have no period record on the server). No merge path may replace an undated account slot that holds readings.
- After a successful merge, write the merged copy in the same save. Save, Ctrl+S and a period change must finish with the server acknowledgement, not wait for a timer.
- Unit harnesses do not run NTP defaulting, shared-reading seeding or real keyboard date entry. Every autosave or date fix needs a browser test of the real flow (edit, switch mode, change date) on desktop and mobile, a run of the test against the production commit to show it fails there, and a run of the full autosave suites.
- A test that seems to pass can hide a bug behind an earlier guard. When a guard is relaxed, rerun the whole autosave and drafts suites and read any newly passing or newly failing conflict test.

## Quick guide and overlays (lessons from 2026-12-22)

- The Quick guide points at real controls (`GUIDE_STEPS` in `ui/guide.js`). When a control is renamed, moved or removed, update the step's selectors and its text in all three languages in the same PR; `tests/browser/guide.spec.js` fails otherwise. Never describe a control the interface no longer has.
- A route change closes every open `<dialog>` (`ui/navigation.js`). Anything opened while leaving a page view must wait until the route is back on the report.
- `workspace.css` styles every signed-in dialog (white surface, radius, shadow) with selector weight (0,1,2). A full-screen or transparent dialog needs an id selector to override it.
- Check overlays visually with real screenshots on desktop and phone; a passing assertion did not show the first version's white, empty highlight.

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
