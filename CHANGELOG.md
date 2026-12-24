# Changelog

Dates use Asia/Jakarta. Tags are never moved. Alpha versions are not stable releases. Entries up to v0.13.6 are shortened here; their full text is in `CHANGELOG.md` of commit `76ed0e4`.

## v0.13.16-alpha - 2026-12-25

The random test now runs against the real server and PostgreSQL, with import, Historian, backup and restore. Two more defects are corrected:

- JRE graphs failed for the whole range when it held a combined period, for example a weekend, from before 5 December 2026 together with a day of the new meter configuration. Stored readings were not affected.
- A shared T0 reading of another device could stay blank on the page, and be saved blank for After production, while Night shift kept it.

## v0.13.15-alpha - 2026-12-25

The random test of the autosave now also uses versions of the meter configuration. Three more defects are corrected, older than v0.13.12-alpha:

- A Clear that was taken back with **Undo** could return when its save got no answer and another device saved in between.
- A page that was opened just before a new meter configuration was published said that the account cannot be reached and did not save. It now reads the configuration again.
- A merge that would drop the reading of an added meter, because another device chose an earlier shift start, opens **Review sync**.

## v0.13.14-alpha - 2026-12-25

The random test of the autosave now also covers After production, Night shift, both factories, two tabs and Undo. It found two more defects, older than v0.13.12-alpha:

- A shift reading typed for 17:00 could be stored under 17:15, or the reverse, when another device had changed the shift time. The page now opens **Review sync** and keeps both copies.
- A value that was corrected back to the last saved one was not sent when the write before it got no answer. The page said Saved while the account kept the other value.

## v0.13.13-alpha - 2026-12-25

A third, independent reading of the autosave found ways in which a reading became blank while the page said Saved. All need a failed request, or a second device of the same account, at the moment of a date change. They are older than v0.13.11-alpha. Nothing proves that they caused the missing readings of October 2026.

- A period that was read but not shown, because the read of the other shift failed, no longer counts as cleared when its date is chosen again.
- A reading that waits for the account joins the period that another device opened in the meantime. Before, the copy of the other device replaced it.
- A second date change before a save keeps what was read from the account for the first one.
- A date change no longer blanks the period, or the readings without a date, that a merge with another device brought to the page. When it stops for this reason, the page says why.
- An import into a shift keeps the other value that Night or After production holds for the shared time.

## v0.13.12-alpha - 2026-12-24

- A save that the account refuses shows **Not saved** and says what to do. Before, it showed **Offline** and asked to wait for a connection. The readings stay in the browser in both cases, and the page tries again.
- The command that creates a device card no longer leaves an unused key file when the database refuses the card.
- The browser tests keep their pictures out of `.vercel/`. The test of the ten-minute sync no longer depends on the speed of the computer.

## v0.13.11-alpha - 2026-12-24

Second audit of security and reliability. No migration. **Do not roll back below this version while an account has two values for one shared shift reading** ([deployment](docs/deployment.md)).

Readings:

- Two shifts with different values for the same shared reading no longer stop saving for the whole account. Both values stay until the operator corrects one.
- Readings that were typed before their period had valid dates stay when the dates are entered. This includes manual totals, notes and refills. Example readings are never joined with a stored period.
- A save whose answer was lost is recognised as an own save. Before, it could open Review sync.
- A restored backup never replaces unsent readings of a period that is not on the page. It is refused when it would move them to another shift time.
- A cleared shift time no longer changes the period while the operator still types.
- A closing page also sends a period that was not read from the account yet.
- A blank manual Water total is accepted when cumulative Water is known.
- Characters that the database cannot store are removed in the page and refused by the server.

Calculation and graphs:

- A malformed reading beside an unavailable one stops the report. The report stays available after the air flow counter was replaced.
- A stored period without values no longer hides imported history or a day that can be calculated.

Devices:

- New state **Connected through Gateway**. Before, a card looked Offline while its Gateway heard it. **Read now** stays off in this state.
- After a failed reload the age of a reading goes on and live gas continues.

Server:

