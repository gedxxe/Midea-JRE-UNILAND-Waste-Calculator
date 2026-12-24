import { validDate, dayDiff, shiftDate, round } from './numbers.js';
import { canonicalGraphRecord, graphMetrics } from './graph-schema.js';
import { UTILITIES, PLANT_SCHEMAS, beforeMeterReporting } from './schema.js';
import { meterConfigView } from './meter-config.js';
import { workMinutes, isWorkingHours } from './reading-period.js';

// The automatic zero before a reporting date is no value of the period (rule J7).
export const measuredKeys = (plant, values, date) =>
  Object.keys(values).filter(
    (key) =>
      Number.isFinite(values[key]) &&
      !beforeMeterReporting(PLANT_SCHEMAS[plant].rows[key.slice(1)], date),
  );
export const graphHasValues = (record) =>
  !record.noValues && Object.values(record.values || {}).some(Number.isFinite);

// Compare only periods containing plottable values; empty copies cannot obscure a point.
export function relatedGraphPeriods(record, records) {
  if (!graphHasValues(record)) return [];
  return records.filter(
    (other) =>
      other !== record &&
      !other.superseded &&
      graphHasValues(other) &&
      (other.periodKind || 'daily') === (record.periodKind || 'daily') &&
      record.startDate < other.endDate &&
      other.startDate < record.endDate,
  );
}

export function monthRange(month) {
  if (!/^20\d{2}-\d{2}$/.test(month || '') || !validDate(month + '-01')) return null;
  const [year, number] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { start: month + '-01', end: month + '-' + days, days };
}
export function adjacentMonth(month, offset) {
  if (!monthRange(month)) return '';
  const [year, number] = month.split('-').map(Number);
  const next = new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
  return monthRange(next) ? next : '';
}
// Attribute the full saved total to its report-start month. Never prorate a period.
export function monthlyPeriods(month, records) {
  const range = monthRange(month);
  if (!range) return null;
  const inMonth = records.filter((r) => r.startDate >= range.start && r.startDate <= range.end);
  const valid = inMonth.filter(
    (r) => !r.overlap && !r.superseded && !r.noValues && dayDiff(r.startDate, r.endDate) > 0,
  );
  const ambiguous = (r) =>
    valid.some(
      (other) => other !== r && other.startDate < r.endDate && r.startDate < other.endDate,
    );
  const usable = valid.filter((r) => !ambiguous(r));
  const cells = [];
  for (let day = 0; day < range.days;) {
    const date = shiftDate(range.start, day);
    const record = usable.find((r) => r.startDate === date) || null;
    const span = record ? Math.min(dayDiff(record.startDate, record.endDate), range.days - day) : 1;
    cells.push({ date, span, record });
    day += span;
  }
  return {
    ...range,
    cells,
    excluded: inMonth.filter((r) => !usable.includes(r)),
    count: usable.length,
  };
}

