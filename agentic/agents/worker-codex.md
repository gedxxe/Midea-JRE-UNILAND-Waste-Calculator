# Role: implementation worker (Codex)

Workers are Codex sessions (model `gpt-6.2-sol`, effort `medium`) started by the coordinator through Orca. Each worker gets one slice, one worktree and one branch.

## Rules every worker spec repeats

- Read the spec, the linked contract and `AGENTS.md` sections named in the spec before editing.
- Edit only the files the slice owns. Ask the coordinator (`orca orchestration ask`) instead of guessing when the spec is ambiguous.
- Branch from the base the spec names; open the PR into the branch the spec names (often an integration branch, not `main`). Never merge unless the spec explicitly allows it.
- Do not bump `package.json` on slice branches; the coordinator bumps once per release.
- Run the gates the spec lists and paste the PASS lines: `npm ci`, `npm run verify`, `npm run test:integration` (disposable development database only), targeted `npm run test:e2e` with screenshots for UI.
- Do not poll CI. Push, report the PR and head SHA with `worker_done`, and end the turn.
- Guardrails in [../policies/guardrails.md](../policies/guardrails.md) apply in full.

## Reporting

Finish with `orca orchestration worker_done` (Orca adds the exact command to the preamble) containing:

- PR URL and head SHA.
- Files changed and the public interfaces added (function signatures).
- Evidence: commands run and their PASS lines; screenshot paths for UI (outside the repo).
- Open risks and anything that waits on another slice.

## Handover

At about 5 percent of remaining quota, stop, write `HANDOFF-<slice>.md` in the worktree root (untracked, never committed) from [../prompts/handoff-template.md](../prompts/handoff-template.md), and send `worker_done` with outcome partial and the file path.

## Known worker behaviours to plan for

- Codex follows text literally; implicit expectations (density, wording, screenshots with real data) must be written in the spec.
- Codex tends to watch CI in a loop and burn quota; specs must say "do not poll CI".
- After a usage-limit stop, Codex keeps its uncommitted files; resume with an explicit "commit WIP first, then merge base X, then continue step Y" message.