- A database connection that breaks during a request, or a time server name that cannot be found, no longer ends the server.
- A graph of a year no longer stops other requests for a second. The lists of device readings are faster.
- A stop finishes open requests first. Start is refused when the build is incomplete, and pages stay on one build until the restart.
- Idle connections stay open for 130 seconds, longer than in the proxy. Before, a save could fail when it arrived just as the server closed the connection.
- A new sign-in ends the session that it replaces. Of two password changes at the same time only one succeeds. Expired sessions and old limits are deleted at sign-in.

Page and documents:

- A failed autosave shows **Offline**, not a clock message. A printed page contains every meter row. Three windows have names for screen readers. Texts are corrected in three languages.
- All figures follow one style and come from one script. Prettier, Playwright and `actions/setup-node` are updated.

## v0.13.10-alpha - 2026-12-24

- **Undo** takes back only the last action. Before, it also removed readings that were typed after that action, in both factories, and the page saved the loss. A reading that was typed later now stays, also in the same cell. After a date change, readings typed in the new period stay stored there.
- **Undo** is hidden when nothing can be taken back, and moves to another factory or mode only when it changes the readings there.
- A restored draft backup keeps readings that still wait for the account.
- Fix two rare ways to lose a reading: an import into another period while the page was offline, when a meter had the same value in both periods, and a second change from another device directly after a choice between two copies.

## v0.13.9-alpha - 2026-12-24

- Fix three ways in which a stored reading could be lost without a message. Opening a record from the Historian that has blank cells no longer clears the same readings of After-production or Night. Importing a full raw copy with blank T1 to T4, gas or Water fields keeps the known readings. A restored draft backup is no longer replaced by the stored copy: blanks are filled, and different values open the choice of the copy.
- A slow or stopped upload of a meter device no longer occupies a database connection. Before, three of them at the same time could stop saving for everybody.
- Requests to the equipment configuration without an admin session are limited for each address before they are written to the audit log.

## v0.13.8-alpha - 2026-12-24

- Fix the start date that stopped saving. When the date of an open period was changed to a day before a new equipment version applies, or was cleared, the page stayed in Review sync and nothing more was saved, also not for the other factory. The period now takes the equipment list of its own date.
- A page that is still in Review sync for this reason: reload it, open the sync menu and press **Keep this draft** once.
- The clock accepts the time server of the factory network. It no longer says "NTP unavailable" when that server works.
- The equipment editor warns when gas, Water or another special Excel column is removed or used twice. Publishing stays possible.

## v0.13.7-alpha - 2026-12-24

- Clean up the repository. Operators see no change: calculations, API, stored data and interface texts are the same. No migration.
- Modules, style sheets and tests that belong to one subject are joined: 226 files instead of 370. The first page loads 46 modules instead of 91.
- Documents are half as long. `AGENTS.md` has the binding rules, `docs/decisions.md` the numbered owner decisions, `agentic/` the process of the AI team. Six new figures have LaTeX sources.
- CI runs the browser tests in four parts at the same time, about 20 minutes instead of 54. No test was removed.

## v0.13.6-alpha - 2026-12-22

- The Quick guide is now a tour of eleven steps that highlights the real controls of the Daily report. It changes nothing and returns to the previous place.
- Opening the guide from another page returns to the Daily report first. Before, it did not open there.

## v0.13.5-alpha - 2026-12-22

- Changes from another tab or device are merged field by field. Review sync appears only when the same reading was changed differently, the account copy was deleted, or no confirmed copy exists to compare.
- Fix dates that could not be changed on shared accounts. A real conflict now shows a message and opens the sync menu.
- Clear also empties shared gas, Water and Air Compressor flow in the matching period, as it did for electricity.
- Larger workspace title without the "JRE · UNILAND" line. New footer with Delete saved draft as a button. Chart panels have shading and a table with Last, Min, Max and Avg.

## v0.13.4-alpha - 2026-12-20

- `npm start` runs the built site behind a reverse proxy. PostgreSQL TLS, proxy address and NTP servers are set in the environment.
- `IOT_PUBLIC_ORIGIN` accepts an HTTPS LAN address with a port. The device command writes keys to `.private/iot/`.

## v0.13.3-alpha - 2026-12-18

- The sync menu is opaque, fits the window, scrolls inside and lists the newest copy first.
- Browser copies that a fresh account read proves to be saved are removed. Unique, queued, conflicting or changed copies stay.

## v0.13.2-alpha - 2026-12-18

