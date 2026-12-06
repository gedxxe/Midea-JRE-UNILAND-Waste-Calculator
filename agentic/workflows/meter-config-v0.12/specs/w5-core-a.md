<!-- Historical worker spec as sent by the coordinator. Kept as a template and audit trail. -->

ROLE: W5, slice S-CORE-A (pure configuration model + golden baseline) of the configurable power-meter redesign. This slice is the foundation every other slice depends on: correctness over speed.

READ, in order, fully:

1. agentic/workflows/meter-config-v0.12/contract.md
2. The approved design: `git show origin/feat/mc-design:docs/meter-config-design.md` (sections 2, 3, 4, 7, 8 are yours).
3. agentic/workflows/meter-config-v0.12/amendments.md (binding; A7 defines your exact scope).
4. AGENTS.md "Calculation rules to preserve", docs/meter-rules.md, schema.js, meter-activation.js, meter-layout.js, engine.js, excel-row.js, worksheet.js, graph-schema.js, raw-export.js.

Branch `feat/mc-core-a` from origin/codex/v0.12.0-alpha. PR into codex/v0.12.0-alpha. Do not merge. No version bump.

STEP 1 (commit this FIRST, before writing any model code): golden baseline from the UNCHANGED code. Write tests/meter-config-golden.test.mjs + tests/fixtures/meter-config-golden/*.json capturing, with synthetic readings only, the exact current outputs for: both factories x Daily / After Production / Night x legacy layouts (JRE 1-8 incl. unmarked, UNILAND 1-4 incl. unmarked): canonical report text, worksheet row, Excel row cells (every column incl. blanks/separators), electricity-only raw export, full raw export, blank templates (public and signed-in variants), graph values/keys extraction, plus the deduction/floor/activation/inactive cases listed in design §8. Record the base sha in a manifest. Generate expected values by RUNNING THE CURRENT CODE, never by hand and never with new code. The test must pass on the unchanged base. Commit: "Capture meter-config golden baseline".
STEP 2: meter-config.js (pure, no DOM, no network, shared browser/server) exporting:
buildBuiltinMeterConfig(factory) -> version-0 document per design §3 (deterministic ids FACTORY:rN / FACTORY:rN:mK, factors as exact decimal strings, units incl. MWh/Mwh/KWh literal spelling, report numbering/display names, rules by id, Excel descriptors per A3/A4, worksheet operands, graph metric descriptors/departments/aliases).
canonicalMeterConfig(document) -> canonical JSON string; meterConfigHash(document) -> sha256 hex (use a pure-JS or WebCrypto-free implementation that works identically in Node and browser; if the repo already has one, reuse it).
createMeterConfigResolver(catalog) -> { resolve(factory, startWIB), get(factory, version) } per design §4 (inclusive boundary, WIB instant comparison, v0 when none).
validateMeterConfig(candidate, { head, history, nowWIB }) -> { document, issues, warnings, diff } implementing EVERY rule of design §7 plus A2 floor and A4 Excel rules. Issues carry stable codes (e.g. FACTOR_FORMAT, NAME_DUPLICATE, ARCHIVE_BREAKS_RULE, EXCEL_COLUMN_DUPLICATE, EFFECTIVE_NOT_AFTER_LATEST, EFFECTIVE_BEFORE_FLOOR, LOCKED_RULE_CHANGED, ...) and a path.
remapMeterDraft(draft, sourceConfig, targetConfig) -> new draft (never mutates input) per design §2 steps 1-4, keeping archived values in hidden slots, '' vs '-' vs exact decimal strings verbatim.
publicMeterConfigProjection(document) -> projection with NO notes key at any depth (A2).
meter-config-seed.js may hold the generator internals if meter-config.js gets too large.
STEP 3 tests (node test runner, existing style):

- golden: buildBuiltinMeterConfig for both factories round-trips to the CURRENT schema behaviour: feed the v0 document through a tiny reference adapter inside the test that reconstructs the legacy row/factor/rule view and assert deep equality with today's PLANT_SCHEMAS/EXCEL_LAYOUTS/graph-schema values (this proves the seed is lossless without changing consumers).
- ids unique, deterministic across runs, survive reorder/rename in a positive version.
- resolver boundaries (16:59 vs 17:00, inclusive, UTC vs WIB, combined periods use start).
- validator: one test per issue code + happy paths for add equipment, add meter, rename, notes, Direct/xN (x40, x1000, x0.16), reorder, archive/restore, Excel move/blank/separator.
- remap: the two worked examples in design §2 exactly, plus reorder-only, add-only, archive-then-restore.
- publicMeterConfigProjection: recursive no-notes assertion on both factories.
  Rules: change NO existing consumer file (schema.js, engine.js, etc. stay byte-identical; A7). Add meter-config.js and meter-config-seed.js to scripts/assets.mjs only if needed for the browser later; if you add them, note the measured byte increase. npm ci; npm run verify PASS (all old tests + yours). No DB. No secrets. Handover at ~5%: HANDOFF-core-a.md (untracked) + worker_done partial.
  DELIVERABLE: worker_done with PR URL, head sha, exported signatures, issue code list, test counts (pass/fail), and any place where the design was ambiguous and how you decided.
