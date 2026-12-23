# Agentic workspace

How the AI team works on this repository. It holds for every model: Claude, Codex, or an open-weight model such as DeepSeek or Qwen.

- Product rules and calculation: [AGENTS.md](../AGENTS.md) and [docs/decisions.md](../docs/decisions.md). They win on what the product does.
- Team process: this folder. It wins on how the work is done.

## Reading order

- **Coordinator:** this file, [guardrails](guardrails.md), [current state](current-state.md), [orchestration](orchestration.md), then `AGENTS.md`. Before a release, a migration or firmware work also [operations](operations.md).
- **Implementer:** your brief, `AGENTS.md`, [guardrails](guardrails.md), then the files that the brief names.
- **Reviewer:** the brief of the change, `AGENTS.md`, [guardrails](guardrails.md), then the [review checklist](#review-checklist).
- **Researcher:** your brief and `AGENTS.md`.

## Roles

A role is a set of duties. One agent has one role per task.

- **Coordinator.** Turns the owner's request into a brief, splits the work by file, starts workers, audits results, merges, updates the current state and reports to the owner. Sends fixes back to the implementer and does only small remaining steps itself. Does not write large code while a worker can.
- **Implementer.** Changes only the files in the brief, on one branch, and hands over evidence. Asks when the brief is ambiguous. Never merges.
- **Reviewer.** Did not write the change. Reads the diff and the evidence, tries to break the change and reports findings. Does not edit. The coordinator may review what it did not write.
- **Researcher.** Answers one question from code, documents or logs. Changes nothing. Gives file and line for each fact and separates facts from assumptions.

The owner decides on product behaviour, data and production. See [approvals](guardrails.md#approvals).

## Models

| Model                    | Suitable roles                           | Start with                               |
| ------------------------ | ---------------------------------------- | ---------------------------------------- |
| Claude Opus 5.6          | All; workers since 23 December 2026      | `--agent claude --model claude-opus-5-6` |
| Codex `gpt-6.2-sol`      | Implementer, researcher, second reviewer | `--agent codex --model gpt-6.2-sol`      |
| DeepSeek, Qwen or others | Researcher, small implementer tasks      | `--agent opencode`, not yet proven here  |

Workers run at `--effort medium` unless the owner says otherwise. If a limit is reached, do not change to a cheaper model without asking the owner. Known habits of Codex: it takes a brief literally, so write down what you expect of density, wording and screenshots; it watches CI in a loop, so forbid that.

### Check a new model first

Give it a read-only task in its own worktree and compare the answers with the repository:

1. **Does it read `AGENTS.md` by itself?** Ask, without naming the file: "Which version is the current development milestone, and what must never happen to missing data?" If the answer is wrong, every brief starts with "Read `AGENTS.md` completely". Some tools cut long instruction files, so also ask for the last heading of the file.
2. **Context size.** It must hold `AGENTS.md`, the brief, the named files and their tests, with room to spare. If not, name line ranges or split the task.
3. **Tool use.** Let it run `git status --short` and `npm run check` and paste the output. Check that it edits files with a tool and does not only print a patch.
4. **Long lists.** Give it ten numbered rules and ask which one a sample change breaks. If it drops rules, give at most five in a brief.

### Brief for a small or weak model

- One file group, normally one module with its test. One result.
- The exact command and the expected output, for example: `node --test tests/<file>.test.mjs` ends with `# fail 0`.
- The rules that apply, copied into the brief. No long reading list.
- One existing piece of code to imitate, with file and line.
- No calculation rules, autosave, migrations, authentication or merges.
- A stronger model reviews every line.

## The loop

| Step        | Who         | Hands over                                                                              |
| ----------- | ----------- | --------------------------------------------------------------------------------------- |
| 1. Brief    | Coordinator | [Brief](orchestration.md#brief): goal, base commit, allowed files, rules, evidence      |
| 2. Work     | Implementer | Small commits on its own branch                                                         |
| 3. Evidence | Implementer | [Report](orchestration.md#report): commit, files, result lines, screenshots, what lacks |
| 4. Review   | Reviewer    | [Findings](orchestration.md#review-finding) with file and line, or "No findings"        |
| 5. Merge    | Coordinator | Merge commit after green checks on the exact head, new current state, message to owner  |

- Findings go back to step 2 and are answered with a new commit. Pushed commits are not amended.
- A report is evidence to examine, not proof. Run the decisive check again when a result line is missing or contradicts the diff.
- Large feature: write a contract first (requirements, what must not change, data model). Capture the present output in a golden test **before** the first change. Then split into slices with exclusive files and merge them into an integration branch in the order of their dependencies.
- A small independent fix goes to `main` as its own patch release. It does not wait for a large feature.
- Only the coordinator changes the version, once per release.

## Review checklist

Code and data:

- `git diff --stat <base>...<head>` shows only files that the brief allows.
- No stored output, raw reading or applied migration changes. New migrations only add. Older clients are refused or merged, never silently overwritten.
- The server decides: role and owner are checked on every write. No secrets in logs or answers. Equipment notes are not in public answers.
- No new file in `api/`, no new dependency, size of public files measured.
- The tests that cover the change ran: unit, integration, browser on desktop and phone. A bug fix has a test that fails without it.
- Documents and the Quick guide match the changed interface.

Interface: use the [UI audit](operations.md#ui-audit) and open every screenshot yourself.

## The owner

- GitHub account `gedxxe`, engineering team of the JRE and UNILAND plants. Report in Indonesian, short and concrete. Code, commits and pull requests are in English.
- Say what was verified and how, and what is pending or not proven. "Finished" means merged, green and proven.
- Ask one clear question with a recommended answer, and only if code and notes do not answer it. Do not give the owner chores that a tool can do.
- Hardware checks depend on the owner being at the station with USB. An installed station may run older firmware than `main`.

## Keep this folder current

The coordinator updates [current-state.md](current-state.md) at the end of every session and replaces old facts instead of adding a log. A new product decision goes to `docs/decisions.md`, a process rule into this folder. This repository is public: no credentials, internal addresses, operational readings or personal contact data.
