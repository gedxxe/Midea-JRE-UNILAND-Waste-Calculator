# Quick guide

Open **Quick guide** in the tab bar. The guide dims the page and highlights the real controls one at a time, with a short card beside them:

1. Factory and reading mode
2. Dates
3. Meter readings table
4. Import readings
5. Export Raw Table Data and Blank reading template
6. Gas, Water and Air Compressor
7. Next day, Clear and Undo change
8. Check data and Report contents
9. Copy report, Copy combined and Copy Excel row
10. Save status and Save
11. Smart Meter Reading, Graphs and Historian

Use Back and Next, or the left and right arrow keys. Escape or × closes the guide and returns to where you were on the page. The guide scrolls the page to each control but never clicks, types or changes a reading. On a phone the card sits at the bottom of the screen and the control is scrolled above it. Opening the guide from another page returns to the Daily report first.

The invitation stays dismissed for this account in this browser. You can still open the guide from the tab bar. Reduced motion moves the highlight without easing. Guide text follows the selected language.

## Maintainer checks

Each step lists CSS selectors of existing controls in `GUIDE_STEPS` (`ui/guide.js`). When a step's control is renamed, moved or removed, update its selectors and its text in `i18n/guide.js` in all three languages. `tests/browser/guide.spec.js` fails when any step has no visible target for JRE or UNILAND in any reading mode, when the highlight does not surround the control, or when the card covers it.

Guide code, styles and translations load on demand. A failed load leaves a retry message. `midea_guide_seen_v1` keeps up to 50 account UUIDs in localStorage for invitation dismissal. It carries no readings, usernames, credentials or saved progress.

Run `tests/browser/guide.spec.js` in desktop and mobile Chromium to check targets, focus, shortcuts, language switching, short screens, load failure and account changes. Account changes close the guide and invalidate pending loads. Set `GUIDE_VISUAL_AUDIT=1` to save a screenshot of every step.
