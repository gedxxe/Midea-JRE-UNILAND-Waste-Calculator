# Operations

How to test, release, migrate, audit the interface and hand over to the firmware. Hosting, all environment variables and moving a deployment: [docs/deployment.md](../docs/deployment.md). What needs the owner's yes: [guardrails](guardrails.md#approvals).

## Environments

| Environment         | Where                                     | Used for                                               |
| ------------------- | ----------------------------------------- | ------------------------------------------------------ |
| Intranet server     | Factory network, own PostgreSQL           | Production since 21 December 2026, follows `main`      |
| Vercel `midea-jre`  | `https://midea-jre.vercel.app`, Neon      | Earlier production, follows `main`; Neon quota ran out |
| `midea-jre-iot-dev` | Separate Vercel project, Neon development | Tests with devices                                     |
| Local               | `npm run dev`                             | Development                                            |
| CI                  | GitHub Actions, disposable PostgreSQL 16  | Every pull request and `main`                          |

The address of the intranet server is not in this repository; ask the owner.

Private files exist only in the owner's checkout, `D:/2026 - Midea Internship/Website/Midea-JRE-UNILAND-Waste-Calculator`. Orca worktrees do not have them. Names only, never values:

- `.env.local`: development. `.env.production.local`: the Neon production connection, read by the coordinator for approved maintenance only. `.env.preview.local`: preview builds, where login stays off. `.env.example` is the tracked template.
- `.vercel/`: backups, private migration scripts and result files. The files `.vercel/backups/*.dpapi` can be decrypted only by the same Windows user on the same computer.
- `.private/`: provisioning files and working notes.
- `TEST_DATABASE_URL` (privileged, disposable development database) and `TEST_RUNTIME_DATABASE_URL` (restricted role on it) are not stored. The coordinator gives them to a worker for one run.
- Flags are off by default. `METER_CONFIG_ENABLED` needs the text `true`, the `IOT_*_ENABLED` flags need `1`.

Tools: Node 22, `gh`, Orca, and PlatformIO for firmware. No custom MCP server, plugin or Git hook is in use.

## Checks

| Command                    | Takes        | Expected                                                                                         |
| -------------------------- | ------------ | ------------------------------------------------------------------------------------------------ |
| `npm ci`                   | under 1 min  | `found 0 vulnerabilities`                                                                        |
| `npm run verify`           | about 25 s   | `# fail 0`, a line with `build.complete`, exit code 0                                            |
| `npm run test:integration` | 10 s in CI   | `# fail 0`; needs `TEST_DATABASE_URL`, never production                                          |
| `npm run test:e2e`         | about 50 min | No failed test; one worker, as tests share a clipboard; CI runs it in four parts in about 17 min |

- Before the first browser test: `npx playwright install chromium`. While you work, run only the tests that concern you: `npm run test:e2e -- -g "<words of the test title>"`.
- `npm run verify` runs `security:check` (private paths and known credential patterns; not a complete detector), `check` (syntax, version labels, texts in three languages, public file list and size), `figures:check` (the figures match their script; needs Python 3), `format:check`, `test` and `build`.
- Format the files you changed with `npx prettier --write <files>`. Markdown is checked too.

## Release

