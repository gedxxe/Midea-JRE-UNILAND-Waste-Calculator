# Meter entry and calculation rules

## Enter readings

Enter cumulative readings in their native unit. Use up to six decimals, a comma or dot and no thousands separators. Keep measured zero, unavailable (`-`) and blank distinct. Confirm the selected date/time before entering or importing data. Daily runs from 08:00 WIB to the next morning. [Recording periods](working-hours.md).

To import a raw copy, select Start or End and review the proposed destination. A dated daily copy defaults to the adjacent pair; explicitly choose a valid multi-day range to keep one. The first endpoint of a reading-time range supplies the time in shift modes. Apply validates against the saved opposite reading. Unknown or duplicate sections, bad units and incompatible refill periods block the import. Undo restores the workspace. An omitted optional flow section leaves known matching values in place.

Use **Copy raw readings** for one column even when the report is incomplete. The standard electricity list follows the displayed equipment order; full raw copies carry period details, utilities and observations for restoration. Use **Excel row** for the separate worksheet contract. [Excel mapping](excel-export.md).

## JRE

32 equipment rows, 63 meters. Counts in template order:

```text
1,2,3,6,2,4,13,1,2,1,1,1,1,1,2,3,1,1,1,1,2,1,1,1,1,1,2,2,1,1,1,1
```

- Total is the direct main-meter delta, never a sub-meter sum or x1000.
- Indoor: x250, x40. Outdoor: x1, x40, x40. Window: x1, x90, x90, x40, x40, x40. Meter 6 is the Window Vacuum Box, previously moved from Warehouse meter 3; preserve its raw cumulative values.
- Outdoor meter 3 starts from the confirmed baseline **2026-11-06 17:00 WIB**. Only periods starting at or after that boundary use its delta x40. Add that amount to Outdoor and subtract the same amount once from Window, preserving main/sub-meter balance. A period starting earlier excludes it entirely, including a combined period; do not estimate partial consumption. Missing or unavailable pairs contribute zero with a notice, without storing a fabricated raw zero. Invalid or decreasing values retain checks; negative Window net stays unavailable. Layout 7 appends a blank third slot to editable older copies; raw imports may omit that slot and keep an existing same-time observation. Stored historical output is not recalculated. No SQL migration is needed for this layout.
- Dehumidifier: original direct meter plus Vacuum Box x40. Electricity Building 3# net = its gross direct delta minus Vacuum Box delta x40 and Piping Building 3# delta x40. Deduct only the Vacuum Box component, not all Dehumidifier usage. Each dependency is validated independently; a missing unrelated Dehumidifier meter does not erase a valid Building 3 net. Negative net or unavailable dependencies produce a check note and no numeric result. Raw readings and gross meter detail stay unchanged.
- Area Repair Injection Molding: direct, appended as row 30. Included in the sub-meter sum and new graph key r29. The legacy saved worksheet keeps its 19 columns; do not silently add Repair to the existing Injection column.
- Heat Exchanger: x40, x1, x1, x1. Injection Molding: 13 direct meters.
- Electricity Building 2# net = its direct delta minus all four Heat Exchanger meter consumptions (x40, direct, direct, direct), Outdoor meter 2 x40, Window meters 4 and 5 x40 each, Indoor meter 2 x40, Nitrogen and Refrigerant Station direct kWh, and Charging Forklift Building 2 direct kWh. Keep the Station as a separate electricity row; do not deduct gas utility amounts. Convert each raw delta at scaled precision, then subtract their sum once before rounding. Other Indoor/Outdoor/Window components are not deducted; missing unrelated components do not erase valid individual dependencies. Missing included components or negative net produce unavailable output and a check note. Preserve the Building 2 gross reading/delta, main Total, raw exports/templates and existing worksheet columns. New saved report and r18 graph output use net; old saved output is immutable. The added Forklift uses JRE layout 5; no SQL migration is needed.
- Air Compressor 1#: x40. New Air Compressor 1# and New Air Compressor 2#: direct. The confirmed inactive exception remains available for the same two rows.
- Cooling water: two direct meters. Dryer: two direct meters. Control: two direct meters. Server Room: two direct meters.
- Piping Building 1#: x40, direct, direct. Meter 2 was Warehouse meter 2. Meter 3 net usage = its direct delta minus Window meter 6 delta x40. Piping total = meter 1 x40 + meter 2 direct + meter 3 net. Subtract at scaled precision before rounding; retain gross meter 3 detail and original readings. A negative meter 3 net remains unavailable even when other Piping meters would make the equipment total positive. An unavailable dependency invalidates meter 3 and the equipment total; unrelated missing meters do not erase a valid individual meter 3 result. Piping Building 3#: x40. Office: x1000.
- Structural Laboratory includes only Piping Building 1# meter 1 x40. Net Structural usage = max(0, direct Structural delta minus Piping 1 meter 1 delta x40), for the same reading period. Subtract at scaled precision before rounding. Keep meter readings and gross meter detail unchanged; reports, worksheet Structural and new graph snapshots use net usage. Only a valid subtraction below zero uses the confirmed Structural zero rule. Missing, invalid, unavailable or decreasing raw readings remain unavailable with their existing checks. Other equipment negative-net results stay unavailable. Existing saved reports and imported history are not recalculated.
- Warehouse: gross x40 consumption minus Warehouse Lighting x40 consumption. Lighting is separate row 32. Utility Area: x1000, x40. Heater: x40.
- Other factors remain as defined in schema.js, not editable through the UI or import.
- Only Air Compressor 1# and New Air Compressor 2# may interpret an unavailable reading as zero after the operator marks the unit inactive. Next day clears this confirmation.

