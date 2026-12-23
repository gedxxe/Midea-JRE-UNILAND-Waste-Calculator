import { COMPRESSOR_EQUIPMENT } from './utilities.js';
import { EXCEL_LAYOUTS, BUILTIN_WORKSHEET_HEADERS } from './excel-row.js';
import { DEPARTMENTS, GRAPH_METRICS, WORKSHEET_ROWS, defaultGraphs } from './graph-schema.js';
import { PLANT_SCHEMAS, emptyMeterRow, beforeMeterReporting } from './schema.js';
import { normalizeName, validDate } from './numbers.js';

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

// Upgrades of editable drafts from earlier meter layouts.
export const JRE_METER_LAYOUT = 8;
export const UNILAND_METER_LAYOUT = 4;
export const JRE_LAYOUT6_FACTORS = { 2: [1, 40] };
export const LEGACY_JRE_FACTORS = {
  ...JRE_LAYOUT6_FACTORS,
  3: [1, 90, 90, 40, 40],
  4: [1],
  15: [40],
  16: [1],
  25: [40, 1, 1],
};
export const JRE_LAYOUT3_FACTORS = {
  ...JRE_LAYOUT6_FACTORS,
  3: [1, 90, 90, 40, 40, 1],
  15: [40, 1],
};
export const JRE_LAYOUT2_FACTORS = { ...JRE_LAYOUT3_FACTORS, 4: [1], 16: [1] };

export function moveLegacyValues(values) {
  const moved = values.map((row) => [...row]);
  moved[3].push(moved[25][2]);
  moved[15].push(moved[25][1]);
  moved[25] = [moved[25][0]];
  return moved;
}

export function moveLegacyIssues(issues) {
  return (Array.isArray(issues) ? issues : []).map((issue) => {
    if (issue?.rowIndex !== 25 || ![1, 2].includes(issue.meterIndex)) return issue;
    const rowIndex = issue.meterIndex === 1 ? 15 : 3;
    const meterIndex = issue.meterIndex === 1 ? 1 : 5;
    const message =
      typeof issue.message === 'string'
        ? issue.message.replace(
            `Warehouse Area, meter ${issue.meterIndex + 1}:`,
            `${meterConfigView('JRE').rows[rowIndex].name}, meter ${meterIndex + 1}:`,
          )
        : issue.message;
    return { ...issue, rowIndex, meterIndex, message };
  });
}

// Upgrade an editable copy only. Stored report outputs and graph history stay untouched.
export function migrateMeterLayout(input, config) {
  if (input?.meterConfigVersion !== undefined) {
    const version = input.meterConfigVersion;
    if (
      !Number.isSafeInteger(version) ||
      version < 1 ||
      !['JRE', 'UNILAND'].includes(input.plantKey) ||
      input.meterLayout !== (input.plantKey === 'JRE' ? JRE_METER_LAYOUT : UNILAND_METER_LAYOUT)
    )
      throw Error('Invalid meter configuration marker.');
    configForFactory(input.plantKey, config, version);
    return input;
  }
  if (input?.plantKey === 'UNILAND') {
    if (input.meterLayout === UNILAND_METER_LAYOUT) return input;
    if (input.meterLayout !== undefined && ![1, 2, 3].includes(input.meterLayout))
      throw new Error('Unknown meter layout.');
    const version = input.meterLayout || 1;
    const oldCount = { 1: 28, 2: 30, 3: 31 }[version];
    const oldIndex = (row) =>
      version === 3
        ? row.layout3No
          ? Number(row.layout3No) - 1
          : -1
        : version === 2
          ? row.previousNo
            ? Number(row.previousNo) - 1
            : -1
          : row.legacyIndex < 28
            ? row.legacyIndex
            : -1;
    const oldFactors = (row) =>
      version < 3 && (version === 1 || [4, 5, 6, 7, 8, 11].includes(row.legacyIndex))
        ? [row.factors[0]]
        : row.factors;
    if (
      input.rows?.length !== oldCount ||
      meterConfigView('UNILAND').rows.some((row) => {
        const index = oldIndex(row);
        return (
          index >= 0 &&
          ['start', 'end'].some(
            (side) =>
              !Array.isArray(input.rows[index]?.[side]) ||
              input.rows[index][side].length !== oldFactors(row).length,
          )
        );
      })
    )
      throw new Error('Invalid legacy meter layout.');
    const next = structuredClone(input);
    next.rows = meterConfigView('UNILAND').rows.map((row) => {
      const index = oldIndex(row);
      if (index < 0)
        return {
          start: row.factors.map(() => ''),
          end: row.factors.map(() => ''),
          inactive: false,
        };
      const values = structuredClone(input.rows[index]);
      for (const side of ['start', 'end'])
        while (values[side].length < row.factors.length) values[side].push('');
      return values;
    });
    next.importIssues = (input.importIssues || []).map((issue) => ({
      ...issue,
      rowIndex: meterConfigView('UNILAND').rows.findIndex(
        (row) => oldIndex(row) === issue.rowIndex,
      ),
    }));
    next.meterLayout = UNILAND_METER_LAYOUT;
    return next;
  }
  if (input?.plantKey !== 'JRE') return input;
  if (
    input.meterLayout !== undefined &&
    ![1, 2, 3, 4, 5, 6, 7, JRE_METER_LAYOUT].includes(input.meterLayout)
  )
    throw new Error('Unknown meter layout.');
  if (input.meterLayout === JRE_METER_LAYOUT) return input;
  const rows = input.rows;
  const matches = (factors, count = 29) =>
    rows?.length === count &&
    rows.every((row, i) =>
      ['start', 'end'].every(
        (side) =>
          Array.isArray(row?.[side]) &&
          row[side].length ===
            (factors[i] || JRE_LAYOUT6_FACTORS[i] || meterConfigView('JRE').rows[i].factors).length,
      ),
    );
  const layout =
    input.meterLayout ||
    (matches({ 2: meterConfigView('JRE').rows[2].factors }, 32)
      ? 7
      : matches({}, 32)
        ? 6
        : matches({}, 31)
          ? 5
          : matches({}, 30)
            ? 4
            : matches(JRE_LAYOUT3_FACTORS, 30)
              ? 3
              : matches(JRE_LAYOUT2_FACTORS)
                ? 2
                : matches(LEGACY_JRE_FACTORS)
                  ? 1
                  : null);
  if (!layout) return input;
  if (
    !matches(
      layout === 1
        ? LEGACY_JRE_FACTORS
        : layout === 2
          ? JRE_LAYOUT2_FACTORS
          : layout === 3
            ? JRE_LAYOUT3_FACTORS
            : layout === 7
              ? { 2: meterConfigView('JRE').rows[2].factors }
              : {},
      layout >= 6 ? 32 : layout >= 5 ? 31 : layout >= 3 ? 30 : 29,
    )
  )
    throw Error('Invalid legacy meter layout.');
  const next = structuredClone(input);
  for (const side of ['start', 'end']) {
    const values = rows.map((row) => row[side]);
    const moved = layout === 1 ? moveLegacyValues(values) : values;
    next.rows.forEach((row, i) => {
      row[side] = [...moved[i]];
    });
    if (layout < 3) next.rows[4][side].push('');
    if (layout < 4) next.rows[15][side].push('');
    if (layout < 7) next.rows[2][side].push('');
  }
  if (layout < 3) next.rows.push({ start: [''], end: [''], inactive: false });
  if (layout < 5) next.rows.push({ start: [''], end: [''], inactive: false });
  if (layout < 6)
    next.rows.push(emptyMeterRow(meterConfigView('JRE').rows[31], input.startDate, input.endDate));
  next.meterLayout = JRE_METER_LAYOUT;
  if (next.utilities?.length === 5) next.utilities.push({ value: '', note: '' });
  next.airCompressor ??= { start: '', end: '' };
  if (layout === 1) next.importIssues = moveLegacyIssues(input.importIssues);
  return next;
}