- Queued periods keep their own version token after a reload. New shared readings stay pending until the server confirms them.
- An offline edit of an older copy keeps stored Water, Air Compressor and additional electricity readings.
- A gas reading that was cleared on purpose stays cleared. Clearing JRE R32 in one unit keeps a reading in the other unit.
- Start and End stay independent when their dates or times are equal for a moment. Moving a day forward carries the End readings into Start in either order of editing.

## v0.13.1-alpha - 2026-12-18

- Before work and After work stay separate while their time is equal, also for gas, refills, Water and Air Compressor flow.
- Different edits of the same refill list ask the operator to choose.

## v0.13.0-alpha - 2026-12-16

- LoRa Gateways (LoraExperimental v0.2.0). A meter keeps one card on Wi-Fi and LoRa, with the present path, the last upload of each path and its location.
- Admins register Gateways, download the private files and see paired nodes and their counters. Operators can watch the active fleet.
- Migrations 018 and 019. Off by default (`IOT_GATEWAY_ENABLED`).

## v0.12.8-alpha - 2026-12-15

- Excel columns can be edited as letters in the meter configuration: move, swap or shift the whole mapping, with a review before publishing.

## v0.12.7-alpha - 2026-12-08

- New header with a tab bar. Smart Meter Reading, Graphs and Historian open as full pages instead of floating windows. Escape or Back to Daily report returns to the previous place.
- Header menus close when the focus leaves them.

## v0.12.6-alpha - 2026-12-08

- The private firmware header can be downloaded again with the same key. Keys are stored sealed. Cards from before this version need Replace key once. Migration 017.

## v0.12.5-alpha - 2026-12-07

- Removed meter cards can be deleted permanently with their readings after the device ID and the password are entered. Migration 016.
- Registering the ID of a removed card says so.

## v0.12.4-alpha - 2026-12-07

- A merge with a newer stored copy keeps readings of meters that a later configuration added.
- The blank template and the graphs wait for the published configuration. The server reuses the read configuration while it is unchanged.

## v0.12.3-alpha - 2026-12-07

- Five-minute gas points may be captured in the first two minutes of their slot and arrive up to 14 days late, so a network outage leaves no gap with firmware 4.2.0-rc.12 or later.

## v0.12.2-alpha - 2026-12-07

- The meter configuration that applies to the start of a period is used automatically for all drafts. Readings are kept by meter id. No question is asked.
- Table and totals stay hidden until the configuration is loaded. Loading is repeated after a failure.
- The age of device samples uses the receipt time of the server. Device times before 2024 are refused.

## v0.12.1-alpha - 2026-12-06

- The Meter configuration entry stays visible while it loads. A draft with an older configuration shows a notice (replaced by v0.12.2).

## v0.12.0-alpha - 2026-12-06

- Configurable power meters: equipment, meters, ratios, order, names, notes and Excel columns in versions for each factory, valid from a chosen time in WIB. Saved results never change. Version 0 gives the same output as before.
- Editor for the `power-engineer` admin only, with password and confirmation before publishing.
- Stable ids keep graphs and drafts connected after renaming or sorting. Older writers are refused.
- Migration 015. Off by default (`METER_CONFIG_ENABLED`).

## v0.11.72-alpha - 2026-12-05

- Highlight the whole equipment group on hover and focus.

## v0.11.71-alpha - 2026-12-04

- Keep the last gas reading in grey with its age when live uploads pause.

## v0.11.70-alpha - 2026-12-04

- Live gas every 2 seconds without a button; five-minute flow history for 14 days (migration 014); hourly consumption for up to 14 days with a table.

## v0.11.69-alpha - 2026-12-03

- Remove a stray dot at the end of the idle flow gauge.

## v0.11.68-alpha - 2026-12-02

- Answer 503 `IOT_GAS_NOT_READY` to gas uploads while the feature is off, so nodes repeat them.

## v0.11.67-alpha - 2026-12-02

- Sweep and count-up of the flow gauge on its first live reading; moving highlight in the navigation.

## v0.11.66-alpha - 2026-12-02

- Flow gauge on every gas card with a scale in steps of 1, 2, 5; new header alignment.

## v0.11.65-alpha - 2026-12-02

- Return to the light blue workspace; it no longer follows the dark setting of the system. Keep the structure of v0.11.64.

