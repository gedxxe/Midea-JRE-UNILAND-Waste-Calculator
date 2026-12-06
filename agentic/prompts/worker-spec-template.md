# Worker spec template

Copy, fill every field, save to a file and pass it with `--spec-file`. Be literal: the worker does exactly what is written.

```markdown
ROLE: <worker name>, slice <SLICE-ID> of <feature>. <One sentence on why this slice matters.>

READ FIRST, fully, in order:

1. agentic/workflows/<feature>/contract.md (and amendments.md if present)
2. <design doc and the sections that are yours>
3. AGENTS.md sections: <names>
4. <source files to understand before editing>

BASE AND TARGET:

- Branch `<feat/slice>` from `origin/<base>`. <Merge origin/<other-slice> first if needed and say so in the PR.>
- PR into `<integration branch or main>`. Do not merge. No version bump.

EXCLUSIVE FILES (edit only these):

- <list>

Do NOT touch: <list>

PROVIDE / CONSUME:

- Provide: <exact function signatures, routes, payload shapes>
- Consume: <interfaces from other slices, with file paths>

REQUIREMENTS (numbered, testable):

1. ...

EVIDENCE (all mandatory):

- npm ci; npm run verify (paste PASS lines)
- npm run test:integration on a disposable development DB (never production)
- Targeted Playwright specs, desktop + mobile; screenshots saved outside the repo; report paths
- <slice-specific proof, for example golden suite byte-identical>

RULES: no secrets in output, no production, no force push, no amend after push. Do not poll CI: push, report, end the turn.
HANDOVER: at ~5% quota write HANDOFF-<slice>.md (untracked) from agentic/prompts/handoff-template.md and send worker_done partial.
DELIVERABLE: worker_done with PR URL, head SHA, file list, interfaces, PASS lines, screenshot paths, open risks.
```
