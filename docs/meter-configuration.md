# Meter configuration

Equipment, meters, ratios, order, names, notes and Excel columns are a versioned document for each factory. A version is only added, never changed. A report uses the version that was valid at the start of its period.

Ask the owner for the factory and the exact effective date and time before you prepare a change.

- Version 0, resolver, validator, remapping, layouts, column moves: `meter-config.js`
- Storage and hashes: `server/meter-config-store.js`, `migrations/015_meter_config.sql`
- Requests, editor check, password check: `api/users.js`, `server/meter-config-handlers.js`, `server/auth.js`
- Editor and catalog in the browser: `ui/meter-config-editor.js`, `ui/meter-config-client.js`

`METER_CONFIG_ENABLED=true` switches the function on; any other value means off. With the flag off, or without the tables, only version 0 exists. Do not switch it off after a version was published: affected periods cannot be saved, and graphs that need the version answer 503.

## Which way to change a meter

- **Equipment, meter, ratio, name, order, note or Excel column:** the account `power-engineer` publishes a new version on the page. No code, no new layout, no migration.
- **A deduction from other equipment, a zero floor, a cutoff date or an "inactive" option:** the page cannot do this. New equipment has no rules, and the rules of version 0 are fixed. It needs a design that the owner approves, so that a version can carry new rules. Do not change version 0 in `schema.js`: it would change the calculation of old drafts, and the golden test stops it.
- **Until such a design exists**, publish the meter without the rule only if the owner accepts that its consumption is counted twice in the sub-meter total.

## What may never change

- Raw readings, stored reports and checkpoints.
- A published version, its number and its effective time.
- The id of an equipment or a meter. An id is never reused, and a meter never moves to another equipment.
- The output of version 0. The golden test compares it with `tests/fixtures/meter-config-golden/`. Do not regenerate these files from new code.
- Equipment notes stay behind sign-in. The public template does not have them.

Correct a wrong version with a new version. Do not delete rows or drop the tables.

## Versions

- Version 0 is made from `schema.js` and is never stored. It has no effective time.
- Versions 1 and up are rows in `meter_config_versions`, one series for each factory. A trigger refuses update and delete. `meter_config_audit` records attempts, results and failures without the password or the document. Without an admin session, one address can record 60 requests in 15 minutes; further ones get 429 and are not recorded.
- The effective time has minute precision and is at least 2026-12-05 00:00 WIB. Each version must be later than the one before.
- The version of a period is the last one with an effective time at or before the period **start**, in WIB. A combined period uses its first start, also when a new version begins inside it. A draft without dates uses version 0.

![Fig. 8. Versions of a meter configuration](figures/config-versions.svg)

## Document

Format `meter-config/v1` with the keys `schema`, `factory`, `rows`, `report`, `worksheet`, `graph` and `excel`.

- A row has a name, notes, unit, report number, archive mark, graph key, former names (`aliases`), its meters and its rules.
- A meter has a label, a factor and an archive mark. The factor is `{"kind":"direct"}` or `{"kind":"multiply","value":"40"}`. The value is a decimal text with up to 6 digits before and 6 after the point, without trailing zeros, and not 0 or 1.
- Built-in ids look like `JRE:r12` for a row and `JRE:r12:m2` for its second meter. The number after `r` is the graph identity, not the report number. New ids are `row:<uuid>` and `meter:<uuid>`.
- The rules (deductions, zero floor, inactive option, cutoff dates) come from version 0 and cannot be edited. They name meters by id, so they still work after a rename or a new order.
- Hashes are SHA-256 of the JSON with sorted keys.

### What a new version may change

