# Copy a Daily Monitoring row

1. Select the factory and active recording mode. **Excel row** uses that period even when the text report includes a bundle.
2. Review the row and paste into an empty, unmerged destination on the matching date. Check the column against header row 3. Excel keeps its formatting and replaces the cells you paste over.
3. When the clipboard is unavailable, copy the selected tab-separated text manually. Keep the empty cells so later values stay aligned.

| Factory | First column | Last column | Cells | Blank separator |
| ------- | ------------ | ----------- | ----- | --------------- |
| JRE     | E            | BA          | 49    | AR              |
| UNILAND | BE           | CV          | 44    | CO              |

The row carries values only. A measured zero is 0, an unavailable result is `-` and an unknown optional value is empty. A measured stock gain retains negative numeric consumption in Excel. The factory report displays the same gain as **+amount kg**. Notes and formula text stay outside the row.

## Mapping

The table above shows the built-in version. If your period uses a published mapping, use the range shown next to **Excel row** and paste into its first column.

To match a revised workbook, the power engineer can open **Meter configuration → Excel column mapping** and edit the letter beside a source. Press Enter or leave the field to apply the edit. Press Escape to cancel an edit. An occupied destination swaps with the source. A gap fills with empty cells, and unused, unnamed blanks at either edge are trimmed. Named blanks move with their labels. Use **Start column** to shift every column together. Select a letter chip to jump to its row.

Check the changed positions in **Review and submit** before publishing. The new mapping applies to periods starting at or after the version's effective time.

JRE E:H are T1-T4 consumption. I is the signed sub-meter-minus-main gap; J is the sub-meter sum. K:AQ contain the equipment rows and two compressor performance columns in the workbook order, using current net deductions, including Building 2, Building 3, Piping 1, Structural and Warehouse. AB is cumulative-flow consumption in Nm³ and AC is compressor electricity/flow in kWh/Nm³. They follow New Air Compressor 1#, New Air Compressor 2#, Dryer and Cooling Tower New Air Compressor, and Air Compressor 1# (X:AA). AR stays empty; AS:AV are LPG/Oxygen/Nitrogen/R32 kg. AW:AZ Helium have no current source and stay empty. BA is Water m³. UNILAND still starts at BE.

UNILAND BE:CN contain individual equipment and Trafo values in workbook order. Building/Trafo quantities keep MWh; the other equipment keep kWh. BE is Indoor alone, BG Outdoor alone and BH Heat Exchanger alone; Vacuum boxes, line compressor and Piping have separate columns. BF Jaringan Indoor, BJ DP External A, BO Server Room and CJ Spot Welding remain blank. No mapping is inferred for 10HP Lab (2); it is not substituted for Spot Welding. CP is manual Air Compressor, CQ Nitrogen, CR Oxygen, CS LPG, CT Water, CU manual R454B (the reference header says R45) and CV R32.

The built-in map lives in excel-row.js. New equipment without a confirmed target is listed for review rather than appended to the clipboard and shifting the range.

## Air Compressor, gas and Water

JRE flow applies to periods starting on or after 12 November 2026 at 08:00 WIB. It uses cumulative End minus Start in Nm³. The ratio is the sum of the four named compressor electricity consumptions, after their existing ratios, divided by that flow. Zero electricity is valid. If flow is zero, missing, invalid or unavailable, or a required electricity component is missing, the ratio is blank. Other worksheet cells remain copyable. Earlier periods leave both new columns blank; raw readings and old saved output are retained.

JRE tank gas uses the existing signed kg result at its six-decimal display precision. Existing manual JRE values are already kg. UNILAND tank gas uses raw Start + sum(After refill - Before refill) - End, at the same six-place reading precision. Nitrogen is mmH2O, Oxygen mmWC, LPG percent and R32 mm. This is a raw reading balance; there is no additional mass, volume or temperature conversion. The existing tank validation and canonical kg reports remain unchanged.

Disabled tank calculations use their period-owned manual totals: UNILAND LPG Nm3, Air Compressor Nm3, Oxygen mmWC, Nitrogen mmH2O, R32/R454B as entered for the reference raw columns. No R454B conversion is added. Water uses active-period cumulative m3 difference, or retained legacy consumption where raw readings are absent.

A measured stock increase is negative numeric consumption in Excel, with a visible notice. The factory report retains its existing +amount stock-increase label. Unknown optional fields stay empty, genuine zero stays 0 and unavailable results use -. Notes and raw user text are never copied as formulas.
