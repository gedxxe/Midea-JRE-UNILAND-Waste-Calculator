# Application architecture

The browser loads static HTML, CSS and JavaScript and uses a same-origin Node.js API. The API can run as serverless functions or in a self-hosted Node process. PostgreSQL stores accounts, owner-scoped workspaces, period snapshots, report revisions and device observations. The time API samples NTP and the browser labels its fallback. [Deployment](deployment.md).

## Follow a reading

1. The browser keeps meter strings in the active period. `engine.js` calculates electricity and utility output; `schema.js` supplies equipment and factors. `observations.js` and `utility-periods.js` share exact matching raw observations. Date/time and units are part of that comparison.
2. `ui/drafts.js` keeps local recovery and sends bounded autosave batches. `server/drafts.js` checks ownership and versions before committing. `period-document.js` and `draft-records.js` define the period boundaries.
3. `raw-meter-export.js` and `raw-export.js` share source readings. `excel-row.js` and `report-options.js` build output for the selected views. The server calculates checkpoints from validated input. Historian retains immutable checkpoint output. Graphs project stored values and eligible daily working-copy observations.
4. ESP32 nodes send authenticated observations to `/api/iot-ingest`. Device registry, polling and live gas use the maintenance path described in the meter guide. Operator drafts and reports have their own tables. [Meter monitoring](iot.md).

## Find the presentation code

- `index.html`, `style.css` and `workspace.css` hold the shared controls and signed-in layout. `iot.css` styles the meter cards. The font binaries and licenses are allowlisted by `scripts/assets.mjs`.
- `ui/accounts.js` handles account screens and requests. `routes.js` and `ui/navigation.js` keep fixed views and their browser history. `i18n/` holds the interface translations.
- `welcome.css`, `glass.css`, `logo.css`, `button-effects.css` and `counter.css` contain the existing presentation effects. Motion controls and reduced-motion preferences apply in the relevant views.

## Verify a change

Use synthetic browser fixtures for presentation and use a disposable PostgreSQL database for actual API and grant tests. Read the build identity before reporting a deployment result. A production release, migration and physical meter check each have their own verification. [Release steps](releases.md) · [Accounts and database](accounts.md).