// Versions: canonical text, hash, resolver and draft views.
const factories = ['JRE', 'UNILAND'];
const floor = '2026-12-05T00:00+07:00';
const documentLimit = 192 * 1024;
const encoder = new TextEncoder();
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (value, allowed) =>
  object(value) && Object.keys(value).every((key) => allowed.includes(key));
const keyOfName = (name) => normalizeName(name).replace(/\s/g, '');

export function canonicalMeterConfig(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalMeterConfig).join(',') + ']';
  if (object(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + canonicalMeterConfig(value[key]));
    return '{' + entries.join(',') + '}';
  }
  throw new TypeError('Expected JSON configuration data');
}

// SHA-256 constants and compression from FIPS 180-4. Keep the sync API pure in Node and browsers.
const sha256Constants = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotate = (word, distance) => (word >>> distance) | (word << (32 - distance));

export function meterConfigHash(document) {
  const bytes = encoder.encode(canonicalMeterConfig(document));
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const data = new DataView(padded.buffer);
  data.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n);
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const schedule = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) schedule[i] = data.getUint32(offset + 4 * i);
    for (let i = 16; i < 64; i++) {
      const x = schedule[i - 15];
      const y = schedule[i - 2];
      schedule[i] =
        schedule[i - 16] +
        (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
        schedule[i - 7] +
        (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      const t1 =
        h +
        (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
        ((e & f) ^ (~e & g)) +
        sha256Constants[i] +
        schedule[i];
      const t2 = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((word, i) => {
      state[i] += word;
    });
  }
  return Array.from(state, (word) => word.toString(16).padStart(8, '0')).join('');
}

function instant(value, wibOnly = false) {
  if (typeof value !== 'string') return NaN;
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  if (
    !match ||
    !validDate(match[1]) ||
    (wibOnly && (value.length !== 22 || !value.endsWith('+07:00')))
  )
    return NaN;
  return Date.parse(value);
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const builtins = new Map();
function builtin(factory) {
  if (!factories.includes(factory)) return undefined;
  if (!builtins.has(factory)) {
    const document = buildBuiltinMeterConfig(factory);
    builtins.set(
      factory,
      freeze({
        factory,
        version: 0,
        effectiveFrom: null,
        documentHash: meterConfigHash(document),
        document,
      }),
    );
  }
  return builtins.get(factory);
}

export function createMeterConfigResolver(catalog = []) {
  const entries = new Map(factories.map((factory) => [factory, new Map([[0, builtin(factory)]])]));
  for (const item of catalog) {
    const { factory, version, effectiveFrom, document } = item;
    if (
      !entries.has(factory) ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      document?.factory !== factory ||
      document.schema !== 'meter-config/v1'
    )
      throw new TypeError('Invalid meter configuration envelope');
    if (version === 0) {
      if (effectiveFrom !== null || meterConfigHash(document) !== builtin(factory).documentHash)
        throw new TypeError('Invalid built-in meter configuration');
      continue;
    }
    const versions = entries.get(factory);
    if (versions.has(version) || !Number.isFinite(instant(effectiveFrom, true)))
      throw new TypeError('Invalid meter configuration boundary');
    const documentHash = meterConfigHash(document);
    if (item.documentHash !== undefined && item.documentHash !== documentHash)
      throw new TypeError('Invalid meter configuration hash');
    versions.set(
      version,
      freeze(structuredClone({ factory, version, effectiveFrom, documentHash, document })),
    );
  }
  const timelines = new Map(
    [...entries].map(([factory, versions]) => {
      const sorted = [...versions.values()]
        .filter(({ version }) => version > 0)
        .sort((a, b) => a.version - b.version);
      if (
        sorted.some(
          (item, index) =>
            index > 0 && instant(item.effectiveFrom) <= instant(sorted[index - 1].effectiveFrom),
        )
      )
        throw new TypeError('Invalid meter configuration timeline');
      return [factory, sorted.reverse()];
    }),
  );
  return {
    resolve(factory, startWIB) {
      const time = instant(startWIB);
      if (!timelines.has(factory) || !Number.isFinite(time))
        throw new RangeError('Invalid factory or reading start');
      return (
        timelines.get(factory).find((item) => time >= instant(item.effectiveFrom)) ??
        builtin(factory)
      );
    },
    get(factory, version) {
      return entries.get(factory)?.get(version);
    },
  };
}

export function configForFactory(factory, config, version) {
  const selected = config ?? builtin(factory);
  const document = selected?.document ?? selected;
  const selectedVersion = selected?.version ?? version ?? 0;
  if (
    !document ||
    document.factory !== factory ||
    (version !== undefined && selectedVersion !== version) ||
    (!config && selectedVersion !== 0)
  )
    throw new RangeError('Meter configuration is unavailable for this draft');
  return { document, version: selectedVersion };
}

export function meterConfigForDraft(draft, lookup) {
  const version = draft.meterConfigVersion ?? 0;
  // Array iteration passes an index as the second argument to old one-argument readers.
  const config = typeof lookup === 'function' ? lookup(draft.plantKey, version) : undefined;
  return configForFactory(draft.plantKey, config, version);
}

export function activeMeterCoordinates(view) {
  return view.rows.flatMap((row) =>
    row.slots.map((meter) => ({ id: meter.id, ri: row.storageIndex, mi: meter.storageIndex })),
  );
}

const meterViews = new WeakMap();

// The storage shape includes the full document. This view exposes active calculations and
// carries their original coordinates for input, validation feedback, and observed readings.
export function meterConfigView(factory, config, version) {
  const selected = configForFactory(factory, config, version);
  const { document } = selected;
  if (meterViews.has(document)) return meterViews.get(document);
  const locations = new Map();
  const rows = document.rows.flatMap((row, storageIndex) => {
    if (row.archived) return [];
    const meters = row.meters.flatMap((meter, index) =>
      meter.archived ? [] : [{ ...meter, storageIndex: index }],
    );
    for (const [index, meter] of meters.entries())
      locations.set(meter.id, { name: row.name, meter: index });
    return [{ row, meters, storageIndex }];
  });
  const compiled = rows.map(({ row, meters, storageIndex }) => {
    const { rules } = row;
    const indexOf = (id) => meters.findIndex((meter) => meter.id === id);
    const factors = meters.map(({ factor }) => (factor.kind === 'direct' ? '1' : factor.value));
    const legacyRatio =
      row.ratioLabel &&
      meters.every((meter) =>
        same(
          meter.factor,
          builtin(factory).document.rows.find(({ id }) => id === row.id)?.meters[0].factor,
        ),
      );
    const view = {
      name: row.name,
      unit: row.unit,
      no: row.reportNo,
      ...Object.fromEntries(
        ['displayName', 'legacyIndex', 'previousNo', 'layout3No']
          .filter((key) => Object.hasOwn(row, key))
          .map((key) => [key, row[key]]),
      ),
      ...(row.aliases.length ? { aliases: row.aliases } : {}),
      ...(legacyRatio ? { ratioLabel: row.ratioLabel } : {}),
      ...(meters.some(({ explicitLabel }) => explicitLabel)
        ? { meterNames: meters.map(({ label }) => label) }
        : {}),
      factors: factors.map(Number),
      ...Object.fromEntries(
        ['isTotal', 'allowInactive', 'floorNetAtZero', 'reportFrom', 'optionalImport']
          .filter((key) => Object.hasOwn(rules, key))
          .map((key) => [key, rules[key]]),
      ),
      ...(rules.deductMeters
        ? { deductMeters: rules.deductMeters.map((id) => locations.get(id)) }
        : {}),
      ...(rules.netMeter ? { netMeter: indexOf(rules.netMeter) } : {}),
      ...(rules.meterReportFrom
        ? {
            meterReportFrom: Object.fromEntries(
              Object.entries(rules.meterReportFrom).map(([id, value]) => [indexOf(id), value]),
            ),
          }
        : {}),
      ...(rules.zeroWhenUnavailable
        ? { zeroWhenUnavailable: rules.zeroWhenUnavailable.map(indexOf) }
        : {}),
    };
    Object.defineProperties(view, {
      id: { value: row.id, enumerable: selected.version > 0 },
      notes: { value: row.notes },
      storageIndex: { value: storageIndex },
      slots: { value: meters },
      factorTexts: { value: factors },
    });
    return view;
  });
  const result = { ...selected, ...document.report, rows: compiled };
  // Unpublished editor candidates may be mutated in place. Only cache published inputs.
  if (Object.isFrozen(document)) meterViews.set(document, result);
  return result;
}

export function publicMeterConfigProjection(document) {
  const { factory, report, rows } = document;
  if (!factories.includes(factory) || typeof report?.name !== 'string')
    throw new TypeError('Invalid public meter configuration');
  return {
    factory,
    name: report.name,
    rows: rows
      .filter((row) => !row.archived)
      .map((row) => {
        const meters = row.meters
          .filter((meter) => !meter.archived)
          .map(({ label, factor }) => ({
            label,
            factor:
              factor?.kind === 'multiply'
                ? { kind: 'multiply', value: factor.value }
                : { kind: factor?.kind },
          }));
        if (
          [row.name, row.reportNo, row.unit].some((value) => typeof value !== 'string') ||
          meters.some(({ label, factor }) => typeof label !== 'string' || !validFactor(factor))
        )
          throw new TypeError('Invalid public meter configuration');
        const original = builtin(factory).document.rows.find(({ id }) => id === row.id);
        const ratioLabel =
          original?.ratioLabel &&
          meters.every(({ factor }) => same(factor, original.meters[0].factor))
            ? original.ratioLabel
            : undefined;
        return {
          name: row.name,
          reportNo: row.reportNo,
          unit: row.unit,
          ...(ratioLabel === undefined ? {} : { ratioLabel }),
          meters,
        };
      }),
  };
}

export function remapMeterDraft(draft, sourceConfig, targetConfig) {
  const source = sourceConfig.document ?? sourceConfig;
  const target = targetConfig.document ?? targetConfig;
  const fromVersion = sourceConfig.version ?? 0;
  const toVersion = targetConfig.version ?? 0;
  const factory = draft.plantKey;
  const layout = factory === 'JRE' ? JRE_METER_LAYOUT : UNILAND_METER_LAYOUT;
  if (
    !factories.includes(factory) ||
    factory !== source.factory ||
    factory !== target.factory ||
    !Number.isSafeInteger(fromVersion) ||
    fromVersion < 0 ||
    !Number.isSafeInteger(toVersion) ||
    toVersion < 0 ||
    (draft.meterConfigVersion === undefined ? 0 : draft.meterConfigVersion) !== fromVersion ||
    (fromVersion > 0 && draft.meterLayout !== layout)
  )
    throw new RangeError('Draft configuration does not match');
  const decoded = fromVersion === 0 ? migrateMeterLayout(draft) : draft;
  if (decoded.meterLayout !== layout || decoded.rows?.length !== source.rows.length)
    throw new RangeError('Draft meter layout does not match');
  const values = new Map();
  const inactive = new Set();
  source.rows.forEach((row, index) => {
    const stored = decoded.rows[index];
    for (const side of ['start', 'end']) {
      if (
        !Array.isArray(stored?.[side]) ||
        stored[side].length !== row.meters.length ||
        Array.from(stored[side]).some((value) => typeof value !== 'string' || value.length > 50)
      )
        throw new RangeError('Draft readings do not match configuration');
    }
    if (stored.inactive && row.rules.allowInactive) inactive.add(row.id);
    row.meters.forEach(({ id }, slot) => values.set(id, [stored.start[slot], stored.end[slot]]));
  });
  const next = structuredClone(decoded);
  const destination = new Map();
  next.rows = target.rows.map((row, rowIndex) => {
    const mapped = {
      start: [],
      end: [],
      inactive: !!row.rules.allowInactive && inactive.has(row.id),
    };
    row.meters.forEach(({ id }, meterIndex) => {
      destination.set(id, { rowIndex, meterIndex });
      ['start', 'end'].forEach((side, index) => {
        const seed = beforeMeterReporting({ reportFrom: row.rules.reportFrom }, next[side + 'Date'])
          ? '0'
          : '';
        mapped[side].push(values.get(id)?.[index] ?? seed);
      });
    });
    return mapped;
  });
  if (next.importIssues !== undefined) {
    if (!Array.isArray(next.importIssues)) throw new RangeError('Invalid draft import issues');
    next.importIssues = next.importIssues.flatMap((issue) => {
      if (!issue || typeof issue !== 'object') throw new RangeError('Invalid draft import issue');
      if (issue.rowIndex == null && issue.meterIndex == null) return [issue];
      const sourceRow = source.rows[issue?.rowIndex];
      if (!sourceRow || !Number.isInteger(issue.rowIndex))
        throw new RangeError('Invalid draft import coordinates');
      if (issue.meterIndex == null) {
        const rowIndex = target.rows.findIndex(({ id }) => id === sourceRow.id);
        return rowIndex < 0 ? [] : [{ ...issue, rowIndex }];
      }
      const meter = sourceRow?.meters[issue?.meterIndex];
      if (!meter || !Number.isInteger(issue.rowIndex) || !Number.isInteger(issue.meterIndex))
        throw new RangeError('Invalid draft import coordinates');
      const coordinates = destination.get(meter.id);
      if (!coordinates) return [];
      const result = { ...issue, ...coordinates };
      const oldPrefix = `${sourceRow.name}, meter ${issue.meterIndex + 1}:`;
      if (issue.code === 'RATIO_MISMATCH' && issue.message?.startsWith?.(oldPrefix)) {
        const targetName = target.rows[coordinates.rowIndex].name;
        result.message =
          `${targetName}, meter ${coordinates.meterIndex + 1}:` +
          issue.message.slice(oldPrefix.length);
      }
      return [result];
    });
  }
  if (toVersion > 0) next.meterConfigVersion = toVersion;
  else delete next.meterConfigVersion;
  return next;
}

// Validation of a proposed version.
const candidateKeys = ['factory', 'baseVersion', 'effectiveFrom', 'reason', 'document'];
const documentKeys = ['schema', 'factory', 'rows', 'report', 'worksheet', 'graph', 'excel'];
const rowKeys = [
  'id',
  'name',
  'notes',
  'unit',
  'reportNo',
  'archived',
  'graphKey',
  'aliases',
  'displayName',
  'ratioLabel',
  'legacyIndex',
  'previousNo',
  'layout3No',
  'meters',
  'rules',
];
const immutableRowKeys = [
  'unit',
  'graphKey',
  'ratioLabel',
  'legacyIndex',
  'previousNo',
  'layout3No',
  'rules',
];
const meterKeys = ['id', 'label', 'explicitLabel', 'factor', 'archived'];
const columnKeys = ['column', 'kind', 'ref', 'name', 'unit', 'index', 'gas'];
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const rowIdPattern = new RegExp(`^row:${uuid}$`);
const meterIdPattern = new RegExp(`^meter:${uuid}$`);
const same = (left, right) =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    canonicalMeterConfig(left) === canonicalMeterConfig(right));
const hasControls = (value) => /[\p{Cc}\p{Cs}]/u.test(value);
const clean = (value) => (typeof value === 'string' ? value.trim() : '');

function validLabel(value) {
  return (
    value.length > 0 &&
    [...value].length <= 120 &&
    !hasControls(value) &&
    !value.includes(':') &&
    /[\p{L}\p{N}]/u.test(value) &&
    !/^(?:dd\/mm\/yyyy|hh:mm wib)$/i.test(value)
  );
}

function validFactor(factor) {
  if (!fields(factor, ['kind', 'value'])) return false;
  if (factor.kind === 'direct') return !Object.hasOwn(factor, 'value');
  return (
    factor.kind === 'multiply' &&
    typeof factor.value === 'string' &&
    /^(?:0|[1-9]\d{0,5})(?:\.\d{0,5}[1-9])?$/.test(factor.value) &&
    !['0', '1'].includes(factor.value)
  );
}

function validateSchedule(candidate, head, nowWIB, reject, warn) {
  const effective = instant(candidate.effectiveFrom, true);
  const now = instant(nowWIB, true);
  if (
    !Number.isInteger(candidate.baseVersion) ||
    candidate.baseVersion !== head.version ||
    head.version >= 2147483647
  )
    reject('BASE_VERSION_CHANGED', 'baseVersion');
  if (!Number.isFinite(effective)) reject('EFFECTIVE_FORMAT', 'effectiveFrom');
  else if (effective < instant(floor, true)) reject('EFFECTIVE_BEFORE_FLOOR', 'effectiveFrom');
  else if (head.effectiveFrom && effective <= instant(head.effectiveFrom, true))
    reject('EFFECTIVE_NOT_AFTER_LATEST', 'effectiveFrom');
  if (Number.isFinite(effective) && Number.isFinite(now)) {
    if (Number(candidate.effectiveFrom.slice(0, 4)) > Number(nowWIB.slice(0, 4)) + 5)
      reject('EFFECTIVE_TOO_FAR', 'effectiveFrom');
    else if (effective < now) warn('EFFECTIVE_BACKDATED', 'effectiveFrom');
  }
  if (!Number.isFinite(now)) reject('VALIDATION_CLOCK', 'effectiveFrom');
  const reason = clean(candidate.reason);
  if (!reason || [...reason].length > 500 || hasControls(reason) || reason !== candidate.reason)
    reject('REASON_FORMAT', 'reason');
}

function protectedBindings(document) {
  const rows = new Set(document.report.compressorEquipment);
  const meters = new Set();
  for (const column of document.worksheet.columns)
    if (column.kind === 'sum') for (const id of column.operands) rows.add(id);
  for (const row of document.rows) {
    const rules = row.rules;
    if (
      rules.isTotal ||
      rules.reportFrom ||
      rules.allowInactive ||
      rules.floorNetAtZero ||
      rules.netMeter ||
      rules.deductMeters ||
      rules.meterReportFrom ||
      rules.zeroWhenUnavailable
    )
      rows.add(row.id);
    for (const id of rules.deductMeters ?? []) meters.add(id);
    if (rules.netMeter) meters.add(rules.netMeter);
    for (const id of Object.keys(rules.meterReportFrom ?? {})) meters.add(id);
    for (const id of rules.zeroWhenUnavailable ?? []) meters.add(id);
  }
  return { rows, meters };
}

function validateRows(rows, documents, reject, warn) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 80) {
    reject('ROW_LIMIT', 'document.rows');
    return;
  }
  const [previous] = documents;
  const locked = protectedBindings(previous);
  const priorRows = new Map();
  const priorMeters = new Map();
  const historicalNames = new Map();
  for (const document of documents)
    for (const row of document.rows) {
      if (!priorRows.has(row.id)) priorRows.set(row.id, row);
      for (const meter of row.meters) priorMeters.set(meter.id, row.id);
      for (const name of [row.name, ...row.aliases]) historicalNames.set(keyOfName(name), row.id);
    }
  const rowIds = new Set();
  const meterIds = new Set();
  const currentNames = new Map();
  let activeRow = 0;
  for (const [ri, row] of rows.entries()) {
    const path = `document.rows.${ri}`;
    if (!fields(row, rowKeys)) {
      reject('ROW_SHAPE', path);
      continue;
    }
    const prior = priorRows.get(row.id);
    if (typeof row.id !== 'string' || rowIds.has(row.id) || (!prior && !rowIdPattern.test(row.id)))
      reject('ROW_ID', path + '.id');
    rowIds.add(row.id);
    row.name = clean(row.name);
    if (!validLabel(row.name)) reject('NAME_FORMAT', path + '.name');
    if (
      typeof row.notes !== 'string' ||
      [...row.notes].length > 500 ||
      hasControls(row.notes.replace(/\r\n|\r|\n/g, ''))
    )
      reject('NOTES_FORMAT', path + '.notes');
    else row.notes = row.notes.replace(/\r\n?/g, '\n').trim();
    if (typeof row.archived !== 'boolean') reject('ROW_SHAPE', path + '.archived');
    if (
      row.reportNo !== undefined &&
      row.reportNo !== null &&
      (typeof row.reportNo !== 'string' || !/^[1-9]\d?$/.test(row.reportNo))
    )
      reject('ROW_SHAPE', path + '.reportNo');
    if (prior) {
      for (const key of immutableRowKeys)
        if (!same(row[key], prior[key])) reject('LOCKED_RULE_CHANGED', path + '.' + key);
      const acceptedDisplayName = row.name === prior.name ? prior.displayName : row.name;
      if (row.displayName !== prior.displayName && row.displayName !== acceptedDisplayName)
        reject('LOCKED_RULE_CHANGED', path + '.displayName');
      if (acceptedDisplayName !== undefined) row.displayName = acceptedDisplayName;
    } else if (
      row.unit !== 'kWh' ||
      !same(row.rules, {}) ||
      immutableRowKeys.slice(1, -1).some((key) => Object.hasOwn(row, key)) ||
      Object.hasOwn(row, 'displayName')
    ) {
      reject('LOCKED_RULE_CHANGED', path);
    }
    const inheritedAliases = prior?.aliases ?? [];
    const approvedAliases = [...inheritedAliases];
    if (prior && prior.name !== row.name && !approvedAliases.includes(prior.name))
      approvedAliases.push(prior.name);
    if (!same(row.aliases, inheritedAliases) && !same(row.aliases, approvedAliases))
      reject('LOCKED_RULE_CHANGED', path + '.aliases');
    row.aliases = approvedAliases;
    for (const name of [row.name, ...approvedAliases]) {
      const key = keyOfName(name);
      const owner = historicalNames.get(key) ?? currentNames.get(key);
      if (owner !== undefined && owner !== row.id) reject('NAME_DUPLICATE', path + '.name');
      currentNames.set(key, row.id);
    }
    if (row.archived && locked.rows.has(row.id)) reject('ARCHIVE_BREAKS_RULE', path + '.archived');
    row.reportNo = row.archived ? null : String(++activeRow);

    if (!Array.isArray(row.meters) || row.meters.length < 1 || row.meters.length > 24) {
      reject('METER_LIMIT', path + '.meters');
      continue;
    }
    const labels = new Set();
    row.meters.forEach((meter, mi) => {
      const meterPath = `${path}.meters.${mi}`;
      if (
        !fields(meter, meterKeys) ||
        typeof meter.archived !== 'boolean' ||
        (meter.explicitLabel !== undefined && typeof meter.explicitLabel !== 'boolean')
      ) {
        reject('METER_SHAPE', meterPath);
        return;
      }
      const owner = priorMeters.get(meter.id);
      if (
        typeof meter.id !== 'string' ||
        meterIds.has(meter.id) ||
        (owner === undefined ? !meterIdPattern.test(meter.id) : owner !== row.id)
      )
        reject('METER_ID', meterPath + '.id');
      meterIds.add(meter.id);
      const oldMeter = prior?.meters.find(({ id }) => id === meter.id);
      meter.label = clean(meter.label);
      if (!validLabel(meter.label)) reject('NAME_FORMAT', meterPath + '.label');
      const label = keyOfName(meter.label);
      if (labels.has(label)) reject('NAME_DUPLICATE', meterPath + '.label');
      labels.add(label);
      meter.explicitLabel = !oldMeter || oldMeter.label !== meter.label || oldMeter.explicitLabel;
      if (!validFactor(meter.factor)) reject('FACTOR_FORMAT', meterPath + '.factor');
      else if (
        oldMeter &&
        !same(oldMeter.factor, meter.factor) &&
        (locked.rows.has(row.id) || locked.meters.has(meter.id))
      )
        warn('FACTOR_AFFECTS_RULE', meterPath + '.factor');
      if ((row.archived || meter.archived) && locked.meters.has(meter.id))
        reject('ARCHIVE_BREAKS_RULE', meterPath + '.archived');
    });
    if (!row.archived && !row.meters.some((meter) => meter?.archived === false))
      reject('ACTIVE_METER_REQUIRED', path + '.meters');
  }
  if (meterIds.size > 240) reject('FACTORY_METER_LIMIT', 'document.rows');
  for (const id of priorRows.keys())
    if (!rowIds.has(id)) reject('ROW_REMOVED', 'document.rows', id);
  for (const id of priorMeters.keys())
    if (!meterIds.has(id)) reject('METER_REMOVED', 'document.rows', id);
}

