# Tank gas and Water

## Record stock and refills

1. Choose the factory and period, then enable tank calculation for each gas used. Enter raw start and end stock in the meter's unit. Leave missing readings blank and use `-` for an unavailable observation.
2. Enter before/after stock for each refill in order, up to ten per gas. Untimed refills belong to the selected period. A daily report needs the events from both shifts to agree with any bundled shift output. Use an empty event list when there was no refill.
3. For R32 in mm, enter temperature at every observed point, including refills. JRE R32 defaults to direct kg. Clear a populated reading before changing its unit. Older mm observations keep their unit and temperature. UNILAND R32 continues to use mm and temperature.
4. Review the result. The engine converts each observation to kg where needed, then uses initial stock + refill gains − final stock. Direct kg accepts measured zero. Legacy table bounds are listed below. Stock increases appear as **+amount kg** with a check note. Check readings, missed refills and temperatures before reporting. Invalid ranges, incomplete refills or decreasing refill stock block finished-report copying.

Turning tank calculation off restores its period-owned manual utility amount. Water uses cumulative m³ readings. UNILAND Air Compressor and R454B stay manual. **Next day** can carry final stock and temperature into the new start and clears refills. **Undo** restores the old period.

## Saved formats

JRE direct stock uses `jre-2026-11-r32-kg-v2`; older unitless editable records load as mm with their original readings. Checkpoints retain the recorded units, numbers, temperatures, refills and calibration. Migration 008 protects the new format against older writers. Only app-defined calibration estimates are produced. Verify the instrument and supplier limits independently.

## Reference data and provenance

JRE source: the user-supplied R32 O2 N2 and LPG Calculator workbook, inspected on 2026-09-25, including all 12 hidden reference, engine and guide sheets. Calibration ID: jre-2026-09-v1. gas-tables.js contains only numeric level/mass calibration points, not workbook example inputs, operating history, workbook files or private file paths.

| Gas      | Input range                       | Source cells                                           | Method                                                           |
| -------- | --------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------- |
| LPG      | 1–100 %                           | LPG Reference Data 液化气原始数据 B8:B107 and D8:D107  | Linear interpolation of adjacent mass values                     |
| Oxygen   | 10–4220 mmWC (source label mmH₂O) | O2 Reference Data 氧气原始数据 B8:B429 and D8:D429     | Linear interpolation of source Total kg                          |
| Nitrogen | 10–3060 mmH₂O                     | N2 Reference Data 氮气原始数据 B8:B313 and D8:D313     | Linear interpolation of source Total kg                          |
| R32      | 50–6967 mm; -20–50 °C             | R32 Reference Data R32原始数据 B8:B147, D7:K7, D8:K147 | Bilinear interpolation of original mass by level and temperature |

R32 temperature nodes: -20, -10, 0, 10, 20, 30, 40, 50 °C. Fractional values such as 33.5 °C are valid. The engine uses original mass values, not density multiplied by rounded volume. O2 and N2 follow the workbook's fixed vessel conditions and Total kg, including gas and liquid, without introducing additional pressure or temperature corrections.

LPG follows the workbook's corrected working table. Its notes identify corrections at 52% volume, 56% mass and 97% volume. Only mass is needed here; the corrected 56% value is 9709.98 kg. The supplier filename/capacity labels disagree, so table limits are calculation bounds, not approved filling limits. The original supplier PDFs were not independently supplied or checked in this task. Reference estimates inherit the workbook's assumptions and rounding.

The Gas And Water Consumption workbook supplies the Before Work, Before Refill, After Refill and After Work structure. Only its layout and formula relationships are used. Operational records are not imported into source control.

## UNILAND calibration

Source: the user-supplied UNILAND R32 O2 N2 and LPG Calculator workbook, inspected 2026-10-09. Read all four calculators and all 12 hidden reference/engine/guide sheets without changing the source workbook. Calibration ID: uniland-2026-10-v1.

| Gas      | Input range                 | Source cells                                           | Method                                             |
| -------- | --------------------------- | ------------------------------------------------------ | -------------------------------------------------- |
| LPG      | 1–100 %                     | LPG Reference Data 液化气原始数据 B8:B107, D8:D107     | Adjacent printed mass values, linear interpolation |
| Oxygen   | 10–4320 mmWC (source mmH₂O) | O2 Reference Data 氧气原始数据 B8:B439, D8:D439        | Adjacent Total kg, linear interpolation            |
| Nitrogen | 10–3060 mmH₂O               | N2 Reference Data 氮气原始数据 B8:B313, D8:D313        | Adjacent Total kg, linear interpolation            |
| R32      | 50–6967 mm; -20–50 °C       | R32 Reference Data R32原始数据 B8:B147, D7:K7, D8:K147 | Original mass, bilinear interpolation              |

The hidden engines validate these ranges, use MATCH/INDEX to select neighboring points, and interpolate mass in C20. Their upper-bound bracket is capped at the penultimate point. All R32 mass and temperature nodes are identical to the supplied JRE table, so that data is shared; LPG/O2/N2 mass tables are separate. No density, volume or pressure correction is added.

Source inconsistencies: the O2 guide still mentions 4220 in one quick-start note, but its engine C7 and full reference table both end at 4320. Use 4320. The LPG guide explicitly states that the printed density/capacity disagree with its liter/kg columns. Follow D8:D107 unchanged, as the engine does, rather than recomputing kg from liters or applying JRE corrections. The 100% node is 9470.59 kg. These bounds are calculation ranges, not approved filling limits. Supplier PDFs were not independently supplied or verified here. The N2 liquid-volume header differs from the guide; this feature uses only its Total kg column.

UNILAND manual gas indices remain LPG 0, Oxygen 2, Nitrogen 3 and R32 5, preserving existing drafts. When tank calculation is enabled, the UI and report use Kg for that gas; otherwise the original manual value and unit remain. Water has its own cumulative-reading section below gas. Air Compressor and existing manual R454B fields remain within gas; Daily utilities is removed. New R454B conversion and JRE support are deferred pending a datasheet. Historical snapshots are never rewritten. Graphs add kg0/kg2/kg3/kg5 series and keep u0/u2/u3 in their previous units. A saved value never crosses units automatically.
