# Reproduce a saved-reading issue

1. Record the build identity and reproduce with synthetic inputs. Capture the factory, mode and period shape without copying operational readings.
2. Check the sync pill and the server acknowledgment. Compare the exact sent workspace and period versions. PostgreSQL JSONB can reorder object keys. Array order, reading strings and missing fields are significant.
3. Check recovery by failing the local storage write or losing the save response. The tab stores content with its recovery metadata. A stale or partial acknowledgment must leave pending work recoverable.
4. If a copy finishes after an edit or account switch, verify that its delayed callback cannot replace the current preview. Once sent to the operating system, a clipboard write can already be committed.
5. For an input-boundary issue, compare the exact normalized digits before JavaScript Number conversion. Keep explicit zero, unavailable and blank distinct.

The original fixes and other operator decisions are recorded in [CHANGELOG](../CHANGELOG.md) and [AGENTS](../AGENTS.md). Run source, unit, integration and targeted desktop/mobile checks before releasing.
