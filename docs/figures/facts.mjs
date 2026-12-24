// Values for the figures, printed as JSON for generate.py. The numbers stay in the modules.
import { gasCalibration } from '../../gas.js';
import { R32_TEMPERATURES } from '../../gas-tables.js';
import { buildBuiltinMeterConfig, createMeterConfigResolver } from '../../meter-config.js';
import { PLANT_SCHEMAS } from '../../schema.js';
import * as iot from '../../iot-contract.js';

// An example of two published versions, resolved by the real function.
const document = buildBuiltinMeterConfig('JRE');
const versions = [
  { factory: 'JRE', version: 1, effectiveFrom: '2026-12-05T00:00+07:00', document },
  { factory: 'JRE', version: 2, effectiveFrom: '2026-12-08T10:00+07:00', document },
];
const { resolve } = createMeterConfigResolver(versions);
const periods = [
  ['24 hours', '2026-12-04T08:00', '2026-12-05T08:00'],
  ['Night shift', '2026-12-04T17:00', '2026-12-05T08:00'],
  ['Combined, 3 days', '2026-12-04T08:00', '2026-12-07T08:00'],
  ['24 hours', '2026-12-05T08:00', '2026-12-06T08:00'],
  ['24 hours', '2026-12-08T08:00', '2026-12-09T08:00'],
  ['Night shift', '2026-12-08T17:00', '2026-12-09T08:00'],
];

console.log(
  JSON.stringify({
    rows: PLANT_SCHEMAS.JRE.rows,
    gases: Object.fromEntries(['JRE', 'UNILAND'].map((plant) => [plant, gasCalibration(plant)])),
    temperatures: R32_TEMPERATURES,
    versions: versions.map(({ version, effectiveFrom }) => ({ version, effectiveFrom })),
    periods: periods.map(([name, start, end]) => ({
      name,
      start,
      end,
      version: resolve('JRE', start + '+07:00').version,
    })),
    iot: {
      schedule: iot.IOT_SCHEDULE_WIB.length,
      telemetry: iot.IOT_TELEMETRY_INTERVAL_SECONDS,
      trend: iot.IOT_GAS_TREND_SECONDS,
      retention: iot.IOT_GAS_TREND_RETENTION_DAYS,
      live: iot.IOT_GAS_LIVE_SECONDS,
    },
  }),
);
