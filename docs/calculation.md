# Calculation

Rules for readings, consumption, tank gas, recording periods, Excel rows and raw text. The code decides: when this text differs from it, correct the text and report the difference.

- Equipment, factors, deductions, cutoff dates: `schema.js`
- Number format, subtraction, checks, report text and contents: `numbers.js`, `engine.js`
- Water, T1 to T4, Air Compressor flow: `utilities.js`
- Tank gas and its tables: `gas.js`, `gas-tables.js`
- Periods and shared readings: `reading-period.js`, `observations.js`
- Excel row and older worksheet: `excel-row.js`
- Raw text: `raw-export.js`, `importer.js`
- Meter layouts and versions: `meter-config.js`

`npm test` covers all of them. The files in `tests/fixtures/meter-config-golden/` fix the exact output of the built-in rules; do not regenerate them to make a test pass.

Before you add a meter or change a ratio, a deduction or a group, ask the owner for the factory and the exact effective date and time. Never assume today's date. Then [choose the way](meter-configuration.md#which-way-to-change-a-meter): most changes are published on the page and are not written into `schema.js`.

## Readings

- Readings are cumulative counter values in the unit of the meter. Consumption is end minus start. The report carries the **start** date.
- A number is not negative, has a comma or a dot as decimal sign, at most six decimals, no thousands separator, no exponent and no unit. The highest value is 1000000000000.
- Four states stay different: blank (not entered), `-` (unavailable), `0` (measured zero) and a number. A blank never becomes zero.
- Values are scaled to integers (`BigInt`) before subtraction. Rounding happens once, at output.

Result for one meter:

- Blank or malformed: error. The report cannot be copied. The draft is still saved.
- `-` at start or end: the row prints `-` with a check note
- End lower than start: the row prints `-` with a check note
- Increase above both 100 and 50 % of the start value: normal result with a warning

One meter without a result makes the whole equipment row unavailable. Warnings print under `CHECK RAW DATA:` in the report. Notices appear on the page only.

## Electricity formulas

For an equipment row with meters $i$, factors $k_i$ and readings $R$:

$$E = \sum_i k_i \left(R_{i,\mathrm{end}} - R_{i,\mathrm{start}}\right)$$

A row with deductions subtracts the converted consumption of the named source meters $D$, before rounding:

$$E_{\mathrm{net}} = E - \sum_{j \in D} k_j \left(R_{j,\mathrm{end}} - R_{j,\mathrm{start}}\right)$$

- A source meter without a result makes the net row unavailable. Other meters in the same source row do not matter.
- A negative net result is unavailable, never zero. Structural Laboratory is the only exception: a valid result below zero becomes 0, because its meter is reported to miss low current.
- Raw readings and the gross value of each meter stay as they are.

The JRE cross-check compares the sum of rows 2 to 32 (net values) with the main meter:

$$G = \sum_{r=2}^{32} E_r - E_{\mathrm{Total}}, \qquad p = 100 \cdot \frac{G}{E_{\mathrm{Total}}}$$

The gap $G$ and its percentage $p$ have a sign and two decimals: `+20.00`, `-20.00`, and `0.00` without a sign. Both are missing when a sub-meter row is missing. The percentage is also missing when Total is zero. A gap alone is not an error, because the coverage of the meters can differ. UNILAND has no deductions and no cross-check.

## JRE equipment

32 rows, 63 meters, all results in kWh. Factor 1 means a direct reading.

| Row | Equipment                                      | Factor per meter      |
| --- | ---------------------------------------------- | --------------------- |
| 1   | Total                                          | 1                     |
| 2   | Indoor                                         | 250, 40               |
| 3   | Outdoor                                        | 1, 40, 40             |
| 4   | Window                                         | 1, 90, 90, 40, 40, 40 |
| 5   | Dehumidifier                                   | 1, 40                 |
| 6   | Heat Exchanger                                 | 40, 1, 1, 1           |
| 7   | Injection Molding                              | 13 meters, each 1     |
| 8   | Crusher Machine                                | 1                     |
| 9   | Cooling Tower and Water Pump Injection Molding | 1, 1                  |
| 10  | Electricity Building 3#                        | 1                     |
| 11  | Nitrogen and Refrigerant Station               | 1                     |
| 12  | Air Compressor 1#                              | 40                    |
| 13  | New Air Compressor 1#                          | 1                     |
| 14  | New Air Compressor 2#                          | 1                     |
| 15  | Dryer and Cooling Tower New Air Compressor     | 1, 1                  |
| 16  | Piping Building 1#                             | 40, 1, 1              |
| 17  | Piping Building 3#                             | 40                    |
| 18  | All Office Building                            | 1000                  |
| 19  | Electricity Building 2#                        | 1                     |
| 20  | Structural Laboratory                          | 1                     |
| 21  | Test Control Room                              | 1, 1                  |
| 22  | IQC and OQC Room                               | 1                     |
| 23  | New Laboratory                                 | 1                     |
| 24  | Crane Hoist Building 3#                        | 1                     |
| 25  | Charging Forklift Building 3#                  | 1                     |
| 26  | Warehouse Area                                 | 40                    |
| 27  | Server Room                                    | 1, 1                  |
| 28  | Utility Area                                   | 1000, 40              |
| 29  | Heater LPG                                     | 40                    |
| 30  | Area Repair Injection Molding                  | 1                     |
| 31  | Charging Forklift Building 2                   | 1                     |
| 32  | Warehouse Lighting                             | 40                    |

