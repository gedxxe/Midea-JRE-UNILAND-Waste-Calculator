import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildBuiltinMeterConfig,
  publicMeterConfigProjection,
  validateMeterConfig,
  canonicalMeterConfig,
  createMeterConfigResolver,
  meterConfigHash,
  remapMeterDraft,
  migrateMeterLayout,
  assignColumnLetter,
  columnLetter,
  columnNumber,
  normalizeColumnInput,
  setStartColumn,
} from '../meter-config.js';
import { createHash } from 'node:crypto';
import { createDraft, calculateDraft } from '../engine.js';
import { EXCEL_LAYOUTS, buildWorksheet, buildExcelRow, excelRowToTSV } from '../excel-row.js';
import { DEPARTMENTS, GRAPH_METRICS, defaultGraphs, graphMetrics } from '../graph-schema.js';
import { PLANT_SCHEMAS } from '../schema.js';
import { legacyDraft } from './fixtures/legacy-layout.mjs';
import { layout3Draft } from './fixtures/uniland-input.mjs';
import {
  exportRawReading,
  formatBlankReadingTemplate,
  exportAllRawReadings,
  parseRawReading,
} from '../raw-export.js';
import { graphRecords, graphValues, monthlyPeriods } from '../graph-data.js';
import {
  prepareMeterDraftEdit,
  mergePeriodEdits,
  restorePeriodDraft,
  createDraftBackup,
  restoreDraftBackup,
} from '../storage.js';
import { shareElectricityEdits } from '../observations.js';
import { usersApiHandler } from '../api/users.js';
import { tokenHash } from '../server/auth.js';
import { positiveMeterConfig } from './fixtures/meter-config-positive.mjs';
import { createMeterConfigClient } from '../ui/meter-config-client.js';
import { reportPeriods } from './fixtures/report-periods.mjs';
import { assertMeterConfigEditor, isMeterConfigEditor, username } from '../server/auth.js';
import { HttpError } from '../server/http.js';

const nowWIB = '2026-12-06T12:00+07:00';
const base = createMeterConfigResolver().get('JRE', 0);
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