## v0.11.64-alpha - 2026-12-02

- Load the interface fonts from this site. Rename Power Meter Reading to Smart Meter Reading, with Power and Flow groups. One status pill for saving and recovery. New guides.

## v0.11.63-alpha - 2026-12-02

- Show when a node is online but its gas meter gives no reading. A live sample of the same second can replace the stored one.

## v0.11.62-alpha - 2026-12-01

- Gas turbine flow meter profile with hourly checkpoints, live sample and hourly consumption. Migration 013, off by default.

## v0.11.60-alpha - 2026-11-18

- The working graph fills missing daily gas from complete, matching shifts. Stock increases appear as +amount kg points and never as consumption.

## v0.11.59-alpha - 2026-11-16

- New sign-in layout with 50 greetings in three languages and a local display font.

## v0.11.58-alpha - 2026-11-16

- Import older full raw copies without the Selected observation line. Omitted optional flow stays blank or keeps the known value.

## v0.11.57-alpha - 2026-11-16

- Daily imports use the adjacent dates by default and show the target; several days need a choice. The working graph calculates days from recorded readings when they cover a combined period completely.

## v0.11.56-alpha - 2026-11-16

- Import accepts reading windows, date ranges and common spacing or name variants. The destination period is loaded and checked before the import is applied.

## v0.11.55-alpha - 2026-11-16

- A requested meter reading is followed to its end when Auto-sync is off.

## v0.11.54-alpha - 2026-11-11

- JRE Air Compressor flow in Nm³ from 12 November 2026 08:00 WIB, with flow and kWh/Nm³ in Excel columns AB and AC. JRE row is now E:BA. Migration 012.

## v0.11.53-alpha - 2026-11-09

- Suggest the PM5110 Delivered + Received profile for new meters instead of the older Delivered-only one.

## v0.11.52-alpha - 2026-11-07

- Operators can see the meters of active admins. Changes, downloads and Read now stay with the owner.

## v0.11.51-alpha - 2026-11-07

- An open Add meter form reacts when the database becomes ready, without losing entered text.

## v0.11.50-alpha - 2026-11-07

- JRE Outdoor meter 3 (x40), deducted from Window from 6 November 2026 17:00 WIB. Names, removal and restore of meter cards. Migration 011.

## v0.11.49-alpha - 2026-11-06

- Read now for power meters with a limit of one request and 10 seconds pause; ten-minute sync. Migration 010, off by default.

## v0.11.48-alpha - 2026-11-05

- Connection status for each device from authenticated heartbeats, without a meter reading.

## v0.11.47-alpha - 2026-11-05

- Download of the private node configuration with the stable HTTPS address.

## v0.11.46-alpha - 2026-11-05

- Admins register power meters, replace keys and stop uploads. Cards show the latest kWh and optional current.

## v0.11.45-alpha - 2026-11-05

- Power Meter Reading page and HTTPS upload for devices, separate from the reports. Migration 009.

## v0.11.44-alpha - 2026-11-05

- Import complete raw copies. Light workspace for every mode; the dark Night theme is removed. Wider secret check.

## v0.11.43-alpha - 2026-11-04

- Unsaved readings survive a closed tab or lost session through a recovery copy in the browser. Late answers can no longer confirm newer edits.

## v0.11.42-alpha - 2026-11-03

- Internal clean-up of icons, exports and date labels. No change of results.

## v0.11.41-alpha - 2026-11-02

- JRE R32 is entered as stock in kg; mm with temperature stays available. Each reading keeps its unit. Migration 008.

## v0.11.40-alpha - 2026-11-02

- Typed dates apply after Enter or leaving the field, so years such as 0202 no longer become periods.

## v0.11.39-alpha - 2026-11-02

- Raw copy contains all readings: electricity, T1 to T4, gas, Water, refills, manual totals and notes. Electricity only stays available.

## v0.11.38-alpha - 2026-11-02

- Neutral colours and readable errors in the Night theme (theme removed in v0.11.44).

## v0.11.37-alpha - 2026-11-02

- Dark Night theme with a circular transition (removed in v0.11.44).

## v0.11.36-alpha - 2026-11-01

