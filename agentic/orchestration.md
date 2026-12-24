# Orchestration

Recipes for running workers through the Orca command line, and a template for each hand-over. The commands were checked against the `--help` of the installed version on 24 December 2026. If one fails, read `orca orchestration <command> --help`. The full guide of the installed version: `orca skills get orchestration`. If `$ORCA_CLI_COMMAND` is set, use its value instead of `orca`.

A **run** is the mailbox of one coordinator. A **task** is a brief. A **dispatch** (`ctx_...`) is one attempt of a worker at a task.

## Start a worker

1. Write the brief to a file with your file tool. No heredoc inside an Orca command.
2. Get the repository id: `orca repo list --json`.
3. Start the worker in its own worktree:

```sh
orca orchestration worker-start --environment local --spec-file <brief.md> \
  --task-title "<title>" --worktree new-top-level --repo id:<repoId> \
  --name <short-name> --base-branch <branch> --setup skip \
  --agent claude --model claude-opus-5-6 --effort medium --json
```

Expected: `"ok":true`, a `dispatchId` and `"state":"ready"`. Note the dispatch id.

- Start up to about four independent workers at once: parallel processes of one shell command, each with its own output file. Then end your turn.
- One worktree per worker and **one writer per branch**. No file belongs to two workers. A reviewer reads a commit, not a worktree that changes.
- With `--setup skip` the worktree has no `node_modules`; the worker runs `npm ci` first. Ignored files such as `.env.local` are missing in every new worktree.
- Existing worktree: `--worktree path:<absolute path>`, without `--name`, `--repo`, `--base-branch` and `--setup`.
- `opencode` takes `--model` only in an existing worktree and has no `--effort`.
- If the start fails, do not repeat it. Read `failedStage` and the printed recovery command. A repeated start can create a second worker.

## Talk to a worker

```sh
orca orchestration send --to dispatch:<ctx_id> --subject "<topic>" --body-file <message.md>
orca orchestration reply --id <message_id> --body "<answer>"
orca orchestration worker-show --dispatch <ctx_id> --json
orca orchestration worker-read --dispatch <ctx_id>
orca orchestration worker-list --environment local
```

- `send` reaches a working worker at the end of its turn, wakes an idle one, and gives a finished one a follow-up task with a new dispatch id.
- `reply` answers a question. A worker asks with `orca orchestration ask --question "<text>"` and ends its turn.
- `worker-show` gives the state; `"activity":"working"` means that it is busy. `worker-read` gives its latest output.
- Do not type into a worker's terminal. The only exception is the stuck brief below.

## Take over, or find lost mail

```sh
orca orchestration run-list --environment local
orca orchestration run-use --id <run_id>
orca orchestration inbox --terminal run:<run_id> --limit 20 --full
```

A new coordinator binds the run with `run-use` first. Otherwise the workers' reports may not reach it. `inbox` also shows mail that was already read. A script that watches mail uses `orca orchestration check --peek`; a plain `check` marks mail as handled, and the coordinator does not see it.

## Stuck brief

Sign: the message "Worker's brief may not have been submitted", or a new worker in a terminal without activity. The text is still in its input line. This was frequent with Codex.

```sh
orca terminal read --terminal <handle> --screen
orca terminal send --terminal <handle> --enter
orca orchestration worker-show --dispatch <ctx_id> --json
```

Send only Enter, once. Expected: `"activity":"working"`. A worker in a chat (handle `structworker_...`) has no terminal; use `worker-read` and `send`.

## Worker stopped without a report

