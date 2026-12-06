import { COMPRESSOR_EQUIPMENT } from './air-compressor.js';
import { EXCEL_LAYOUTS } from './excel-row.js';
import { DEPARTMENTS, GRAPH_METRICS, WORKSHEET_ROWS, defaultGraphs } from './graph-schema.js';
import { PLANT_SCHEMAS } from './schema.js';
import { BUILTIN_WORKSHEET_HEADERS } from './worksheet.js';

const derivedOperands = {
  JRE: { 5: ['Piping Building 1#', 'Piping Building 3#'] },
  UNILAND: {
    0: ['Indoor', 'Vacum box indoor'],
    1: ['Outdoor', 'Vacum box outdoor', 'Line compressor outdoor'],
    4: ['Heat Exchanger', 'Piping'],
  },
};

export function buildBuiltinMeterConfig(factory) {
  if (!Object.hasOwn(PLANT_SCHEMAS, factory)) throw new RangeError('Unknown factory');
  const schema = PLANT_SCHEMAS[factory];
  const ids = schema.rows.map((row, index) => `${factory}:r${row.legacyIndex ?? index}`);
  const rowId = (name) => {
    const index = schema.rows.findIndex((row) => row.name === name);
    if (index < 0) throw new RangeError('Unknown seeded equipment: ' + name);
    return ids[index];
  };
  const meterId = (id, index) => `${id}:m${Number(index) + 1}`;
  if (new Set(ids).size !== ids.length) throw new RangeError('Duplicate seeded equipment ID');

  const rows = schema.rows.map((row, index) => {
    const id = ids[index];
    const rules = {};
    for (const key of [
      'isTotal',
      'allowInactive',
      'floorNetAtZero',
      'reportFrom',
      'optionalImport',
    ])
      if (Object.hasOwn(row, key)) rules[key] = row[key];
    if (row.deductMeters)
      rules.deductMeters = row.deductMeters.map(({ name, meter }) => meterId(rowId(name), meter));
    if (row.netMeter !== undefined) rules.netMeter = meterId(id, row.netMeter);
    if (row.meterReportFrom)
      rules.meterReportFrom = Object.fromEntries(
        Object.entries(row.meterReportFrom).map(([slot, time]) => [meterId(id, slot), time]),
      );
    if (row.zeroWhenUnavailable)
      rules.zeroWhenUnavailable = row.zeroWhenUnavailable.map((slot) => meterId(id, slot));
    const meters = row.factors.map((factor, slot) => {
      const value = String(factor);
      if (!(factor > 0) || !/^\d+(?:\.\d+)?$/.test(value))
        throw new RangeError('Invalid seed factor');
      return {
        id: meterId(id, slot),
        label: row.meterNames?.[slot] ?? `Meter ${slot + 1}`,
        explicitLabel: row.meterNames?.[slot] !== undefined,
        factor: factor === 1 ? { kind: 'direct' } : { kind: 'multiply', value },
        archived: false,
      };
    });
    return {
      id,
      name: row.name,
      notes: '',
      unit: row.unit,
      reportNo: row.no,
      archived: false,
      graphKey: `r${row.legacyIndex ?? index}`,
      aliases: [...(row.aliases ?? [])],
      ...(row.displayName !== undefined ? { displayName: row.displayName } : {}),
      ...(row.ratioLabel !== undefined ? { ratioLabel: row.ratioLabel } : {}),
      ...Object.fromEntries(
        ['legacyIndex', 'previousNo', 'layout3No']
          .filter((key) => Object.hasOwn(row, key))
          .map((key) => [key, row[key]]),
      ),
      meters,
      rules,
    };
  });

  const excel = EXCEL_LAYOUTS[factory];
  const headers = BUILTIN_WORKSHEET_HEADERS[factory];
  const worksheetColumns = WORKSHEET_ROWS[factory].map((index, slot) => ({
    key: 'w' + slot,
    header: headers[factory === 'JRE' ? slot + 1 : slot],
    kind: index === null ? 'sum' : 'equipment',
    operands: index === null ? derivedOperands[factory][slot].map(rowId) : [ids[index]],
  }));
  const aliases = Object.fromEntries(rows.map(({ id, graphKey }) => [graphKey, id]));
  const metrics = GRAPH_METRICS[factory].map(({ key, ...metric }) => {
    let id = aliases[key] ?? key;
    if (key.startsWith('w')) {
      const column = worksheetColumns[Number(key.slice(1))];
      id = column.kind === 'equipment' ? column.operands[0] : `${factory}:worksheet:${key}`;
    }
    aliases[key] = id;
    return { id, key, ...metric };
  });

  return {
    schema: 'meter-config/v1',
    factory,
    rows,
    report: {
      name: schema.name,
      reportPrefix: schema.reportPrefix,
      utilityPrefix: schema.utilityPrefix,
      compressorEquipment: factory === 'JRE' ? COMPRESSOR_EQUIPMENT.map(rowId) : [],
    },
    excel: {
      startColumn: excel.start,
      columns: excel.columns.map(({ column, source, ...properties }) => {
        const kind = { row: 'equipment', unmapped: 'blank' }[source] ?? source;
        const ref =
          kind === 'equipment'
            ? rowId(properties.name)
            : ['blank', 'separator'].includes(kind)
              ? undefined
              : `special:${kind}${properties.index === undefined ? '' : ':' + properties.index}`;
        const defined = Object.fromEntries(
          Object.entries(properties).filter(([, value]) => value !== undefined),
        );
        return { column, kind, ...defined, ...(ref ? { ref } : {}) };
      }),
    },
    worksheet: { dateHeader: factory === 'JRE' ? headers[0] : null, columns: worksheetColumns },
    graph: {
      aliases,
      metrics,
      departments: Object.entries(DEPARTMENTS).map(([id, [name, nameZh]]) => ({
        id,
        name,
        nameZh,
        members: metrics.filter((metric) => metric.department === id).map((metric) => metric.id),
      })),
      presets: defaultGraphs(factory).map(({ series, ...preset }) => ({
        ...preset,
        series: series.map((key) => aliases[key]),
      })),
    },
  };
}