1. Branch `codex/v<version>` from `main`. A large feature uses it as the integration branch, with slices `feat/<slice>`.
2. Set the version once: `package.json`, `package-lock.json`, the three labels in `README.md`, the milestone line in `AGENTS.md`, a new entry in `CHANGELOG.md`. `npm run check` finds a mismatch. Alpha patch numbers continue; beta needs the owner.
3. Run the [checks](#checks) that concern the change. Push and open a pull request into `main`.
4. The required check is **Quality gate**. It passes when "Checks and integration" (dependency audit, verify, database tests) and the four parts "Browser 1/4" to "4/4" passed. That takes about 20 minutes; each job is stopped at 60. `main` requires an up-to-date branch and resolved conversations, also for administrators. If `main` moved, merge it into the branch and wait for the new run.
5. Wait with [one background watcher](orchestration.md#wait-without-polling). If it fails, read `gh run view <run-id> --log-failed`, reproduce the cause and push a new commit.
6. Merge the reviewed commit and no other. This deploys:

```sh
gh pr merge <n> --merge --match-head-commit <reviewed full sha>
```

7. Read `/build-info.json` on the intranet server and on Vercel; `version` and `commit` must match the merge. Check `/api/time` and the changed function. If you cannot reach a server, say so and ask the owner to look.
8. Turn the branch into a tag. Delete the branch only after GitHub shows the tag on the same commit. A branch without a version needs no tag when all its commits are in `main`; otherwise it gets `archive/<branch>`:

```sh
git tag -a v<version> <reviewed full sha> -m "v<version>" && git push origin v<version>
git ls-remote --tags origin "v<version>^{}"
git push origin --delete codex/v<version> && git branch -D codex/v<version>
```

Dependabot opens pull requests every week. They need the same check and a review; they are not merged automatically.

**Rollback.** Open a revert pull request with the normal checks. If it is urgent, return the host to the last verified build, then revert in Git. The database stays as it is. Check first that the older code can read and save the present data; if it cannot, correct forward instead.

## Production migration

Only the coordinator, and only with the owner's yes for this migration in the present conversation. An applied migration file never changes; the runner compares checksums.

Before:

1. The pull request is merged and Quality gate passed on the merged commit.
2. The running build works with the old and the new schema.
3. You know which database is meant (intranet or Neon) and which migrations it has: `SELECT name, applied_at FROM meter_app.migrations ORDER BY name`. `npm run db:check` tests only the connection.

Steps:

1. **Back up.** Export every application table read-only, encrypt the file, decrypt it again and compare. Keep it outside Git. Scripts of earlier migrations are in `.vercel/`; adapt a copy.
2. **Record** row counts, content hashes of all tables, and the grants.
3. **Apply** with the repository's runner and the maintenance connection: `npm run db:migrate -- --apply`. It loads `.env.local` and uses `DATABASE_MIGRATION_URL`, otherwise `DATABASE_URL`; make sure that this is the intended database. The runner uses one transaction and an advisory lock. A private script around it sets a lock timeout and compares step 2 in the same transaction.
4. **Compare.** Old tables are unchanged, except for what the migration names. A second run applies nothing. The restricted role `meter_app_runtime` can do what it needs and no more.
5. **Write the result** into a private file: counts and outcomes, no data.
6. **Check the site:** build, sign-in, the affected page. The feature flag stays off until the owner approves it separately.

Limit after migration 015: once a meter configuration is published, the database refuses drafts from clients that do not send the matching `meterConfigVersion`. Do not go back to a build before v0.12.0.

## UI audit

Audit every change of the interface on screenshots, at 1440x900 and 390x844, with a full set of synthetic readings. The owner notices cramped, wasteful and jerky layouts.

1. **Order.** One clear title, one obvious main action, quieter secondary actions.
2. **Density.** Long lists (32 JRE rows) use one-line headers, folding and search. They do not grow to thousands of pixels.
3. **Spacing.** 8 px grid, aligned number columns, no wrapped button labels, nothing cut or overlapping.
4. **Phone.** No sideways scrolling, touch targets of 44 px, no fixed bar over an input.
5. **Hover and focus.** The highlight covers the whole equipment group. One clear focus ring.
6. **Drag and drop.** The lifted item is visible, neighbours glide, and the keyboard can do the same with announcements.
7. **Motion.** Short transitions of transform and opacity. None with reduced motion, `data-panel-motion="off"` or a hidden tab. Judge motion on frames captured with motion on.
8. **Wording.** Plain and short in English, Chinese and Indonesian. No em dash. Equipment names and units keep their official spelling.
9. **States.** Empty, loading, error, stale with its age, disabled. Never an invented zero.
10. **Style.** Light only, chart panels white, fonts Inter and Overused Grotesk, icons from `ui/dom.js`. Readings and equipment names dark, supporting labels solid slate. More in [docs/interface.md](../docs/interface.md).

## Firmware hand-off

- `gedxxe/esp32-modbus-energy` is the Client, the station at the meter. Read its `AGENTS.md` and `agentic/current-state.md` first. Building, flashing and serial commands are in its `agentic/operations.md`.
- `gedxxe/esp32-modbus-energy-gateway` is the Gateway from LoRa to the website. Read its `AGENTS.md` and `agentic/current-state.md` first.
- `gedxxe/Midea-UNILAND-FlowMeter` is a reference sketch for the gas meter.

Rules between the repositories:

- **Shared contract.** [WEBSITE_CONTRACT_V0_2_0.md](../docs/iot/WEBSITE_CONTRACT_V0_2_0.md) is byte-equal to `docs/engineering/WEBSITE_CONTRACT_V0_2_0.md` in both firmware repositories. Change all three or none; compare with `sha256sum`.
- **Website side:** `POST /api/iot-ingest` with one key per device (heartbeat, readings, gas live, trend, hourly). Code: `iot-contract.js`, `server/iot.js`, `server/iot-gas.js`. **Client side:** `firmware/include/iot_contract.h` and `iot_gas_contract.h`.
- **Cross-check.** `node tools/test-iot-gas-contract.cjs` in the Client repository runs its encoder against the validator of a website checkout.
- **Changed wire format:** both sides, a time in which old and new work together, and the owner's yes.
- **Hand over** the contract section, an example message with synthetic values, the expected answer, and what the website already accepts. Do not change firmware from a website task.
- Firmware branches are called `LoraExperimentalvX.Y.Z` in both repositories and become a tag of the same name after the merge. A bench run before a visit takes 15 to 25 minutes: first the checks that decide whether data can be lost; the rest is listed as open.
- An image holds the key of one station. Never put it on another device.