- **Usage limit** ("You've hit your usage limit ... try again at HH:MM"). Its files stay on disk. Read `git status --short` and `git log -3` in its worktree and tell the owner the reset time. Then either wait and send "Commit your work first, then continue with step N", or stop it and start another worker in the same worktree with a [hand-over](#hand-over-at-a-usage-limit). On 23 December 2026 the owner preferred the immediate restart on the active account.
- **Menu for a cheaper model** after a limit: keep the present model.
- **`finished` without `worker_done`:** it may wait for hardware or for an answer. Read its output, then send the next instruction.
- **`lost` or `unverifiable`:** it may still be running. Look at `worker-show` and the worktree. Do not start a second writer on silence alone.

Stop a worker, repeat its failed task in the same worktree, close a finished worker that was kept open:

```sh
orca orchestration worker-stop --dispatch <ctx_id>
orca orchestration worker-start --environment local --task <task_id> --retry-of <ctx_id> \
  --worktree path:<absolute path> --agent <agent>
orca orchestration worker-release --dispatch <ctx_id>
```

`worker-stop` keeps the worktree. If it reports `stop_unknown`, read `worker-show` before you do anything else.

## Wait without polling

- Orca wakes the coordinator when a worker reports. End the turn.
- For CI start **one** background watcher and end the turn. The end of the command wakes you.

```sh
gh pr checks <n> --watch --interval 120
```

Repeated status requests use up the limit and change nothing. Workers do not wait for CI: they push if the brief says so, report the commit and stop.

## Remove a worktree

Only if you created it, `git status --short` is empty, and its commits are merged or pushed: `orca worktree rm --worktree path:<absolute path>`. A merged or empty worker branch is deleted with it. A pushed branch becomes a tag first ([release](operations.md#release), step 8). If in doubt, ask.

## Templates

Fill every `<field>` and delete lines that do not apply. The reader knows nothing of your conversation.

### Brief

```markdown
# <Task>: <result in one sentence>

You work on the website that reports the daily energy use of two factories (JRE, UNILAND).
Role: <implementer | reviewer | researcher>. Why it matters: <one sentence>.

Read first: `AGENTS.md` completely, `agentic/guardrails.md`, then <files, with lines if long>.

Base: branch `<branch>` at `<commit>`. Work on branch `<your branch>`.
Files you may change: <list>. Everything else is read-only; others work there.
Interfaces from or for others: <names, signatures, file | none>

Requirements:

1. <testable statement: input and expected result>
2. <...>

Must not change: <calculation, stored data, texts, URLs, ...>

Evidence:

- `npm ci`, then `npm run verify`: `# fail 0` and exit code 0
- <targeted test and expected line>
- <UI: screenshots at 1440x900 and 390x844, saved outside the repository>

Rules: no secrets in output, no production, no force push, no amended pushed commit,
no version change, no merge.
Push: <no | yes, and open a pull request into `<branch>`>. Do not wait for CI.
Unclear: ask the coordinator and end your turn. Do not guess.
Finish: one `worker_done` with the report below.

<paste the report template; for long tasks also the hand-over template>
```

### Report

Send it once, with the `worker_done` command from the text that Orca puts before the brief. `--outcome succeeded` means that the task was carried out, even if the results are bad. `--outcome failed` means that you could not finish. Put a long report into a file and name it with `--report-path`.

```markdown
Result: <one sentence>
Branch and commit: <branch> <full sha>. Pull request: <url | none>
Files changed: <list, or git diff --stat>
Evidence:

- `<command>`: <result line as printed>
- Screenshots: <paths>

Interfaces added or changed: <names, signatures | none>
Decisions I took: <decision and reason | none>
Not done or not proven: <list | none>
Risks and unclear rules: <list | none>
```

### Review finding

One block per finding, the most serious first. Without findings write "No findings" and keep the last part.

```markdown
Review of <branch or pull request> at <full sha>, base <sha>.
Verdict: <merge | fix first>

## <n>. <the fault in one sentence>

- Severity: <blocks the merge | should be fixed | minor>
- Where: <file:line>
- Failure: <input or state> gives <wrong result>; expected <right result>
- Proof: <command and output, screenshot, or "read in the code, not run">
- Fixed when: <what must be true afterwards>

Good as it is, do not change: <list>
Read: <files>. Ran: <commands and result lines>. Not checked: <list>
Next: push a new commit to the same branch, run <commands>, report the commit. Do not amend.
```

### Hand-over at a usage limit

Write it when about 5 percent of the limit is left, before a change of account, or when blocked. A worker saves it as `HANDOFF-<task>.md` in the root of its worktree, does not commit it, and sends `worker_done` with `--outcome failed --report-path <file>` if work remains. A coordinator writes the same facts into `agentic/current-state.md`.

```markdown
# Hand-over: <task>, <date, time, time zone>

Goal: <the brief in two sentences>. Brief: <path or full text>
Worktree: <absolute path>. Branch: <name>. Last commit: <sha>, pushed: <yes | no>
Files not committed: <git status --short>
Pull request and CI: <number, state | none>. Orca: run <id>, task <id>, dispatch <id>

Done, with proof:

- <item>: `<command>`, <result line>

Remaining, in this order:

1. <exact next step>

Next command: `<command>`
Decisions and reasons: <list>
Tried without success: <list, so that nobody repeats it>
Open questions and risks: <list>
```

### First message to a new coordinator

Paste it into a new session that is open in the website repository.

```text
You are the coordinator of an AI team for the website repository
gedxxe/Midea-JRE-UNILAND-Waste-Calculator (this folder). Related firmware repositories:
gedxxe/esp32-modbus-energy (Client) and gedxxe/esp32-modbus-energy-gateway (Gateway).
You plan, write briefs, audit and merge. Workers started through Orca write the code.

Read completely, in this order: agentic/README.md, agentic/guardrails.md,
agentic/current-state.md, agentic/orchestration.md, AGENTS.md.
Read agentic/operations.md before a release, a migration or firmware work.

Then run the commands at the end of current-state.md and compare. Attach to the run of the
workers: orca orchestration run-list --environment local, then
orca orchestration run-use --id <run_id>.

Report to me in Indonesian, in 5 to 8 lines: what you understood, what differs from
current-state.md, what is open, and what you do next. Then continue with the open work.

Never print secrets. Production data, migrations, flags and deletions need my yes each time.
No force push. Do not claim success before you have read the result. Do not poll CI or workers.
At the end of the session update agentic/current-state.md.
```