test('a removed or repeated special Excel column warns and does not block publishing', () => {
  const special = ({ warnings }) =>
    warnings.filter(({ code }) => /^EXCEL_(SPECIAL|TARGET)/.test(code));
  const removed = scenario();
  const at = columns(removed).findIndex(({ kind }) => kind === 'water');
  const water = columns(removed)[at];
  columns(removed)[at] = { column: water.column, kind: 'blank' };
  const first = validateMeterConfig(removed, { nowWIB });
  assert.deepEqual(first.issues, []);
  assert.deepEqual(
    special(first).map(({ code, id }) => [code, id]),
    [['EXCEL_SPECIAL_REMOVED', water.ref]],
  );

  const repeated = scenario();
  const blank = columns(repeated).at(-2);
  const source = columns(repeated).find(({ kind }) => kind === 'water');
  columns(repeated)[columns(repeated).length - 2] = { ...source, column: blank.column };
  const second = validateMeterConfig(repeated, { nowWIB });
  assert.deepEqual(second.issues, []);
  assert.ok(special(second).some(({ code }) => code === 'EXCEL_TARGET_REPEATED'));

  // An unchanged mapping gives neither warning.
  assert.deepEqual(special(validateMeterConfig(scenario(), { nowWIB })), []);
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

const newMeter = 'meter:00000000-0000-4000-8000-000000000001';

function legacySchema(document) {
  const { factory: key, report, rows } = document;
  const meters = new Map(
    rows.flatMap((row) => row.meters.map(({ id }, meter) => [id, { name: row.name, meter }])),
  );
  return {
    key,
    name: report.name,
    reportPrefix: report.reportPrefix,
    utilityPrefix: report.utilityPrefix,
    rows: rows.map((row) => {
      const { name, unit, reportNo, rules, meters: slots } = row;
      const mapped = {
        name,
        unit,
        no: reportNo,
        factors: slots.map(({ factor }) => (factor.kind === 'direct' ? 1 : Number(factor.value))),
      };
      for (const key of ['displayName', 'ratioLabel', 'legacyIndex', 'previousNo', 'layout3No'])
        if (Object.hasOwn(row, key)) mapped[key] = row[key];
      if (row.aliases.length) mapped.aliases = row.aliases;
      if (slots.some((meter) => meter.explicitLabel))
        mapped.meterNames = slots.map(({ label }) => label);
      for (const [key, value] of Object.entries(rules)) {
        if (key === 'deductMeters') mapped[key] = value.map((id) => meters.get(id));
        else if (key === 'netMeter') mapped[key] = meters.get(value).meter;
        else if (key === 'zeroWhenUnavailable')
          mapped[key] = value.map((id) => meters.get(id).meter);
        else if (key === 'meterReportFrom')
          mapped[key] = Object.fromEntries(
            Object.entries(value).map(([id, time]) => [meters.get(id).meter, time]),
          );
        else mapped[key] = value;
      }
      return mapped;
    }),
  };
}

const noNotes = (value) => {
  if (value !== null && typeof value === 'object') {
    assert.ok(!Object.hasOwn(value, 'notes'));
    Object.values(value).forEach(noNotes);
  }
};

for (const factory of ['JRE', 'UNILAND']) {
  test(`${factory} version zero reconstructs the legacy schema, workbook and graph descriptors`, () => {
    const document = buildBuiltinMeterConfig(factory);
    assert.deepEqual(legacySchema(document), PLANT_SCHEMAS[factory]);
    const columns = document.excel.columns.map(({ kind, ref, ...column }) => {
      const source = { equipment: 'row', blank: 'unmapped' }[kind] ?? kind;
      return { ...column, source, ...(source === 'utility' ? { gas: column.gas } : {}) };
    });
    assert.deepEqual(
      {
        start: document.excel.startColumn,
        end: columns.at(-1).column,
        separator: columns.find(({ source }) => source === 'separator').column,
        columns,
      },
      EXCEL_LAYOUTS[factory],
    );
    assert.deepEqual(
      document.graph.metrics.map(({ id, ...metric }) => metric),
      GRAPH_METRICS[factory],
    );
    assert.deepEqual(
      Object.fromEntries(
        document.graph.departments.map(({ id, name, nameZh }) => [id, [name, nameZh]]),
      ),
      DEPARTMENTS,
    );
    const presets = document.graph.presets.map(({ series, ...preset }) => ({
      ...preset,
      series: series.map((id) => document.graph.metrics.find((metric) => metric.id === id).key),
    }));
    assert.deepEqual(presets, defaultGraphs(factory));
    const ids = new Set();
    for (const row of document.rows) {
      assert.equal(document.graph.aliases[row.graphKey], row.id);
      for (const id of [row.id, ...row.meters.map((meter) => meter.id)]) {
        assert.ok(!ids.has(id), id);
        ids.add(id);
      }
    }
    assert.equal(ids.size, factory === 'JRE' ? 95 : 82);
    assert.deepEqual(buildBuiltinMeterConfig(factory), document);
    const rows = document.rows.map(({ id, name }, index) => ({
      id,
      name,
      totalEnergy: index + 0.125,
    }));
    const values = document.worksheet.columns.map(({ operands }) =>
      operands.reduce((total, id) => total + rows.find((row) => row.id === id).totalEnergy, 0),
    );
    const headers = document.worksheet.columns.map(({ header }) => header);
    if (document.worksheet.dateHeader) {
      headers.unshift(document.worksheet.dateHeader);
      values.unshift('2026-12-05');
    }
    const actual = buildWorksheet(factory, '2026-12-05', rows);
    assert.deepEqual(headers, actual.headers);
    assert.deepEqual(values, actual.values);
  });

  test(`${factory} public projection allowlists fields and excludes private notes recursively`, () => {
    const document = buildBuiltinMeterConfig(factory);
    document.rows[0].notes = 'Synthetic private equipment note';
    document.rows[0].meters[0].factor.notes = 'Nested synthetic note';
    document.rows[1].archived = true;
    const projection = publicMeterConfigProjection(document);
    noNotes(projection);
    assert.ok(!JSON.stringify(projection).includes('Synthetic private equipment note'));
    assert.ok(!projection.rows.some(({ name }) => name === document.rows[1].name));
    assert.match(document.rows[0].notes, /private/);
  });
}

test('canonical JSON preserves array order, sorts keys and hashes UTF-8 exactly as Node SHA-256', () => {
  assert.equal(
    canonicalMeterConfig({ z: [2, 1], a: { b: '茶', a: '' } }),
    '{"a":{"a":"","b":"茶"},"z":[2,1]}',
  );
  assert.equal(canonicalMeterConfig({ 2: true, 10: false }), '{"10":false,"2":true}');
  for (const document of [
    null,
    '',
    'x'.repeat(54),
    'x'.repeat(55),
    'x'.repeat(1000),
    buildBuiltinMeterConfig('JRE'),
    buildBuiltinMeterConfig('UNILAND'),
  ])
    assert.equal(
      meterConfigHash(document),
      createHash('sha256').update(canonicalMeterConfig(document)).digest('hex'),
    );
  assert.throws(() => canonicalMeterConfig({ invalid: undefined }), TypeError);
});

test('resolver is inclusive at the WIB start boundary, accepts equivalent UTC, and keeps factory timelines separate', () => {
  const document = buildBuiltinMeterConfig('JRE');
  const at = '2026-12-05T17:00+07:00';
  const version = { factory: 'JRE', version: 1, effectiveFrom: at, document };
  const resolver = createMeterConfigResolver([version]);
  assert.equal(resolver.resolve('JRE', '2026-12-05T16:59+07:00').version, 0);
  assert.equal(resolver.resolve('JRE', at).version, 1);
  assert.equal(resolver.resolve('JRE', '2026-12-05T10:00:00Z'), resolver.get('JRE', 1));
  const combined = { start: '2026-12-05T08:00+07:00', end: '2026-12-08T08:00+07:00' };
  assert.equal(resolver.resolve('JRE', combined.start).version, 0);
  assert.equal(resolver.resolve('JRE', combined.end).version, 1);
  assert.equal(resolver.resolve('UNILAND', at).version, 0);
  assert.equal(resolver.get('JRE', 2), undefined);
  assert.throws(() => resolver.resolve('JRE', '2026-02-30T10:00Z'), RangeError);
  assert.throws(
    () => createMeterConfigResolver([{ ...version, documentHash: 'incorrect' }]),
    /hash/,
  );
  assert.throws(() => createMeterConfigResolver([version, { ...version, version: 2 }]), /timeline/);
  document.rows.reverse();
  assert.equal(resolver.get('JRE', 1).document.rows[0].id, 'JRE:r0');
  assert.ok(Object.isFrozen(resolver.get('JRE', 1).document.rows));
});

test('JRE worked example preserves archived values, source issues, and the two original deductions', () => {
  const source = createMeterConfigResolver().get('JRE', 0);
  const input = createDraft('JRE', '2026-12-06', '2026-12-07');
  input.rows[2].start = ['410,00', '19', '-'];
  input.importIssues = [
    {
      code: 'RATIO_MISMATCH',
      rowIndex: 2,
      meterIndex: 0,
      message: 'Outdoor, meter 1: input ratio 2, template ratio 1. Using the template ratio.',
    },
  ];
  const before = structuredClone(input);
  const document = structuredClone(source.document);
  const [outdoor] = document.rows.splice(2, 1);
  document.rows.splice(3, 0, outdoor);
  outdoor.name = 'Outdoor West';
  const [m1, m2, m3] = outdoor.meters;
  m1.archived = true;
  outdoor.meters = [
    m3,
    m1,
    m2,
    { id: newMeter, label: 'Meter 4', factor: { kind: 'direct' }, archived: false },
  ];
  const target = { document, version: 1 };
  const next = remapMeterDraft(input, source, target);
  assert.deepEqual(input, before);
  assert.equal(next.meterConfigVersion, 1);
  assert.deepEqual(next.rows[3].start, ['-', '410,00', '19', '']);
  assert.ok(
    document.rows.find(({ id }) => id === 'JRE:r3').rules.deductMeters.includes('JRE:r2:m3'),
  );
  assert.ok(
    document.rows.find(({ id }) => id === 'JRE:r18').rules.deductMeters.includes('JRE:r2:m2'),
  );
  assert.deepEqual(next.importIssues, [
    {
      ...input.importIssues[0],
      rowIndex: 3,
      meterIndex: 1,
      message: 'Outdoor West, meter 2: input ratio 2, template ratio 1. Using the template ratio.',
    },
  ]);
  const restored = { document: structuredClone(document), version: 2 };
  restored.document.rows[3].meters[1].archived = false;
  assert.equal(remapMeterDraft(next, target, restored).rows[3].start[1], '410,00');
});

test('UNILAND worked example decodes layout 3, keeps Trafo and Dryer observations, and removes Dryer from Excel', () => {
  const source = createMeterConfigResolver().get('UNILAND', 0);
  const draft = createDraft('UNILAND', '2026-12-06', '2026-12-07');
  const originalIndex = source.document.rows.findIndex(({ id }) => id === 'UNILAND:r3');
  draft.rows[originalIndex].start = ['11,0050'];
  draft.rows[originalIndex].end = ['13.100'];
  const old = layout3Draft(draft);
  const document = structuredClone(source.document);
  const [trafo] = document.rows.splice(originalIndex, 1);
  trafo.name = 'Transformer C';
  const destination = document.rows.findIndex(({ id }) => id === 'UNILAND:r31') + 1;
  document.rows.splice(destination, 0, trafo);
  const dryer = document.rows.findIndex(({ id }) => id === 'UNILAND:r33');
  document.rows[dryer].archived = true;
  const ci = document.excel.columns.findIndex(({ column }) => column === 'CI');
  document.excel.columns[ci] = { column: 'CI', kind: 'blank' };
  const target = { document, version: 1 };
  const upgraded = remapMeterDraft(old, source, target);
  assert.deepEqual(upgraded.rows[destination], {
    start: ['11,0050'],
    end: ['13.100'],
    inactive: false,
  });
  assert.equal(trafo.unit, 'Mwh');
  assert.equal(document.graph.aliases.r3, trafo.id);
  assert.equal(document.excel.columns.find(({ column }) => column === 'BP').ref, 'UNILAND:r1');
  assert.equal(document.excel.columns.find(({ column }) => column === 'BR').ref, trafo.id);
  assert.equal(upgraded.rows[dryer].start[0], '');
  draft.rows[source.document.rows.findIndex(({ id }) => id === 'UNILAND:r33')].start[0] = '24,120';
  assert.equal(remapMeterDraft(draft, source, target).rows[dryer].start[0], '24,120');
});

test('remapping legacy layout, simple reorder and addition leaves original readings and other draft fields intact', () => {
  const source = createMeterConfigResolver().get('JRE', 0);
  const old = legacyDraft();
  const migrated = migrateMeterLayout(old);
  const normalized = remapMeterDraft(old, source, source);
  assert.deepEqual(normalized, migrated);
  const reordered = { version: 1, document: structuredClone(source.document) };
  reordered.document.rows.reverse();
  const draft = remapMeterDraft(normalized, source, reordered);
  assert.deepEqual(draft.rows, [...normalized.rows].reverse());
  const added = { version: 2, document: structuredClone(reordered.document) };
  added.document.rows[0].meters.push({ id: newMeter });
  const next = remapMeterDraft(draft, reordered, added);
  assert.equal(next.rows[0].start.at(-1), '0');
  assert.equal(next.rows[0].end.at(-1), '0');
  assert.deepEqual(next.utilities, old.utilities);
  assert.deepEqual(next.gas, old.gas);
  assert.throws(() => remapMeterDraft(next, source, added), /configuration/);
  assert.throws(
    () =>
      remapMeterDraft({ ...old, importIssues: [{ rowIndex: 99, meterIndex: 0 }] }, source, source),
    /coordinates/,
  );
});

const date = '2026-12-06';
const endDate = '2026-12-07';
const filled = (draft) => {
  for (const row of draft.rows) {
    row.start.fill('1000');
    row.end.fill('1000');
  }
  return draft;
};
const outputOf = (report) => ({
  output: { reportText: report.reportSectionText, worksheetText: report.worksheetText },
});

for (const factory of ['JRE', 'UNILAND']) {
  test(`${factory} positive configuration binds reports, Excel, raw copies and templates to durable readings`, () => {
    const { config, resolver, archivedId, originalName, renamed, addedId, name, notes, column } =
      positiveMeterConfig(factory);
    const input = filled(createDraft(factory, date, endDate, config));
    const newIndex = config.document.rows.findIndex(({ id }) => id === addedId);
    const oldIndex = config.document.rows.findIndex(({ id }) => id === archivedId);
    input.rows[newIndex].start[0] = '0010,00';
    input.rows[newIndex].end[0] = '12.000';
    input.rows[oldIndex].start[0] = 'malformed archived string';
    const before = structuredClone(input);
    const report = calculateDraft(input, config);
    assert.ok(report.success);
    assert.equal(report.calculatedRows[0].id, addedId);
    assert.equal(report.calculatedRows[0].totalEnergy, 80);
    if (factory === 'JRE') assert.match(report.crossCheckText, /Sub-meter total:/);
    assert.match(report.reportSectionText, new RegExp(`1\\. ${name}: 80(?:\\.00)? kWh`));
    assert.ok(report.reportSectionText.includes(renamed + ':'));
    assert.ok(!report.reportSectionText.includes(originalName + ':'));
    assert.ok(!report.calculatedRows.some(({ id }) => id === archivedId));
    const excel = buildExcelRow(input, report, config);
    assert.equal(excel.values[excel.columns.findIndex((item) => item.column === column)], '80');
    const raw = exportRawReading(input, 'start', config);
    assert.deepEqual(raw.issues, []);
    assert.ok(raw.text.includes(`${name}: 0010,00 (Ratio 40)`));
    assert.ok(raw.text.includes('Meter config version: 1'));
    assert.ok(!raw.text.includes(notes));
    const full = exportAllRawReadings(input, 'start', config);
    assert.deepEqual(full.issues, []);
    assert.ok(full.text.includes('Gas readings:'));
    const parsed = parseRawReading(full.text, input, 'start', undefined, { lookup: resolver.get });
    assert.ok(parsed.success, JSON.stringify(parsed.issues));
    assert.equal(parsed.values[newIndex][0], '0010,00');
    assert.ok(!parsed.suppliedMeters[oldIndex][0]);
    assert.ok(!formatBlankReadingTemplate(factory, false, config).includes(notes));
    const signed = formatBlankReadingTemplate(factory, true, config, { includeNotes: true });
    assert.ok(signed.includes(notes));
    assert.ok(signed.includes(renamed + ': ____'));
    assert.ok(!signed.includes('0010,00'));
    const snapshot = { ...outputOf(report), meterConfigVersion: 1 };
    const graph = graphValues(snapshot, factory, { config });
    assert.equal(graph[addedId], 80);
    assert.equal(graph[archivedId], null);
    const old = filled(createDraft(factory, '2026-12-04', '2026-12-05'));
    const records = graphRecords(
      [
        {
          id: 'historical',
          start_date: old.startDate,
          end_date: old.endDate,
          snapshot: outputOf(calculateDraft(old)),
        },
        { id: 'configured', start_date: input.startDate, end_date: input.endDate, snapshot },
      ],
      factory,
      [],
      { lookup: resolver.get },
    );
    const historical = records.find(({ id }) => id === 'historical');
    assert.equal(historical.values[archivedId], 0);
    assert.ok(graphMetrics(factory, config, { records }).some(({ id }) => id === archivedId));
    assert.ok(
      !graphMetrics(factory, config, { records: [records.at(-1)] }).some(
        ({ id }) => id === archivedId,
      ),
    );
    assert.ok(
      graphMetrics(factory, config, { records: [], selected: [archivedId] }).some(
        ({ id }) => id === archivedId,
      ),
    );
    assert.ok(monthlyPeriods('2026-12', records));
    assert.deepEqual(input, before);
  });

  test(`${factory} adoption preserves stored readings and recovery retains source markers`, () => {
    const { config, resolver, archivedId, renamedId } = positiveMeterConfig(factory);
    const before = filled(createDraft(factory, date, endDate));
    const baseline = structuredClone(before);
    const oldConfig = resolver.get(factory, 0);
    const oldPosition = oldConfig.document.rows.findIndex(({ id }) => id === archivedId);
    before.rows[oldPosition].start[0] = '410,0550';
    const prior = structuredClone(before);
    const review = prepareMeterDraftEdit(before, resolver);
    assert.ok(review.changed);
    assert.deepEqual(before, prior);
    const hidden = config.document.rows.findIndex(({ id }) => id === archivedId);
    assert.equal(review.draft.rows[hidden].start[0], '410,0550');
    assert.equal(review.draft.meterConfigVersion, 1);
    assert.ok(
      !Object.hasOwn(
        mergePeriodEdits(before, baseline, baseline, resolver.get),
        'meterConfigVersion',
      ),
    );
    const index = config.document.rows.findIndex(({ id }) => id === renamedId);
    review.draft.rows[index].end[0] = '1111.000';
    const merged = mergePeriodEdits(before, baseline, review.draft, resolver.get);
    assert.equal(merged.rows[hidden].start[0], '410,0550');
    assert.equal(merged.rows[index].end[0], '1111.000');
    const next = createDraft(factory, endDate, '2026-12-08');
    const [, shared] = shareElectricityEdits(
      [merged, next],
      'daily',
      [{ ri: index, mi: 0, side: 'end' }],
      resolver.get,
    );
    const oldRenamedPosition = oldConfig.document.rows.findIndex(({ id }) => id === renamedId);
    assert.equal(shared.rows[oldRenamedPosition].start[0], '1111.000');
    assert.throws(() => restorePeriodDraft(merged), /configuration/i);
    const restored = restorePeriodDraft(merged, resolver.get);
    assert.equal(restored.rows[hidden].start[0], '410,0550');
    const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const raw = createDraftBackup(
      {
        version: 4,
        drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND'), [factory]: merged },
        pendingPeriods: [merged],
      },
      owner,
      '2026-12-06T01:00:00.000Z',
      resolver.get,
    );
    const recovered = restoreDraftBackup(raw, owner, resolver.get);
    assert.equal(recovered.pendingPeriods[0].meterConfigVersion, 1);
    assert.equal(recovered.drafts[factory].rows[hidden].start[0], '410,0550');
    const oldRaw = exportAllRawReadings(before, 'start');
    const imported = parseRawReading(oldRaw.text, review.draft, 'start', undefined, {
      lookup: resolver.get,
    });
    assert.ok(imported.success, JSON.stringify(imported.issues));
    assert.equal(imported.meterConfigSource, 0);
    assert.equal(imported.suppliedMeters[hidden][0], false);
  });

  test(`${factory} draft moved before the start of its version follows version 0 by meter id`, () => {
    const { config, resolver, archivedId, renamedId, addedId } = positiveMeterConfig(factory);
    const builtin = resolver.get(factory, 0);
    const draft = createDraft(factory, date, endDate, config);
    // One value for each meter, so a reading at a wrong meter is visible.
    const values = new Map();
    config.document.rows.forEach((row, ri) =>
      row.meters.forEach((meter, mi) => {
        const value = [`${ri + 1}${mi},50`, `${ri + 2}${mi}.250`];
        values.set(meter.id, value);
        [draft.rows[ri].start[mi], draft.rows[ri].end[mi]] = value;
      }),
    );
    const position = (source, id) => source.document.rows.findIndex((row) => row.id === id);
    assert.notEqual(position(config, renamedId), position(builtin, renamedId));
    assert.equal(position(builtin, addedId), -1);
    assert.equal(builtin.document.rows[position(builtin, archivedId)].archived, false);

    for (const startDate of ['2026-12-04', '', 'not a date']) {
      const input = { ...structuredClone(draft), startDate };
      const prior = structuredClone(input);
      const moved = prepareMeterDraftEdit(input, resolver);
      assert.deepEqual(input, prior);
      assert.equal(moved.changed, true);
      assert.equal(moved.target.version, 0);
      assert.ok(!Object.hasOwn(moved.draft, 'meterConfigVersion'));
      assert.equal(moved.draft.rows.length, builtin.document.rows.length);
      builtin.document.rows.forEach((row, ri) =>
        row.meters.forEach((meter, mi) =>
          assert.deepEqual(
            [moved.draft.rows[ri].start[mi], moved.draft.rows[ri].end[mi]],
            values.get(meter.id),
            meter.id,
          ),
        ),
      );
      assert.equal(prepareMeterDraftEdit(moved.draft, resolver).changed, false);
    }
    assert.equal(prepareMeterDraftEdit(draft, resolver).changed, false);
    for (const startDate of [date, '2026-12-04', ''])
      assert.throws(
        () => prepareMeterDraftEdit({ ...draft, startDate, meterConfigVersion: 9 }, resolver),
        RangeError,
      );
  });
}

test('catalog conditionals reuse the ETag and a late private reply cannot survive an account switch', async () => {
  const { config, resolver } = positiveMeterConfig('JRE');
  let user = { id: 'synthetic-one' };
  let defer = false;
  let finish;
  const requests = [];
  const reply = (value) =>
    new Response(JSON.stringify(value), { headers: { ETag: '"synthetic"' } });
  const client = createMeterConfigClient({
    identity: () => user,
    fetch: async (path, options) => {
      const params = new URL(path, 'https://example.test').searchParams;
      requests.push(options);
      if (params.get('meterConfig') === 'public') {
        assert.equal(options.credentials, 'omit');
        assert.equal(options.headers['X-Meter-User'], undefined);
        return reply({ configs: { JRE: { factory: 'JRE', version: 1, rows: [] } } });
      }
      if (defer)
        return new Promise((resolve) => {
          finish = resolve;
        });
      if (options.headers['If-None-Match']) return new Response(null, { status: 304 });
      const factory = params.get('factory');
      const index = { enabled: true, catalog: 'heads', heads: { JRE: 1, UNILAND: 0 } };
      if (!factory) return reply(index);
      const versions =
        factory === 'JRE' ? [resolver.get(factory, 0), config] : [resolver.get(factory, 0)];
      return reply({ ...index, factory, versions, nextAfter: null });
    },
  });
  assert.equal(await client.refresh(), true);
  assert.equal(requests.length, 3);
  assert.equal(await client.refresh({ force: true }), true);
  assert.equal(requests.length, 4);
  assert.equal(requests.at(-1).headers['If-None-Match'], '"synthetic"');
  await client.publicConfig('JRE');
  defer = true;
  const oldAccount = client.refresh({ force: true });
  user = { id: 'synthetic-two' };
  client.reset();
  finish(reply({ enabled: false }));
  assert.equal(await oldAccount, false);
  assert.equal(client.get('JRE', 1), undefined);
  assert.equal(client.isReady(), false);
});

test('legacy period readers still work as direct map callbacks', () => {
  const drafts = ['JRE', 'UNILAND'].map((factory) => createDraft(factory, date, endDate));
  assert.deepEqual(
    drafts.map(restorePeriodDraft),
    drafts.map((draft) => restorePeriodDraft(draft)),
  );
});

test('merging an older edit with a newer stored copy keeps readings in meters added later', () => {
  const { config, resolver } = positiveMeterConfig('JRE');
  const seed = createDraft('JRE', '2026-12-06', '2026-12-07');
  const stored = prepareMeterDraftEdit(structuredClone(seed), resolver).draft;
  const added = config.document.rows.findIndex(({ id }) => id.startsWith('row:'));
  stored.rows[added].start[0] = '77.5';
  const edited = structuredClone(seed);
  edited.rows[1].end[0] = '12.0';
  const merged = mergePeriodEdits(stored, seed, edited, resolver.get);
  assert.equal(merged.meterConfigVersion, 1);
  assert.equal(merged.rows[added].start[0], '77.5');
  assert.ok(JSON.stringify(merged.rows).includes('"12.0"'));
});

test('Excel column input uses the same bounds as the validator', () => {
  assert.equal(normalizeColumnInput(' aa '), 'AA');
  assert.equal(columnNumber('AA'), 27);
  assert.equal(columnLetter(16384), 'XFD');
  assert.equal(normalizeColumnInput('XFE'), null);
  assert.throws(() => columnLetter(16385), RangeError);
});

test('moving, swapping and shifting Excel columns preserves the published source descriptors', () => {
  const document = buildBuiltinMeterConfig('JRE');
  const original = structuredClone(document.excel);
  const move = assignColumnLetter(document.excel, 0, 'b');
  assert.equal(move.change, 'moved');
  assert.deepEqual(move.excel.columns.slice(0, 4), [
    { ...original.columns[0], column: 'B' },
    { column: 'C', kind: 'blank' },
    { column: 'D', kind: 'blank' },
    { column: 'E', kind: 'blank' },
  ]);
  const swap = assignColumnLetter(move.excel, 4, 'G');
  assert.equal(swap.change, 'swapped');
  const shift = setStartColumn(swap.excel, 'D');
  assert.equal(shift.excel.startColumn, 'D');
  assert.deepEqual(shift.excel.columns[4], { ...original.columns[2], column: 'H' });
  assert.deepEqual(shift.excel.columns[5], { ...original.columns[1], column: 'I' });
  assert.deepEqual(document.excel, original);

  const validation = validateMeterConfig(
    {
      factory: 'JRE',
      document: { ...document, excel: shift.excel },
      baseVersion: 0,
      effectiveFrom: '2026-12-12T08:00+07:00',
      reason: 'Match the workbook columns',
    },
    { nowWIB: '2026-12-15T08:00+07:00' },
  );
  assert.deepEqual(validation.issues, []);
  assert.deepEqual(validation.diff.excel.find(({ column }) => column === 'E')?.to, {
    kind: 'blank',
  });
});

test('named blanks swap without losing their names and the range limit applies after trimming', () => {
  const excel = {
    startColumn: 'A',
    columns: [
      { column: 'A', kind: 'separator' },
      { column: 'B', kind: 'blank', name: 'Helium' },
    ],
  };
  const swap = assignColumnLetter(excel, 0, 'B');
  assert.equal(swap.change, 'swapped');
  assert.deepEqual(swap.excel.columns[0], { column: 'A', kind: 'blank', name: 'Helium' });
  assert.deepEqual(assignColumnLetter(excel, 0, 'XFD'), {
    ok: false,
    code: 'EXCEL_TOO_MANY_COLUMNS',
  });
  const single = { startColumn: 'B', columns: [excel.columns[1]] };
  assert.equal(assignColumnLetter(single, 0, 'XFD').excel.startColumn, 'XFD');
  assert.deepEqual(setStartColumn(excel, 'XFD'), { ok: false, code: 'EXCEL_COLUMN_FORMAT' });
});

const seedLayouts = [
  { factory: 'JRE', start: 'E', end: 'BA', length: 49, separator: 'AR' },
  { factory: 'UNILAND', start: 'BE', end: 'CV', length: 44, separator: 'CO' },
];
const at = (excel, letter) => excel.columns.find(({ column }) => column === letter);
const indexOf = (excel, letter) => excel.columns.findIndex(({ column }) => column === letter);
const assign = (excel, from, to) => assignColumnLetter(excel, indexOf(excel, from), to);

function freezeExcel(excel) {
  excel.columns.forEach(Object.freeze);
  Object.freeze(excel.columns);
  return Object.freeze(excel);
}

function seedExcel(factory) {
  return freezeExcel(buildBuiltinMeterConfig(factory).excel);
}

function validateLayout(factory, excel) {
  assert.equal(excel.startColumn, excel.columns[0].column);
  assert.deepEqual(
    excel.columns.map(({ column }) => column),
    excel.columns.map((_, index) => columnLetter(columnNumber(excel.startColumn) + index)),
  );
  const result = validateMeterConfig(
    {
      factory,
      baseVersion: 0,
      effectiveFrom: '2026-12-06T17:00+07:00',
      reason: 'Synthetic Excel layout contract test',
      document: { ...buildBuiltinMeterConfig(factory), excel },
    },
    { nowWIB: '2026-12-06T12:00+07:00' },
  );
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.document.excel, excel);
  return result;
}

function accepted(factory, result, change) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (change !== undefined) assert.equal(result.change, change);
  validateLayout(factory, result.excel);
  return result.excel;
}

