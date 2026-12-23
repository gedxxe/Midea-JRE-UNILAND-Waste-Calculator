# Figures

Each figure is a LaTeX source `<name>.tex` and its built `<name>.svg`. Letters are stored as paths, so the image looks the same everywhere, and the background is white, so it is readable in a dark theme. `style.tex` holds the page widths, fonts, line widths and arrow styles.

| File                  | Width          | Content                                                |
| --------------------- | -------------- | ------------------------------------------------------ |
| `architecture.svg`    | page, 7.16 in  | Browser, API functions, database, devices and hosting  |
| `reading-flow.svg`    | page           | A reading from entry to report, Excel row and graphs   |
| `autosave.svg`        | column, 3.5 in | Merge of the three copies and the stop at Review sync  |
| `net-consumption.svg` | page           | JRE meters deducted from other equipment, with factors |
| `periods.svg`         | column         | Recording periods, shared readings and gas refills     |
| `iot-paths.svg`       | page           | Meter data over Wi-Fi and over LoRa                    |

## Captions

Use the caption as text below the image and the `<title>` of the file as `alt` text. Example from a file in `docs/`: `![System architecture](figures/architecture.svg)`.

- **`architecture`**: System architecture. The page files and all functions in `api/` share one HTTPS origin. The arrowheads show the direction of the data and the line styles show the channel. Account data needs a session cookie; the page files, `auth` sign-in and `time` do not. SQL uses TLS unless the database is on the same machine. Browser and server use the same calculation modules, so the server calculates the results that it stores. Device tables are separate from readings and reports. Admins manage Gateways at `/api/iot-gateways`, which the `iot-gateway` function also serves.
- **`reading-flow`**: Path of a reading. $R$ is a cumulative reading and $k_i$ the factor of meter $i$; deductions are in `net-consumption`. Autosave also stores incomplete readings, but a report or Excel row can be copied only when the period is valid. **Save** sends pending edits and verifies the same account copy. Historian also shows older checkpoints, which never change.
- **`autosave`**: Merge of an autosave. $B$, $T$ and $A$ are compared field by field, for each factory, mode and period. Blue shows every way to Review sync. Two more cases stop there: a refill list changed on both sides, and an R32 unit changed against a new account reading. A slot without a date and without readings takes $A$. If another device moved the slot to a different period, the edits of this tab go into their own period.
- **`net-consumption`**: Net consumption of JRE equipment in the built-in configuration (version 0). $k$ is the meter factor and $R$ the cumulative reading; all results are in kWh. The Outdoor meter 3 deduction is 0 with a notice when its readings are missing or unavailable. For every other deducted meter a missing reading gives no result. For periods that start before 25 October 2026, Warehouse Lighting counts as 0. Source: `schema.js`.
- **`periods`**: Recording periods on one time axis in WIB. The shift times are the normal ones; the actual times are entered. $S$ is the tank stock at a reading and $r$ the added amount of a refill (stock after minus stock before). Electricity, Water, T1 to T4 and JRE Air Compressor flow share their boundary readings in the same way. Refills and manual totals belong to one period. The position of a refill on the bar has no meaning except its order.
- **`iot-paths`**: Paths of the meter data. The same function checks and stores the events of both paths, and the card and event number identify an event, so a repeat is not stored twice. A live sample has no event number: a newer sample replaces it. Live samples are sent only while the page is open. Hourly gas consumption is the difference of two consecutive hourly totals. What a Client and a Gateway send and keep is in [the contract](../iot/WEBSITE_CONTRACT_V0_2_0.md). None of these data enter the operator reports.

## Build

Needs Node.js, `latex` with TikZ, `standalone`, `mathptmx` and Latin Modern, and `dvisvgm` (MiKTeX or TeX Live). There is no npm dependency, and the website build does not use this folder.

```sh
node docs/figures/build.mjs           # all figures
node docs/figures/build.mjs periods   # one figure
```

Expected result: one line with the size for each figure. A LaTeX error, a missing `% Title:` or `% Desc:` line, or an SVG above 120 KB stops that figure with an error and exit code 1. Intermediate files go to a temporary folder and are deleted.

## Change a figure

1. Take the facts from the code. Update `% Title:` and `% Desc:` in the source and the caption above.
2. Keep one idea in each figure, 8 pt text, black lines and the one accent colour `accent`. Give each arrow style one meaning.
3. Build, open the SVG in a browser at its own size and check that no label touches a line or another label.
4. Commit the source and the SVG together.