Window meter 6 and Dehumidifier meter 2 are the Vacuum Boxes. Total is the direct difference of the main meter. Never multiply it by 1000 and never replace it with the sum of the sub-meters.

### Deductions

Each net row and what is subtracted, converted with the factor of the source:

- Window: Outdoor meter 3
- Electricity Building 3#: Dehumidifier meter 2, Piping Building 3#
- Piping Building 1#, meter 3 only: Window meter 6. A negative meter 3 makes the row unavailable, even when the other meters are larger.
- Electricity Building 2#: Heat Exchanger meters 1 to 4, Outdoor meter 2, Window meters 4 and 5, Indoor meter 2, Nitrogen and Refrigerant Station, Charging Forklift Building 2
- Structural Laboratory: Piping Building 1# meter 1 (result not below zero)
- Warehouse Area: Warehouse Lighting

The source rows stay in the report as separate rows, so the sum counts each branch once.

![Fig. 3. Net consumption of JRE equipment](figures/net-consumption.svg)

### Cutoff dates

The **start** of the period decides. A period that starts before a cutoff is never split or prorated.

| Input               | Used for periods from        | Earlier periods                             |
| ------------------- | ---------------------------- | ------------------------------------------- |
| Outdoor meter 3     | 2026-11-06 17:00 WIB         | The meter is left out of Outdoor and Window |
| Warehouse Lighting  | report start date 2026-10-25 | Consumption is exactly 0                    |
| Air Compressor flow | 2026-11-12 08:00 WIB         | Readings are kept, the result is not used   |

- Outdoor meter 3 from its cutoff on: a missing or unavailable pair contributes 0 with a notice. The raw field stays blank. Malformed and decreasing values are checked as usual.
- Warehouse Lighting: a new or migrated field dated before the cutoff starts with `0`. A later field, or one without a date, starts blank. The 0 is a reporting rule, not a statement about when the meter was installed.
- Malformed raw text is an error on either side of a cutoff.

### Inactive compressors

Only Air Compressor 1# and New Air Compressor 2# can be marked inactive. With that confirmation a `-` reading counts as consumption 0. **Next day** removes the confirmation.

### T1 to T4

Optional JRE pairs, direct kWh. Both fields blank: left out. One field blank: error. The report prints them under `Additional readings:`. They are not part of sums, gap, graphs or the older worksheet. Excel columns E to H and the full raw copy contain them; the electricity-only copy and blank templates do not. Pairs in old UNILAND drafts are kept and not used.

## UNILAND equipment

34 rows, 48 readings.

| Rows                          | Factor per meter              | Unit |
| ----------------------------- | ----------------------------- | ---- |
| 1 Total                       | 3200 / 1000                   | MWh  |
| 2 to 4 Trafo 1 to 3           | 1, the reading is already MWh | MWh  |
| 5 Building A, 7 PP hydrant    | 160 / 1000, three meters each | MWh  |
| 6 Building B                  | 80 / 1000, three meters       | MWh  |
| 8 SDP pompa, 9 Dp power house | 20 / 1000, three meters each  | MWh  |
| 12 Heat Exchanger             | 1, 1, 1                       | kWh  |
| 13 Piping                     | 40, 1, 1                      | kWh  |
| 34 Refrigant and LPG area     | 40                            | kWh  |
| All other rows                | 1                             | kWh  |

- The factor applies to each meter, then the meters are added.
- Keep the template spelling and capitals, also where they look wrong: `Mwh` for Trafo 3, `KWh` for row 34, `Refrigant`, `Vacum`.
- There are two rows for the 10HP Enthalpy Difference Lab. `(2)` is a temporary label; its equipment is not known. Do not merge or map it.