export function columnNumber(column) {
  if (typeof column !== 'string' || !/^[A-Z]{1,3}$/.test(column)) return NaN;
  const position = [...column].reduce((number, char) => number * 26 + char.charCodeAt(0) - 64, 0);
  return position <= 16384 ? position : NaN;
}

function validateExcel(excel, rows, seed, previous, reject, warn) {
  if (
    !fields(excel, ['startColumn', 'columns']) ||
    !Array.isArray(excel.columns) ||
    !excel.columns.length ||
    excel.columns.length > 128
  ) {
    reject('EXCEL_SHAPE', 'document.excel');
    return;
  }
  const start = columnNumber(excel.startColumn);
  if (!Number.isFinite(start)) reject('EXCEL_COLUMN_FORMAT', 'document.excel.startColumn');
  const reserved = new Map(
    seed.excel.columns
      .filter(({ ref }) => ref?.startsWith('special:'))
      .map((column) => [column.ref, column]),
  );
  const byId = new Map(rows.filter(object).map((row) => [row.id, row]));
  const addresses = new Set();
  const targets = new Set();
  excel.columns.forEach((column, index) => {
    const path = `document.excel.columns.${index}`;
    if (
      !fields(column, columnKeys) ||
      (column.name !== undefined &&
        (typeof column.name !== 'string' ||
          [...column.name].length > 120 ||
          hasControls(column.name)))
    ) {
      reject('EXCEL_SHAPE', path);
      return;
    }
    const position = columnNumber(column.column);
    if (addresses.has(column.column)) reject('EXCEL_COLUMN_DUPLICATE', path + '.column');
    if (!Number.isFinite(position)) reject('EXCEL_COLUMN_FORMAT', path + '.column');
    else if (position !== start + index) reject('EXCEL_COLUMN_ORDER', path + '.column');
    addresses.add(column.column);
    if (column.kind === 'equipment') {
      const row = byId.get(column.ref);
      if (!row || row.archived || !fields(column, ['column', 'kind', 'ref', 'name', 'unit']))
        reject('EXCEL_TARGET_INVALID', path + '.ref');
      else if (
        typeof column.unit !== 'string' ||
        typeof row.unit !== 'string' ||
        column.unit.toLowerCase() !== row.unit.toLowerCase()
      )
        reject('EXCEL_UNIT_MISMATCH', path + '.unit');
      if (targets.has(column.ref)) warn('EXCEL_TARGET_REPEATED', path + '.ref');
      targets.add(column.ref);
    } else if (['blank', 'separator'].includes(column.kind)) {
      if (!fields(column, ['column', 'kind', 'name'])) reject('EXCEL_SOURCE_LOCKED', path);
    } else {
      const original = reserved.get(column.ref);
      const { column: address, ...source } = column;
      if (
        !original ||
        !Object.keys(source).every((key) => same(source[key], original[key])) ||
        !Object.keys(original)
          .filter((key) => key !== 'column')
          .every((key) => Object.hasOwn(source, key))
      )
        reject('EXCEL_SOURCE_LOCKED', path);
      if (targets.has(column.ref)) warn('EXCEL_TARGET_REPEATED', path + '.ref');
      targets.add(column.ref);
    }
  });
  // Only a removal in this version warns, not one that was published before.
  for (const { ref } of previous.excel.columns)
    if (reserved.has(ref) && !targets.has(ref))
      warn('EXCEL_SPECIAL_REMOVED', 'document.excel.columns', ref);
}

