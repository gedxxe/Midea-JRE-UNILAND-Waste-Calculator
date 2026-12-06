# Agentic workspace

This folder is the operating manual for the AI team that maintains this repository: one **auditor/coordinator** (Claude) and several **workers** (Codex), orchestrated through the Orca CLI. It exists so that a new auditor session, a different Claude account or a different worker can continue the work without losing context.

`AGENTS.md` at the repository root remains the binding product decision record and calculation rules. This folder explains **how** the team works and **where** the current work stands. If the two disagree, `AGENTS.md` wins for product rules; this folder wins for team process.

## Start here (new auditor session)

Paste the prompt in [prompts/new-auditor-session.md](prompts/new-auditor-session.md) as the first message of a new Claude session. It points to the reading order below.

Read in this order. Budget about 30 minutes.

1. [policies/guardrails.md](policies/guardrails.md): what must never happen (secrets, production, data loss, force push).
2. [policies/approval-gates.md](policies/approval-gates.md): what the owner already approved and what still needs the owner.
3. [agents/auditor.md](agents/auditor.md): your role, audit checklist and communication style.
4. [agents/owner.md](agents/owner.md): who the owner is and how to talk to them.
5. [workflows/current-state.md](workflows/current-state.md): **live status of every open workstream**, branches, PRs, worker dispatch IDs and the exact next action.
6. The workstream folder you are continuing, for example [workflows/meter-config-v0.12/](workflows/meter-config-v0.12/README.md).
7. [skills/orca-orchestration.md](skills/orca-orchestration.md) before you start or message a worker.
8. [workflows/backlog.md](workflows/backlog.md) and [skills/environments.md](skills/environments.md): everything open or waiting on the owner, and where configuration and private files live.

Then read `AGENTS.md` sections "Purpose and current state", "Architecture", "Accounts and database", "Calculation rules to preserve" and "Verification and release work".

## Layout

| Folder                   | Contents                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [agents/](agents/)       | Role definitions: auditor (Claude), worker (Codex), owner profile.                                                                         |
| [skills/](skills/)       | Repeatable recipes: Orca orchestration, release and CI, environments and private files, production migration, UI audit, firmware hand-off. |
| [prompts/](prompts/)     | Templates: new auditor session, worker spec, audit feedback, handoff file.                                                                 |
| [policies/](policies/)   | Guardrails, approval gates, data preservation.                                                                                             |
| [workflows/](workflows/) | Team loop, current state, backlog, and one folder per workstream with its contract, specs and resume messages.                             |
| [mcp/](mcp/)             | External tools the team uses (Orca CLI, gh, Vercel, Neon) and their limits.                                                                |
| [hooks/](hooks/)         | Lifecycle checks that already run (CI, source checks). No custom git hooks.                                                                |
| [plugins/](plugins/)     | None in use; placeholder with the rule for adding one.                                                                                     |

## Related repositories

- Firmware (ESP32-S3 Energy Station): `gedxxe/esp32-modbus-energy`. It has its own `agentic/` folder with firmware build, flash and serial recipes.
- Standalone gas flow monitor: `gedxxe/Midea-UNILAND-FlowMeter` (reference sketch, separate PlatformIO core directory).

## Keep this folder current

- Every coordinator session ends by updating [workflows/current-state.md](workflows/current-state.md): branch heads, PR numbers, what is merged, what each worker is doing, and the next action.
- Record new owner decisions in `AGENTS.md` (product) and, if they change process, in this folder.
- Never put credentials, production connection strings, device bearers, operational readings or personal contact data here.
