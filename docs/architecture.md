# Architecture

The browser loads static HTML, CSS and JavaScript modules without a framework or a package. It calls a Node.js 22 API at the same origin. PostgreSQL holds accounts, drafts, reports and device readings. The API runs as serverless functions or in one Node process; the code is the same. [Deployment](deployment.md).

![Browser, API, database, meter nodes and Gateway](figures/architecture.svg)

## Parts and borders

- **Business logic**, `*.js` in the root folder: Pure functions. No DOM, storage, network or language state. The server uses the same code.
- **Interface**, `ui/`, `app.js`, `index.html`, `*.css`: Reads and shows state. Text from users is set with `textContent` or `value`.
- **Translations**, `i18n/`: English, Chinese, Indonesian for every key. Equipment names and reports stay as they are.
- **API**, `api/`: One thin file for each route. File names are entry points of the hosting platform.
- **Server**, `server/`: Sessions, ownership, validation, transactions.
- **Database**, `migrations/`: Numbered SQL with checksums. Never change an applied file. Builds never migrate.
- **Tools**, `scripts/`: Build, checks, local server, database and device commands.
- **Tests**, `tests/`, `tests/browser`, `tests/integration`: Unit (Node), Playwright, PostgreSQL.

`scripts/assets.mjs` lists the public files (`PUBLIC_FILES`) and the files of the source hash (`RUNTIME_FILES`). Add a new browser module there, or it is missing in the build. `scripts/check.mjs` tests this and limits the total size.

## Follow a reading

![A reading from entry to report, autosave, graphs and Excel](figures/reading-flow.svg)

