import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBuiltinMeterConfig,
  getMeterConfig,
  publicMeterConfigProjection,
  validateMeterConfig,
} from '../meter-config.js';

const nowWIB = '2026-12-06T12:00+07:00';
const base = getMeterConfig('JRE', 0);
const uuid = (ordinal) => `00000000-0000-4000-8000-${String(ordinal).padStart(12, '0')}`;
const createMeter = (ordinal, label = `Meter ${ordinal}`) => ({
  id: 'meter:' + uuid(ordinal),
  label,
  archived: false,
  factor: { kind: 'direct' },
});
const createRow = (ordinal, name = `Equipment ${ordinal}`) => ({
  id: 'row:' + uuid(ordinal),
  name,
  notes: '',
  unit: 'kWh',
  archived: false,
  aliases: [],
  meters: [createMeter(ordinal)],
  rules: {},
});
const scenario = (factory = 'JRE') => ({
  factory,
  baseVersion: 0,
  effectiveFrom: '2026-12-06T17:00+07:00',
  reason: 'Synthetic configuration test',
  document: buildBuiltinMeterConfig(factory),
});
const binding = (input, effectiveFrom = input.effectiveFrom) => ({
  factory: input.factory,
  version: 1,
  document: input.document,
  effectiveFrom,
});
const columns = (input) => input.document.excel.columns;
const outdoor = (input) => input.document.rows.find(({ id }) => id === 'JRE:r2');
const fail = (input, code, context = {}) => {
  const result = validateMeterConfig(input, { nowWIB, ...context });
  assert.ok(
    result.issues.some((issue) => issue.code === code && typeof issue.path === 'string'),
    JSON.stringify(result.issues),
  );
  assert.equal(result.document, null);
  assert.equal(result.diff, null);
};

test('validator accepts add, rename, notes, Direct/multiplier and reorder without changing IDs or input', () => {
  const input = scenario();
  const newRow = createRow(1, '  New synthetic bench  ');
  newRow.notes = '  Setup note\r\nSecond line  ';
  newRow.meters.push(createMeter(2), createMeter(3), createMeter(4));
  for (const [index, value] of ['40', '1000', '0.16'].entries())
    newRow.meters[index + 1].factor = { kind: 'multiply', value };
  input.document.rows.push(newRow);
  const [indoor] = input.document.rows.splice(1, 1);
  indoor.name = 'Indoor West';
  indoor.meters.reverse();
  indoor.meters[0].label = 'Branch counter';
  input.document.rows.splice(2, 0, indoor);
  const before = structuredClone(input);
  const result = validateMeterConfig(input, { head: base, nowWIB });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(input, before);
  const normalized = result.document.rows.at(-1);
  assert.equal(normalized.name, 'New synthetic bench');
  assert.equal(normalized.notes, 'Setup note\nSecond line');
  assert.deepEqual(
    normalized.meters.map(({ factor }) => factor),
    newRow.meters.map(({ factor }) => factor),
  );
  assert.equal(result.document.rows[2].id, 'JRE:r1');
  assert.equal(result.document.rows[2].meters[0].id, 'JRE:r1:m2');
  assert.deepEqual(result.document.rows[2].aliases, ['Indoor']);
  assert.ok(result.diff.rows.some(({ id, change }) => id === 'JRE:r1' && change === 'reorder'));
  assert.ok(result.diff.meters.some(({ id, change }) => id === 'JRE:r1:m2' && change === 'rename'));
  assert.ok(
    result.document.graph.metrics.some(
      ({ id, label }) => id === newRow.id && label === normalized.name,
    ),
  );
  assert.ok(!result.document.excel.columns.some(({ ref }) => ref === newRow.id));
});

test('validator adds a meter to existing equipment and retains historical Graph identity and exact decimal factors', () => {
  const input = scenario('UNILAND');
  const row = input.document.rows.find(({ id }) => id === 'UNILAND:r4');
  row.meters.push({
    ...createMeter(4, 'New meter'),
    factor: { kind: 'multiply', value: '999999.999999' },
  });
  row.meters[0].factor = { kind: 'multiply', value: '0.000001' };
  const result = validateMeterConfig(input, { nowWIB });
  assert.deepEqual(result.issues, []);
  assert.equal(result.document.graph.aliases.r4, row.id);
  assert.equal(
    result.document.rows.find(({ id }) => id === row.id).meters[0].factor.value,
    '0.000001',
  );
  assert.ok(
    !Object.hasOwn(
      publicMeterConfigProjection(result.document).rows.find(({ name }) => name === row.name),
      'ratioLabel',
    ),
  );
  assert.deepEqual(
    result.diff.meters.filter(({ change }) => change === 'add'),
    [{ id: row.meters.at(-1).id, rowId: row.id, change: 'add', fields: [] }],
  );
});

