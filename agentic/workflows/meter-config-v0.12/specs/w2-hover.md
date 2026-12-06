<!-- Historical worker spec as sent by the coordinator. Kept as a template and audit trail. -->

ROLE: W2, fix one UI bug in the signed-in reading table, ship it as v0.11.72-alpha to main. Small, surgical, fully verified.

Repo: gedxxe/Midea-JRE-UNILAND-Waste-Calculator. Branch `codex/v0.11.72-alpha` from origin/main (8cb355b, v0.11.71). Read AGENTS.md sections "Verification and release work" and the workspace.css notes first.

BUG (owner screenshot, JRE 24 HOURS table, rows "Utility Area" (Meter 1 x1000, Meter 2 x40) and the row above): hovering an equipment that has several meters highlights only PART of the equipment group: the meter sub-rows get a highlight band that stops at the Meter/ratio + Start + End columns, while the Equipment cell (left, rowspanned) and the Equipment total cell (right) do not, and the band looks cut in half between meters. Owner: "the hover highlight animation is broken".

REQUIRED BEHAVIOUR:

1. Hovering (pointer) anywhere inside one equipment group highlights the WHOLE group as one continuous block: equipment number/name cell, every meter row (label, ratio, start input, end input, usage line), and the equipment total cell, edge to edge across all columns, with no gap or seam between meter rows and no partial band.
2. The same visual applies on keyboard focus inside the group (:focus-within) so keyboard users get it too.
3. Smooth: background/box-shadow transition ~160-200 ms ease-out in and out, no layout shift, no flicker when moving between meters of the same group, no highlight leaking to the neighbouring group. Respect prefers-reduced-motion and data-panel-motion="off" (instant change).
4. Keep reading inputs, validation colours (error/warning/amber attention), sticky headers, and the mobile stacked layout (pseudo-labels) intact. Check both factories, all three modes (24 HOURS, AFTER PRODUCTION, NIGHT SHIFT), single-meter and multi-meter equipment, rows with individual usage lines.
   Find how the table is built (ui/table.js, workspace.css, style.css) and fix the root cause (likely hover applied per <tr> while the equipment and total cells use rowspan on the first <tr>; fix with a group wrapper such as one <tbody> per equipment, or a data-group attribute + CSS :has(), whichever is cleanest and robust; prefer CSS-only if possible). Do not change data, calculations, report output or accessibility semantics (table header associations must stay valid; if you introduce tbody per group, verify screen-reader row/column headers still work).

EVIDENCE (mandatory):

- Playwright before/after screenshots while hovering the second meter of "Utility Area" and of a single-meter row, desktop 1440x900 and mobile 390x844, saved under test-results or a folder you name (do not commit them). Report the paths.
- A browser regression test in the existing e2e suite asserting that hovering meter 2 of a multi-meter equipment gives the equipment-name cell and the total cell the same computed highlight as the hovered row, and that the neighbouring equipment stays unhighlighted.
- npm ci; npm run verify (PASS); npm run test:e2e for the table/workspace specs you touched (PASS). Integration DB tests are not needed (no server change).
  RELEASE: bump to 0.11.72-alpha (package.json, package-lock.json, AGENTS.md "Current development milestone" line, CHANGELOG entry in the existing style, README version labels if the source check requires them). Commit, push, PR into main. Wait for the Quality gate (`gh pr checks <n> --watch --interval 60`). If every check passes on your exact head, merge with `gh pr merge <n> --merge --match-head-commit <sha>` (owner authorised merging green PRs), then confirm https://midea-jre.vercel.app/build-info.json shows 0.11.72-alpha. If CI fails, read the failed log, fix the real cause, never weaken tests.
  Rules: no force push, no amend after push, no secrets, no production DB. Handover at ~5% quota: write HANDOFF-hover.md (untracked) and worker_done partial.
  DELIVERABLE: worker_done with root cause (file:line), the diff summary, screenshot paths, test PASS lines, PR/merge/deploy evidence.
