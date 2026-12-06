# Hooks and automated checks

No custom git hooks are installed. Automated validation already runs here:

| Check                    | Where                        | What it enforces                                                                                                           |
| ------------------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `npm run security:check` | `scripts/security-check.mjs` | Private file paths and selected credential patterns in tracked and non-ignored files. Not a complete secret detector.      |
| `npm run check`          | `scripts/check.mjs`          | Version labels (package.json, README x3, AGENTS milestone), public asset allowlist and size budget, runtime file presence. |
| `npm run format:check`   | Prettier 3                   | Code and Markdown formatting (includes this folder).                                                                       |
| `npm test`               | Node test runner             | Unit tests, including meter-config golden baselines on the integration branch.                                             |
| `npm run build`          | `scripts/` build             | Build identity metadata.                                                                                                   |
| CI "Quality gate"        | `.github/workflows/`         | All of the above plus PostgreSQL integration tests and the Playwright browser suite on every PR and on main.               |
| Dependabot               | Weekly                       | Dependency PRs; still need the Quality gate.                                                                               |

If a lifecycle hook is ever added (for example a pre-push check), it must be optional, documented here, and must not replace CI.