function rejected(result, code) {
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
}

function assertBlanks(excel, letters) {
  for (const letter of letters) {
    const { name = '', ...column } = at(excel, letter);
    assert.equal(name, '');
    assert.deepEqual(column, { column: letter, kind: 'blank' });
  }
}

test('Excel column conversions round-trip at alphabet and worksheet boundaries', () => {
  for (const [letter, number] of [
    ['A', 1],
    ['Z', 26],
    ['AA', 27],
    ['AZ', 52],
    ['BA', 53],
    ['ZZ', 702],
    ['AAA', 703],
    ['XFD', 16384],
  ]) {
    assert.equal(columnNumber(letter), number);
    assert.equal(columnLetter(number), letter);
  }
});

test('only column input normalization accepts lowercase and surrounding whitespace', () => {
  assert.equal(normalizeColumnInput(' h '), 'H');
  assert.equal(normalizeColumnInput('aa'), 'AA');
  assert.equal(normalizeColumnInput(' xfd '), 'XFD');
  for (const raw of [' h ', 'aa', 'A1', '', 'XFE', 'É', 'Ａ', 'AAAA']) {
    assert.ok(Number.isNaN(columnNumber(raw)), JSON.stringify(raw));
  }
  for (const raw of ['A1', '', '   ', 'XFE', 'É', 'Ａ', 'AAAA']) {
    assert.equal(normalizeColumnInput(raw), null, JSON.stringify(raw));
  }
  for (const number of [0, -1, 16385, 1.5, NaN, Infinity, '1']) {
    assert.throws(() => columnLetter(number), RangeError);
  }
});

