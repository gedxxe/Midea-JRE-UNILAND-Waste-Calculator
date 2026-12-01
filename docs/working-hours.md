# Recording periods

| Mode             | Bounds in WIB                                        |
| ---------------- | ---------------------------------------------------- |
| 24 HOURS         | 08:00 to the next 08:00                              |
| AFTER PRODUCTION | Morning to evening, normally 08:00 to 17:00          |
| NIGHT SHIFT      | Evening to the next morning, normally 17:00 to 08:00 |

## Record and copy

1. Select the factory and mode before entering readings. Use the actual times for shifts. The report uses the start date. A combined daily period keeps one total and its date range.
2. Record electricity, tank gas, Water and applicable manual utilities for the period. Untimed refills and manual totals belong to that period. Enter both shifts' refills in order for a daily tank report. [Tank workflow](gas.md).
3. Select the report contents. Copy one period, 24 HOURS plus AFTER PRODUCTION, or all three. A bundle needs compatible observations from the same 24 hours. **Copy combined** also requires matching periods for both factories. **Excel row** uses the active recording period. [Excel mapping](excel-export.md).
4. Save verifies the active period and pending drafts. Use **Next day** to carry the recorded next-morning observations into the next period. The new endpoint, refill list and manual totals start empty. **Undo** restores the previous workspace.

## Resolve mismatched readings

The same factory and exact date/time can share observed electricity, JRE T1–T4, gas stock and Water. Gas temperatures follow their measurement. Conflicting old values remain visible until you correct the intended cell. Each period needs its own tank selection. Confirmations, manual totals and refill lists belong to their own period.

Migrations 005 and 006 keep daily and Night documents separate even when dates match, and protect shift utilities from older writers. Existing mode IDs are `workingHours` and `nightShift`. Historian keeps stored output and revision history. [Account setup](accounts.md) · [Rollback](releases.md).
