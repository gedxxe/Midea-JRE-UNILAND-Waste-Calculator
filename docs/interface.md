# Interface

What the pages do and what a change must keep. File names are in [Architecture](architecture.md#interface), rules for calculation in [Calculation](calculation.md).

## Rules for every page

- Light appearance only (`color-scheme: light`). Do not follow the system setting and do not add a dark appearance without a request of the owner.
- Every interface text has English, Chinese and Indonesian entries in `i18n/`. `scripts/check.mjs` stops missing languages, different placeholders and em dashes. Reports, equipment names, meter labels and units are not translated.
- Text is short and plain. Equipment names and readings are dark; labels, units and help are grey with enough contrast. Primary buttons have a visible text, not only an icon.
- Show blank, `-`, zero, an error and a notice as different things. Errors are red and stop a copy. A stock increase is an amber notice and does not stop it.
- Colours, icons and motion never change a value, a stored text or a copied text.
- Check a change at 320, 390 and 1440 px width, in all languages, with the keyboard, and with reduced motion. The browser console must stay empty.

## Header and pages

The header has a brand bar with logo, title, clock, language and account, and a tab bar with Daily report, Smart Meter Reading, Graphs and Historian. Quick guide, the save status and Save are at its right side. Above 960 px the tab bar stays at the top; on phones the four tabs are icons with a label and need no horizontal scrolling.

The three other pages are `<dialog class="page-view">` elements that `ui/navigation.js` opens without a modal layer, so the tabs stay usable. They slide in the direction of the tab order. Escape or **Back to Daily report** returns to the previous scroll position; browser Back goes to the previous page. The Daily report is inert while another page is open. A header menu closes when the focus leaves it.

## Daily report

- Selecting the factory and the mode changes the view, never the readings. Start and End inputs stay level when the usage of a single meter is shown below End. Hover or focus marks the whole equipment group.
- `ui/period.js` holds typed date parts until Enter or until the focus leaves the dates. Without this, typing 2026 creates periods in the years 0002, 0020 and 0202. Escape restores the dates. A date from the calendar applies at once. Focus alone is not an edit, so the first time from NTP can still fill empty dates.
- While a date is unfinished, readings and copy buttons are locked.
- The table and the totals stay hidden behind a status text until the meter configuration is loaded. The built-in layout is never shown first.
- The results column stays in view only when it fits the window (`ui/table.js`); otherwise it scrolls with the page, so **Copy report** can always be reached.
- Copy buttons write to the clipboard at once. A late fallback must not show the report of another account or period.
- **Save** sends pending changes and checks the account copy. It creates no revision. The moving rim shows a real request only. [Autosave](data.md).

## Graphs

### Choose what to see

- Select factory, reading mode and a range of report start dates, at most 366. The answer holds at most 1000 periods; a larger one is refused with `GRAPH_RANGE_TOO_LARGE`.
- The normal source is the latest autosave, also of incomplete periods. Older checkpoints stay in the Historian. Imported history is marked; a saved period with values replaces it.
- **Review periods** lists each date with its source, the reason and the related periods: incomplete, without values, or overlapping. Overlapping periods are not drawn. A period without any value never hides another one.
- A missing value breaks the line. Zero is drawn as zero. A combined period is one point with its full total and is never divided into days.
- A tank stock increase is a hollow point **+amount kg** with a note. It breaks the consumption line and never counts as consumption.
- The monthly table puts the full total of a period into the month of its start date.

### What the working view may fill in

Only the daily view of the latest autosave does this, for the display only. Nothing is stored. Both rules apply to periods of meter configuration version 0; periods of a published version keep their own values.

- A combined period is replaced by days when recorded 08:00 readings cover every day without a conflict. Otherwise the combined point stays.
- A missing gas value is taken from the shifts when After production and Night shift cover the day exactly, with equal boundary readings in the same unit and refill lists that agree. Entered manual amounts, `-` and saved values stay.

### Charts and export

- Put only variables with the same unit into one chart. The title can be changed in each language. A browser keeps up to 32 charts for each account, factory and mode.
- The Y axis starts at zero. Manual limits change only the view and are noted when they cut a value. Every period has a visible date label; on a narrow screen the chart scrolls.
- Each panel shows the chart first, then Last, Min, Max and Avg of the recorded points, then **Copy graph**, **Download** and **Configure graph**. Area fills end at gaps.
- SVG and PNG have a white background and no motion. PNG and the copied image are 4000 to 16384 px wide and marked 400 DPI. A program may shrink a pasted image.
- Hiding a series in the legend changes the view and the copied image, not the stored layout.
- Full window is an enlarged view inside the page. Escape restores it first and closes the page second.

### Presets

Default charts follow the worksheet Daily Energy Data & Graph Monitoring. In charts only, Window A means Window and Window B means Dehumidifier. A semicolon separates charts.

| Factory, department               | Variables                                                                                          |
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

Sums of the worksheet: Piping All = Piping #1 + Piping #3. Indoor Area = Indoor + Vacuum Box Indoor. Outdoor Area = Outdoor + Vacuum Box Outdoor + Outdoor Line Compressor Area. Sums and their parts can both be selected; the chart does not add its series.

### For maintainers

- `graph-data.js` reads the numbers from the stored English report and worksheet. It never calculates old readings again. It ignores the section `CHECK RAW DATA:`, because the notes repeat the utility names, and gives no value when a line appears twice.
- MWh becomes kWh for charts. Old gas units and kg have different keys. Keys of removed or renamed meters stay readable through the aliases of the [meter configuration](meter-configuration.md).
- The API returns only periods of the signed-in owner and no raw readings.

## Quick guide

The guide marks the real controls of the Daily report one after the other: factory and mode, dates, table, import, raw export and blank template, gas and Water, Next day with Clear and Undo, check and report contents, copy buttons, save status and Save, other pages.

- It scrolls and highlights. It never clicks, types or reads a reading, and it has no access to storage or the API. Back, Next and the arrow keys move; Escape or × closes and returns to the previous place. From another page it returns to the Daily report first. On a phone the card is at the bottom.
- The invitation appears until it is dismissed, once per account and browser. `midea_guide_seen_v1` holds up to 50 account ids and nothing else.
- Code, styles and texts load when the guide opens. A failed load leaves a message to try again. An account change closes it.
- `GUIDE_STEPS` in `ui/guide.js` lists the selectors of each step. When you rename, move or remove such a control, change the selectors and the text in `i18n/guide.js` in the same change. The browser test of the guide fails when a step has no visible target for a factory and mode. `GUIDE_VISUAL_AUDIT=1` saves a picture of each step.

## Welcome and sign-in

- **Sign in** opens the form with a circle, **Back to welcome** reverses it. Both sides are inert during the motion, and an interrupted motion ends at its target. The blank template can be opened without an account.
- The work area opens only after sign-in and a required password change. No animation may delay the request or show account data before that. A sign-out clears private content first.
- The form stands beside the greeting and below it on narrow screens. One of 50 greetings is chosen at page load and stays during typing, a language change and Back. `midea_signin_greeting` stores only its key.
- The title area is empty until the title effect starts. After three seconds, or when the effect fails, the plain title appears. Screen readers get the heading at once.
- The effects for title, background, button and glass load independently and have a plain fallback. They stop when hidden, covered, paused or left, and release their WebGL context. Limits: the background draws at most 1200 x 720 pixels, title and button at most 1.5 pixels per CSS pixel.
- Fonts are Inter Variable and Overused Grotesk from this site. Chinese and emoji use device fonts. The adapted effects are React Bits code; keep the notices in `asset/licenses/` and [THIRD_PARTY_NOTICES](../THIRD_PARTY_NOTICES.md).

## Motion

Motion supports orientation and never carries information. It stops for `prefers-reduced-motion`, in a hidden tab, and with these attributes:

| Switch                                              | Area                                          |
| --------------------------------------------------- | --------------------------------------------- |
| `data-panel-motion="off"` on `#application-surface` | Signed-in pages, clock digits, gauge, buttons |
| `data-graph-motion="off"` on `<html>`               | Opening of the charts                         |
| `data-motion="off"` on `#welcome-hero`              | Welcome and sign-in                           |

- Animate a change once and stop. Move only `transform` and `opacity` where possible. No blur on table cells and no endless loop in the work area, except the title shine and the waiting signs.
- Animated digits (`ui/counter.js`) are hidden from screen readers and lie over the real text, which can be selected. They get the finished text and never format a number. A change of account, factory or period, a new sign and a large clock correction appear at once.
- Show the final value exactly as the text says, for the gauge as well.
- Check motion with pictures taken while motion is on. Tests with reduced motion do not prove it.

## Tests

Browser tests are in `tests/browser/`; run one file with `npx playwright test tests/browser/<file>`. A change needs the tests of its subject for desktop and mobile. For welcome and sign-in, cover 320 px width, short landscape, all languages, focus, the required password change and blocked effects. Use mock accounts and synthetic readings for pictures.
