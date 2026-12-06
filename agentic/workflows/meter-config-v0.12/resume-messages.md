# Resume messages (after a Codex usage-limit reset)

Ready-to-send bodies for the three workers that stopped on 2026-12-06. Save a body to a file and send it:

```sh
orca orchestration send --to dispatch:<ctx_id> --subject "<subject>" --body-file <file>
orca terminal read --terminal <term_handle>     # if the text sits in the prompt ("draft:" or "[Pasted Content"), press:
orca terminal send --terminal <term_handle> --enter
```

Check first with `orca orchestration worker-list --environment local` that the dispatch ids below are still the open ones; if a worker was closed, start a new worker in the same worktree with `--worktree path:<path>` and the same body plus the original spec from [specs/](specs/).

If a worktree no longer has the uncommitted files (other machine or cleanup), restore them from the safety snapshot branches listed in [../current-state.md](../current-state.md) (`git checkout <wip-branch> -- <files>` on the real branch).

## S-CORE-B (dispatch `ctx_7bc9b988a467`, worktree `mc-design`, branch `feat/mc-core-b`)

Subject: `Quota reset: finish S-CORE-B`

```text
Your usage limit reset. Resume S-CORE-B exactly where you stopped. Your branch feat/mc-core-b has six
pushed step commits (head 3bb0351) and about 9 uncommitted files in the mc-design worktree: do NOT
reset or clean them. Steps:
1. Review your uncommitted diff, finish the step it belongs to, commit (no amend).
2. git merge origin/codex/v0.12.0-alpha (it now contains #154 S-DB) and git merge origin/main
   (v0.11.72 hover markup in ui/table.js/style.css/workspace.css must survive). No rebase.
3. Finish steps 6 and 7 of agentic/workflows/meter-config-v0.12/specs/w5-core-b.md (app wiring with
   the lazily imported editor guarded when absent, ui/meter-config-client.js, asset allowlist and
   measured budget, AGENTS.md "Configurable meters" entry, docs/meter-rules.md Excel wording E:BA).
4. Golden suite must stay byte-identical (never regenerate fixtures). Run npm run verify,
   npm run test:integration (development DB only), and the e2e suites for table, import, raw export,
   excel row and graphs; report which ran and their PASS lines.
5. The editor files (ui/meter-config-editor.js, meter-config-editor.css, i18n/meter-config.js) come
   from PR #155 and are not allowlisted anywhere yet. After #155 and the S-DB follow-up merge, run
   git merge origin/codex/v0.12.0-alpha again, add those three files to scripts/assets.mjs, re-measure
   the public asset budget in scripts/check.mjs, and prove with a production build (npm run build) that
   the lazily imported editor loads (no 404) for a power-engineer session in an e2e test.
6. Push, open the PR into codex/v0.12.0-alpha, send worker_done with PR URL, head SHA, golden counts,
   measured asset delta and open risks. Do not poll CI.
Handover at about 5 percent quota: HANDOFF-core-b.md (untracked) and worker_done partial.
```

## Editor density fix (dispatch `ctx_2778aa54a292`, worktree `mc-editor`, branch `feat/mc-editor`, PR #155)

Subject: `Quota reset: finish editor density fix`

```text
Your usage limit reset. Resume the PR #155 audit fixes. First: the Quality gate FAILED at f86a642 on the
mobile project, tests/browser/meter-config-editor.spec.js:235 (pointer-drag reorder), run 47600622525
(read it with gh run view 47600622525 --log-failed). Fix the real cause (touch/pointer handling or a
mobile-only layout issue), never weaken or skip the assertion, and rerun that spec with
--project=mobile and --project=desktop until both pass. Your local commit 5410858 "Fit more equipment
in the meter configuration editor" is not pushed yet. Verify it covers all of: one-line equipment
header with icon actions (pencil, notes, plus, archive) from ui/panel-icons.js or an overflow menu;
collapsible meters with a summary chip like "2 meters: Direct, x40"; search by equipment name;
Expand all / Collapse all; wording "Built-in configuration (version 0)" in all three languages.
Rerun the full editor spec on desktop and mobile, capture screenshots from the REAL JRE catalog
(buildBuiltinMeterConfig('JRE')): collapsed list, one expanded equipment, mid-drag, publish review,
mobile. Run npm run verify. Push to the same branch (new commits only), then worker_done with the new
head SHA and screenshot paths. Do not poll CI.
```

## S-DB follow-up (dispatch `ctx_a9e9e4c76614`, worktree `mc-db`, 3 uncommitted files)

Subject: `Quota reset: finish author and reason on version reads`

```text
Your usage limit reset. PR #154 is merged into codex/v0.12.0-alpha. Finish the follow-up: create
branch feat/mc-db-meta from origin/codex/v0.12.0-alpha, carry over your 3 uncommitted changes from the
mc-db worktree (commit them on a temporary branch first if needed, then cherry-pick), and finish:
GET /api/users?meterConfig=versions includes author display name and reason for each version ONLY when
isMeterConfigEditor(session) is true; other signed-in users keep the current shape; the public route
is unchanged (no notes, author or reason). Integration tests for editor, other admin, operator and
public. npm run verify and npm run test:integration (development DB only). PR into
codex/v0.12.0-alpha, worker_done with PR URL and head SHA. Do not poll CI.
```

## After all three report

Audit each (diff scope, golden counts, screenshots with the checklist in agentic/skills/ui-audit.md), merge in the order editor and S-DB follow-up, then S-CORE-B, and continue with the finish line in [README.md](README.md#finish-line).
