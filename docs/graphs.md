# Energy graphs

## Choose a view

- Select the factory, recording mode and report date range. The range uses report start dates. Refresh for changes saved on another device.
- Choose working copies for current account-confirmed values or checkpoints for stored historical output. Daily imported Excel history stays identifiable. Check **Review periods** for missing, incomplete or overlapping sources.
- In a working daily view, compatible recorded daily meter observations can replace a combined slot only when they cover it fully. Gas projection needs an exact, compatible full-day shift partition. A conflicting or incomplete source keeps its diagnostic. Combined totals are never divided into daily estimates.
- Zero is plotted as zero. Missing data breaks the line. Tank gains display as hollow **+amount kg** points with a note, separate from consumption. Raw gas/Water information remains private to the working copy.

## Set up charts and exports

Choose variables with the same unit. Default groups follow the supplied Daily Energy Data & Graph Monitoring worksheet. For charts, Window A means Window and Window B means Dehumidifier. Change the title in the active language. Keep up to 32 layouts per factory per browser, separated by account and mode.

Open the monthly table for grouped totals or expand the data table for period values. Use Auto for a zero-based Y axis, or enter bounds for visual comparison. Bounds leave source tables untouched. SVG preserves vector output. PNG and Copy graph produce at least 4000 pixels wide up to 16384 pixels with 400 DPI metadata. A destination may resize a pasted copy. Scroll horizontally on narrow screens to read every period label.

## Maintainer notes

The private API accepts at most 366 start dates or 1000 rows. Imported overlap yields to saved input; overlapping saved periods are flagged and excluded from plots. Shift views exclude daily imports. `graph-data.js` extracts canonical labels and units from stored output. MWh is converted to kWh for chart display. Legacy gas units and kg use distinct keys. Configuration uses local `midea_graph_layout_v2_` keys and can read old v1 preferences.

## Preset mapping

| Factory / department              | Charts and variables                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------- |
| JRE, Branch 1 / 一厂              | Outdoor + Window A + Window B + Heat Exchanger; Indoor + Piping All                                |
| JRE, Injection Molding / 注塑     | Injection Molding; Crusher Machine + Cooling Tower Injection                                       |
| JRE, Quality / 品质部             | Control Room + New Laboratory; Structural Laboratory; IQC & OQC                                    |
| JRE, Logistics / 物流部           | Warehouse + Charging Forklift                                                                      |
| JRE, Administration / 行政部      | Office                                                                                             |
| UNILAND, Branch 2 / 二厂          | Outdoor Area; Indoor Area + HE & Piping                                                            |
| UNILAND, Injection Molding / 注塑 | Injection Molding; Machine Stamping                                                                |
| UNILAND, Quality / 品质部         | PCB Trial Line; 10HP Enthalpy Lab + 20HP Climate Chamber + OQC Testing Room B + IQC Testing Room B |
| UNILAND, Logistics / 物流部       | Charger Forklift Area                                                                              |

Semicolons separate charts. Worksheet columns define grouped values: JRE Piping All = Piping #1 + Piping #3; UNILAND Indoor Area = Indoor + Vacuum Box Indoor; Outdoor Area = Outdoor + Vacuum Box Outdoor + Outdoor Line Compressor Area. Grouped and component series are both selectable, so a custom selection may intentionally include both. Graphs do not add selected series into a new total.