Examples: Office `394,850` to `395,250` = `400.00 kWh`. Utility `660,610 + 29,09` to `660,700 + 29,53` = `107.60 kWh`.

Cross-check compares Total to equipment 2 through 32, using net Warehouse Area, net Structural, net Electricity Building 2#, net Electricity Building 3# and corrected Piping Building 1# so their included branch meters are counted once. Gap = sub-meter sum - main Total. Gap percentage = gap / main Total x100, so smaller sub-meter consumption produces a negative gap. The panel and copied reports use the same signed two-decimal format for both kWh and percentage: +20.00, -20.00, or unsigned 0.00. Values rounded to zero never show +0.00 or -0.00. This changes presentation only; stored numeric values and historical output are unchanged. Missing sub-meters make the sub-meter sum and gap unavailable. Coverage may differ, so a gap alone is not an error. A zero main-meter value produces no gap percentage.

Nonzero report values have two decimals and zero is `0 kWh`. The legacy saved worksheet has an ISO date plus 18 values. The built-in Excel clipboard follows [JRE E:BA](excel-export.md) without a date. AP holds Utility Area and AR is the separator. Piping All is Piping Building 1# + Piping Building 3# and does not add a report row.

## UNILAND

34 equipment rows, 48 reading slots. Piping has three meters (x40, direct, direct); New Office Building A is direct. Trafo 1–3 remain. Building A/B, hydrant, pump and power house each have three meters, summed after applying the existing ratio to each delta, as explicitly confirmed by the user. HE has three direct meters. Keep two distinct 10HP lab inputs; (2) is a temporary label.

| Equipment                 | Factor                                  | Result unit |
| ------------------------- | --------------------------------------- | ----------- |
| Total                     | 3200 / 1000                             | MWh         |
| Trafo 1, 2, 3             | Direct; cumulative readings already MWh | MWh         |
| Building A, PP hydrant    | 160 / 1000                              | MWh         |
| Building B                | 80 / 1000                               | MWh         |
| SDP pompa, Dp power house | 20 / 1000                               | MWh         |
| Refrigant and LPG area    | 40                                      | kWh         |
| Remaining equipment       | Direct                                  | kWh         |

Preserve the template's `Mwh` spelling for Trafo 3 and `KWh` for the refrigerant/LPG row. Utilities follow all 34 equipment rows.

Keep relevant decimals up to eight places without thousands separators or exponent notation. Example: Building A `3691.4` to `3695.72` = `0.6912 MWh`.

