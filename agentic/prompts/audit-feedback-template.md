# Audit feedback template

Send with `orca orchestration send --to dispatch:<id> --subject "Audit PR <n>: <short>" --body-file <file>`.

```markdown
Audit of PR #<n> at <sha>: <one line verdict, e.g. "logic approved, two UI fixes before merge">.

Approved as is:

- <what is good, so the worker does not change it>

Fix before merge (push a NEW commit to the same branch, do not amend):

1. <precise problem> -> <precise expected result>, <file or component>
2. ...

Evidence I need back:

- <tests to rerun, screenshots with real data, PASS lines>

Do not poll CI. Push, report the new head SHA with worker_done, end the turn.
```

Example used on 2026-12-06 for the meter-config editor: one-line equipment headers with icon actions, collapsible meters with a summary chip, search and expand/collapse all, wording "Built-in configuration (version 0)", screenshots from the real JRE catalog.