function updateGraph(previous, rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const previousRows = new Map(previous.rows.map((row) => [row.id, row]));
  const graph = structuredClone(previous.graph);
  const entries = new Set(graph.metrics.map(({ id }) => id));
  for (const metric of graph.metrics) {
    const row = byId.get(metric.id);
    if (row && row.name !== previousRows.get(row.id)?.name) metric.label = row.name;
  }
  for (const row of rows)
    if (!entries.has(row.id)) {
      graph.metrics.push({
        id: row.id,
        key: row.id,
        label: row.name,
        department: 'other',
        unit: 'kWh',
      });
      graph.departments.find(({ id }) => id === 'other').members.push(row.id);
    }
  return graph;
}

function meterConfigDiff(previous, document) {
  const changes = (before, after, properties, detail = {}) => {
    const old = new Map(before.map((item, index) => [item.id, { item, index }]));
    return after.flatMap((item, index) => {
      const id = item.id;
      const prior = old.get(id);
      if (!prior) return [{ id, ...detail, change: 'add', fields: [] }];
      const edits = [];
      const field = properties[0];
      if (item[field] !== prior.item[field]) edits.push({ change: 'rename', fields: [field] });
      if (prior.index !== index) edits.push({ change: 'reorder', fields: ['order'] });
      if (item.archived !== prior.item.archived)
        edits.push({ change: item.archived ? 'archive' : 'restore', fields: ['archived'] });
      const changed = properties.slice(1).filter((key) => !same(item[key], prior.item[key]));
      if (changed.length) edits.push({ change: 'edit', fields: changed });
      return edits.map((edit) => ({ id, ...detail, ...edit }));
    });
  };
  const columns = (source) =>
    new Map(
      source.excel.columns.map(({ column, kind, ref }) => [
        column,
        { kind, ...(ref === undefined ? {} : { ref }) },
      ]),
    );
  const before = columns(previous);
  const after = columns(document);
  const excel = [...new Set([...before.keys(), ...after.keys()])]
    .sort((a, b) => columnNumber(a) - columnNumber(b))
    .flatMap((column) => {
      const from = before.get(column) ?? null;
      const to = after.get(column) ?? null;
      return same(from, to) ? [] : [{ column, from, to }];
    });
  return {
    rows: changes(previous.rows, document.rows, ['name', 'notes']),
    meters: document.rows.flatMap((row) =>
      changes(
        previous.rows.find(({ id }) => id === row.id)?.meters ?? [],
        row.meters,
        ['label', 'factor'],
        { rowId: row.id },
      ),
    ),
    excel,
  };
}