for (const { factory, start, end, length, separator } of seedLayouts) {
  test(`${factory} same-letter assignment returns an equal copy of the real seed`, () => {
    const seed = seedExcel(factory);
    const before = structuredClone(seed);
    assert.equal(seed.startColumn, start);
    assert.equal(seed.columns.at(-1).column, end);
    assert.equal(seed.columns.length, length);
    assert.equal(at(seed, separator).kind, 'separator');
    const excel = accepted(factory, assign(seed, start, ' ' + start.toLowerCase() + ' '), 'none');
    assert.notStrictEqual(excel, seed);
    assert.deepEqual(excel, before);
    assert.deepEqual(seed, before);
  });
}

test('JRE equipment swaps positions with a named helium blank', () => {
  const seed = seedExcel('JRE');
  const helium = at(seed, 'AW');
  assert.equal(helium.kind, 'blank');
  assert.equal(helium.name, 'Helium Indoor');
  const excel = accepted('JRE', assign(seed, 'K', ' aw '), 'swapped');
  assert.equal(excel.startColumn, 'E');
  assert.equal(excel.columns.length, 49);
  assert.deepEqual(at(excel, 'AW'), { ...at(seed, 'K'), column: 'AW' });
  assert.deepEqual(at(excel, 'K'), { ...helium, column: 'K' });
  for (const letter of ['AX', 'AY', 'AZ']) assert.deepEqual(at(excel, letter), at(seed, letter));
});