1. The table and the gas and Water panels keep the entered text in the active draft. `observations.js` shares a reading with other periods only when factory, date, time and unit are the same and the column is unambiguous.
2. `engine.js` calculates the results with the equipment of the meter configuration version that applies to the start of the period. [Calculation](calculation.md) · [Meter configuration](meter-configuration.md).
3. `ui/drafts.js` writes a recovery copy in the browser and sends changed periods to `/api/drafts`. `server/drafts.js` checks owner and version before it stores them. [Data](data.md).
4. `engine.js` builds the text report, `excel-row.js` the Excel row and `raw-export.js` the raw copy. The server calculates stored output again from the readings; it does not accept totals from the browser.
5. `/api/graphs` returns the stored values of the signed-in owner. [Graphs](interface.md#graphs).

Meter nodes and Gateways use a separate path with separate tables. Their readings never enter drafts, reports or graphs. [Meters](iot.md).

## Modules

### Business logic

- `schema.js`: Built-in equipment, factors and deductions, source of configuration version 0; start dates of added meters
- `meter-config.js`: Versioned configuration, stable ids, remapping, Excel columns, upgrade of older meter layouts
- `engine.js`, `numbers.js`: Electricity results, reports, report selection, parent and sub-meter check, ratio warnings; exact decimals
- `gas.js`, `gas-tables.js`: Tank stock and refills; calibration tables of both factories
- `utilities.js`: Water, JRE Air Compressor flow, JRE T1 to T4
- `reading-period.js`, `observations.js`: Periods and their times; shared readings, shift pairs, period changes of gas and Water
- `storage.js`: Draft format 4, field-by-field merge, period records, backup files
- `importer.js`, `raw-export.js`: Text import; raw copy and blank template
- `excel-row.js`: Excel clipboard row, and the older worksheet row that graphs read
- `graph-schema.js`, `graph-data.js`, `graph-presentation.js`: Metrics, presets and axes; values from stored output, overlaps and months; labels and line shape
- `iot-contract.js`, `iot-gauge.js`: Device messages, limits and provisioning files; scale of the flow gauge
- `clock.js`, `routes.js`, `analytics.js`, `examples.js`: WIB clock, fixed routes, page view filter, synthetic example

### Interface

`app.js` connects state and events. `ui/dom.js` creates HTML and SVG nodes and icons; use it instead of `innerHTML`.

- **Pages, routes, accounts:** `navigation` (routes, page views, build details), `accounts` (accounts, Historian, Save button)
- **Entry:** `table` (readings, checks, results column), `period` (dates, times, combined periods), `utilities` (gas, Water, T1 to T4)
- **Saving:** `drafts`
- **Import, copy, backup:** `transfer`
- **Graphs:** `graphs` (page, review, full window), `graph-renderer` (SVG, PNG), `graph-matrix` (monthly table, pointer and keyboard)
- **Meters:** `iot`, `iot-gas`
- **Meter configuration:** `meter-config-client`, `meter-config-editor`, `step-up-confirm`
- **Guide:** `guide-launcher`, `guide`
- **Welcome and sign-in:** `welcome`, `welcome-tech`, `welcome-ascii`, `welcome-magnet`, `signin-specular`, `glass-surface`, `dialog-motion`
- **Motion:** `panel-effects`, `counter`

Styles: `style.css` holds the shared controls, `workspace.css` the signed-in work area, `shell.css` the header and tabs, `panels.css` the sync panels and the confirmation window, `signin.css` welcome, sign-in, glass, buttons and digits. `iot.css`, `guide.css` and `meter-config-editor.css` belong to their page.

Translations: `i18n/index.js` selects the language, `catalog.js` holds the general texts, the other files the texts of their area.

### API

- `/api/auth` (`auth-handlers.js`): Session, sign-in, password change.
- `/api/users` (`auth-handlers.js`, `meter-config-*.js`): Accounts; with `?meterConfig` or its actions the configuration.
- `/api/drafts` (`drafts.js`, `period-autosaves.js`): Workspace and period autosave.
- `/api/reports` (`reports.js`, `report-data.js`): Saved periods and older checkpoints.
- `/api/graphs` (`graphs.js`): Values for graphs, read only.
- `/api/time` (`ntp.js`): Time from NTP, or 503 when no server answers.
- `/api/iot-ingest`, `/api/iot-gateway` (`iot.js`, `iot-gas.js`, `iot-gateway.js`): Uploads of nodes and Gateways with bearer keys.
- `/api/iot-readings`, `/api/iot-watch` (`iot.js`, `iot-gas.js`): Readings and live gas for signed-in viewers.
- `/api/iot-devices`, `/api/iot-gateways`, `/api/iot-refresh` (`iot.js`, `iot-gateway.js`): Admin actions. `iot-gateways` is a rewrite to `iot-gateway`.

The handlers share `db.js` (pool, transaction, TLS), `http.js` (origin, body limit, errors) and `auth.js` (session, limits, audit). Extend an existing route before you add a file in `api/`; the hosting plan limits the number of functions. [Security](../SECURITY.md).

## Where state lives

- `meter_app.working_drafts`, `meter_app.period_autosaves`: Account copy of the workspace and of each period. The one source for entry, graphs and copies.
- `meter_app.reports`, `meter_app.report_revisions`: Older checkpoints. Never changed.
- `sessionStorage` `midea_energy_draft_v4_<user>`: Tab copy with its save state in one value. Until sign-out.
- `localStorage` `midea_energy_draft_v4_pending_<user>_<writer>`: Work that the server has not confirmed. Until the server confirms exactly this copy.
- `localStorage` `midea_energy_draft_v4`: Guest draft of old releases, never uploaded by itself. Kept.
- `localStorage` `midea_graph_layout_v2_<user>`: Chart layouts; v1 keys are read and kept. Per browser.
- `localStorage` `midea_energy_language`, `midea_guide_seen_v1`: Language, dismissed guide invitation. Per browser.
- `sessionStorage` `midea_signin_greeting`: Last greeting, to avoid a repeat. Per tab.

The page works when browser storage is blocked, but then it cannot recover unsaved work after the tab closes, and the status says so.

## Pages and routes

| Path                       | Page                 | Dialog in `index.html` |
| -------------------------- | -------------------- | ---------------------- |
| `/`                        | Welcome and sign-in  |                        |
| `/app`                     | Daily report         |                        |
| `/iot-power-meter-reading` | Smart Meter Reading  | `iot-dialog`           |
| `/app/monitoring`          | Graphs               | `graphs-dialog`        |
| `/app/history`             | Historian            | `history-dialog`       |
| `/app/accounts`            | Accounts, admin only | `users-dialog`         |

- `routes.js` is the only list of paths. A new path also needs its rewrites in `vercel.json`. The local server reads `routes.js`. Do not add a rewrite for all paths: unknown paths and private files must stay 404.
- A protected page waits for the session and a required password change. The first link stays in memory during sign-in and is cleared by an account change, an expired session or a sign-out. An operator who opens the admin path gets the Daily report.
- Back and Forward work for all paths. Closing a page returns to the previous one, or to the Daily report after a direct link. The guide and small dialogs do not change the URL.
- Changing the page keeps the draft. Never put readings, account ids or credentials into a URL or the history state.
- Files are loaded with paths from the root, so the site must be served at the root of its origin.

## Clock

`server/ntp.js` asks up to four servers in order (`NTP_SERVERS`) and keeps a good sample for 60 seconds. After a failure it waits 10 seconds. The page takes three samples through `/api/time` and says whether its time comes from NTP or from the device. It never presents the device clock as NTP.

Dates and times of the reports are WIB (UTC+7).

Known limit: `clock.js` accepts only samples from `time.cloudflare.com` and `time.google.com`. With another server in `NTP_SERVERS`, `/api/time` answers correctly, but the page still shows "Device clock · NTP unavailable".

## Analytics

Vercel Web Analytics counts views of the root page. The build adds the loader only when `VERCEL=1` and `VERCEL_ENV=production`; local, preview, CI and self-hosted builds have none.

- `scripts/analytics-config.mjs` accepts same-origin script and view paths from `VERCEL_OBSERVABILITY_CLIENT_CONFIG`, or uses `/_vercel/insights/`. An invalid value turns analytics off.
- `analytics.js` allows one view of `/` for each page load and removes query, fragment and other fields. Custom events are refused. Do not add account, reading, report or draft data. Vercel processes its normal visit and device data.
- To stop it: build with `WEB_ANALYTICS=off`, or release `data-analytics="off"` on the `<html>` element, or switch it off in the Vercel project, which works at once.
- To switch it on: enable it in the Vercel project, then check the script request, the page view request and the count on the deployed site. Check the present price before a change of plan. [Setup](https://vercel.com/docs/analytics/quickstart) · [Privacy](https://vercel.com/docs/analytics/privacy-policy) · [Limits](https://vercel.com/docs/analytics/limits-and-pricing).

## Reproduce a problem with a saved reading

1. Note the version and commit from `/build-info.json`, the browser, the factory, the mode and the kind of period. Rebuild the case with synthetic readings, never with copied ones.
2. Compare the sent workspace and period versions with the answer of the server. PostgreSQL may reorder object keys. The order of arrays, the text of a reading and a missing field all matter.
3. Test recovery: make the browser storage fail, and lose the answer to a save. Work that is not confirmed must stay pending.
4. Test late answers: an answer or a clipboard callback that arrives after an edit or an account change must not replace the present view. A clipboard write that was already given to the operating system cannot be recalled.
5. For limits of a number, compare the digits before the conversion to a JavaScript number. Zero, `-` and blank are three different things.