## Report text

- JRE prints two decimals and a plain `0`. UNILAND prints up to eight decimals without trailing zeros. Neither uses an exponent.
- Period name: `24 HOURS`, `N DAYS` for a combined period, or the date with `AFTER PRODUCTION` or `NIGHT SHIFT` and both times.
- Examples: Office 394,850 to 395,250 gives `400.00 kWh`. Utility Area 660,610 and 29,09 to 660,700 and 29,53 gives `107.60 kWh`. One Building A meter from 3691.4 to 3695.72 adds 0.6912 MWh.
- A stored report keeps its text and numbers. A rule change never recalculates it.

## Water and Air Compressor flow

Water is a cumulative m³ counter in both factories: end minus start. When both readings are blank, an old consumption-only value is used if there is one. A falling counter gives `-`.

JRE Air Compressor flow is a cumulative Nm³ counter. The Excel row also gives the electricity per volume of air:

$$e = \frac{E_{12} + E_{13} + E_{14} + E_{15}}{V} \quad \left[\mathrm{kWh/Nm^3}\right]$$

$E_{12}$ to $E_{15}$ are the consumptions of JRE rows 12 to 15 after their factors, $V$ is the flow consumption. The result is rounded to six decimals. Zero electricity is valid. Zero, missing or invalid flow, or one missing electricity value, leaves the ratio blank; the other cells can still be copied. 160 kWh over 200 Nm³ gives 0.8 kWh/Nm³. It is not a certified efficiency value.

## Tank gas

### Balance

Each observation is converted to kg first. With start stock $m_s$, end stock $m_e$ and refills $r$:

$$C = m_s + \sum_r \left(m_{r,\mathrm{after}} - m_{r,\mathrm{before}}\right) - m_e$$

- Up to ten refills for each gas, in order. A refill with less stock after than before is an error.
- A stock that rises outside a refill is a notice, not an error. If $C$ is negative, the report prints `+x Kg (measured stock increase)`. The sign stays negative in the calculation and in Excel. Check readings, missed refills and temperature; add no correction for heat expansion.
- An incomplete, malformed or out-of-range value blocks the report. `-` makes the gas unavailable.
- With tank calculation off, the manual total of the period is used in its own unit. UNILAND Air Compressor and R454B are always manual. A conversion for R454B, and R454B at JRE, wait for a datasheet.

### Interpolation

LPG, Oxygen and Nitrogen are linear between the neighbouring table points $(x_0, m_0)$ and $(x_1, m_1)$:

$$m(x) = m_0 + \frac{x - x_0}{x_1 - x_0} \left(m_1 - m_0\right)$$

R32 in mm is bilinear in level $x$ and temperature $T$:

$$m(x,T) = (1-u)(1-v) m_{00} + u(1-v) m_{10} + (1-u)v m_{01} + uv m_{11}$$

$$u = \frac{x - x_0}{x_1 - x_0}, \qquad v = \frac{T - T_0}{T_1 - T_0}$$

The first index of $m$ is the level, the second the temperature. A value outside the table is an error; nothing is extrapolated. No density, volume or pressure correction is added.

| Gas      | JRE (`jre-2026-09-v1`) | UNILAND (`uniland-2026-10-v1`) | Source cells in the reference sheet of the gas               |
| -------- | ---------------------- | ------------------------------ | ------------------------------------------------------------ |
| LPG      | 1 to 100 %             | 1 to 100 %                     | B8:B107, D8:D107                                             |
| Oxygen   | 10 to 4220 mmWC        | 10 to 4320 mmWC                | JRE B8:B429, D8:D429; UNILAND B8:B439, D8:D439               |
| Nitrogen | 10 to 3060 mmH₂O       | 10 to 3060 mmH₂O               | B8:B313, D8:D313                                             |
| R32      | 50 to 6967 mm          | same table                     | B8:B147, D7:K7, D8:K147; nodes every 10 °C from -20 to 50 °C |

Origin of the tables:

- They come from two calculator workbooks supplied by the user and inspected on 2026-09-25 (JRE) and 2026-10-09 (UNILAND). The supplier PDFs were not checked. The repository has the table points only, no workbook and no readings.
- The ranges are limits of the calculation, not approved filling limits.
- JRE LPG uses the corrected table of the workbook (corrections at 52 % volume, 56 % mass, 97 % volume). 56 % is 9709.98 kg.
- UNILAND LPG: the printed density and capacity do not agree with the kg column. The kg column is used unchanged. 100 % is 9470.59 kg.
- UNILAND Oxygen: one note in the workbook says 4220, its engine and table end at 4320. 4320 is used.
- Oxygen and Nitrogen use the Total kg column (gas and liquid). The workbook labels Oxygen mmH₂O.

