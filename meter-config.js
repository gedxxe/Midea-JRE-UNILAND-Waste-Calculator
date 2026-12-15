import { buildBuiltinMeterConfig } from './meter-config-seed.js';
import { JRE_METER_LAYOUT, UNILAND_METER_LAYOUT, migrateMeterLayout } from './meter-layout.js';
import { beforeMeterReporting } from './meter-activation.js';
import { normalizeName, validDate } from './numbers.js';

export { buildBuiltinMeterConfig };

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

export function getMeterConfig(factory, version, catalog = []) {
  if (version === 0 && !catalog.length) return builtin(factory);
  return createMeterConfigResolver(catalog).get(factory, version);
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

function validateExcel(excel, rows, seed, reject, warn) {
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
    }
  });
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
  const warn = (code, path) => warnings.push({ code, path });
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
  validateExcel(document.excel, document.rows, seed.document, reject, warn);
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
