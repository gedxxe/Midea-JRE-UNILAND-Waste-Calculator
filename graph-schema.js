import { shiftDate } from './numbers.js';
import { PLANT_SCHEMAS, UTILITIES } from './schema.js';
import { configForFactory } from './meter-config.js';

// End readings are exclusive: 18 Sep 08:00 to 21 Sep 08:00 covers 18–20 Sep.
export function periodLabel(start, end) {
  const last = shiftDate(end, -1);
  const short = (date) => date.slice(8) + '/' + date.slice(5, 7);
  if (last === start) return short(start);
  if (start.slice(0, 7) === last.slice(0, 7)) return start.slice(8) + '–' + short(last);
  if (start.slice(0, 4) === last.slice(0, 4)) return short(start) + '–' + short(last);
  return short(start) + '/' + start.slice(2, 4) + '–' + short(last) + '/' + last.slice(2, 4);
}

export function validYAxis(axis) {
  return (
    axis?.mode === 'auto' ||
    (axis?.mode === 'manual' &&
      Number.isFinite(axis.min) &&
      Number.isFinite(axis.max) &&
      axis.min >= 0 &&
      axis.max - axis.min >= 1e-8 &&
      axis.max <= 1e15)
  );
}

export function graphYAxis(values, axis = { mode: 'auto' }) {
  if (!validYAxis(axis)) return null;
  const finite = values.filter(Number.isFinite);
  if (axis.mode === 'manual') {
    return {
      min: axis.min,
      max: axis.max,
      ticks: Array.from({ length: 6 }, (_, i) =>
        i === 5 ? axis.max : axis.min + ((axis.max - axis.min) * i) / 5,
      ),
      clipped: finite.some((v) => v < axis.min || v > axis.max),
    };
  }
  const maximum = Math.max(0, ...finite);
  const rough = maximum / 5;
  const power = rough > 0 ? 10 ** Math.floor(Math.log10(rough)) : 1;
  const scaled = rough / power;
  const step = (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power;
  const count = Math.max(1, Math.ceil(maximum / step));
  return {
    min: 0,
    max: count * step,
    ticks: Array.from({ length: count + 1 }, (_, i) => i * step),
    clipped: false,
  };
}

// Departments, metrics and default charts.
export const DEPARTMENTS = {
  branch: ['Branch', '厂区'],
  injection: ['Injection Molding', '注塑'],
  quality: ['Quality', '品质部'],
  logistic: ['Logistics', '物流部'],
  admin: ['Administration', '行政部'],
  other: ['Other meters', '其他电表'],
  utilities: ['Gas and water', '气体与用水'],
};
// Worksheet index, department and chart legend. Aliases never change factory reports.
const worksheetGroups = {
  JRE: [
    ['Indoor', 'branch'],
    ['Outdoor', 'branch'],
    ['Window A', 'branch'],
    ['Window B', 'branch'],
    ['Heat Exchanger', 'branch'],
    ['Piping All', 'branch'],
    ['Piping #1', 'branch'],
    ['Piping #3', 'branch'],
    ['Injection Molding', 'injection'],
    ['Crusher Machine', 'injection'],
    ['Cooling Tower Injection', 'injection'],
    ['Structural Laboratory', 'quality'],
    ['Control Room', 'quality'],
    ['IQC & OQC', 'quality'],
    ['New Laboratory', 'quality'],
    ['Warehouse', 'logistic'],
    ['Charging Forklift', 'logistic'],
    ['Office', 'admin'],
  ],
  UNILAND: [
    ['Indoor Area', 'branch'],
    ['Outdoor Area', 'branch'],
    ['Indoor', 'branch'],
    ['Outdoor', 'branch'],
    ['HE & Piping', 'branch'],
    ['Vacuum Box Indoor', 'branch'],
    ['Vacuum Box Outdoor', 'branch'],
    ['Outdoor Line Compressor Area', 'branch'],
    ['Machine Stamping', 'injection'],
    ['Injection Molding', 'injection'],
    ['PCB Trial Line', 'quality'],
    ['10HP Enthalpy Lab', 'quality'],
    ['20HP Climate Chamber', 'quality'],
    ['OQC Testing Room B', 'quality'],
    ['IQC Testing Room B', 'quality'],
    ['Charger Forklift Area', 'logistic'],
  ],
};
// Report row indices for worksheet columns; null means a derived worksheet value.
export const WORKSHEET_ROWS = {
  JRE: [1, 2, 3, 4, 5, null, 15, 16, 6, 7, 8, 19, 20, 21, 22, 25, 24, 17],
  UNILAND: [
    null,
    null,
    'Indoor',
    'Outdoor',
    null,
    'Vacum box indoor',
    'Vacum box outdoor',
    'Line compressor outdoor',
    'Machine Stamping',
    'Injection Molding',
    'Line PCB Trial Product',
    '10HP Enthalpy Difference Lab',
    '20HP Test chamber Lab',
    'OQC- Testing Room B',
    'IQC- Testing Room B',
    'Charger Forklift Area',
  ].map((name) =>
    name === null ? null : PLANT_SCHEMAS.UNILAND.rows.findIndex((row) => row.name === name),
  ),
};
export const GRAPH_METRICS = Object.fromEntries(
  ['JRE', 'UNILAND'].map((plant) => {
    const metrics = worksheetGroups[plant].map(([label, department], i) => ({
      key: 'w' + i,
      label,
      department,
      unit: 'kWh',
    }));
    PLANT_SCHEMAS[plant].rows.forEach((row, i) => {
      if (!WORKSHEET_ROWS[plant].includes(i))
        metrics.push({
          key: 'r' + (row.legacyIndex ?? i),
          label: row.name,
          department: plant === 'JRE' && row.name === 'Warehouse Lighting' ? 'logistic' : 'other',
          unit: 'kWh',
        });
    });
    UTILITIES[plant].forEach(([name, unit], i) => {
      if (unit)
        metrics.push({
          key: 'u' + i,
          label: name,
          department: 'utilities',
          unit: unit === 'Kg' ? 'kg' : unit,
        });
    });
    if (plant === 'UNILAND')
      for (const i of [0, 2, 3, 5])
        metrics.push({
          key: 'kg' + i,
          label: UTILITIES[plant][i][0],
          department: 'utilities',
          unit: 'kg',
          utilityIndex: i,
        });
    return [plant, metrics];
  }),
);
export function departmentTitle(plant, department) {
  if (department === 'branch')
    return plant === 'JRE'
      ? ['Branch 1 / JRE', '一厂 / JRE']
      : ['Branch 2 / UNILAND', '二厂 / UNILAND'];
  const [en, zh] = DEPARTMENTS[department];
  return [plant + ' ' + en, plant + '工厂' + zh];
}
export function defaultGraphs(plant, config) {
  if (config?.version) return configForFactory(plant, config).document.graph.presets;
  const groups =
    plant === 'JRE'
      ? [
          ['branch', [1, 2, 3, 4]],
          ['branch', [0, 5]],
          ['injection', [8]],
          ['injection', [9, 10]],
          ['quality', [12, 14]],
          ['quality', [11]],
          ['quality', [13]],
          ['logistic', [15, 16]],
          ['admin', [17]],
        ]
      : [
          ['branch', [1]],
          ['branch', [0, 4]],
          ['injection', [9]],
          ['injection', [8]],
          ['quality', [10]],
          ['quality', [11, 12, 13, 14]],
          ['logistic', [15]],
        ];
  return groups.map(([department, indices]) => {
    const [en, zh] = departmentTitle(plant, department);
    return {
      titleEn: en + ' electrical consumption',
      titleZh: zh + '用电量',
      unit: 'kWh',
      series: indices.map((i) => 'w' + i),
      yAxis: { mode: 'auto' },
    };
  });
}
export function graphMetrics(plant, config, { records, selected = [] } = {}) {
  const { document, version } = configForFactory(plant, config);
  if (!version) return document.graph.metrics.map(({ id, ...metric }) => metric);
  const archived = new Set(document.rows.filter((row) => row.archived).map(({ id }) => id));
  const keep = new Set(selected.map((key) => document.graph.aliases[key] ?? key));
  const legacyLabels = new Map(
    configForFactory(plant).document.graph.metrics.map(({ id, label }) => [id, label]),
  );
  return document.graph.metrics
    .filter(
      ({ id }) =>
        !records ||
        !archived.has(id) ||
        keep.has(id) ||
        records.some((record) => Number.isFinite(record.values?.[id])),
    )
    .map((metric) => ({
      ...metric,
      key: metric.id,
      customLabel: metric.label !== legacyLabels.get(metric.id),
    }));
}

export function graphDepartmentIds(plant, config) {
  return configForFactory(plant, config).document.graph.departments.map(({ id }) => id);
}

export function graphKey(plant, config, key) {
  return config?.version
    ? (configForFactory(plant, config).document.graph.aliases[key] ?? key)
    : key;
}

export function canonicalGraphRecord(plant, config, record) {
  if (!config?.version) return record;
  const key = (id) => graphKey(plant, config, id);
  return {
    ...record,
    values: Object.fromEntries(
      Object.entries(record.values ?? {}).map(([k, value]) => [key(k), value]),
    ),
    ...(record.stockIncrease ? { stockIncrease: record.stockIncrease.map(key) } : {}),
  };
}

export function validGraph(plant, input, meterConfig) {
  if (
    !input ||
    typeof input.titleEn !== 'string' ||
    typeof input.titleZh !== 'string' ||
    input.titleEn.length > 160 ||
    input.titleZh.length > 100 ||
    (input.titleId !== undefined &&
      (typeof input.titleId !== 'string' || input.titleId.length > 160)) ||
    !Array.isArray(input.series)
  )
    return null;
  const metrics = graphMetrics(plant, meterConfig);
  const series = input.series.map((key) => graphKey(plant, meterConfig, key));
  const yAxis = input.yAxis ?? { mode: 'auto' };
  if (!validYAxis(yAxis)) return null;
  if (!metrics?.some((m) => m.unit === input.unit)) return null;
  if (
    input.series.length > metrics.length ||
    new Set(series).size !== series.length ||
    series.some((key) => !metrics.some((m) => m.key === key && m.unit === input.unit))
  )
    return null;
  return {
    titleEn: input.titleEn,
    titleZh: input.titleZh,
    ...(input.titleId !== undefined ? { titleId: input.titleId } : {}),
    unit: input.unit,
    series,
    yAxis:
      yAxis.mode === 'manual'
        ? { mode: 'manual', min: yAxis.min, max: yAxis.max }
        : { mode: 'auto' },
  };
}
