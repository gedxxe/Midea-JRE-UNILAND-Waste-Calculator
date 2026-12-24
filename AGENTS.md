# Working on this repository

For every agent and maintainer: the rules that apply to any change, the map of the code and the way to work. Details are in the documents under [Which document to read](#which-document-to-read).

## What the project is

A website for the daily energy report of two Midea factories, JRE and UNILAND. Operators type cumulative meter readings into a table, check the calculated consumption, and copy the factory report or an Excel row. Readings are saved per account in PostgreSQL. A second page shows power and gas meters that report through ESP32 devices; that data is for monitoring only.

It is an internal alpha tool, not a control system and not certified. Static HTML, CSS and JavaScript without a framework, Node.js 22 API handlers, PostgreSQL.

Current development milestone: v0.13.16-alpha

`npm run check` compares that line with `package.json`.

## Binding rules

A new instruction of the owner wins over this file and `docs/decisions.md`; then update them. Codes such as `C1` are rules in `docs/decisions.md`.

### Calculation

- Before you add a meter or change a ratio, deduction or grouping, ask which factory it is and the exact report date and time from which it applies (`C1`). Do not infer the date.
- A rule change reaches new output only. Never recalculate stored outputs, revisions, checkpoints or imported history (`C10`).
- Reports carry the START date (`C6`). Subtract at scaled integer precision and round once at the end (`C2`).
- Never change calibration numbers or add a gas correction (`G2`).
- Copied reports keep their wording, numbers, spelling and unit capitals exactly (`U6`, `L1`).

### Missing data

- Missing is never zero. Blank, unavailable (`-`) and measured zero are three different values (`C3`).
- Do not invent a reading, a refill time, a daily share of a longer period or a graph point (`G11`, `H4`, `H5`).
- One missing meter makes the result unavailable. Never show a partial sum as complete.

### Data preservation

- Missing production readings were reported in October 2026 and the cause was never proven (`O1`). Never call that incident solved.
- Incomplete readings are saved. Opening a stored period, a default value, a late answer or a queued write must never replace a known reading with a blank (`A15`).
- Say saved only after the server confirmed that content (`A4`). Keep both copies in a conflict until the operator chooses (`A6`).
- Keep legacy adapters, layout upgrades, rollback guards and database triggers, also when they look unused (`A18`). They protect stored data.
- A change to autosave, dates, period navigation, shared readings, import, restore, graph sources or meter configuration needs a comparison of stored readings before and after, with synthetic data, and a browser test of the real flow (`R7`).
- Data repair starts read-only and needs a plan that the owner approved (`A20`).

### Security

- Never print, log, commit or paste a secret: connection strings, passwords, session cookies, device keys, tokens. Do not open `.env*`, `.vercel/` or `.private/` unless the task needs it.
- The repository is public. No operational readings, source workbooks, internal network addresses or personal contact data in Git, tests, documents or pull requests (`S2`).
- Tests use synthetic data. Production data never goes to development, and an integration test never runs against production.
- Never trust an account id, total, factor or unit from the browser. Use SQL parameters. Show user text with `textContent` or `value`, never `innerHTML` (`S4`).
- Equipment notes are not sent before login. Only the admin `power-engineer` publishes a meter configuration (`M2`, `M3`).

### Needs the owner's approval, each time

- A production migration, a production feature flag, a data repair, or a deletion of stored data or backups.
- Beta or 1.0.0, a licence change, a new service or a new runtime dependency.

Merging to `main` deploys to production by itself. Only the coordinator merges, after an audit and with every required check passed on that exact commit (`T1`). Never force push, rewrite `main`, bypass a check, or delete a branch, tag or folder that you did not create.

### Wording and appearance

- Interface texts exist in English, Simplified Chinese and Indonesian; add all three together. Equipment names, units and copied reports are not translated (`L1`).
- Plain, short sentences. No em dash, no exaggerated claims, no claim of certification (`L3`).
- The workspace is light only (`V1`). Motion stops under reduced motion and the motion-off attributes (`V9`).

## Repository map

Root modules hold logic that the browser and, for many of them, the server use. Of the root modules, only `app.js` imports `ui/`, and only `app.js` and `graph-presentation.js` import `i18n/`. Calculation modules use no DOM, storage or network.

- Equipment: `schema.js` names, meters, factors, deductions, start dates; `meter-config.js` versions of the equipment list, upgrade of old layouts, Excel columns.
- Calculation: `numbers.js` exact decimals; `engine.js` consumption, net values, gaps, checks, report text and choices; `gas.js` and `gas-tables.js` tank stock and calibration; `utilities.js` Water, T1 to T4, Air Compressor flow; `excel-row.js` Excel row and the legacy worksheet text that graphs and history read.
- Readings: `reading-period.js` period times; `observations.js` sharing of readings between periods and movement of dates; `importer.js` text import; `raw-export.js` raw copy and blank template; `storage.js` draft format, period records, comparison of copies, JSON backup.
- Graphs: `graph-schema.js` groups and axes; `graph-data.js` values, overlaps, monthly table; `graph-presentation.js` labels and curves.
- Devices: `iot-contract.js` format, limits and timing of messages; `iot-gauge.js` scale of the gas gauge.
- Site: `app.js` starts the page, holds the state and connects events; `routes.js` fixed paths; `clock.js` NTP clock; `analytics.js` page view filter; `examples.js` example readings.
- `ui/`, everything that touches the page: `drafts.js` autosave and merge; `table.js` entry table; `period.js` dates and modes; `utilities.js` gas and Water entry; `transfer.js` import, export, template and backup windows; `accounts.js` sign-in, accounts, Historian; `navigation.js` paths and pages; `graphs.js`, `graph-matrix.js`, `graph-renderer.js`; `iot.js`, `iot-gas.js` meter cards; `meter-config-client.js`, `meter-config-editor.js`; `guide.js` tour; `dom.js` helpers and icons; `welcome*.js` and effects.
- `i18n/`: interface texts, `[English, Chinese, Indonesian]` for each key.
- `api/`: entry points of the platform. There are 12 files, the limit of the hosting plan. Extend a handler; do not add or rename a file.
- `server/`: `auth.js`, `auth-handlers.js`, `http.js`, `db.js` base; `drafts.js`, `period-autosaves.js` autosave; `reports.js`, `report-data.js`; `graphs.js`, `history-import.js`; `meter-config-*.js`; `iot*.js` devices and Gateway; `ntp.js` time and log.
- `migrations/`: numbered SQL with stored checksums. Add a file, never edit one.
- `scripts/`: build, checks, local server, database and device tools. `assets.mjs` lists every public and runtime file.
- `tests/`: unit tests; `browser/` Playwright; `integration/` PostgreSQL; `fixtures/` synthetic data.
- CSS: `style.css`, `workspace.css`, `shell.css` signed-in pages; `panels.css` sync panels and confirmation; `signin.css` welcome, sign-in, glass, buttons and digits; `iot.css`, `guide.css`, `meter-config-editor.css`.
- `docs/` product documents; `agentic/` process of the AI team.

Data path: the table changes the draft in `app.js`; `engine.js` calculates; `ui/drafts.js` saves; `server/drafts.js` checks owner and version and stores; graphs and Historian read stored data. Device messages go to `/api/iot-ingest` and tables of their own, never into drafts or reports (`D1`).

## How to work

The same steps for every model and person.

1. Run `git status` and `git log --oneline -5`. Work in your own worktree and branch. Leave uncommitted work that is not yours as it is.
2. Read the task, the binding rules, the section of your area in `docs/decisions.md`, and the document that the index names.
3. Search for the code before you write any. Read the whole function and its callers. The code says what happens today; report a document that disagrees.
4. Reproduce a bug first, with synthetic data, and keep it as a failing test.
5. Make the smallest change that solves the task, in the module that already owns the subject. No new file for a single fix, no clean-up outside the task.
6. Run the checks for the area. Look at the page on desktop and phone when it changed.
7. Read your own diff against the binding rules.
8. Commit with a plain message. Push and open a pull request only when your task says so. CI takes about 20 minutes: say that it is pending and stop, do not poll (`T2`).
9. Report what you changed, what you checked with which result, and what is not done.

Stop and ask when a rule contradicts the task, an effective date is missing, stored data could change, or an approval is needed. Do not guess.

Changes that need a second file:

- New browser or runtime file: `scripts/assets.mjs`; a style sheet also in `index.html`.
- Version: `package.json`, `package-lock.json`, the milestone above, three labels in `README.md`, `CHANGELOG.md`.
- Interface text or control: all three languages, and `GUIDE_STEPS` in `ui/guide.js` when the tour points at it.
- Meter, ratio or deduction: first read [which way to change a meter](docs/meter-configuration.md#which-way-to-change-a-meter); most need no code.
- Draft format: upgrade of old drafts, the stale-writer guard on the server, backup and import tests.
- Path: `routes.js` and the rewrites in `vercel.json`.
- Size of the public files: the limit in `scripts/check.mjs`, only by the measured amount.
- Owner decision: `docs/decisions.md`, and this file when it is a binding rule.

## Commands

Node.js 22. Times are from a Windows laptop, browser and integration times are estimates.

- `npm ci`: under 1 minute. `package-lock.json` stays unchanged.
- `npm run dev`: site on `http://127.0.0.1:3000`.
- `node --test tests/engine.test.mjs`: one test file, 1 s, `# fail 0`.
- `npm test`: all unit tests, 3 s, `# fail 0`.
- `npm run check`: 12 s, `Source checks passed.`
- `npm run format`: 6 s, rewrites files with Prettier, Markdown too.
- `npm run verify`: 25 s, exit code 0. Secret scan, source checks, figures, format, unit tests, build.
- `npm run security:audit`: seconds, no high or critical finding.
- `npx playwright test tests/browser/<file>`: a few minutes, desktop and phone all passed. First time: `npx playwright install chromium`.
- `npm run test:e2e`: about 50 minutes, one worker because the tests share the clipboard; CI runs it in four parts in about 17 minutes. Leave it to CI unless asked.
- `npm run test:integration`: minutes. Needs `TEST_DATABASE_URL` of an empty test database, never production.
- `npm run db:migrate -- --apply` changes a database. Only with approval and after reading `docs/data.md`.

Checks by area:

- Calculation, gas, Excel, import: `npm test`. The files in `tests/fixtures/meter-config-golden/` stay byte-identical.
- Autosave, dates, periods, Clear, Undo: `npm test` and all browser tests about drafts, autosave, dates and shifts.
- Page or style: the browser tests of that page, and a screenshot on desktop and phone that you looked at.
- API or SQL: `npm test` and the whole integration suite, not one file.
- Every change: `npm run verify` at the end.

## Definition of done

- The task is solved and nothing outside it changed.
- Changed behaviour has a test that fails without the change. No test was removed or loosened to pass.
- `npm run verify` ends with exit code 0 and the tests of the area pass.
- Copied reports, raw copies and stored readings are unchanged, unless changing them was the task.
- Texts exist in three languages and documents match the code.
- The diff has no secret, reading, internal address or generated file.
- The report names what was not checked. CI, deployment and hardware count as passed only when you read the result.

## Which document to read

- [docs/decisions.md](docs/decisions.md): always the section of your area, and before you question a rule.
- [docs/architecture.md](docs/architecture.md): structure, state, routes, analytics.
- [docs/calculation.md](docs/calculation.md): before you touch meters, gas, Water, periods, Excel or import.
- [docs/data.md](docs/data.md): before accounts, autosave, backups, history import or a migration.
- [docs/meter-configuration.md](docs/meter-configuration.md): before equipment versions or their editor.
- [docs/interface.md](docs/interface.md): before a page, graph, guide, sign-in or motion.
- [docs/iot.md](docs/iot.md): before devices, the Gateway or live gas.
- [docs/iot/WEBSITE_CONTRACT_V0_2_0.md](docs/iot/WEBSITE_CONTRACT_V0_2_0.md): the device messages. Never edit it here alone; two firmware repositories hold the same bytes.
- [docs/deployment.md](docs/deployment.md): to install, move, release or roll back.
- [SECURITY.md](SECURITY.md): before login, sessions, keys, headers or logs.
- [CHANGELOG.md](CHANGELOG.md): when something changed, or to prepare a release.
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): before fonts, icons or adapted effects.
- [agentic/README.md](agentic/README.md): to coordinate, brief, review or hand over work.
- [agentic/current-state.md](agentic/current-state.md): at the start of a coordinator session, or to continue open work.
- [agentic/figure-style.md](agentic/figure-style.md): before you draw or change a figure; `python docs/figures/generate.py` draws them all.
- [agentic/guardrails.md](agentic/guardrails.md): before autosave, dates, overlays, Git history or production; it holds the lessons.
