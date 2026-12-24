# Owner decisions in force

Every product decision that still applies, by topic. The date is the day the owner confirmed it or the day the rule was fixed. A rule without a date comes from the base rules of the project. Where a later decision replaced an earlier one, only the present rule is here. The full dated record up to v0.13.6-alpha is `AGENTS.md` in commit `76ed0e4`.

Read the section of the area you change before you change it. Cite a rule by its number, for example `J4`. When the owner decides something new, edit the rule in place, change its date and say in the pull request what it replaced. A new owner instruction wins over this file. Record only what was decided, never an assumption.

Sections: [Unresolved](#unresolved) · [Both factories](#calculation-both-factories) · [JRE](#calculation-jre) · [UNILAND](#calculation-uniland) · [Gas](#gas) · [Water and Air Compressor](#water-and-air-compressor) · [Periods](#periods-and-shifts) · [Import and raw copy](#import-and-raw-copy) · [Excel](#excel) · [Autosave](#autosave-and-recovery) · [Accounts](#accounts-and-reports) · [Meter configuration](#meter-configuration) · [Graphs](#graphs) · [IoT and Gateway](#iot-and-gateway) · [Interface](#interface-and-motion) · [Languages](#languages-and-wording) · [Security](#security) · [Releases](#deployment-and-releases) · [Team](#team)

## Unresolved

- `O1` (2026-10-30) Operators reported missing production readings in October 2026 and entered some again by hand. The cause was never proven. Populated records today do not prove that earlier data was kept. Never call the incident fixed, harmless or a display issue. Later repairs of reproduced bugs, green CI and the recovery in `O2` do not settle it.
- `O2` (2026-11-16) Four JRE daily periods that did not exist were inserted from source values the owner approved. No existing row changed. This repairs only those four gaps.
- `O3` (2026-10-08) Before beta, three things must be verified in the real environment: credential rotation, multi-factor login of the platform administrators, and a restored backup. Until then the project stays alpha.
- `O4` (2026-10-13) The identity of the second 10HP lab meter, UNILAND `10HP Enthalpy Difference Lab (2)`, is unknown. The name with `(2)` is temporary.
- `O5` (2026-10-28) UNILAND Excel columns BF, BJ, BO and CJ have no confirmed source, and JRE Helium has no input. They stay blank.
- `O6` (2026-10-09) R454B conversion for UNILAND, and any R454B for JRE, waits for a datasheet from the owner.

## Calculation, both factories

- `C1` (2026-11-06) Before a meter is added, or a ratio, deduction or grouping changes, ask the owner which factory it is and the exact report date and time from which it applies. Never take the date from today, and never apply a new rule to earlier periods.
- `C2` Consumption is End minus Start, times the factor. Subtract at scaled integer precision (BigInt) and round once, at the end.
- `C3` Missing data is never zero. Blank, unavailable (`-`) and measured zero are three different things. An empty or invalid value blocks copying the finished report. An unavailable or decreasing reading gives `-` with a check note. One missing meter makes the whole equipment result unavailable, and one missing sub-meter makes the sub-meter sum and gap unavailable.
- `C4` (2026-11-06) A zero contribution that the owner permitted must be explicit in the rule and shown with a notice. It never replaces a raw blank or a stored reading.
- `C5` Input takes a decimal comma or point, at most six decimals and at most 1000000000000. No thousands separators, exponents or unit suffixes. The maximum is checked on the exact digits before any conversion to floating point (2026-10-17).
- `C6` (2026-09-25) Reports of both factories carry the START date: 16 September 08:00 to 17 September 08:00 is the report of 16 September.
- `C7` A combined report needs both endpoints to match. A combined period shows a neutral notice, the inclusive range of consumption dates and the number of days. The wording of a daily report does not change.
- `C8` (2026-10-03) Gap = sub-meter sum minus main meter. Gap percentage = gap / main meter x100. A smaller sub-meter sum is negative. A main meter of zero gives no percentage.
- `C9` (2026-10-04) The gap is shown with `+` or `-` in kWh, percentage, panel and copied report. A value rounded to zero is `0.00` without a sign.
- `C10` Stored outputs, report revisions, checkpoints and imported history are never recalculated, also not after a rule changes. A new rule reaches new output only.
- `C11` Raw cumulative readings keep their original digits, units and precision. Corrections apply to calculations, not to readings.
- `C12` A net result below zero stays unavailable with a check note. The one exception is `J6`.
- `C13` (2026-10-28) Checks show the parent meter, each deducted component with its converted amount and a way to jump to it. Do not invent parent relations for UNILAND.

## Calculation, JRE

Counts from `schema.js`: 32 equipment rows, 63 meters.

- `J1` Total is the direct delta of the main meter. Never multiply it by 1000 and never replace it with the sub-meter sum.
- `J2` Factors: Indoor x250, x40. Outdoor x1, x40, x40. Window x1, x90, x90, x40, x40, x40. Dehumidifier x1, x40 (Vacuum Box). Heat Exchanger x40, x1, x1, x1. Piping Building 1# x40, x1, x1. Piping Building 3# x40. All Office Building x1000. Utility Area x1000, x40. Heater LPG x40. Warehouse Area x40. Warehouse Lighting x40. Air Compressor 1# x40 (2026-10-03). The other rows are direct.
- `J3` (2026-10-06, 2026-10-17) Window meter 6 is the former Warehouse meter 3, now the Vacuum Box, x40. Piping Building 1# meter 2 is the former Warehouse meter 2, direct. Piping Building 1# meter 3 is direct, and its net usage is its delta minus Window meter 6 x40. Piping = meter 1 x40 + meter 2 + net meter 3.
- `J4` (2026-10-16) Electricity Building 3# = its direct delta minus Dehumidifier Vacuum Box x40 minus Piping Building 3# x40. Only the Vacuum Box part of Dehumidifier is deducted.
- `J5` (2026-10-20 to 2026-10-22) Electricity Building 2# = its direct delta minus: all four Heat Exchanger meters, Outdoor meter 2, Window meters 4 and 5, Indoor meter 2, Nitrogen and Refrigerant Station, Charging Forklift Building 2, each after its factor. No other component is deducted. The Station and the Forklift stay separate rows and are counted once. Gas amounts are not involved.
- `J6` (2026-09-28, 2026-10-21) Structural Laboratory = max(0, its direct delta minus Piping Building 1# meter 1 x40). Piping meters 2 and 3 are not deducted. Zero applies only to a valid subtraction below zero. A missing, invalid, unavailable or decreasing source stays unavailable. The reason is a meter that is unreliable at low current; do not derive a calibration from it.
- `J7` (2026-10-25) Warehouse Area = its x40 consumption minus Warehouse Lighting x40. For reports that START before 2026-10-25, Lighting consumption is 0. That is a reporting rule, not an installation date. A real reading taken on 25 October is kept, also as the End of an earlier report. New raw slots dated before the cutoff default to 0; later slots stay blank. These automatic zeros must not create an otherwise empty autosave record.
- `J8` (2026-11-06) Outdoor meter 3, x40, counts from the reading of 2026-11-06 17:00 WIB. Window deducts exactly this meter. Periods that start earlier exclude it. When its reading is unavailable it contributes zero with a notice. Invalid or decreasing values keep their check. The owner kept this blank-as-zero rule on 2026-12-07. It applies to graphs and the monthly table too (2026-12-25): a day without this reading keeps showing Outdoor and Window, also when the day lies inside a combined period; its part is then missing from Outdoor and contained in Window.
- `J9` (2026-10-16 to 2026-10-25) Area Repair Injection Molding is direct row 30, Charging Forklift Building 2 is direct row 31, Warehouse Lighting is row 32. Repair does not join the Injection column of the legacy worksheet.
- `J10` An unavailable reading may count as zero only for Air Compressor 1# and New Air Compressor 2#, and only after the operator marks the unit inactive. Next day clears that mark.
- `J11` Sub-meter sums use the net values, so a meter inside another one is counted once. These rules apply to all three recording periods.
- `J12` Output has two decimals; zero is `0`.
- `J13` (2026-10-07) T1 to T4 are optional direct kWh pairs, JRE only. They appear as unnumbered notes in finished reports. They are not in sub-meter sums, gaps, graphs or electricity-only raw copies. A pair left blank is omitted. An incomplete pair autosaves but blocks the finished report. Old UNILAND pairs stay recoverable in drafts, and are neither reported nor moved to JRE.

## Calculation, UNILAND

Counts from `schema.js`: 34 equipment rows, 48 meters.

- `U1` Total x3200/1000 MWh. Trafo 1, 2 and 3 are direct, and their cumulative readings are already MWh (2026-09-25).
- `U2` (2026-10-13) Building A, Building B, PP hydrant, SDP pompa and Dp power house have three meters each. All three are summed, each with the factor: Building A and hydrant 0.16, Building B 0.08, pump and power house 0.02, result in MWh.
- `U3` (2026-10-09, 2026-10-13) Heat Exchanger has three direct meters. Piping is a separate row: x40, direct, direct. New Office Building A is one direct meter. Refrigant and LPG area is x40 kWh. The other rows are direct kWh.
- `U4` (2026-10-15) SV window, Painting and Dryer are one direct kWh pair each.
- `U5` (2026-10-13) Keep both 10HP lab readings (`O4`). Do not merge or drop one.
- `U6` Keep the template spelling, numbers, spaces and unit capitals exactly, including `Mwh` and `KWh`.
- `U7` Output has at most eight decimals, trailing zeros removed, no exponent.

## Gas

- `G1` (2026-09-25) Tank entry takes the raw level at each observation: LPG in %, Oxygen in mmWC, Nitrogen in mmH2O, R32 in mm with temperature. Each observation is converted to kg first. Consumption = initial stock + refills - final stock. After Work is normally the reading of the next morning.
- `G2` (2026-10-09) UNILAND has its own calibration for LPG, Oxygen and Nitrogen (`uniland-2026-10-v1`). The R32 table is the same as JRE. JRE is `jre-2026-09-v1`. Never change calibration numbers or add a density, pressure or temperature correction.
- `G3` R32 temperature runs from -20 to 50 °C, decimals allowed.
- `G4` (2026-11-02) JRE R32 defaults to kg of remaining stock, without temperature or interpolation. It is not a counter of dispensed gas. mm with temperature remains a second choice. UNILAND R32 stays in mm.
- `G5` (2026-11-02) The unit belongs to each observation, refills and shared boundaries included. A filled input locks its unit until it is cleared. A mixed pair converts only the mm points. kg-only subtraction uses scaled integers.
- `G6` (2026-11-02) In the input format `jre-2026-11-r32-kg-v2` every JRE R32 point states kg or mm, also blank points. A missing unit there is malformed; never assume one. Only the older format may omit it, and its filled values mean mm. Never relabel a number from mm to kg.
- `G7` (2026-10-20) A stock increase outside a recorded refill is a notice, not an error. Reports, tables, tooltips and exports show it as `+amount kg` (2026-11-18), and reports add the label for a measured stock increase. Keep the exact signed value inside the engine. Do not explain it by thermal expansion.
- `G8` A decreasing refill, an incomplete refill, or a value that is invalid or out of range blocks the finished report.
- `G9` (2026-10-28) The notice for an increase is amber for every tank, factory and period, and clears after a correction or a change of factory or account. Errors look different from notices.
- `G10` When tank entry is off, the manual total of that period is used in its original unit. UNILAND Air Compressor and R454B stay manual. Keep manual values that are hidden.
- `G11` Refill events have no time and belong to one period. Never guess a time, move an event to another shift or day, or divide a daily amount between shifts.

## Water and Air Compressor

- `W1` (2026-10-06, 2026-10-09) Water is cumulative m³, End minus Start, for both factories, attributed to the start date. It has its own section below gas. Older records that hold only a consumption keep it; no raw reading is invented for them.
- `W2` (2026-11-11) JRE Air Compressor flow is cumulative Nm³, End minus Start, from the baseline 2026-11-12 08:00 WIB. Reports that start earlier leave it out and keep the raw readings.
- `W3` (2026-11-11) Specific energy in kWh/Nm³ = (New Air Compressor 1# + New Air Compressor 2# + Dryer and Cooling Tower New Air Compressor + Air Compressor 1#, after their factors) / flow. A component of zero is valid. A flow that is zero, missing or invalid, or a missing component, leaves the ratio blank. The other Excel cells stay usable.
- `W4` (2026-11-11) The flow panel is the only entry point for JRE flow. There is no second manual field.
- `W5` Water is not copied into a period that never used Water.

## Periods and shifts

- `P1` (2026-10-16) Three recording periods for both factories: 24 HOURS (08:00 to the next 08:00), AFTER PRODUCTION (08:00 to 17:00) and NIGHT SHIFT (17:00 to the next 08:00), all WIB. Shift times can be edited. Stored ids are `workingHours` for After production and `nightShift` for Night.
- `P2` (2026-10-16) Report choices: 24 HOURS; 24 HOURS & AFTER PRODUCTION; 24 HOURS, AFTER PRODUCTION, & NIGHT SHIFT; AFTER PRODUCTION only; NIGHT SHIFT only. A choice does not create a new record or revision. A bundle includes the utilities of each selected period, and is refused when shared readings or refill lists of enabled tanks conflict.
- `P3` (2026-10-22) Electricity, gas, Water and manual utilities are calculated and stored for each period on its own.
- `P4` Readings with the same factory, date and time are one observation and are shared between periods: electricity, T1 to T4, gas level with unit and temperature, Water, Air Compressor flow. Never relabel an evening reading as a morning reading.
- `P5` Refills, manual totals, tank switches and the inactive mark belong to their period and are never shared.
- `P6` (2026-12-18) Sharing needs a timestamp that names one column in each draft. While Before work and After work have the same timestamp, the columns are independent: an edit or a clear in one does not change the other.
- `P7` (2026-10-05, 2026-12-18) When 3-4 becomes 4-5, the old End at date 4 becomes Start once and date 5 is empty. This works for manual dates, latest period and combined periods, and when the two dates are edited in either order. A corrected shift can recover its matching original boundary.
- `P8` (2026-12-22) Clear also clears the shared gas level and temperature, Water and Air Compressor flow in the matching periods, on both sides, like clearing the field by hand. An R32 reading recorded in another unit is kept. A cleared gas endpoint stays blank when an older matching period is opened.
- `P9` An explicit correction of a cell changes only that shared reading. Old values that conflict stay visible until the operator corrects them, and block the bundle.
- `P10` (2026-11-02) Typed dates are held until Enter or until focus leaves the date group; Esc restores the stored dates. Reading and export controls are locked meanwhile. A date that has focus but was not edited is not pending and must not block the first NTP default. Stored years are never corrected automatically.
- `P11` (2026-09-27) A helper sets combined periods. 18 to 20 ends at the reading of the 21st.

## Import and raw copy

- `I1` (2026-09-25) The table is the main way to enter readings. Text import is optional.
- `I2` An import is read and checked completely before anything is applied. A failed paste changes nothing. Undo takes back the import (`A21`).
- `I3` (2026-11-02) Copy raw covers all current readings of the chosen column: electricity, T1 to T4 (JRE), Trafo (UNILAND), gas in its recorded unit with temperature, Water, flow, refills, and the active manual totals and notes of the period. Nothing is converted or subtracted. Readings of a switched-off tank are labelled off. Hidden legacy totals are not presented as measurements. Electricity only is a separate choice.
- `I4` (2026-11-04) Raw copy and import are a round trip: units, precision, notes and explicit `-` survive. Unknown or duplicate sections, wrong units, a wrong factory and a period mismatch are rejected.
- `I5` (2026-09-25) A raw copy uses the chosen Start or End column and its date; End is the default. It lists ratios as notes, never consumption, and follows the website table. Do not invent component meters or leave out Trafo.
- `I6` (2026-10-07) The blank template is always empty: `____` and `DD/MM/YYYY`, never zeros or stored readings, for both factories, also before login. It is built from the current schema and is available as copy and as `.txt`.
- `I7` (2026-10-28) A template filled completely must import completely. `____` or an empty field means not supplied: a known reading of exactly the same factory, date and time stays, anything else stays blank.
- `I8` Older complete lists may omit these rows: JRE Area Repair, Charging Forklift Building 2, Warehouse Lighting, Outdoor meter 3; UNILAND Trafo 1 to 3, SV window, Painting, Dryer. Other missing equipment, malformed numbers and wrong meter counts are rejected. Omitted refill, note or flow sections keep the stored values.
- `I9` (2026-11-16) A date range takes its first endpoint. 24 HOURS is always 08:00. For shifts an explicit Reading time wins over other metadata, with a notice. Text such as Pagi or Sore after a date does not choose a shift.
- `I10` (2026-11-16) A dated daily import goes to the adjacent pair: Start D means D to D+1, End D means D-1 to D. Several days need an explicit choice and a valid range. The preview shows the real target. The target is loaded from the account first and checked against its stored opposite reading. An apply that became outdated, or belongs to another account, is cancelled.
- `I11` (2026-11-16) Harmless spacing, line breaks, compact names, Markdown escapes and usual punctuation are accepted. Numbers and notes are not altered.
- `I12` (2026-11-16) Section limits of refills and manual totals may follow a corrected reading header only when the metadata names the same dates and shift. Only a fully blank manual section may carry an older valid window.
- `I13` Equal readings are zero consumption, not a ratio mismatch. Real ratio mismatches stay as warnings.

## Excel

- `X1` (2026-10-28, 2026-11-11) The row fits the Daily Monitoring workbook: JRE E:BA, 49 cells, AR blank, AP is Utility Area. UNILAND BE:CV, 44 cells, CO blank. Values only, no date; the operator chooses the dated row. A published meter configuration can carry another mapping.
- `X2` The row uses the active recording period and the net electricity rules. JRE E:H are T1 to T4.
- `X3` (2026-10-28) JRE gas is in kg. UNILAND gas is the balance in raw units including refills, LPG in percent. Reports stay in kg. Manual values pass through without conversion. Water is in m³.
- `X4` A stock increase is a negative number in Excel, with a notice.
- `X5` Unconfirmed columns are blank, not zero (`O5`). No guess for `10HP Enthalpy Difference Lab (2)`.
- `X6` The legacy worksheet text (JRE date plus 18 values, UNILAND 16 values) stays, because graphs and history read it. There, Piping All = Piping Building 1# + Piping Building 3#, and UNILAND HE & Piping sums both rows.
- `X7` (2026-11-03) Rows are looked up by name and the first match counts, normalised for the worksheet and exact for Excel. A later duplicate never hides a missing reading.
- `X8` Never commit the workbook or its readings.

## Autosave and recovery

- `A1` (2026-10-24, 2026-10-30) Autosave is the main way data is stored, from the first entered reading, complete or not. Notices show what is missing; saving is not refused for it. Validation still guards calculation and export.
- `A2` (2026-10-30) One current document per owner, factory and period. Entry table, graphs, monthly table and reports read that document. The interface offers no choice between working copy and saved version.
- `A3` (2026-10-30, 2026-11-04) Save sends pending work and verifies the account copy at once. It creates no revision, checkpoint or second copy. Older checkpoints stay readable in Historian and are restored only on request.
- `A4` Say saved only after the server confirmed the content in question. Show pending, offline, conflict and failure as they are, with separate times for the tab copy and the account copy.
- `A5` (2026-12-22) A newer account copy is normal. It is merged field by field against the copy this tab last confirmed. Changes to different readings, modes or factories combine. A slot that this tab did not change, or that is empty and never dated here, takes the account copy, including a move to a new period.
- `A6` (2026-12-22) Review sync appears only when the same reading was changed differently on both sides, the account copy was deleted, no confirmed copy exists to compare, or (2026-12-25) a merge would move a reading to another shift time. Different edits of one refill list are also a conflict; events are never merged by position. Both copies are kept until the operator chooses.
- `A7` (2026-12-22) At most three merges per write, and the merged copy is written in the same save. Focus and caret stay. An empty slot dated by this tab keeps its date. An undated account slot that holds readings is never replaced.
- `A8` (2026-12-22) A date or period change that a real conflict blocks shows a message and opens the sync menu. It never fails silently.
- `A9` (2026-10-24, 2026-12-18) Queued periods keep their own concurrency token until the server confirms the whole retry. A workspace read or an identical active draft does not confirm them. New shared readings stay pending until their write is confirmed.
- `A10` (2026-11-04) Recovery copies are kept per account and writer in `localStorage` and `sessionStorage`. The copy of the same tab comes first. One single valid other copy may be recovered automatically; several different ones need a choice, newest first. Damaged or conflicting copies stay.
- `A11` (2026-12-18) A fresh account read may clear only browser copies that are identical, with no queued work or conflict, after the stored bytes were checked again. Never delete bytes another writer changed.
- `A12` (2026-11-04) Content that is sent is copied before the request. Only exactly that content may move the baseline.
- `A13` (2026-10-27) Going back to the last confirmed text does not clear a conflict or the pending mark.
- `A14` (2026-10-24) Timing: 3 s after the last edit, at least 5 s between attempts, at most 15 s during continuous editing, longer waits after a failure. A page that is hidden or closed tries once more; that is not a confirmation.
- `A15` Opening a stored period loads it before any default, navigation or queued write can touch it. Blank or partly loaded fields never overwrite known readings. A deliberate clear must stay distinguishable from a missing field. Optional Water, flow and T1 to T4 fields that an old draft lacks keep the stored readings.
- `A16` Undated or invalid dates stay in the workspace. No period record or graph point is invented for them.
- `A17` (2026-10-13) The JSON backup covers both factories and all modes with incomplete work. It belongs to one owner, contains no session or revision link, is checked fully before restoring, and can be undone. Older backup versions remain readable and keep collections that they do not contain.
- `A18` Old drafts are upgraded to the present layout once (JRE layout 8, UNILAND layout 4). New slots start blank, except the rule in `J7`. The server and the database triggers refuse writers with an older layout, so that stored meters or units are not lost. Keep these guards and the legacy adapters.
- `A19` (2026-10-17) Two copies are equal when their fields are equal, whatever the order of object keys. The order of lists and every value count. Compare after restoring both to the present format.
- `A20` (2026-10-30) Data repair starts read-only: name the owner, factory, mode, time and source, keep the current copy, and show the plan to the owner before writing. Never overwrite readings that were entered again by hand.
- `A21` (2026-12-24) Undo takes back only what the last action changed. A reading that was typed or arrived after the action stays, also in the same field, without a question. Drafts that the action did not change stay as they are. A changed period returns as a whole, and readings typed since then stay stored in the new period. If they cannot get a record of their own (same dates with another time, no valid dates, or the example), Undo is not offered for that factory. Undo removes no waiting period that came later.

## Accounts and reports

- `K1` (2026-09-25) Sign-in comes first. The workspace is hidden until a session exists and a required password change is done. Signing out returns to sign-in. Old guest drafts are kept apart, without a guest mode.
- `K2` (2026-09-25) Individual username and password accounts, no Google sign-in. Data is in PostgreSQL.
- `K3` Roles are Admin and Operator. Admins manage accounts. Reports are private to their owner, also from admins.
- `K4` Correcting a stored report adds a revision; the old one is unchanged. Identical content adds none.
- `K5` The first administrator name is set locally. Temporary passwords are generated locally and must be changed at the first sign-in.
- `K6` An account change clears readings, undo, dialogs and temporary passwords, and cancels answers and clipboard copies that arrive late. Pending work of the previous owner is stored for recovery first.
- `K7` (2026-09-27) Imported history (September 2026 consumption) is graph history, not meter readings. It lives in the database only. A stored report replaces it for the same dates. Combined dates stay one period. Never derive a start reading from a consumption. Deleting it needs a request that names the batch.
- `K8` (2026-10-23) Paths: `/` welcome, `/app` entry, `/app/monitoring`, `/app/history`, `/app/accounts` (admin), `/iot-power-meter-reading`. Unknown paths give 404, no catch-all. No readings, account ids or credentials in a URL or in browser history. The server checks rights on each request.

## Meter configuration

- `M1` (2026-12-03 to 2026-12-06) Equipment, meters, ratios (direct or xN), order, names, notes and the Excel mapping are versions per factory that are only added, never changed. Version 0 is the built-in schema and gives byte-identical output.
- `M2` Only the active admin whose username is exactly `power-engineer` may publish. Each submit needs the password again and a confirmation of the warning.
- `M3` Equipment notes are never sent or shown before login.
- `M4` The first possible effective date is 2026-12-05 00:00 WIB. Each new version must be later than the one before.
- `M5` A period uses the version in force at its start reading. Stored output keeps its version.
- `M6` (2026-12-07) The version in force is applied to every draft and queued period by itself, without a dialog: on open, navigation, Next day, mode change, Undo and after a version conflict. Readings move by meter id and are kept. Readings of an archived meter stay recoverable in the draft and are absent from new templates.
- `M7` (2026-12-07) After sign-in, tables and totals stay behind a loading status until the configuration is known. The built-in layout is never shown first.
- `M8` The feature flag is `METER_CONFIG_ENABLED`. Off is the default for a new installation.
- `M9` (2026-12-24) The version in force at the start of a period always wins, to a newer and to an older version. A draft without a valid start uses version 0. The value of a meter that the older version does not have is not moved; it stays in the period that was left. An unknown version is refused.

## Graphs

- `H1` (2026-09-27) Graphs read stored account data. Default groups follow the reference workbook: 9 for JRE (Branch 1), 7 for UNILAND (Branch 2). Operators can choose variables and split charts. In graphs only, Window A is Window and Window B is Dehumidifier.
- `H2` (2026-10-22) One language at a time, for title, legend, axes, tooltip, table and image. `JRE` and `UNILAND` stay in capitals. Two or three related variables are a recommendation, not a limit.
- `H3` Chart images are flat white with thin lines and bold Arial or Helvetica titles, as SVG, PNG or a high-resolution clipboard copy.
- `H4` (2026-09-27) Every plotted period has a visible label. A combined period is one point and one cell with its full total, attributed to its start. Never divide it into daily averages.
- `H5` A missing value is a gap; zero is a value. Lines join readings only and are not estimates. Y bounds change the view only; automatic scaling starts at zero.
- `H6` (2026-10-30) Missing, incomplete and overlapping periods are listed with date, source, reason and the related period. Only periods with values count as overlapping. A real overlap is excluded and reported, not merged.
- `H7` (2026-11-18) A stock increase is a hollow point labelled `+amount kg` with a note, and breaks the consumption line. It is never plotted as consumption.
- `H8` (2026-11-16, 2026-11-18) Only the working daily view may fill a missing daily value from adjacent daily readings, or missing gas from a complete set of shifts of the same owner and factory. Timestamps, native units and refill lists must match exactly. The value is labelled as calculated. Untimed refills are not allocated. Saved zeros, manual amounts and `-` stay. Nothing is written.
- `H9` (2026-10-22) The monthly table shows full calendar dates and rows by equipment and department, for both factories and all modes. It scrolls naturally, can fill the window, and Escape leaves that view first.
- `H10` (2026-12-22) Panels are white and never dark: chart first, light area fills that end at gaps, a table of Last, Min, Max and Avg of recorded points, then Copy graph, Download and Configure graph in one row.
- `H11` Layout choices are stored per account and browser. Old choices and custom titles stay readable. MWh, legacy gas units and kg are separate series; a stored value never changes its unit by itself. Graph keys of old equipment are never renumbered.
- `H12` Graphs show the account's own data. A shared dashboard or a Viewer role is not decided.

## IoT and Gateway

- `D1` (2026-11-05) Device data is monitoring only. It never fills operator tables, autosave, reports or consumption graphs. No automatic apply and no guessed mapping.
- `D2` (2026-11-05) Meters are registered on the website, not in code. Device id, meter id and profile of a card never change; a different meter or profile needs a new device id and key. The firmware repositories are a reference: do not copy their GPL code or change firmware from this repository.
- `D3` (2026-11-07) A new PM5110 Delivered + Received source uses `schneider-pm5100-dr`. `schneider-pm5100` is Delivered only and stays for existing records.
- `D4` (2026-11-05) Devices send JSON over HTTPS to `/api/iot-ingest` with a bearer of their own. Energy is primary kWh as decimal text with CT/PT applied once by the firmware. Current in A is optional, per phase, without sums or averages. Exact text is stored; the page shows at most three decimals. An event sent again is stored once. The firmware takes ten scheduled readings a day in WIB; a missed one is not invented.
- `D5` (2026-11-06) Power readings come every 10 minutes. Read now queues one request, with a cooldown of 10 seconds on the server. It never contacts the device directly or invents a sample. A queued request is followed to its end, also with Auto-sync off (2026-11-16).
- `D6` (2026-11-06) An authenticated heartbeat proves contact, which expires after 180 seconds. A plain GET proves nothing. Connected, Offline, Unverified and Disabled are different states, and contact says nothing about the age of a reading. A new key must prove contact again. A Gateway that is active and syncs proves contact of its bound node for 180 seconds after it heard it, when the reported fingerprint is the one of the card. The card then shows Connected through Gateway: this is no new reading, does not change Live or Stale, and does not allow Read now (2026-12-24).
- `D7` (2026-11-07) Operators see the active cards of active admins, read-only: values, history, status, live gas, Gateways. They cannot use Read now, edit cards or download files. Older personal sources stay private. An admin manages only their own cards.
- `D8` (2026-11-07) Cards can be renamed, removed and restored. Remove is an archive: uploads stop, data stays. A restored card stays disabled until its key is replaced.
- `D9` (2026-12-07) Delete permanently works only on an archived card of the requesting admin, after typing the exact device id and the password. Five wrong passwords lock it for 15 minutes. The card and all its device readings are deleted and the id becomes free. Operator data is untouched. The runtime role gets one checked database function, never DELETE on the tables. An id held by a removed card returns `DEVICE_ID_ARCHIVED`.
- `D10` (2026-12-08) The private firmware header can be downloaded again by the owner of an active card, without a password. The key is stored sealed (AES-256-GCM, key derived from `AUTH_SECRET`), the download is audited, and the key is never shown again on screen. Only `token_hash` decides on an upload. A changed `AUTH_SECRET` makes stored keys unreadable; use Replace key, which stops the old key at once. The same applies to cards without a sealed key.
- `D11` (2026-12-07) The capture time of the device decides the stored slot. The receipt time of the server decides freshness. Device times before 2024 are refused.
- `D12` (2026-12-04) Gas cards stream live while Smart Meter Reading is open, every 2 seconds, without a button. Live samples are not history. The device never sends an old live sample or repeats one.
- `D13` (2026-12-04, changed with firmware rc.12) One flow point per 5-minute UTC slot is kept for 14 days. The firmware stores points it could not send and sends them later; a late point is accepted for the whole 14 days.
- `D14` Hourly gas consumption is the difference of consecutive hourly counter readings, shown in WIB. A missing hour or an ordinary fall of the counter is a gap.
- `D15` (2026-12-04) When uploads pause, the last live gas values stay, in grey, with their age and Stale or Meter silent. They clear on account change.
- `D16` (2026-12-02) The gauge follows the firmware display: 1-2-5 steps from 50 Nm³/h, and the needle stops at the ends. Up needs 3 new samples over 4 s, down 5 over 30 s. It changes the display only.
- `D17` (2026-12-16) One card keeps its identity over Wi-Fi and LoRa, and shows location, transport and receipt times. Events over both paths are stored once. A Gateway binds only cards of the same owner. Its files are sealed and for the owner only. The contract is `docs/iot/WEBSITE_CONTRACT_V0_2_0.md`, equal byte for byte with the two firmware repositories.
- `D18` IoT features are behind server flags that default to off, and must work without the later migrations. The website does not prove that a physical device works; say what was tested on hardware.
- `D19` (2026-12-20) Provisioning may use an exact HTTPS address in the local network through `IOT_PUBLIC_ORIGIN`. New command-line key files go to `.private/iot/`.

## Interface and motion

- `V1` (2026-12-02) The signed-in workspace is light only, on the blue gradient with a glass header. Never add a dark appearance without an explicit request. The Night dark mode was removed on 2026-11-04. The welcome page is dark by design.
- `V2` (2026-12-08) Header: brand bar with logo, the title Energy workspace, clock, language and account; below it tabs for Daily report, Smart Meter Reading, Graphs and Historian, with Quick guide, sync status and Save on the right. Tabs stick above 960 px. Phones show four equal tabs without sideways scrolling. There is no JRE · UNILAND sub-label (2026-12-22).
- `V3` (2026-12-08) Smart Meter Reading, Graphs and Historian are full-width pages, technically non-modal `<dialog class="page-view">` elements. Escape or Back to Daily report returns to the old scroll position; browser Back goes to the previous page.
- `V4` (2026-09-25, 2026-10-28) Readings and equipment names are large and dark, also on phones. Supporting text is solid slate with sufficient contrast. No blur on table cells.
- `V5` (2026-10-06) Consumption of each meter is visible without hover, below End. Start and End inputs stay level.
- `V6` (2026-12-05) Hover or focus in the table marks the whole equipment group, including shared cells. Group borders and input errors stay visible.
- `V7` (2026-10-28) Gases use N₂, O₂ and R32 as marks. Icons accompany text; a main action is never an icon alone. Repeated technical help is folded, but errors, refills and notes are not hidden.
- `V8` (2026-12-22) The Quick guide is an optional read-only tour of eleven steps over the real Daily report. It never clicks or types and returns to where the reader was. There is one small invitation per account and browser, no automatic window. A layout change updates `GUIDE_STEPS` in the same pull request.
- `V9` (2026-12-02) Motion is smooth and short. It stops under reduced motion, `data-panel-motion="off"` (graphs: `data-graph-motion="off"`) and in hidden tabs. An effect that fails leaves a working static page. No animation delays login, saving or copying. Check motion with frames captured while it is on, not only with reduced motion.
- `V10` (2026-10-29) Rolling digits show only text that was already formatted. They jump on a change of account, factory, period or sign, never roll old values into a new session, and are hidden from screen readers. The clock takes its time only from `clock.js`.
- `V11` (2026-10-29, 2026-10-30) The rim on Save shows a real pending request, without a delay or an Undo window. Copy report copies at once.
- `V12` (2026-10-29) The results column is sticky only while the whole card fits the window; otherwise it scrolls with the page. No scroll area inside it.
- `V13` (2026-10-23 to 2026-10-25) Welcome: full-screen dark page with the animated title, white Midea logo, moving background, pause, and a Sign in button that opens the form with a circle; Back reverses it. The title area is empty until the animation starts; a static title appears after three seconds or when motion is off. A workspace is never visible during a transition.
- `V14` (2026-11-16) Sign-in: greeting on the left, form on the right, stacked on narrow screens. One of 50 greetings per page load, kept while typing and changing language, hidden after login and during a password change. Only the last greeting key may be stored.
- `V15` (2026-10-24) The template window keeps heading and actions in place while its body scrolls. It closes with X or Escape and gives the focus back.
- `V16` (2026-12-18) The sync menu is opaque, stays inside the window and scrolls inside.
- `V17` (2026-12-22) The footer shows the build details with Delete saved draft beside them as a secondary danger button.

## Languages and wording

- `L1` (2026-09-25) Interface languages are English (default), Simplified Chinese and Indonesian, one at a time. Equipment names, units and copied reports keep their official wording in every language.
- `L2` (2026-09-25) `README.md` has English first, Mandarin second, Indonesian third.
- `L3` (2026-09-25) Ordinary, short wording. No em dash, no exaggerated claims, no generic AI phrases, no claim of certification.
- `L4` (2026-12-22) The workspace footer says `Engineered with ❤️ by gede` in every language. The welcome page keeps `Made with ❤️ by gedxxe for Midea JRE Engineering Department` (2026-10-22).
- `L5` (2026-10-28) The slogan is `Tired of manual meter recording? Try Energy Record.` with its Chinese and Indonesian equivalents. Changes to panel texts must not alter it. The welcome title is Energy Record / 能源记录 / Catatan Energi.
- `L6` (2026-10-22) Operators type the readings of the daily report. Do not say that this report reads the meters by itself.
- `L7` (2026-12-24) Every figure of the documents has the one style of [figure-style.md](../agentic/figure-style.md): Times, white paper, thin lines, one meaning for each colour, a numbered caption. `docs/figures/generate.py` draws it with values from the code. Never edit an SVG by hand, and leave out a figure that explains no more than a sentence.

## Security

- `S1` Secrets never go into Git, logs, chat, browser files or documents: connection strings, passwords, session cookies, device keys, one-time keys. If a scan finds one, do not print it.
- `S2` Operational readings and workbooks never go into Git, tests, documents or pull requests. Production data never goes to development. Tests use synthetic data.
- `S3` (2026-09-25) Development and production have separate databases, accounts and secrets. The runtime uses a restricted database role; migrations use another connection.
- `S4` Do not trust account ids, totals, factors or units sent by the browser. SQL has parameters. Report, revision and audit entry share one transaction. User text is shown with `textContent` or `value`, never `innerHTML`.
- `S5` Logs hold a request id and fixed codes only, no bodies, raw errors, cookies or readings.
- `S6` (2026-10-14) Vercel Web Analytics counts root page views on Vercel production only. No events, identity or operating data. Other builds omit it.
- `S7` (2026-10-08) Security tests are not destructive and use synthetic data. This is an internal tool reachable from the network, not certified industrial software.
- `S8` (2026-10-16) Reads and writes have separate request budgets per account, stored in the database. Keep the limits per address and per username at login.
- `S9` (2026-10-16) All rights reserved: no GPL or other public licence. Third-party and brand rights are separate. Do not state that the company approved or owns the project. Keep the notices of adapted code.

## Deployment and releases

- `R1` (2026-09-25) Static frontend without a framework and without browser dependencies, plus Node API handlers. No migration to React or Next.js without a functional need (confirmed 2026-12-08). It must stay deployable on Vercel and on an own server behind a reverse proxy (2026-12-20).
- `R2` (2026-10-06) Alpha patch numbers continue, 0.9.9 to 0.9.10 and further. Beta or 1.0.0 needs a release decision of the owner. The baseline is `v0.1.0-alpha` at `8e5bb21aa97344dff5d1c29826f71566b6f870f2`; the package version 2.0.0 before it was never a release.
- `R3` Release branches are named `codex/vX.Y.Z-alpha`. After the merge the head of the branch gets the tag `vX.Y.Z-alpha` and the branch is deleted (24 December 2026). Work that was never merged gets the tag `archive/<branch>` first. A branch without a version whose commits are all in `main` is deleted without a tag. GitHub keeps only the branch `main` and the branches in work. Never force push, rewrite `main`, move or delete a tag, or delete a branch whose commits are neither in `main` nor under a tag. The tag is the point to roll back to. A code rollback is not a data backup.
- `R4` Each production migration, feature flag and data repair needs its own approval of the owner. Before a migration: encrypted backup, read back and compared. A build never migrates. A migration that was applied is never edited.
- `R5` (2026-11-04) CI jobs allow at least 60 minutes. Tests, workers and limits of single actions are not loosened to pass. CI runs once per change, on the pull request, and on `main` (2026-11-03).
- `R6` (2026-09-25) Time comes from real NTP with visible failure states. A device clock is not proof of synchronisation.
- `R7` (2026-10-30) A change to autosave, navigation, shared readings, import, restore or graph sources needs a private recovery copy, and a comparison before and after on synthetic data.

## Team

- `T1` (2026-12-06) The coordinator may merge a pull request it audited, once every required check passed on that exact commit. Global auto-merge stays off. A worker does not merge.
- `T2` (2026-11-02, 2026-12-06) After a push, hand over the pull request and say that CI is pending. Do not poll. The coordinator may start one background watcher and end its turn.
- `T3` A report says what was checked and how. Do not claim CI, deployment or hardware success without reading the result.
- `T4` (2026-09-27) Changelogs describe the product, not import jobs or data.