// Read the saved English outputs, not today's engine or raw cumulative readings.
// Old snapshots remain immutable and retain the result approved at their revision.
export function graphValues(snapshot, plant, { stockIncreases = false, config } = {}) {
  const schema = meterConfigView(
    plant,
    config,
    snapshot?.draft?.meterConfigVersion ?? snapshot?.meterConfigVersion ?? config?.version ?? 0,
  );
  const metrics = graphMetrics(plant, schema);
  const values = {};
  const report =
    typeof snapshot?.output?.reportText === 'string' ? snapshot.output.reportText.split('\n') : [];
  const worksheet =
    typeof snapshot?.output?.worksheetText === 'string'
      ? snapshot.output.worksheetText.split('\n')
      : [];
  function extract(lines, prefix, unit = '', gasBalance = false) {
    const matches = lines.filter((line) => line.startsWith(prefix));
    if (matches.length !== 1) return null;
    const text = matches[0].slice(prefix.length);
    if (text === '-' || text.startsWith('- ')) return null;
    const match = /^([+-]?\d+(?:\.\d+)?)(.*)$/.exec(text);
    if (!match || !Number.isFinite(Number(match[1])) || Math.abs(Number(match[1])) > 1e15)
      return null;
    if (!gasBalance && /^[+-]/.test(match[1])) return null;
    if (!stockIncreases && /^[+-]/.test(match[1])) return null;
    const suffix = unit ? ' ' + unit : '';
    if (
      match[2] !== suffix &&
      !(unit && match[2].startsWith(suffix + ' (') && match[2].endsWith(')'))
    )
      return null;
    // Reports encode measured stock gains as +mass, not positive consumption.
    if (match[1].startsWith('+'))
      return gasBalance && match[2].startsWith(suffix + ' (measured stock increase)')
        ? -Number(match[1])
        : null;
    return Number(match[1]);
  }
  const worksheetColumns = schema.document.worksheet.columns;
  const worksheetIds = new Set();
  if (worksheet[0] === plant + ' ELECTRICAL WORKSHEET:')
    worksheetColumns.forEach(({ key, header }) => {
      const id = schema.version ? schema.document.graph.aliases[key] : key;
      worksheetIds.add(id);
      values[id] = extract(worksheet.slice(1), header + ': ');
    });
  schema.rows.forEach((row, i) => {
    const key = schema.version ? row.id : 'r' + (row.legacyIndex ?? i);
    if (worksheetIds.has(key)) return;
    const numbers = new Set([
      row.no,
      ...(!schema.version && row.previousNo ? [row.previousNo] : []),
      ...(!schema.version && row.layout3No ? [row.layout3No] : []),
    ]);
    if (!schema.version && plant === 'UNILAND' && row.legacyIndex < 28)
      numbers.add(String(row.legacyIndex + 1));
    const prefixes = [...numbers].map((no) => no + '. ' + (row.displayName || row.name) + ': ');
    const matching = report.filter((line) => prefixes.some((prefix) => line.startsWith(prefix)));
    const prefix = prefixes.find((p) => matching[0]?.startsWith(p));
    const value = matching.length === 1 ? extract(matching, prefix, row.unit) : null;
    values[key] =
      value === null ? null : round(value * (row.unit.toLowerCase() === 'mwh' ? 1000 : 1), 8);
  });
  // Check notes can repeat utility labels; only the report body contains measured values.
  const checksStart = report.indexOf('CHECK RAW DATA:');
  const utilityReport = checksStart < 0 ? report : report.slice(0, checksStart);
  UTILITIES[plant].forEach(([name, unit], i) => {
    values['u' + i] = extract(
      utilityReport,
      schema.utilityPrefix + ' ' + name + ': ',
      unit,
      unit === 'Kg',
    );
  });
  for (const metric of metrics)
    if (metric.utilityIndex !== undefined)
      values[metric.key] = extract(
        utilityReport,
        schema.utilityPrefix + ' ' + UTILITIES[plant][metric.utilityIndex][0] + ': ',
        'Kg',
        true,
      );
  return Object.fromEntries(metrics.map((m) => [m.key, values[m.key] ?? null]));
}
export function graphRecords(rows, plant, history = [], { lookup, config } = {}) {
  const rowVersion = ({ snapshot }) =>
    snapshot?.draft?.meterConfigVersion ?? snapshot?.meterConfigVersion ?? 0;
  const newest = Math.max(0, ...rows.map(rowVersion));
  const catalog = config ?? lookup?.(plant, newest);
  const records = rows.map((row) => {
    const version = rowVersion(row);
    const source = lookup?.(plant, version) ?? (config?.version === version ? config : undefined);
    const metrics = graphMetrics(plant, source);
    const period = row.snapshot?.period;
    const working = isWorkingHours(period);
    const values =
      row.snapshot?.periodValid === false
        ? Object.fromEntries(metrics.map((metric) => [metric.key, null]))
        : {
            ...graphValues(row.snapshot, plant, { stockIncreases: true, config: source }),
            ...row.gasProjection,
          };
    const stockIncrease = metrics
      .filter((metric) => metric.unit === 'kg' && values[metric.key] < 0)
      .map((metric) => metric.key);
    for (const key of stockIncrease) values[key] = Math.abs(values[key]);
    const noValues = !measuredKeys(plant, values, row.start_date).length;
    return canonicalGraphRecord(plant, catalog, {
      id: row.id,
      ...(version ? { meterConfigVersion: version } : {}),
      ...(row.derived ? { derived: true, sourcePeriods: row.sourcePeriods } : {}),
      ...(row.gasProjection
        ? { gasProjected: Object.keys(row.gasProjection), sourcePeriods: row.sourcePeriods }
        : {}),
      ...(stockIncrease.length ? { stockIncrease } : {}),
      ...(row.superseded ? { superseded: true, dailyCoverage: row.dailyCoverage === true } : {}),
      revision: row.revision,
      ...(Number.isInteger(row.checkpoint_revision)
        ? { checkpointRevision: row.checkpoint_revision }
        : {}),
      ...(row.snapshot?.periodValid === false ? { periodValid: false } : {}),
      startDate: row.start_date,
      // A daily plotting slot; the true reading timestamps remain explicit below.
      endDate: working ? shiftDate(row.start_date, 1) : row.end_date,
      ...(working
        ? {
            periodKind: period.kind,
            readingEndDate: row.end_date,
            startTime: period.startTime,
            endTime: period.endTime,
            minutes: workMinutes({ ...period, startDate: row.start_date, endDate: row.end_date }),
          }
        : {}),
      values,
      ...(noValues ? { noValues } : {}),
      ...(row.autosaved ? { autosaved: true, complete: row.snapshot?.complete === true } : {}),
      source: 'report',
    });
  });
  for (const row of history) {
    const superseded = records.some(
      (r) =>
        r.source === 'report' &&
        graphHasValues(r) &&
        r.startDate < row.end_date &&
        row.start_date < r.endDate,
    );
    records.push(
      canonicalGraphRecord(plant, catalog, {
        id: row.id,
        revision: null,
        startDate: row.start_date,
        endDate: row.end_date,
        source: 'excel',
        sourceLabel: row.source_name + ' · ' + row.source_sheet + '!' + row.source_range,
        superseded,
        values: Object.fromEntries(
          graphMetrics(plant).map((m) => [
            m.key,
            Number.isFinite(row.metric_values?.[m.key]) ? row.metric_values[m.key] : null,
          ]),
        ),
      }),
    );
  }
  // Keep every latest revision in the response. Overlapping periods remain visible
  // in the data table, but neither is plotted as an unambiguous daily observation.
  records.sort(
    (a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate),
  );
  const plottable = records.map(graphHasValues);
  const overlaps = new Set();
  for (let i = 0; i < records.length; i++)
    for (let j = i + 1; j < records.length && records[j].startDate < records[i].endDate; j++) {
      if (records[i].superseded || records[j].superseded || !plottable[i] || !plottable[j])
        continue;
      overlaps.add(i);
      overlaps.add(j);
    }
  return records.map((row, i) => ({
    ...row,
    days: dayDiff(row.startDate, row.endDate),
    overlap: overlaps.has(i),
    noValues: !plottable[i],
  }));
}
export function graphSegments(records, key) {
  const segments = [];
  let segment = [],
    previous = null;
  for (const row of records) {
    const value = row.values[key];
    if (row.superseded || row.noValues) continue;
    if (
      row.overlap ||
      row.days < 1 ||
      !Number.isFinite(value) ||
      row.stockIncrease?.includes(key)
    ) {
      if (segment.length) segments.push(segment);
      segment = [];
      previous = null;
      continue;
    }
    if (previous && previous.endDate !== row.startDate) {
      segments.push(segment);
      segment = [];
    }
    segment.push({ ...row, value });
    previous = row;
  }
  if (segment.length) segments.push(segment);
  return segments;
}