- One autosaved source for entry and graphs. Save verifies this copy and creates no revision; Save draft is removed. An existing period is loaded before it can be replaced. The missing-reading incident stays open.

## v0.11.35-alpha - unreleased candidate

- Failed the browser tests and was replaced by v0.11.36-alpha. No tag, no merge.

## v0.11.34-alpha - 2026-10-30

- Graphs list dates, sources and reasons of gaps and conflicts, and can show saved versions. Empty periods no longer hide valid ones.

## v0.11.33-alpha - 2026-10-30

- Fix the jumping clock line and white flashes on blue buttons.

## v0.11.32-alpha - 2026-10-29

- Fix the width of the Save button and keep Copy report reachable on short screens. Animated digits and button light.

## v0.11.31-alpha - 2026-10-29

- Formula marks for N₂, O₂ and R32, local icons, amber notice for stock increases, shorter help. Save can be cancelled for four seconds (removed in v0.11.36).

## v0.11.30-alpha - 2026-10-28

- New look of the signed-in workspace with better contrast and shorter texts.

## v0.11.29-alpha - 2026-10-28

- Copy one Excel row for the Daily Monitoring sheet: JRE from E, UNILAND from BE, with blank separators and unknown columns.

## v0.11.28-alpha - 2026-10-28

- Import partly filled templates without treating blanks as zero. Grouped check of parent and sub-meters.

## v0.11.27-alpha - 2026-10-27

- A conflict stays open when the input returns to the last saved value.

## v0.11.26-alpha - 2026-10-25

- JRE Warehouse Lighting (x40), deducted from Warehouse Area; zero for periods that start before 25 October 2026.

## v0.11.25-alpha - 2026-10-25

- Blank title area before the welcome animation, plain title after three seconds, new Back button.

## v0.11.24-alpha - 2026-10-24

- New appearance of the blank template dialog.

## v0.11.23-alpha - 2026-10-24

- Autosave of incomplete readings for all modes; saved values appear in graphs without Save. Migration 007.

## v0.11.22-alpha - 2026-10-24

- New title effect and glass surfaces on the welcome page; localized main title.

## v0.11.21-alpha - 2026-10-23

- Lighter welcome animation, new background, reversible circle transition.

## v0.11.20-alpha - 2026-10-23

- One centred sign-in card and a real progress sign during sign-in.

## v0.11.19-alpha - 2026-10-23

- Full-screen Energy Record welcome page with a separate sign-in screen.

## v0.11.18-alpha - 2026-10-23

- Fixed addresses for entry, monitoring, history and accounts, with Back, Forward and direct links.

## v0.11.17-alpha - 2026-10-22

- New welcome screen with a pausable logo animation.

## v0.11.16-alpha - 2026-10-22

- Fix the monthly table on short screens; full window view for graphs.

## v0.11.15-alpha - 2026-10-22

- Monthly consumption table; smooth lines, tooltips and legend switches in graphs.

## v0.11.14-alpha - 2026-10-22

- Simpler graphs with department filter, image copy and PNG or SVG download in the interface language.

## v0.11.13-alpha - 2026-10-22

- JRE Charging Forklift Building 2, deducted from Electricity Building 2#.

## v0.11.12-alpha - 2026-10-22

- Gas, Water and manual utilities for each of the three modes. Backup format 4. Migration 006.

## v0.11.11-alpha - 2026-10-21

- JRE Structural Laboratory is 0 when the Piping meter 1 usage is larger than its own.

## v0.11.10-alpha - 2026-10-21

- JRE Electricity Building 2# also excludes the Nitrogen and Refrigerant Station.

## v0.11.9-alpha - 2026-10-20

- Graphs ignore check notes that repeat a gas name.

## v0.11.8-alpha - 2026-10-20

- Gas stock increases are shown as a notice with +amount and no longer block a report.

## v0.11.7-alpha - 2026-10-20

- JRE Electricity Building 2# excludes Heat Exchanger, Outdoor 2, Window 4 and 5, and Indoor 2.

## v0.11.6-alpha - 2026-10-19

- Optional Quick guide.

## v0.11.5-alpha - 2026-10-17

- JRE Window meter 6 is x40; new Piping Building 1# meter 3, net of Window meter 6.

## v0.11.4-alpha - 2026-10-17

