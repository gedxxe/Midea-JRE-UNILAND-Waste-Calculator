# Guardrails

These rules hold for every agent and every model. A change that breaks one is not accepted, even if the code works.

## Approvals

An approval covers one action. It does not extend to the next one.

### Allowed without asking

- Push a normal feature branch and open a pull request, if the brief says so.
- Coordinator only: merge a pull request that was reviewed, when every required check passed on the exact head (owner's decision of December 2026). **A merge into `main` deploys:** the intranet server and Vercel update by themselves. If the merge also needs a migration, a flag, a data repair or new device firmware, ask the owner before merging.
- Flash a connected station over USB with the image built for that station.

### Needs the owner's explicit yes, each time

- Any production migration, and any write, repair or deletion of production data.
- Copying production data to another place, including a backup to development.
- Switching a production feature flag or changing production settings.
- Activating a changed wire format between devices and website.
- Adding a meter, or changing a ratio, deduction or grouping in the code. Ask first: which factory, and from which exact report date and time?
- Deleting backups, worktrees or folders that you did not create.
- Moving from alpha to beta or 1.0.0.
- Adding an MCP server, plugin, hook or runtime dependency. State the need, what it can read and change, and where its credentials are. A hook must be optional and does not replace CI.
- Changing workers to another model when a limit is reached.

### Never

- Force push, rewrite `main`, amend or rebase pushed commits, move or delete tags, delete a branch before its tag is on GitHub.
- Bypass required checks, enable global auto-merge, weaken a test to make it pass.
- Show equipment notes before login. Give anyone but the active admin `power-engineer` the right to change the meter configuration; every submit needs the password and a warning confirmation.
- Work around a denied permission. Report it.

## Secrets and private data

- Never print, log, commit or paste database URLs, session or platform tokens, passwords, one-time keys or device keys. Firmware images built with a private header contain the device key: do not upload or share them.
- `.env*`, `.vercel/` and `.private/` are private and ignored by Git. Do not quote them. Do not give scripts from `.vercel/` to workers: some read the production connection.
- Operational readings and source workbooks never go into Git, tests, documents or pull requests. Tests use synthetic data.
- No internal network addresses and no personal contact data in commits, documents or requests to outside services.

## Production and data

- Workers never connect to production. Only the coordinator does, by the [migration procedure](operations.md#production-migration).
- Builds and server starts never migrate. Integration tests use a disposable development database.
- Never rewrite raw readings, autosaves, report revisions, checkpoints, imported history or stored outputs. Stored outputs are not recalculated.
- Missing is not zero, and unavailable is not a measured zero.
- Changes to autosave, period navigation, import, restore, graph sources or meter configuration need a comparison before and after on synthetic data. They must not silently replace a known reading.
- Keep legacy adapters and rollback guards even if they look old. Stored data still needs them.
- The missing readings of October 2026 were never explained. Do not call that incident solved.

## Lessons

Each rule comes from a fault that reached an operator or cost a day.

### Autosave and dates (December 2026)

- **A refused date change must say why.** Show a message, open the sync menu and show the date that the data really has. Reason: a conflict blocked the change and the date silently went back.
- **A newer account copy is normal.** On a shared account other devices save all the time. Merge field by field against the copy that this tab last confirmed. Stop only if the same reading changed differently, the account copy was deleted, or there is no confirmed copy.
- **Untouched fields change by themselves.** NTP dates empty slots at sign-in, and shared readings are copied between modes. An empty slot dated by this tab is not an edit.
- **Undated readings exist only in the workspace row.** No merge may replace an undated account slot that holds readings.
- **Write the merged copy in the same save.** Save, Ctrl+S and a period change end with the server's acknowledgement, not with a timer.
- **Test the real flow in a browser:** edit, switch mode, change the date, on desktop and phone. Unit tests do not run NTP defaults, shared readings or keyboard date entry. Show that the test fails on the released commit.
- **Test a merge with random steps, not only by reading.** Two devices, lost, late and doubled answers, reload, Undo, both factories, mixed meter versions, and an independent model that knows the last entered value. Prove first that the test sees a planted loss. Reason: on 25 December 2026 this found 12 defects that two audits by reading had missed.
- **When a guard is relaxed, run all autosave and draft suites** and read each conflict test whose result changed. An earlier guard can hide a fault behind a passing test.

### Guide and overlays (December 2026)

- The Quick guide points at real controls (`GUIDE_STEPS` in `ui/guide.js`). If a control moves, disappears or changes its name, update the step and its text in three languages in the same pull request. The browser test of the guide checks the targets.
- A route change closes every open `<dialog>` (`ui/navigation.js`). Wait until the route is back on the report before opening something.
- `workspace.css` styles every signed-in dialog. A transparent or full-screen dialog needs an id selector to override it.
- Look at screenshots of overlays. A passing assertion did not show a white, empty highlight.

### Tests and evidence

- Run the full integration suite after an API change. One new test alone missed a rate limit that all scenarios share.
- If a test fails, reproduce the cause before you change the assertion.
- Say "passed", "deployed" or "works on the device" only after you have read the result.

## Platform limits

- Vercel Hobby allows 12 functions, and `api/` has 12 files. Extend an existing handler; do not add a file.
- The browser has no runtime dependency. No framework, telemetry SDK or new package without the owner's yes. A development package needs a clear benefit and an exact version.
- `scripts/check.mjs` limits the size of public files. Raise the limit only by the measured size of what was added, with a comment.
- Do not commit changes of `package-lock.json` that the task did not cause.

## Firmware computer

- One PlatformIO build at a time in the shared core. Never interrupt a build that installs packages.
- Do not build a project with another `espressif32` platform in the default core. The gas flow monitor uses its own core folder, `%USERPROFILE%\.platformio-gasflow`.
- Never erase the flash of a station: settings, credentials and archives are there.