![Fig. 4. Tank level and stock](figures/gas-levels.svg)

### R32 units

- UNILAND: always mm with a temperature at every point.
- JRE: every point carries `kg` or `mm`. New points are kg and need no temperature. Old mm points keep unit and temperature. Only mm points are converted; a balance of kg points alone uses scaled integers and is stored as `direct-kg`.
- The JRE input format is `jre-2026-11-r32-kg-v2`. A point without a unit is malformed in this format. In the older format without units, a filled point means mm. Never relabel a stored number.
- A filled field locks its unit until it is cleared. Migration 008 stops older code from dropping the units.

### Graph units

UNILAND series in kg have the keys `kg0`, `kg2`, `kg3`, `kg5`. The older series `u0`, `u2`, `u3` keep their old units. A value never moves between them.

## Recording periods

| Mode             | Stored kind    | Time in WIB                             | Rules                               |
| ---------------- | -------------- | --------------------------------------- | ----------------------------------- |
| 24 HOURS         | `daily`        | 08:00 to 08:00, fixed                   | Can cover several days as one total |
| AFTER PRODUCTION | `workingHours` | same date, default 08:00 to 17:00       | Times can be edited                 |
| NIGHT SHIFT      | `nightShift`   | default 17:00 to 08:00 the next morning | Times can be edited, under 24 hours |

Electricity, gas, Water, flow and manual totals are recorded for each period separately. Do not split a daily value into shifts or guess the time of a refill.

![Fig. 5. Recording periods and shared readings](figures/periods.svg)

### Shared readings

- A reading belongs to factory, date and time. Periods of the same factory that meet at the same moment share electricity, T1 to T4, gas stock (with unit and temperature), Water and flow.
- A shared value fills an empty field only when there is one value for that moment. Different values stay visible and are saved, and a bundled copy is blocked until they agree. Nothing is overwritten.
- When start and end of one draft have the same timestamp, the two columns are independent.
- A field that the operator cleared stays cleared. Clearing a shared field keeps a JRE R32 value that was recorded in another unit.
- Water is not added to a period that never used Water.
- Manual totals, tank switches, refills, inactive confirmations and notes belong to one period and are not shared.

### Date changes and Next day