test('moving onto an unnamed interior blank vacates the source and reports a move', () => {
  const seed = seedExcel('JRE');
  const extended = accepted('JRE', assign(seed, 'K', 'BC'), 'moved');
  const excel = accepted('JRE', assign(freezeExcel(extended), 'L', 'K'), 'moved');
  assert.deepEqual(at(excel, 'K'), { ...at(seed, 'L'), column: 'K' });
  assertBlanks(excel, ['L', 'BB']);
  assert.deepEqual(at(excel, 'BC'), { ...at(seed, 'K'), column: 'BC' });
});

for (const [factory, from, to, targetKind] of [
  ['JRE', 'K', 'L', 'equipment'],
  ['UNILAND', 'BG', 'CO', 'separator'],
  ['JRE', 'K', 'AS', 'utility'],
  ['JRE', 'E', 'H', 'additional'],
]) {
  test(`${factory} swaps ${from} and ${to} (${targetKind}) with all source properties intact`, () => {
    const seed = seedExcel(factory);
    const source = at(seed, from);
    const target = at(seed, to);
    assert.equal(target.kind, targetKind);
    const excel = accepted(factory, assign(seed, from, to), 'swapped');
    const expected = structuredClone(seed);
    expected.columns[indexOf(seed, from)] = { ...target, column: from };
    expected.columns[indexOf(seed, to)] = { ...source, column: to };
    assert.deepEqual(excel, expected);
  });
}