test('validator archives and restores without removing a stored meter or reassigning its Excel source', () => {
  const first = scenario('UNILAND');
  const dryer = first.document.rows.find(({ id }) => id === 'UNILAND:r33');
  dryer.archived = true;
  const index = columns(first).findIndex(({ column }) => column === 'CI');
  columns(first)[index] = { column: 'CI', kind: 'blank' };
  const v1 = validateMeterConfig(first, { nowWIB });
  assert.deepEqual(v1.issues, []);
  assert.ok(v1.document.graph.metrics.some(({ id }) => id === dryer.id));
  assert.ok(v1.diff.rows.some(({ id, change }) => id === dryer.id && change === 'archive'));
  const head = binding({ ...first, document: v1.document });
  const second = {
    ...first,
    baseVersion: 1,
    effectiveFrom: '2026-12-07T17:00+07:00',
    document: structuredClone(v1.document),
  };
  second.document.rows.find(({ id }) => id === dryer.id).archived = false;
  const v2 = validateMeterConfig(second, { head, history: [head], nowWIB });
  assert.deepEqual(v2.issues, []);
  assert.ok(v2.diff.rows.some(({ id, change }) => id === dryer.id && change === 'restore'));
});

test('A4 Excel allows moving special sources and separators, adding blanks, and dropping a special column', () => {
  const input = scenario();
  const cells = columns(input);
  for (const [left, right] of [
    ['E', 'AS'],
    ['AB', 'AO'],
    ['AC', 'AT'],
    ['AR', 'AW'],
  ]) {
    const li = cells.findIndex(({ column }) => column === left);
    const ri = cells.findIndex(({ column }) => column === right);
    [cells[li], cells[ri]] = [
      { ...cells[ri], column: left },
      { ...cells[li], column: right },
    ];
  }
  const water = cells.findIndex(({ kind }) => kind === 'water');
  const moved = cells[0];
  cells[water] = { column: 'BA', kind: 'blank' };
  cells.push({ column: 'BB', kind: 'blank', name: 'Extra position' });
  const result = validateMeterConfig(input, { nowWIB });
  assert.deepEqual(result.issues, []);
  assert.equal(result.document.excel.columns[0].ref, moved.ref);
  assert.ok(result.diff.excel.some(({ column, to }) => column === 'AW' && to.kind === 'separator'));
  assert.ok(result.diff.excel.some(({ column, to }) => column === 'BA' && to.kind === 'blank'));
});

test('validator warns on backdates, affected factors and deliberate repeat targets', () => {
  const input = scenario();
  input.effectiveFrom = '2026-12-05T00:00+07:00';
  outdoor(input).meters[1].factor.value = '80';
  columns(input).at(-2).kind = 'equipment';
  Object.assign(columns(input).at(-2), { ref: outdoor(input).id, unit: 'kWh' });
  const result = validateMeterConfig(input, { nowWIB });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(
    result.warnings.map(({ code }) => code),
    ['EFFECTIVE_BACKDATED', 'FACTOR_AFFECTS_RULE', 'EXCEL_TARGET_REPEATED'],
  );
});