export function validateMeterConfig(candidate, { head, history = [], nowWIB } = {}) {
  const issues = [];
  const warnings = [];
  const reject = (code, path, id) => issues.push({ code, path, ...(id ? { id } : {}) });
  const warn = (code, path, id) => warnings.push({ code, path, ...(id ? { id } : {}) });
  const invalid = () => ({ document: null, issues, warnings, diff: null });
  if (!fields(candidate, candidateKeys) || !factories.includes(candidate.factory)) {
    reject('CANDIDATE_SHAPE', 'candidate');
    return invalid();
  }
  const seed = builtin(candidate.factory);
  const latest = head ?? seed;
  if (latest.factory !== candidate.factory || latest.document?.factory !== candidate.factory) {
    reject('CANDIDATE_SHAPE', 'factory');
    return invalid();
  }
  validateSchedule(candidate, latest, nowWIB, reject, warn);
  if (
    !fields(candidate.document, documentKeys) ||
    candidate.document.schema !== 'meter-config/v1' ||
    candidate.document.factory !== candidate.factory ||
    !Array.isArray(candidate.document.rows)
  ) {
    reject('DOCUMENT_SHAPE', 'document');
    return invalid();
  }
  let document;
  try {
    const canonical = canonicalMeterConfig(candidate.document);
    if (encoder.encode(canonical).length > documentLimit) {
      reject('DOCUMENT_TOO_LARGE', 'document');
      return invalid();
    }
    document = JSON.parse(canonical);
  } catch {
    reject('DOCUMENT_SHAPE', 'document');
    return invalid();
  }
  const previous = latest.document;
  for (const key of ['report', 'worksheet'])
    if (!same(document[key], seed.document[key])) reject('LOCKED_RULE_CHANGED', 'document.' + key);
  const historical = history
    .map((item) => item.document ?? item)
    .filter((item) => item.factory === candidate.factory);
  validateRows(document.rows, [previous, seed.document, ...historical], reject, warn);
  validateExcel(document.excel, document.rows, seed.document, previous, reject, warn);
  if (!issues.length) {
    const graph = updateGraph(previous, document.rows);
    if (!same(document.graph, previous.graph) && !same(document.graph, graph))
      reject('LOCKED_RULE_CHANGED', 'document.graph');
    document.graph = graph;
    if (encoder.encode(canonicalMeterConfig(document)).length > documentLimit)
      reject('DOCUMENT_TOO_LARGE', 'document');
  }
  return issues.length
    ? invalid()
    : { document, issues, warnings, diff: meterConfigDiff(previous, document) };
}

