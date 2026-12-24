# Data

Accounts, saved work, recovery, backups, migrations and the import of old consumption. All tables are in the PostgreSQL schema `meter_app`.

Rules that every change must keep:

- Blank, `-` and `0` are different and are stored as entered. Incomplete work is saved; nothing is filled in.
- A stored report is never recalculated or rewritten.
- A field that is empty because it was not loaded must never replace a stored reading.
- Investigate read-only first. Change production data only with a backup, a written plan and the owner's approval.

## Accounts and sessions

Code: `server/auth.js`, `server/auth-handlers.js`, `server/http.js`, `ui/accounts.js`.

- Username: 3 to 32 characters `a-z 0-9 _ . -`, the first one a letter or digit. It is trimmed and changed to lower case.
- Password: 15 to 128 characters, stored as Argon2id hash. A temporary password is shown once and must be changed before the workspace opens.
- Session: random token, stored as SHA-256 hash, valid for 8 hours. The cookie is HttpOnly and SameSite=Strict, and Secure on HTTPS. A password change, a reset or disabling the account ends its sessions. A new sign-in ends the session that it replaces in the same browser.
- Each request sends `X-Meter-User`. When the session belongs to another account the server answers 409 `ACCOUNT_CHANGED`.
- `admin` creates and manages operators, but not itself or other admins. `operator` enters data.
- Drafts and reports are visible only to their account. The server takes the owner from the session, never from the request.
- Limits in 15 minutes: sign-in 60 per IP address and 10 per username, password change 10, account management 40, reads 600, draft saves 180, report saves 120, graphs 120. Above a limit the server answers 429.

### Set up an environment

Variables are in [deployment](deployment.md). Development and production have separate databases, database accounts and secrets.

1. Create the database, set the privileged connection, run `npm ci` and then `npm run db:migrate -- --apply`.
2. Run `node scripts/runtime-role.mjs --apply` once, with the privileged connection as `DATABASE_URL` in `.env.local`. It creates the role `meter_app_runtime` with the rights of all applied migrations, writes both connections to that file and checks that the role can save, but cannot rewrite revisions or create tables. It stops when the role exists.
3. Run `npm run admin:create -- example-admin`. The temporary password is in `.admin-setup.local.txt`. Read it privately, sign in, change it and delete the file.
4. Create operators under **Manage accounts** in the account menu.

The application uses the restricted role only:

- select, insert, update: users, reports, drafts, period autosaves
- the same and delete: sessions, rate limits
- select, insert: report revisions, audit events, meter configurations
- select: imported history

Grants for devices are in the [IoT document](iot.md).

Lost admin password: move the old credentials file to a safe place, check the target database, then run `node scripts/database.mjs reset-admin example-admin --apply`. It ends the open sessions. Each sign-in removes up to 100 expired sessions and 100 limits older than a day; `node scripts/database.mjs cleanup` removes all of them at once.

## Autosave

Code: `ui/drafts.js`, `storage.js`, `server/drafts.js`, `server/period-autosaves.js`.

There is one current copy of each period. The tables, graphs, monthly table and copied reports read it.

- `working_drafts`: one workspace for each account, with the open draft of each factory and mode, and a version number.
- `period_autosaves`: one document for each account, factory, mode, start and end. A draft without valid dates stays in the workspace only. New empty periods and examples are not stored.
- `reports`, `report_revisions`: older checkpoints, read-only. Loading one in Historian opens an editable copy with the present calculation.

**Save** sends pending work, reads the account copy back and compares. It creates no revision. The page says saved only after the server confirmed the content that was sent.

Timing: 3 s after the last edit, at most 15 s during continuous editing, at least 5 s between attempts. After a failure 30 s, doubled up to 5 min. One request has up to 8 waiting periods and 6 open drafts, under 480 KB. A hidden or closed tab makes one last attempt without a guarantee. It also sends a period that was not read yet; the server stores that one only when it has no copy of it.

The server writes workspace and periods in one transaction with the account row locked. A repeated identical request is confirmed without a write. Confirmation of the workspace does not confirm a waiting period: each period has its own version. A change of dates, mode or factory loads the stored destination before anything is written to it. Readings that were typed before the draft had valid dates join the stored copy of the period that is chosen. When one reading differs, the date is not applied and the page says so.

NUL and unpaired surrogates are removed where text enters the draft, because PostgreSQL cannot store them. The server answers 400 `INVALID_TEXT` to them.

### Merge with another device

When the account copy is newer (409 `DRAFT_CONFLICT`), the tab reads it and compares three copies field by field: the tab, the account and the last copy that this tab confirmed.

| Case                                                                                                   | Result                                       |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| Field changed only in this tab                                                                         | Value of the tab                             |
| Field changed only in the account                                                                      | Value of the account                         |
| Field changed on both sides to different values                                                        | **Review sync**, both copies stay            |
| A reading would move to another shift time, or its meter does not exist at the start time that is kept | **Review sync**, both copies stay            |
| Draft not changed in this tab, or empty and never dated                                                | Account draft, also when it has a new period |
| Empty draft that this tab dated                                                                        | Keeps its date                               |
| Account draft without dates but with readings                                                          | Never replaced                               |

Refill lists changed on both sides, an R32 unit conflict, a deleted account copy and a period without a known last copy also stop at **Review sync**. The operator chooses **Load saved draft** or **Keep this draft**. The merged copy is written in the same save, with at most three merges for one write. The cursor stays in its field. **Undo** stays available after such a merge and keeps what the merge added. When a write got no answer but was stored, the tab recognises its own copy and does not ask.

