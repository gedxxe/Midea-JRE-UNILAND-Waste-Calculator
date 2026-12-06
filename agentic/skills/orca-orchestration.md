# Skill: Orca orchestration

Orca runs workers in their own worktrees and terminals and routes messages between the coordinator and workers. Resolve the CLI once: use `$ORCA_CLI_COMMAND` if set (Windows: `...\AppData\Local\Programs\orca\resources\bin\orca.exe`), otherwise `orca`. Load the version-matched guide once per session: `orca skills get orchestration`.

## Repository ids (this machine)

Find them with `orca repo list --json`. At the time of writing:

| Repo             | Path                                                                     |
| ---------------- | ------------------------------------------------------------------------ |
| Website          | `D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator`  |
| Firmware         | `D:/2026 - Midea Internship/Project Modbus Smart Meter Data Acquisition` |
| Gas flow monitor | `D:/2026 - Midea Internship/Midea UNILAND Gas Flow Monitor`              |

Orca worktrees live under `C:/Users/Lenovo/orca/workspaces/<repo name>/<worktree name>`.

## Start a worker

Write the spec to a file first (never heredocs inside Orca commands), then:

```sh
orca orchestration worker-start --environment local --spec-file <spec.md> \
  --worktree new-top-level --repo id:<repoId> --name <short-name> \
  --base-branch origin/<base> --agent codex --model gpt-6.2-sol --effort medium \
  --task-title "<title>"
```

Reuse an existing worktree with `--worktree path:<absolute path>`. Start up to about four workers at once.

## The stuck-brief problem (happens almost every time)

Orca types the brief, but Codex often keeps it in its input box. Check and submit:

```sh
orca terminal read --terminal <term_handle>     # look for a "draft:" line or "[Pasted Content ...]" in the prompt
orca terminal send --terminal <term_handle> --enter
orca orchestration worker-show --dispatch <ctx_id>   # expect activity=working
```

Orca also sends an escalation "Worker's brief may not have been submitted"; the fix is the same `--enter`.

## Talk to a worker

Workers belong to an Orca **run**. A new coordinator session must attach to the existing run before messaging, or replies may not reach it:

```sh
orca orchestration run-list --environment local
orca orchestration run-use --id <run_id>      # current meter-config run: run_867dd2920de1
orca orchestration worker-stop --dispatch <ctx_id>   # close a finished dispatch that is still open
```

```sh
orca orchestration send --to dispatch:<ctx_id> --subject "<topic>" --body-file <msg.md>
orca orchestration reply --id <message_id> --body "<answer>"     # answer a worker question
orca orchestration worker-read --dispatch <ctx_id>               # recent output
orca orchestration worker-list --environment local               # all dispatches and states
```

A message to an idle worker wakes it; a message to a working worker arrives when its turn ends; a message to a finished worker becomes a follow-up task with a new dispatch id. Never steer by typing into a worker terminal except the `--enter` fix above.

## Escalations you will see

- `worker_done`: read the report, audit, then merge or send fixes.
- `stopReason=errored` with "You've hit your usage limit ... try again at HH:MM": quota. Work on disk is preserved. Resume after the reset time with a message that says "commit WIP first, merge base X, continue step Y".
- "Switch to gpt-6-luna?" menu after a limit: choose "Keep current model" (option 2) or just send the next message once the limit has reset.
- `stopReason=finished` without `worker_done`: the worker is waiting on purpose (for example for hardware); leave it or send the next instruction.

## Waiting

Never poll workers or CI in a loop. Start one background watcher if you need a CI result, then end the turn; Orca and the shell notification wake you.