// Excel columns: letters and moves.
export function columnLetter(number) {
  if (!Number.isInteger(number) || number < 1 || number > 16384)
    throw new RangeError('Excel column is outside A–XFD');
  let letter = '';
  while (number > 0) {
    number--;
    letter = String.fromCharCode(65 + (number % 26)) + letter;
    number = Math.floor(number / 26);
  }
  return letter;
}

export function normalizeColumnInput(text) {
  if (typeof text !== 'string') return null;
  const letter = text.trim().toUpperCase();
  return Number.isFinite(columnNumber(letter)) ? letter : null;
}

function layout(start, columns) {
  return {
    startColumn: columnLetter(start),
    columns: columns.map((column, index) => ({ ...column, column: columnLetter(start + index) })),
  };
}

export function assignColumnLetter(excel, index, letter) {
  const target = columnNumber(normalizeColumnInput(letter));
  if (!Number.isFinite(target)) return { ok: false, code: 'EXCEL_COLUMN_FORMAT' };
  const { columns } = excel;
  if (!Number.isInteger(index) || index < 0 || index >= columns.length)
    return { ok: false, code: 'EXCEL_COLUMN_INDEX' };

  const start = columnNumber(excel.startColumn);
  const origin = start + index;
  if (target === origin) return { ok: true, excel: layout(start, columns), change: 'none' };

  const first = Math.min(start, target);
  const last = Math.max(start + columns.length - 1, target);
  const blank = { kind: 'blank' };
  const next = Array.from(
    { length: last - first + 1 },
    (_, i) => columns[first + i - start] ?? blank,
  );
  const destination = next[target - first];
  const removable = (column) => column.kind === 'blank' && !column.name;
  next[target - first] = columns[index];
  next[origin - first] = destination;

  let left = 0;
  let right = next.length;
  while (left < right && removable(next[left])) left++;
  while (left < right && removable(next[right - 1])) right--;
  if (left === right) {
    left = target - first;
    right = left + 1;
  }
  if (right - left > 128) return { ok: false, code: 'EXCEL_TOO_MANY_COLUMNS' };

  return {
    ok: true,
    excel: layout(first + left, next.slice(left, right)),
    change: removable(destination) ? 'moved' : 'swapped',
  };
}

export function setStartColumn(excel, letter) {
  const start = columnNumber(normalizeColumnInput(letter));
  if (!Number.isFinite(start) || start + excel.columns.length - 1 > 16384)
    return { ok: false, code: 'EXCEL_COLUMN_FORMAT' };
  return {
    ok: true,
    excel: layout(start, excel.columns),
    change: excel.startColumn === columnLetter(start) ? 'none' : 'moved',
  };
}