![Fig. 6. Merge of an autosave](figures/autosave.svg)

Two other answers stop a save: `DRAFT_FORMAT_CHANGED` (an older page would drop fields; reload it) and `METER_CONFIG_CHANGED` ([meter configuration](meter-configuration.md)).

Every other refusal (400, 413, 422) shows **Not saved**: the account was reached and does not accept the content. The readings stay in the browser and the page tries again later. Download a draft backup and tell the administrator. **Offline** means only that the account gave no usable answer.

### Recovery in the browser

- Unsaved work is in `sessionStorage` of the tab. Pending work and conflicts are also in `localStorage`, separately for each account and tab. The copies contain readings without encryption, and no session or password.
- One valid copy of another tab is recovered by itself. Several different copies are offered in the sync menu, newest first. Damaged copies are kept.
- A copy is removed only when a fresh read shows the same content in the account, nothing is waiting and there is no conflict.
- Up to 1024 periods can wait for a connection. A workspace read must not replace their version numbers.
- A change of account clears the page and keeps the copies of the previous account for that account.
- **Delete saved draft** clears the workspace. Period documents and checkpoints stay.

## Undo

**Undo** takes back the last action, for example Clear, a paste, an import, a restored backup, a refill or a new date. The page keeps the workspace before and right after the action and compares both with the present one (`undoWorkspace` in `storage.js`):

- A field that is still as the action left it gets its old value. A field that changed later keeps its present value, in every mode with the same factory, date and time.
- A changed date returns the old period as a whole. Readings typed in the new period since then wait for the account like after every date change, and stay stored there.
- The button is hidden when nothing can be taken back: all fields changed again, or later readings of a changed period have no record of their own (only the time changed, no valid dates, or the example is loaded).
- The page moves to another factory or mode only when Undo changes the draft there.

![Fig. 7. Autosave of two tabs, conflict and Undo](figures/autosave-timeline.svg)

## Backup file

**Draft backup and restore** in the sync menu writes a JSON file (`midea-energy-draft-backup`, version 5, up to 2 MiB) with all modes, both factories, incomplete work and waiting periods. It has no session and no link to a report. Only the same account can restore it. It contains readings: keep it private.

A restore checks the whole file before it changes anything, then uses the normal autosave. When the account already holds a restored period, blank fields are filled; different values for one reading open the conflict choice. When unsent readings wait for a restored period that is not on the page, the backup sets its own values and the other waiting readings stay. The period on the page is replaced. **Undo** takes the restore back and keeps readings that were typed after it. Versions 1 to 4 (up to 256 KiB) can still be read; parts that they do not have stay as they are. A file with two values for one shared reading is refused.

This file is not a database backup. For that see [deployment](deployment.md).

## Database migration

Files `migrations/NNN_name.sql` run in order. Never edit a file that was applied; add a new one. Builds and starts never migrate.

`npm run db:migrate -- --apply` runs all missing files in one transaction under an advisory lock and stores the SHA-256 checksum of each. A second run changes nothing. A changed file stops with "Applied migration changed". `npm run db:check` tests only the connection.

Steps for a database with data:

1. The migration is merged, CI passed on that commit, and the running version works with the old and the new schema.
2. The owner approved this migration for this database.
3. Check the target of `DATABASE_MIGRATION_URL`. Make a new encrypted backup, read it back and compare it.
4. Record row counts and hashes of the existing tables, and the grants.
5. Apply. Compare: existing rows and grants are the same, only the new objects were added.
6. Run it again: no change, which also compares all checksums. Check the triggers and what the runtime role may and may not do.
7. Check `/build-info.json` and the affected pages. Switch on a feature flag only with its own approval.
8. Keep a private record without readings, outside Git.

Triggers from migrations 004 to 008, 012 and 015 stop older code that would drop shift drafts, shift utilities, period documents, R32 units, Air Compressor flow or meter versions. After a code rollback keep the database and use a version that knows these fields. A Git commit is not a backup of data.

## Import of old consumption

Code: `scripts/import-history.mjs`, `server/history-import.js`. It adds finished consumption values to the graphs of one account. They are not meter readings: never derive a start value from them.

The private file stays outside the repository. It has `version` 1, `sourceName` (file name only), `sourceSha256` and 1 to 1000 `records`. A record has `plant`, `startDate`, `endDate` (exclusive), the values `w0`, `w1` and so on, `sheet`, `row` and `range`. Values are kWh, not negative, or null when a part is missing. A label 11 to 13 is one total from the 11th 08:00 to the 14th 08:00 WIB. Use the cached values of the workbook. Skip empty template rows, also when their formula gives zero; keep a measured zero.

1. Check the account and the target database, and test in development.
2. Dry run: `node scripts/import-history.mjs --environment development --owner USER --input ../private/history.local.json` (or `production`). It prints counts, overlaps and the plan hash.
3. With the owner's approval, repeat with `--apply --expected-plan HASH`. The plan is checked again under a lock; a difference stops with `IMPORT_PLAN_CHANGED`.
4. Check the counts, the saved reports and the graphs.

A period that is already imported with the same values, or that overlaps a saved report, is skipped. Different imported values for the same time stop the import (`IMPORT_CONFLICT`). The same file can be repeated without a second copy. Saved reports win over imported values in graphs. The application can only read these tables; removing or replacing an import is a separate approved task.