- **Add equipment:** unit kWh, no rules. Its graph is in the department `other`. It has no Excel column until one is chosen.
- **Add a meter** to existing or new equipment.
- **Rename:** the former name goes to `aliases`. A name that other equipment has or had is refused.
- **Ratio:** direct or multiplier. A change on a row with rules gives a warning.
- **Order:** report numbers follow the active rows.
- **Notes:** up to 500 characters.
- **Archive and restore:** nothing is deleted. Archiving is refused when a rule, a derived sum or the compressor ratio needs the meter (`ARCHIVE_BREAKS_RULE`), or when an Excel column still shows the row. An active row keeps at least one active meter.
- **Excel columns:** see [Excel columns](#excel-columns).

Unit, graph key, rules, report settings and the older worksheet cannot change. Limits: 80 rows, 24 meters in a row, 240 meters, 128 Excel columns, 192 KiB for the document, names of 1 to 120 characters without a colon.

## Drafts

Readings stay in positions, including those of archived meters. The draft carries `meterConfigVersion`; no value means version 0. `meterLayout` (JRE 8, UNILAND 4) stays as the marker of the [built-in shape](calculation.md#meter-layouts).

When the catalog is loaded, every open and waiting draft gets the version of its start automatically: on opening, navigation, **Next day**, mode change, **Undo** and after a version conflict. There is no question; a short message names the version. The version can also become older, when the start moves to before the effective time. A draft without a valid start gets version 0. Remapping works by id:

- The reading text is copied without a change.
- New meters start blank, or with the start value of their cutoff rule.
- The value of a meter that the older version does not have is not moved. It stays in the period that was left and shows again there.
- Readings of archived meters stay in the draft, outside the table and the sums. They return when the meter is restored. A line above the table names the equipment while such readings exist.
- Warnings move with their meter. An inactive mark stays only where it is allowed.

The entry table is hidden behind a loading message until the catalog is ready, so the built-in layout is never shown first. Failed loads repeat after 2, 5, 15 and 30 s. The page checks for a new version again when the catalog is older than 60 s, when it is online again and when it gets the focus. When the copies of two devices have different versions, the merge uses the newer one.

Stored reports keep the version they were made with, and graphs use the stored values. Daily values that are derived from the raw readings of combined copies are made for version 0 periods only.

## Guards against old writers

- The server finds the version for the start of each draft. A missing or different marker gives 409 `METER_CONFIG_CHANGED`. The browser then loads the catalog, remaps and saves again.
- A draft with a lower version than the stored one is refused.
- Database triggers for workspace, period and checkpoint refuse the same (SQLSTATE `P0150`). They also stop an old release that does not know versions.
- Clearing the workspace needs `meterConfigProtocol: 1` in the request.
- Writers of drafts share an advisory lock; publishing takes it alone. A version cannot appear in the middle of a save.

After the first publication an old release cannot save the affected periods. Fix forward instead of going back.

## Publish

Only the active admin whose stored username is exactly `power-engineer`, without a pending password change, can publish. `canEditMeterConfig` in the session is for the display only; the server checks again.

1. Open **Meter configuration** in the account menu, choose the factory and edit. Enter the effective date and time and a reason (1 to 500 characters).
2. **Review and submit** shows the changes, the warnings and how many drafts, autosaves and checkpoints are affected. A date in the past is possible and gives a warning.
3. Confirm the warning and enter the password. Both are required for each publication.

The server validates the document again, compares the plan hash and the base version, checks the password and adds the version in one transaction. When somebody else published in the meantime, the answer is a conflict: load the new version and repeat. The effective year is at most five years ahead. Five wrong passwords lock publishing for that account or IP address until the 15-minute window ends.

### Requests

All go through `/api/users`. The last column is the limit in 15 minutes.

| Request                             | Access             | Limit                     |
| ----------------------------------- | ------------------ | ------------------------- |
| `GET ?meterConfig=versions`         | signed in          | 180 per account           |
| `GET ?meterConfig=resolved&at=TIME` | signed in          | 180 per account           |
| `GET ?meterConfig=public`           | everyone, no notes | 120 per IP                |
| `POST` action `meterConfigValidate` | `power-engineer`   | 30 per account, 60 per IP |
| `POST` action `meterConfigPublish`  | `power-engineer`   | 5 per account, 15 per IP  |

`versions` returns pages (`factory`, `after`, `limit` up to 20). Author and reason are included only for the editor. Answers have an ETag. A request body has at most 256 KiB.

## Excel columns

The mapping is one unbroken range that begins at the start column. A column shows an equipment, a special value (gap, sums, T1 to T4, gas, Water, flow), an empty cell or a separator.

- Type a new letter beside a source and press Enter. Escape cancels. A used target swaps with it. A gap is filled with empty cells. Empty cells without a name at either end are removed; named ones move with their name.
- **Start column** moves the whole range. The last possible column is XFD.
- Special values can move or be left out, not be redefined. An equipment column needs an active row with the same unit. The same equipment or special value in two columns gives a warning, and so does a special value that the version before still had. The editor cannot repeat a special value; only a direct request can.
- Compare with the target workbook before you publish. The built-in columns are in [Excel row](calculation.md#excel-row).

## Text copies

Raw copies and blank templates of versions 1 and up contain `Meter config version: N`. An import reads the text with that version and maps it by id to the version of the target period. Values of meters that exist only in the source are left out with a notice. A text without this line that fits two versions in different ways is refused (`IMPORT_CONFIG_AMBIGUOUS`). The blank template of a signed-in user has the notes as `# Equipment note for ...`.

In reports of these versions the JRE sum is called "Sub-meter total", because row numbers can change.

## Change this code

1. Read [calculation](calculation.md) for the rules that version 0 must keep.
2. Run `npm test`. The golden, remap, validator, column and consumer tests must pass without edits to the golden files.
3. For server or SQL changes run `npm run test:integration` with `TEST_DATABASE_URL` of a disposable database. It covers grants, old writers, two publishers at once and hidden notes.