The legacy saved worksheet has 16 values without a date. The current Excel clipboard instead follows [UNILAND BE:CV](excel-export.md), with individual equipment in its own destination column. Historical grouped values remain:

```text
Indoor Area = Indoor + Vacum box indoor
Outdoor Area = Outdoor + Vacum box outdoor + Line compressor outdoor
HE & Piping = Heat Exchanger + Piping
```

These sums remain in legacy saved worksheet/graph output. Individual equipment remain separate in the main report. A missing component makes its grouped value `-`.

## JRE additional T1–T4 readings

T1–T4 are JRE-only optional direct kWh cumulative pairs, separate from the existing UNILAND Trafo 1–3 MWh rows. End minus start belongs to the start date or combined consumption period. Both blank means omitted; partial/invalid pairs block final reports but remain valid drafts. Explicit unavailable or decreasing readings produce - and a check note. No ratios, main/sub-meter aggregation, gaps, legacy saved worksheet columns or graph series are added. Current Excel clipboard columns E:H contain these consumptions. Completed reports append unnumbered T1–T4 consumption notes. Electricity-only raw exports and blank electricity templates exclude them. All readings sharing includes the selected raw T1–T4 values without calculating consumption. Store raw pairs and calculated notes in new snapshots; do not rewrite saved history. Retain legacy UNILAND pairs in drafts without using them for new UNILAND reports or automatically transferring them to JRE.

## JRE Warehouse Lighting and layout 6

Warehouse Lighting is row 32, one x40 cumulative meter. From report START date 2026-10-25 onward, Lighting = (End - Start) x40 and Warehouse Area = its gross converted delta minus Lighting. Subtract before rounding; retain the Lighting row separately, so the sub-meter sum/gap counts it once and main Total is unchanged. Missing/invalid active dependencies or negative Warehouse net stay unavailable under the existing check rules.

For report starts before 2026-10-25, Lighting consumption is exactly 0, including Daily/Night on 24 October ending on the 25th and combined periods starting before the cutoff. This is a reporting policy, not an inferred installation time. Existing raw readings remain unchanged. Newly created/migrated slots with an actual reading date before the cutoff default to zero; October 25 and later slots stay blank until entered. The first October 25 observation can be stored on a pre-cutoff report and reused by exact timestamp as the following report Start. Unknown dates do not qualify for zero. Invalid supplied raw text still fails validation.

Layout 6 adds only this pair to layout 5; layouts 1–4 retain their existing upgrades. Old complete imports may omit Lighting, keeping only matching-date/time observations, with pre-cutoff defaults when absent. Raw exports keep the selected column's original numbers and date; blank templates always use placeholders, including Lighting x40. The worksheet retains its date plus 18 values and uses net Warehouse; new graph r31 supplies Lighting. Stored report/revision/import output is never recalculated. Current-server saves reject stale layout writers after layout 6 is stored. Keep a full private backup before code rollback; no SQL migration is required.

## JRE Air Compressor flow

From 12 November 2026 at 08:00 WIB, record cumulative Air Compressor readings in Nm³. Consumption is End minus Start for the selected daily, after-production or night period. Earlier-starting periods leave this result unused and retain their raw readings. Matching factory/date/time observations are shared; manual notes remain with their period.

Compressor electricity is the sum of New Air Compressor 1#, New Air Compressor 2#, Dryer and Cooling Tower New Air Compressor, and Air Compressor 1#, after their existing electrical ratios. Divide that sum by flow consumption to obtain kWh/Nm³. A zero electricity component is valid; all-zero electricity over positive flow gives zero. Zero, missing, unavailable or invalid flow leaves the ratio blank. A missing electricity component also leaves it blank. Other Excel columns remain available for copying.

For example, 120 + 0 + 30 + 10 kWh over 200 Nm³ gives 0.8 kWh/Nm³. This describes electricity per delivered air volume, not a certified equipment efficiency rating. Raw counters keep their decimal strings; subtraction and division use scaled integers, with the ratio rounded to six decimal places. See [Excel columns](excel-export.md).
