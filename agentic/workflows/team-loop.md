# Team loop

How one feature moves from the owner's message to production.

```text
owner request
  -> auditor: contract (requirements, invariants, data model)          agentic/workflows/<feature>/contract.md
  -> worker W1 (architect, read-only): inventory + design doc           docs/<feature>-design.md on a design branch
  -> auditor: audit design, write amendments, split slices              agentic/workflows/<feature>/amendments.md
  -> workers in parallel, one slice each, exclusive files               feat/<slice> -> integration branch
       golden/regression baseline captured from unchanged code FIRST
  -> auditor: audit diff + screenshots, send fixes, merge on green
  -> integration branch: version bump, docs, full gates, PR -> main
  -> auditor: merge on green, verify production build-info
  -> owner approval: production migration, then feature flag
```

## Rules of thumb

- Independent small fixes (for example a UI bug) go straight to `main` as their own patch release; do not hold them in the integration branch.
- Slices that depend on an unmerged slice merge that branch into their own branch first and say so in the PR; the coordinator merges in dependency order.
- No version bump on slice branches.
- Every worker spec includes: read list, base branch, PR target, exclusive files, interfaces to provide/consume, numbered requirements, evidence list, "do not poll CI", handover rule.
- The coordinator never merges unaudited work and never claims success without reading the result.
- End of session: update [current-state.md](current-state.md).