test('JRE moving K before E changes the start and preserves each intervening slot', () => {
  const seed = seedExcel('JRE');
  const excel = accepted('JRE', assign(seed, 'K', 'B'), 'moved');
  assert.equal(excel.startColumn, 'B');
  assert.equal(excel.columns.at(-1).column, 'BA');
  assert.equal(excel.columns.length, 52);
  assert.deepEqual(at(excel, 'B'), { ...at(seed, 'K'), column: 'B' });
  assertBlanks(excel, ['C', 'D', 'K']);
  assert.deepEqual(at(excel, 'E'), at(seed, 'E'));
});

test('UNILAND moving BG beyond CV extends the range with empty positions', () => {
  const seed = seedExcel('UNILAND');
  const excel = accepted('UNILAND', assign(seed, 'BG', 'CY'), 'moved');
  assert.equal(excel.startColumn, 'BE');
  assert.equal(excel.columns.length, 47);
  assert.deepEqual(excel.columns.at(-1), { ...at(seed, 'BG'), column: 'CY' });
  assertBlanks(excel, ['BG', 'CW', 'CX']);
  assert.deepEqual(at(excel, 'CV'), at(seed, 'CV'));
});

test('vacated edge blanks are trimmed while existing named blanks stop trimming', () => {
  const jre = seedExcel('JRE');
  const trailing = accepted('JRE', assign(jre, 'BA', 'C'), 'moved');
  assert.equal(trailing.startColumn, 'C');
  assert.deepEqual(at(trailing, 'C'), { ...at(jre, 'BA'), column: 'C' });
  assertBlanks(trailing, ['D']);
  assert.equal(trailing.columns.at(-1).column, 'AZ');
  for (const letter of ['AW', 'AX', 'AY', 'AZ']) {
    assert.ok(at(jre, letter).name);
    assert.deepEqual(at(trailing, letter), at(jre, letter));
  }

  const uniland = seedExcel('UNILAND');
  const leading = accepted('UNILAND', assign(uniland, 'BE', 'CX'), 'moved');
  assert.equal(leading.startColumn, 'BF');
  assert.ok(at(uniland, 'BF').name);
  assert.deepEqual(leading.columns[0], at(uniland, 'BF'));
  assert.deepEqual(leading.columns.at(-1), { ...at(uniland, 'BE'), column: 'CX' });
  assertBlanks(leading, ['CW']);
});