const malformedCases = {
  CANDIDATE_SHAPE: (input) => {
    input.extra = true;
  },
  BASE_VERSION_CHANGED: (input) => {
    input.baseVersion = 2;
  },
  EFFECTIVE_FORMAT: (input) => {
    input.effectiveFrom = '2026-12-05T07:00Z';
  },
  EFFECTIVE_BEFORE_FLOOR: (input) => {
    input.effectiveFrom = '2026-12-04T23:59+07:00';
  },
  EFFECTIVE_TOO_FAR: (input) => {
    input.effectiveFrom = '2032-01-01T00:00+07:00';
  },
  REASON_FORMAT: (input) => {
    input.reason = '   ';
  },
  DOCUMENT_SHAPE: (input) => {
    input.document.schema = 'future';
  },
  DOCUMENT_TOO_LARGE: (input) => {
    input.document.rows[0].notes = '测'.repeat(70000);
  },
  LOCKED_RULE_CHANGED: (input) => {
    outdoor(input).rules.zeroWhenUnavailable = [];
  },
  ROW_LIMIT: (input) => {
    input.document.rows.length = 0;
  },
  ROW_SHAPE: (input) => {
    input.document.rows[0].extra = true;
  },
  ROW_ID: (input) => {
    input.document.rows[1].id = input.document.rows[0].id;
  },
  NAME_FORMAT: (input) => {
    outdoor(input).name = 'Reading: time';
  },
  NOTES_FORMAT: (input) => {
    outdoor(input).notes = '\tinvalid';
  },
  NAME_DUPLICATE: (input) => {
    outdoor(input).name = 'In-door';
  },
  ARCHIVE_BREAKS_RULE: (input) => {
    outdoor(input).meters[2].archived = true;
  },
  METER_LIMIT: (input) => {
    outdoor(input).meters.length = 0;
  },
  METER_SHAPE: (input) => {
    outdoor(input).meters[0].archived = null;
  },
  METER_ID: (input) => {
    outdoor(input).meters[0].id = input.document.rows[0].meters[0].id;
  },
  FACTOR_FORMAT: (input) => {
    outdoor(input).meters[0].factor = { kind: 'multiply', value: '1e6' };
  },
  ACTIVE_METER_REQUIRED: (input) => {
    for (const meter of outdoor(input).meters) meter.archived = true;
  },
  FACTORY_METER_LIMIT: (input) => {
    for (let i = 0; i < 8; i++) {
      const row = createRow(1000 + i);
      row.meters = Array.from({ length: 24 }, (_, j) => createMeter(100 + i * 24 + j));
      input.document.rows.push(row);
    }
  },
  ROW_REMOVED: (input) => {
    input.document.rows.pop();
  },
  METER_REMOVED: (input) => {
    outdoor(input).meters.pop();
  },
  EXCEL_SHAPE: (input) => {
    input.document.excel.columns = null;
  },
  EXCEL_COLUMN_DUPLICATE: (input) => {
    columns(input)[1].column = columns(input)[0].column;
  },
  EXCEL_COLUMN_FORMAT: (input) => {
    input.document.excel.startColumn = 'XFE';
  },
  EXCEL_COLUMN_ORDER: (input) => {
    columns(input)[1].column = 'ZZ';
  },
  EXCEL_TARGET_INVALID: (input) => {
    columns(input).find(({ kind }) => kind === 'equipment').ref = 'UNILAND:r0';
  },
  EXCEL_UNIT_MISMATCH: (input) => {
    columns(input).find(({ kind }) => kind === 'equipment').unit = 'MWh';
  },
  EXCEL_SOURCE_LOCKED: (input) => {
    columns(input)[0].index = 2;
  },
};

for (const [code, mutate] of Object.entries(malformedCases)) {
  test(`validator rejects ${code} with a stable path`, () => {
    const input = scenario();
    mutate(input);
    fail(input, code);
  });
}

test('validator rejects an absent clock and dates equal to or earlier than the current publication head', () => {
  fail(scenario(), 'VALIDATION_CLOCK', { nowWIB: undefined });
  const first = scenario();
  const head = binding(first);
  fail({ ...first, baseVersion: 1 }, 'EFFECTIVE_NOT_AFTER_LATEST', { head });
  fail(
    { ...first, baseVersion: 1, effectiveFrom: '2026-12-06T16:59+07:00' },
    'EFFECTIVE_NOT_AFTER_LATEST',
    { head },
  );
});

test('validator preserves retired names and rejects extra fields, malformed factors and broken archive references', () => {
  const first = scenario();
  outdoor(first).name = 'Outdoor West';
  const published = validateMeterConfig(first, { nowWIB });
  assert.deepEqual(published.issues, []);
  const head = binding({ ...first, document: published.document });
  const second = {
    ...first,
    baseVersion: 1,
    effectiveFrom: '2026-12-07T17:00+07:00',
    document: structuredClone(published.document),
  };
  second.document.rows.push(createRow(1, 'out door'));
  fail(second, 'NAME_DUPLICATE', { head });
  const invalid = scenario();
  for (const value of ['0', '1', '00.1', '+1.2', '0.160', '0.0000001', 40, '1,2', '1000000']) {
    outdoor(invalid).meters[0].factor = { kind: 'multiply', value };
    fail(invalid, 'FACTOR_FORMAT');
  }
  outdoor(invalid).meters[0].factor = { kind: 'direct', value: '1' };
  fail(invalid, 'FACTOR_FORMAT');
  const dryer = scenario('UNILAND');
  dryer.document.rows.find(({ id }) => id === 'UNILAND:r33').archived = true;
  fail(dryer, 'EXCEL_TARGET_INVALID');
  const locked = scenario();
  locked.document.rows.find(({ id }) => id === 'JRE:r18').meters[0].factor = {
    kind: 'direct',
    extra: true,
  };
  fail(locked, 'FACTOR_FORMAT');
});
