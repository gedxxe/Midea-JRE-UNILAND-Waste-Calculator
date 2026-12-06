# External tools (MCP and CLIs)

The team does not depend on any custom MCP server. These tools are used through the shell.

| Tool                                     | Used for                                                            | Notes and limits                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orca CLI (`$ORCA_CLI_COMMAND` or `orca`) | Starting and messaging workers, reading worker terminals, worktrees | Recipe: [../skills/orca-orchestration.md](../skills/orca-orchestration.md).                                                                                |
| Codex CLI                                | Worker agent (`--agent codex --model gpt-6.2-sol --effort medium`)  | 5-hour and weekly usage limits; workers stop mid-task when exhausted.                                                                                      |
| GitHub CLI `gh`                          | PRs, checks, merges, run logs                                       | Always `--match-head-commit` on merge. Repos: `gedxxe/Midea-JRE-UNILAND-Waste-Calculator`, `gedxxe/esp32-modbus-energy`, `gedxxe/Midea-UNILAND-FlowMeter`. |
| Vercel                                   | Hosting (Hobby: 12 functions max)                                   | Production follows `main`. Check `https://midea-jre.vercel.app/build-info.json`. A separate IoT development project exists (`midea-jre-iot-dev`).          |
| Neon PostgreSQL                          | Development and production databases                                | Connection strings only in local ignored env files. Workers use development only.                                                                          |
| PlatformIO (pioarduino 55.03.311)        | Firmware build and upload                                           | Firmware recipes live in the firmware repo `agentic/`.                                                                                                     |
| Claude artifacts / docs connectors       | Optional publishing of reports                                      | Not required for the workflow.                                                                                                                             |

Adding an MCP server: document what it reads/writes, which credentials it needs (stored outside Git) and which guardrail it touches, then get owner approval.