test('moving a column trims pre-existing unnamed blanks at both edges', () => {
  const seed = seedExcel('JRE');
  const padded = freezeExcel({
    startColumn: 'D',
    columns: [
      { column: 'D', kind: 'blank' },
      ...seed.columns,
      { column: 'BB', kind: 'blank', name: '' },
    ],
  });
  validateLayout('JRE', padded);
  const excel = accepted('JRE', assign(padded, 'K', 'L'), 'swapped');
  assert.equal(excel.startColumn, 'E');
  assert.equal(excel.columns.at(-1).column, 'BA');
});

test('an unnamed blank moved past the edge is trimmed without removing interior positions', () => {
  const seed = seedExcel('JRE');
  const extended = accepted('JRE', assign(seed, 'K', 'BC'), 'moved');
  const excel = accepted('JRE', assign(freezeExcel(extended), 'K', 'BE'), 'moved');
  assert.equal(excel.columns.at(-1).column, 'BC');
  assert.equal(excel.columns.length, extended.columns.length);
  assertBlanks(excel, ['K', 'BB']);
  assert.deepEqual(at(excel, 'BC'), at(extended, 'BC'));
});

test('trimming an all-blank layout keeps one blank at the requested letter', () => {
  const before = freezeExcel({
    startColumn: 'E',
    columns: [
      { column: 'E', kind: 'blank' },
      { column: 'F', kind: 'blank' },
    ],
  });
  validateLayout('JRE', before);
  const excel = accepted('JRE', assign(before, 'E', 'H'), 'moved');
  assert.equal(excel.startColumn, 'H');
  assert.equal(excel.columns.length, 1);
  assertBlanks(excel, ['H']);
});

test('the 128-column limit applies after trimming the vacated edge', () => {
  const seed = seedExcel('JRE');
  const excel = accepted('JRE', assign(seed, 'E', 'EC'), 'moved');
  assert.equal(excel.startColumn, 'F');
  assert.equal(excel.columns.length, 128);
  assert.deepEqual(excel.columns.at(-1), { ...at(seed, 'E'), column: 'EC' });
  rejected(assign(seed, 'E', 'ED'), 'EXCEL_TOO_MANY_COLUMNS');
});

test('assignment reports invalid indices and letters without mutating the seed', () => {
  const seed = seedExcel('UNILAND');
  const before = structuredClone(seed);
  for (const index of [-1, 1.5, seed.columns.length]) {
    rejected(assignColumnLetter(seed, index, 'BG'), 'EXCEL_COLUMN_INDEX');
  }
  for (const letter of ['A1', '', 'XFE', 'É']) {
    rejected(assignColumnLetter(seed, 0, letter), 'EXCEL_COLUMN_FORMAT');
  }
  assert.deepEqual(seed, before);
});

test('setting the start shifts the whole mapping in order and rejects shifts beyond XFD', () => {
  const seed = seedExcel('JRE');
  for (const [input, start, end] of [
    [' h ', 'H', 'BD'],
    ['XDH', 'XDH', 'XFD'],
  ]) {
    const excel = accepted('JRE', setStartColumn(seed, input));
    assert.equal(excel.startColumn, start);
    assert.equal(excel.columns.at(-1).column, end);
    assert.deepEqual(
      excel.columns.map(({ column, ...source }) => source),
      seed.columns.map(({ column, ...source }) => source),
    );
  }
  rejected(setStartColumn(seed, 'XDI'), 'EXCEL_COLUMN_FORMAT');
  rejected(setStartColumn(seed, 'A1'), 'EXCEL_COLUMN_FORMAT');
});

