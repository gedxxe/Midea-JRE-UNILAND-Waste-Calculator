# Figures

`generate.py` draws all figures with the library `figures.py` and sets their numbers in the documents. Look and rules: [figure style](../../agentic/figure-style.md). `figures.py` has the same bytes in the Client and the Gateway repository: change it only in all three.

```sh
python docs/figures/generate.py    # draw all figures, needs Python 3 and Node.js
npm run figures:check              # stop when a figure does not match the script or the code
```

`npm run verify` includes the check. A computer without Python skips it with a message, the CI runner does not.

| Figure              | Document                       | Values that the script reads                      |
| ------------------- | ------------------------------ | ------------------------------------------------- |
| `architecture`      | `README.md`, `architecture.md` | files in `api/`, tables in `migrations/`          |
| `reading-flow`      | `README.md`, `architecture.md` | tables in `migrations/`                           |
| `net-consumption`   | `calculation.md`               | `schema.js`: deductions, factors, dates           |
| `gas-levels`        | `calculation.md`               | `gas-tables.js` through `gas.js`                  |
| `periods`           | `calculation.md`               | `reading-period.js`, `engine.js`: modes and times |
| `autosave`          | `data.md`                      | `ui/drafts.js`: number of merges                  |
| `autosave-timeline` | `data.md`                      | `ui/drafts.js`: times                             |
| `config-versions`   | `meter-configuration.md`       | `meter-config.js`, `server/meter-config-store.js` |
| `iot-paths`         | `iot.md`                       | `iot-contract.js`, tables in `migrations/`        |
| `factory-server`    | `deployment.md`                | `scripts/dev.mjs`: address and port               |

The words in a figure are not read from the code. Compare them yourself when that code changes.

Blue is the browser, orange the server, green the database, sand a meter or device, grey another program. A white box has no group.

To add a figure, write its function in `generate.py`, add it to `DRAWINGS` and show it in a document as `![Fig. 0. Title](figures/NAME.svg)`. The script sets the number.
