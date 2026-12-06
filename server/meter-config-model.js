import { PLANT_SCHEMAS } from '../schema.js';

// TEMPORARY until S-CORE-A lands. Replace with re-exports from ../meter-config.js.
// The legacy template can read the built-in rows. Publication fails closed until
// the shared validator can enforce identity, rules and the complete document.
export function buildBuiltinMeterConfig(factory) {
  return {
    schema: 'meter-config/v1',
    factory,
    report: { name: PLANT_SCHEMAS[factory].name },
    rows: PLANT_SCHEMAS[factory].rows.map((row, index) => {
      const id = `${factory}:r${row.legacyIndex ?? index}`;
      return {
        id,
        name: row.name,
        displayName: row.displayName,
        unit: row.unit,
        reportNo: String(row.no ?? index + 1),
        ratioLabel: row.ratioLabel,
        notes: '',
        meters: (row.factors ?? [1]).map((factor, slot) => ({
          id: `${id}:m${slot + 1}`,
          label: row.meterNames?.[slot] ?? `Meter ${slot + 1}`,
          factor: factor === 1 ? { kind: 'direct' } : { kind: 'multiply', value: String(factor) },
        })),
      };
    }),
  };
}

export function publicMeterConfigProjection(document) {
  return {
    factory: document.factory,
    name: document.report.name,
    rows: document.rows
      .filter((row) => !row.archived)
      .map((row) => ({
        name: row.name,
        unit: row.unit,
        reportNo: row.reportNo,
        ratioLabel: row.ratioLabel,
        meters: row.meters
          .filter((meter) => !meter.archived)
          .map((meter) => ({
            label: meter.label,
            factor: {
              kind: meter.factor.kind,
              ...(meter.factor.kind === 'multiply' ? { value: meter.factor.value } : {}),
            },
          })),
      })),
  };
}

export function validateMeterConfig() {
  return { issues: [{ code: 'METER_CONFIG_UNAVAILABLE', path: 'document' }], warnings: [] };
}