- Recover drafts after a lost answer, keep late clipboard results out of a new preview, and check the maximum reading exactly.

## v0.11.3-alpha - 2026-10-16

- Read limits for each account; new README; rights-reserved license.

## v0.11.2-alpha - 2026-10-16

- JRE Vacuum Box (x40), Area Repair Injection Molding, Piping Building 3# x40; Electricity Building 3# is net of the two included meters.

## v0.11.1-alpha - 2026-10-16

- Five choices for the final report; equal readings are shared between the modes.

## v0.11.0-alpha - 2026-10-15

- Day and Night electricity reports for both factories. Migration 005.

## v0.10.2-alpha - 2026-10-15

- UNILAND SV window, Painting and Dryer. Optional Pagi or Sore labels in imports.

## v0.10.1-alpha - 2026-10-15

- Vercel Web Analytics for root page visits in production.

## v0.10.0-alpha - 2026-10-14

- Morning to after-work electricity report, 08:00 to 17:00 by default. Migration 004.

## v0.9.19-alpha - 2026-10-13

- UNILAND groups with three meters; import without Trafo rows.

## v0.9.18-alpha - 2026-10-13

- Separate times for tab and account saves; draft backup and restore; check notes lead to the input.

## v0.9.17-alpha - 2026-10-09

- UNILAND Water readings, Piping and New Office Building A.

## v0.9.16-alpha - 2026-10-09

- UNILAND tank gas with its own calibration tables.

## v0.9.15-alpha - 2026-10-08

- Looping login logo with pause; more security tests.

## v0.9.14-alpha - 2026-10-08

- Secret check of a deployment works without Git data.

## v0.9.13-alpha - 2026-10-08

- Smaller graph queries, secret check, dependency audit and weekly updates.

## v0.9.12-alpha - 2026-10-07

- T1 to T4 belong to JRE only.

## v0.9.11-alpha - 2026-10-07

- Optional T1 to T4 readings as notes.

## v0.9.10-alpha - 2026-10-07

- Blank reading templates, also before sign-in.

## v0.9.9-alpha - 2026-10-07

- Logo animation before sign-in.

## v0.9.8-alpha - 2026-10-06

- Start and End inputs stay level.

## v0.9.7-alpha - 2026-10-06

- Two JRE Warehouse meters move to Window and Piping 1. JRE Water readings. Usage of each meter is shown.

## v0.9.6-alpha - 2026-10-05

- Readings move with their dates when a period changes. Import text follows the selected column.

## v0.9.5-alpha - 2026-10-04

- Positive gaps show a plus sign.

## v0.9.4-alpha - 2026-10-03

- JRE gap is sub-meter total minus main meter.

## v0.9.3-alpha - 2026-10-03

- Remove outdated ratio warnings from saved imports.

## v0.9.2-alpha - 2026-10-03

- JRE Air Compressor 1# uses x40.

## v0.9.1-alpha - 2026-09-28

- JRE Structural Laboratory excludes Piping Building 1#.

## v0.9.0-alpha - 2026-09-28

- Combined periods as a neutral notice; autosaved account draft for both factories. Migration 003.

## v0.8.0-alpha - 2026-09-28

- Labels for every period in graphs, manual Y axis, combined-period picker.

## v0.7.0-alpha - 2026-09-27

- Imported consumption history in graphs; notice about a new version. Migration 002.

## v0.6.0-alpha - 2026-09-27

- Configurable energy graphs with worksheet presets and SVG, PNG and image copy.

## v0.5.0-alpha - 2026-09-25

- JRE tank gas entry with conversion to kg and refills.

## v0.4.0-alpha - 2026-09-25

- Copy raw cumulative readings.

## v0.3.1-alpha - 2026-09-25

- Sign-in before the workspace; larger entry text.

## v0.3.0-alpha - 2026-09-24

- Accounts, private report history and PostgreSQL. Migration 001.

## v0.2.0-alpha - 2026-09-22

- Interface in English, Chinese and Indonesian; build details; CI.

## v0.1.0-alpha - 2026-09-22

- Baseline `8e5bb21aa97344dff5d1c29826f71566b6f870f2`: table entry for JRE and UNILAND, fixed ratios, reports from the start date, text import, Excel row, browser drafts, NTP time. The package then said `2.0.0`, which was never a tracked release.