- Readings follow their date. When 3 to 4 becomes 4 to 5, the old end becomes the start and the end is empty. Moving the start onto the end copies that reading once.
- **Next day** makes the end the new start, for enabled gases too. End, refills and manual totals are empty. It needs complete end readings; Outdoor meter 3 may be missing. **Undo** returns to the period before ([rule](data.md#undo)).

### Report contents

The choices are 24 HOURS; 24 HOURS and AFTER PRODUCTION; all three; AFTER PRODUCTION only; NIGHT SHIFT only. A bundle needs a one-day daily period, matching boundaries, equal shared readings, and refill lists where the shifts together give the daily list in order. **Copy combined** needs the same selection and the same dates and times in both factories.

## Excel row

One tab-separated line of values for the Daily Monitoring workbook: no date, no formula, no notes. It always uses the active mode, not the report selection. A published configuration can move the columns; the range is shown beside **Excel row**.

1. Copy the row and select the first column on the row of the matching date. The target must be empty and not merged. Compare with header row 3.
2. If the browser refuses the clipboard, copy the selected text and keep the empty cells.

`0` is a measured zero, `-` is unavailable, empty is unknown or not mapped. A stock increase is a negative number here. Equipment without a column is listed as a note, never appended.

### JRE, E to BA

49 cells. AR is the empty separator.

- E to H: T1 to T4
- I, J: Gap in kWh, sum of the sub-meters
- K to R: Indoor, Outdoor, Window, Dehumidifier, Heat Exchanger, Piping Building 1#, Piping Building 3#, Injection Molding
- S to W: Crusher, Cooling Tower and Water Pump, Area Repair, Electricity Building 3#, Nitrogen and Refrigerant Station
- X to AA: New Air Compressor 1#, New Air Compressor 2#, Dryer and Cooling Tower New Air Compressor, Air Compressor 1#
- AB, AC: Air Compressor flow in Nm³, electricity per flow in kWh/Nm³
- AD to AH: Structural, Test Control Room, IQC and OQC, New Laboratory, Crane Hoist
- AI to AL: Forklift Building 3#, Electricity Building 2#, Forklift Building 2, Office
- AM to AQ: Warehouse Area, Warehouse Lighting, Server Room, Utility Area, Heater LPG
- AS to AV: LPG, Oxygen, Nitrogen, R32 in kg
- AW to AZ: Helium, empty because there is no input
- BA: Water in m³

### UNILAND, BE to CV

44 cells. CO is the empty separator. BF, BJ, BO and CJ are empty because no equipment is confirmed for them.

- BE to BH: Indoor, empty (Jaringan Indoor), Outdoor, Heat Exchanger
- BI to BN: Building A, empty (DP External A), Building B, PP hydrant, SDP pompa, Dp power house
- BO to BR: Empty (Server Room), Trafo 1, Trafo 2, Trafo 3
- BS to BV: Piping, Energy Area, New Office Building A, Line PCB Trial Product
- BW to CA: Vacum box indoor, Vacum box outdoor, Compressor 1#, Compressor 2#, Line compressor outdoor
- CB to CE: SV window, Injection Molding, Nitrogen Area, Refrigant and LPG area
- CF to CI: 10HP Lab, 20HP Lab, Painting, Dryer
- CJ to CN: Empty (Spot Welding), Machine Stamping, OQC, IQC, Charger Forklift Area
- CP to CS: Air Compressor (manual Nm³), Nitrogen mmH₂O, Oxygen mmWC, LPG (% with tank calculation, Nm³ without)
- CT to CV: Water m³, R454B (manual; the workbook header says R45), R32 mm

Buildings and Trafos are in MWh. UNILAND tank gas is a balance of the **raw** levels, start plus refills minus end, without conversion to kg. It is `-` when the kg calculation is not valid.

### Older worksheet

The former row stays for stored output, graphs and history: JRE a date and 18 values, UNILAND 16 values. Do not add columns to it. Groups that exist only here:

- JRE: Piping All = Piping Building 1# + Piping Building 3#.
- UNILAND: Indoor Area = Indoor + Vacum box indoor. Outdoor Area = Outdoor + Vacum box outdoor + Line compressor outdoor. HE & Piping = Heat Exchanger + Piping.

A missing part makes the group `-`.

## Raw text

**Export Raw Table Data** copies one column without any calculation, also from an incomplete period. Under **Include** choose all readings (default) or electricity only. The full copy has these sections in this order: electricity, `Selected observation:`, T1 to T4, `Gas readings:`, Water, Air Compressor flow, `Refill observations for`, `Manual period totals for`, `Notes:`. The public blank template has `____` in place of values and no equipment notes.

Import rules:

- All or nothing: the text is parsed and checked before one field changes. The limit is 131072 characters. **Undo** takes back only the import.
- `____` or an empty value means not supplied: a stored value for the same date and time stays. `-` means unavailable.
- A dated daily copy goes to the adjacent pair: start D to D+1, end D-1 to D. A longer period needs an explicit choice. The page shows the target before **Apply**.
- A date or time range uses its first value. 24 HOURS stays at 08:00. A word such as "morning" after the date does not choose a shift. `Reading time` wins over `Selected observation:`; without either, a shift uses the time of the chosen column.
- Unknown or repeated rows and sections, a wrong unit or a wrong number of meters are errors. Refills and manual totals must have the dates and times of the open period.
- A ratio in the text that differs from the template gives a warning, and the template ratio is used. In a full raw copy it is an error.
- These may be missing in older text: Area Repair, Charging Forklift Building 2, Warehouse Lighting and Outdoor meter 3 at JRE; Trafo 1 to 3, SV window, Painting and Dryer at UNILAND; the flow, refill and notes sections. Stored values stay.
- Text without any value is refused (`IMPORT_EMPTY`). An Air Compressor flow alone is enough.

## Meter layouts

The positional layout of a draft is `meterLayout`: 8 for JRE, 4 for UNILAND. `meter-config.js` converts JRE 1 to 7 and UNILAND 1 to 3 once, when a draft is opened. New fields start blank, except Warehouse Lighting before its cutoff. JRE layout 1 also moves Warehouse meter 2 to Piping Building 1# meter 2 and Warehouse meter 3 to Window meter 6.

The server refuses a writer with an older layout than the stored one (`METER_LAYOUT_CHANGED`, `DRAFT_FORMAT_CHANGED`). Keep these adapters: old drafts, backups and raw text still need them. `legacyIndex`, `previousNo` and `layout3No` in `schema.js` connect UNILAND rows with old graphs and drafts; do not renumber them. From 2026-12-05 on, equipment changes through [meter configuration](meter-configuration.md) versions, not through a new layout.
