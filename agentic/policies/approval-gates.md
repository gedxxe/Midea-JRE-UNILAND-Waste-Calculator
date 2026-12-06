# Approval gates

What the owner has already authorised, and what still needs an explicit yes. Approvals are scoped: approval for one action does not extend to the next.

## Standing authorisations (confirmed by the owner)

| Action                                     | Scope                       | Conditions                                                                                                                            |
| ------------------------------------------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Push a normal feature branch and open a PR | Website and firmware repos  | Never force push.                                                                                                                     |
| Merge a PR                                 | PRs the coordinator audited | Every required check passed on the exact head; use `--match-head-commit`. Owner said "boleh sendiri" (you may merge yourself).        |
| Production deploy                          | Website                     | Happens automatically when `main` changes (Vercel Git integration). Verify `https://midea-jre.vercel.app/build-info.json` afterwards. |
| Flash the station firmware over USB        | Firmware                    | Only when the board is connected (normally COM8). Never erase flash.                                                                  |
| Spend Codex quota on delegated work        | All                         | Claude audits; Codex implements.                                                                                                      |

## Needs explicit owner approval each time

- Any production database migration (including migration 015 for meter configuration). Procedure: [../skills/production-migration.md](../skills/production-migration.md).
- Turning on a production feature flag (for example `METER_CONFIG_ENABLED`, IoT gas flags).
- Any production data repair, recovery write or deletion.
- Adding a meter, changing a ratio, a deduction or a grouping in the hardcoded schema: ask which factory and the exact effective report date/time first (see `AGENTS.md`, "Mandatory meter-change clarification"). In the new configurable system the effective date is entered in the editor by the `power-engineer` account.
- Deleting local backups or moved package folders (for example `%USERPROFILE%\.platformio\packages-moved-20261203`).
- Moving from alpha to beta or 1.0.0.

## Never allowed

- Bypassing required checks, enabling global auto-merge, weakening tests to make CI pass.
- Exposing equipment notes before login (owner decision 2026-12-05).
- Granting meter-configuration edit rights to anyone except the admin account with username exactly `power-engineer`, with password re-entry and a warning confirmation on every submit.
