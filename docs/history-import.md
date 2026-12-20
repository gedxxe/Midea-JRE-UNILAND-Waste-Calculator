# Import historical consumption

Import only precomputed consumption into an explicitly selected account and date range. This history appears in Graphs. It has no start/end meter readings to use as a new report baseline.

## Prepare and review

Use the cached workbook values and verified graph worksheet mappings. Skip blank templates even if formulas sum to zero. Keep measured zero. Record a label such as 11–13 as one total from the 11th at 08:00 to the 14th at 08:00 WIB.

The private version-1 manifest contains `sourceName` (filename only), `sourceSha256` and `records`. Each record carries `plant`, `startDate`, exclusive `endDate`, worksheet values `w0…`, `sheet`, `row` and `range`. Values are finite nonnegative kWh or null. Use null for a group with a missing component. Periods within a factory cannot overlap.

## Dry run, apply and verify

1. Verify the owner and target database using the [maintenance workflow](deployment.md#database-setup). Keep the workbook and manifest outside the source tree.
2. Run integration tests in development. Apply migration 002 explicitly where required. The runtime role reads imported history via SELECT grants.
3. Run `node scripts/import-history.mjs --environment ENV --owner USER --input ../private/history.local.json`. Use `development` or `production` for `ENV`. These options select the maintenance configuration for that environment on any hosting platform. Inspect the counts and overlaps. Identical periods and existing report overlaps are skipped. Conflicting historical overlap stops the import.
4. After explicit approval, apply the reviewed plan with `--apply --expected-plan HASH`. The transaction rechecks the plan under the owner lock. The same manifest can be retried without duplicate inserts.
5. Verify the owner, source counts, saved report preservation and graph response. Later operator reports take precedence over overlaps.

The import tables retain checksums and worksheet row/range provenance. Batch removal or replacement needs a separately approved maintenance task.
