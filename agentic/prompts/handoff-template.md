# Handoff template

Use when any agent (coordinator or worker) must stop: quota near 5 percent, account switch, or a blocking dependency. Workers save it as `HANDOFF-<slice>.md` in the worktree root (untracked). Coordinators update [../workflows/current-state.md](../workflows/current-state.md) instead.

```markdown
# Handoff: <slice or session> - <date, time, timezone>

## Where things are

- Repository / worktree path:
- Branch and last pushed SHA:
- Uncommitted files (git status --short, excluding known lockfile drift):
- Open PR(s) and CI state:

## Done (with evidence)

- [x] <item> - <command and PASS line / screenshot path>

## Remaining (in order)

- [ ] <exact next step>
- [ ] ...

## Exact next command

<the first command the next agent should run>

## Decisions taken and why

- ...

## Open risks / questions for the coordinator or owner

- ...
```
