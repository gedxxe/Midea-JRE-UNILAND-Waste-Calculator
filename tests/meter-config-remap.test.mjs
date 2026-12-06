import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createDraft } from '../engine.js';
import { EXCEL_LAYOUTS } from '../excel-row.js';
import { DEPARTMENTS, GRAPH_METRICS, defaultGraphs } from '../graph-schema.js';
import {
  buildBuiltinMeterConfig,
  canonicalMeterConfig,
  createMeterConfigResolver,
  getMeterConfig,
  meterConfigHash,
  publicMeterConfigProjection,
  remapMeterDraft,
} from '../meter-config.js';
import { migrateMeterLayout } from '../meter-layout.js';
import { PLANT_SCHEMAS } from '../schema.js';
import { buildWorksheet } from '../worksheet.js';
import { legacyDraft } from './fixtures/legacy-layout.mjs';
import { layout3Draft } from './fixtures/uniland-input.mjs';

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
  const source = getMeterConfig('JRE', 0);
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
  const source = getMeterConfig('UNILAND', 0);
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
  const source = getMeterConfig('JRE', 0);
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