for (const [factory, from, target, oldTab, newTab] of [
  ['JRE', 'K', 'BC', 6, 50],
  ['UNILAND', 'BG', 'CX', 2, 45],
]) {
  test(`${factory} TSV moves an equipment value to its new tab and preserves other cells`, () => {
    const seed = seedExcel(factory);
    const draft = reportPeriods(factory, '2026-12-06')[0];
    const report = calculateDraft(draft);
    assert.ok(report.success);
    const baseline = excelRowToTSV(buildExcelRow(draft, report));

    const unchanged = accepted(factory, assign(seed, from, from), 'none');
    const unchangedConfig = { ...buildBuiltinMeterConfig(factory), excel: unchanged };
    assert.equal(excelRowToTSV(buildExcelRow(draft, report, unchangedConfig)), baseline);

    const moved = accepted(factory, assign(seed, from, target), 'moved');
    const { document, diff } = validateLayout(factory, moved);
    const equipment = { kind: 'equipment', ref: at(seed, from).ref };
    assert.deepEqual(diff.excel, [
      { column: from, from: equipment, to: { kind: 'blank' } },
      { column: moved.columns.at(-2).column, from: null, to: { kind: 'blank' } },
      { column: target, from: null, to: equipment },
    ]);
    const config = { version: 1, document };
    const movedDraft = { ...draft, meterConfigVersion: 1 };
    const movedReport = calculateDraft(movedDraft, config);
    assert.ok(movedReport.success);
    const row = buildExcelRow(movedDraft, movedReport, config);
    const expected = baseline.split('\t');
    const value = expected[oldTab];
    assert.ok(Number.isFinite(Number(value)) && value !== '');
    expected[oldTab] = '';
    expected.push('', value);
    assert.equal(row.columns[newTab].column, target);
    assert.equal(row.values[newTab], value);
    assert.equal(excelRowToTSV(row), expected.join('\t'));
    moved.columns.forEach(({ kind }, index) => {
      if (kind === 'blank') assert.equal(row.values[index], '');
    });
  });
}

test('only the exact active power-engineer admin with a settled password may edit', () => {
  const editor = {
    username: 'power-engineer',
    role: 'admin',
    active: true,
    must_change_password: false,
  };
  assert.equal(username(' Power-Engineer '), editor.username);
  assert.equal(isMeterConfigEditor(editor), true);
  assert.doesNotThrow(() => assertMeterConfigEditor(editor));
  for (const account of [
    null,
    { ...editor, username: 'other-admin' },
    { ...editor, role: 'operator' },
    { ...editor, active: false },
    { ...editor, must_change_password: true },
    { ...editor, username: 'Power-Engineer' },
    { ...editor, username: 'POWER-ENGINEER' },
    { ...editor, username: ' power-engineer' },
    { ...editor, active: undefined },
    { ...editor, must_change_password: undefined },
  ]) {
    assert.equal(isMeterConfigEditor(account), false);
    assert.throws(
      () => assertMeterConfigEditor(account),
      (error) =>
        error instanceof HttpError &&
        error.status === 403 &&
        error.code === 'METER_CONFIG_FORBIDDEN',
    );
  }
});

test('requests without an admin session have a limit per address on permanent audit rows', async () => {
  const origin = 'https://meter.example';
  const env = {
    AUTH_SECRET: 'synthetic'.repeat(5),
    APP_ORIGIN: origin,
    METER_CONFIG_ENABLED: 'true',
  };
  const token = (letter) => letter.repeat(43);
  const users = Object.fromEntries(
    ['admin', 'operator'].map((role) => [
      tokenHash(token(role[0])),
      { id: role, username: role, role, active: true, must_change_password: false },
    ]),
  );
  function setup({ limitFails = false } = {}) {
    const hits = new Map();
    const audits = [];
    const db = {
      async query(sql, params) {
        if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
        if (sql.includes('FROM meter_app.sessions')) return { rows: [users[params[0]]] };
        if (sql.includes('INSERT INTO meter_app.rate_limits')) {
          if (limitFails) throw Error('synthetic database failure');
          hits.set(params[0], (hits.get(params[0]) || 0) + 1);
          return { rows: [{ hits: hits.get(params[0]) }] };
        }
        assert.match(sql, /INSERT INTO meter_app\.meter_config_audit/);
        audits.push(params[5]);
        return { rows: [] };
      },
    };
    const handler = usersApiHandler(() => db, env);
    return {
      audits,
      async post({ role, address = '192.0.2.1', from = origin, body = {} } = {}) {
        const headers = {};
        const res = {
          setHeader: (name, value) => (headers[name] = value),
          getHeader: (name) => headers[name],
          end(value) {
            this.body = JSON.parse(value);
          },
        };
        await handler(
          {
            method: 'POST',
            url: '/api/users?meterConfig=publish',
            socket: { remoteAddress: address },
            headers: {
              origin: from,
              'content-type': 'application/json',
              ...(role && {
                cookie: '__Host-meter_session=' + token(role[0]),
                'x-meter-user': role,
              }),
            },
            body,
          },
          res,
        );
        return [res.statusCode, res.body.error, headers['Retry-After']];
      },
    };
  }
  const refusals = [
    [{ from: 'https://other.example' }, [403, 'ORIGIN_REJECTED', undefined]],
    [{ body: '{' }, [400, 'INVALID_INPUT', undefined]],
    [{}, [401, 'LOGIN_REQUIRED', undefined]],
    [{ role: 'operator' }, [403, 'METER_CONFIG_FORBIDDEN', undefined]],
  ];
  for (const [request, refusal] of refusals) {
    const { post, audits } = setup();
    for (let i = 0; i < 60; i++) assert.deepEqual(await post(request), refusal);
    assert.equal(audits.length, 120);
    assert.deepEqual(audits.slice(-2), ['attempt', 'rejected']);
    for (let i = 0; i < 3; i++) assert.deepEqual(await post(request), [429, 'RATE_LIMITED', '900']);
    assert.equal(audits.length, 120);
    // The admin at the same address, and other addresses, keep their answers and their audit.
    for (const own of [{}, { from: 'https://other.example' }, { body: '{' }])
      assert.notEqual((await post({ ...own, role: 'admin' }))[0], 429);
    assert.equal(audits.length, 126);
    assert.deepEqual(await post({ ...request, address: '192.0.2.2' }), refusal);

    const failing = setup({ limitFails: true });
    const logged = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await failing.post(request), [503, 'SERVICE_UNAVAILABLE', undefined]);
    } finally {
      console.error = logged;
    }
    assert.equal(failing.audits.length, 0);
  }
});
