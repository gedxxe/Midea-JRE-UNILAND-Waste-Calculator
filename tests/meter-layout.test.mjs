import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
} from '../engine.js';
import { migrateMeterLayout } from '../meter-config.js';
import {
  restoreDrafts,
  changeDraftPeriod,
  restoreWorkspace,
  nextDayDraft,
  createDraftBackup,
  restoreDraftBackup,
} from '../storage.js';
import { parseReading } from '../importer.js';
import {
  exportRawReading,
  exportAllRawReadings,
  parseRawReading,
  formatBlankReadingTemplate,
} from '../raw-export.js';
import { reportSnapshot } from '../server/report-data.js';
import { graphValues } from '../graph-data.js';
import {
  legacyDraft,
  legacyText,
  fillNewJreMeters,
  layout6JreDraft,
} from './fixtures/legacy-layout.mjs';
import { reportPeriods } from './fixtures/report-periods.mjs';
import { shareElectricityEdits } from '../observations.js';
import { PLANT_SCHEMAS } from '../schema.js';
import { exampleDraft } from '../examples.js';
import { GRAPH_METRICS, WORKSHEET_ROWS } from '../graph-schema.js';
import { layout3Draft, unilandInput } from './fixtures/uniland-input.mjs';

test('Outdoor meter 3 starts at the confirmed evening baseline and moves usage from Window exactly once', () => {
  for (const date of ['2026-11-05', '2026-11-06', '2026-11-07']) {
    for (const draft of reportPeriods('JRE', date)) {
      draft.rows[2].start[2] = draft.rows[2].end[2] = '10';
      const before = calculateDraft(draft);
      draft.rows[2].end[2] = '10.125001';
      const raw = structuredClone(draft),
        result = calculateDraft(draft);
      const active =
        date > '2026-11-06' || (date === '2026-11-06' && draft.periodKind === 'nightShift');
      const delta = active ? 5.00004 : 0;
      assert.equal(
        result.calculatedRows[2].totalEnergy,
        before.calculatedRows[2].totalEnergy + delta,
      );
      assert.equal(
        result.calculatedRows[3].totalEnergy,
        before.calculatedRows[3].totalEnergy - delta,
      );
      assert.equal(result.subAreasSumKWh, before.subAreasSumKWh);
      assert.equal(result.gapKWh, before.gapKWh);
      assert.equal(result.totalDirectEnergy, before.totalDirectEnergy);
      assert.deepEqual(draft, raw);
    }
  }
  const early = createNightShiftDraft('JRE', '2026-11-06');
  early.startTime = '16:59';
  early.rows[2].start[2] = '1';
  early.rows[2].end[2] = '2';
  assert.equal(calculateDraft(early).calculatedRows[2].meters[2].energy, 0);
  early.startTime = '17:00';
  assert.equal(calculateDraft(early).calculatedRows[2].meters[2].energy, 40);
});

test('new Outdoor slot contributes zero only for unavailable pairs, with truthful provenance and invalid input protection', () => {
  for (const pair of [
    ['', ''],
    ['', '12.34'],
    ['-', '12.34'],
    ['12.34', ''],
  ]) {
    const draft = reportPeriods('JRE', '2026-11-07')[0];
    draft.rows[2].start[2] = pair[0];
    draft.rows[2].end[2] = pair[1];
    const raw = structuredClone(draft),
      result = calculateDraft(draft);
    assert.equal(result.success, true);
    assert.equal(result.calculatedRows[2].meters[2].energy, 0);
    assert.ok(
      result.issues.some((i) => i.code === 'OPTIONAL_METER_UNAVAILABLE' && i.level === 'NOTICE'),
    );
    assert.match(result.mainText, /Outdoor, meter 3: no complete reading pair/);
    assert.deepEqual(draft, raw);
  }
  for (const pair of [
    ['bad', ''],
    ['1', 'bad'],
    ['3', '2'],
  ]) {
    const draft = reportPeriods('JRE', '2026-11-07')[0];
    draft.rows[2].start[2] = pair[0];
    draft.rows[2].end[2] = pair[1];
    const result = calculateDraft(draft);
    assert.equal(result.calculatedRows[2].totalEnergy, null);
    assert.equal(result.calculatedRows[3].totalEnergy, null);
    assert.ok(!result.issues.some((i) => i.code === 'OPTIONAL_METER_UNAVAILABLE'));
  }
});

test('layout6 restores and raw old/new imports preserve every old value, including partial strings in all modes', () => {
  for (const current of reportPeriods('JRE', '2026-11-06')) {
    current.rows[2].start[2] = current.rows[2].end[2] = '';
    const old = layout6JreDraft(current),
      original = structuredClone(old);
    const next = migrateMeterLayout(old);
    assert.deepEqual(next, current);
    assert.deepEqual(old, original);
    assert.deepEqual(migrateMeterLayout(next), next);
    for (const side of ['start', 'end']) {
      const parsed = parseReading(legacyText(old, side), 'JRE');
      assert.equal(parsed.success, true);
      assert.deepEqual(
        parsed.values,
        current.rows.map((r) => r[side]),
      );
      assert.deepEqual(parsed.suppliedMeters[2], [true, true, false]);
      const raw = exportAllRawReadings(current, side);
      assert.deepEqual(raw.issues, []);
      assert.match(raw.text, /Outdoor: .*\+ ____ \(Ratio 40\)/);
      const imported = parseRawReading(raw.text, current, side);
      assert.equal(imported.success, true);
      assert.deepEqual(
        imported.values,
        current.rows.map((r) => r[side]),
      );
    }
    old.rows[2].start[0] = '123,';
    assert.equal(migrateMeterLayout(old).rows[2].start[0], '123,');
  }
});

test('the new evening baseline shares by timestamp and date navigation preserves raw values without inventing starts', () => {
  let periods = [
    createWorkingHoursDraft('JRE', '2026-11-06'),
    createNightShiftDraft('JRE', '2026-11-06'),
  ];
  periods[0].rows[2].end[2] = '0012,345600';
  periods = shareElectricityEdits(periods, 'workingHours', [{ ri: 2, mi: 2, side: 'end' }]);
  assert.equal(periods[1].rows[2].start[2], '0012,345600');
  assert.equal(calculateDraft(periods[0]).calculatedRows[2].meters[2].energy, 0);
  const day = createDraft('JRE', '2026-11-06', '2026-11-07');
  day.rows[2].end[2] = '17.000001';
  const next = changeDraftPeriod(day, '2026-11-07', '2026-11-08');
  assert.equal(next.rows[2].start[2], '17.000001');
  assert.equal(next.rows[2].end[2], '');
  assert.equal(day.rows[2].end[2], '17.000001');
});

test('legacy draft remapping preserves all 57 raw meters exactly once and is idempotent', () => {
  const legacy = legacyDraft(),
    before = structuredClone(legacy);
  const current = restoreDrafts(
    JSON.stringify({
      version: 4,
      drafts: {
        JRE: legacy,
        UNILAND: createDraft('UNILAND'),
      },
    }),
  ).JRE;
  assert.equal(current.meterLayout, 8);
  for (const side of ['start', 'end']) {
    assert.deepEqual(current.rows[3][side], [...legacy.rows[3][side], legacy.rows[25][side][2]]);
    assert.deepEqual(current.rows[15][side], [
      ...legacy.rows[15][side],
      legacy.rows[25][side][1],
      '',
    ]);
    assert.deepEqual(current.rows[25][side], [legacy.rows[25][side][0]]);
    assert.deepEqual(
      current.rows
        .slice(0, 31)
        .flatMap((r) => r[side])
        .filter(Boolean)
        .sort(),
      legacy.rows.flatMap((r) => r[side]).sort(),
    );
    assert.equal(current.rows.flatMap((r) => r[side]).length, 63);
  }
  assert.deepEqual(legacy, before);
  assert.deepEqual(migrateMeterLayout(current), current);
  const again = restoreDrafts(
    JSON.stringify({ version: 4, drafts: { JRE: current, UNILAND: createDraft('UNILAND') } }),
  ).JRE;
  assert.deepEqual(again, current);
});

test('upgraded grouping applies Window x40 and only Piping meter 1 reduces Structural', () => {
  const draft = fillNewJreMeters(migrateMeterLayout(legacyDraft())),
    before = structuredClone(draft);
  const r = calculateDraft(draft);
  assert.equal(r.success, true);
  assert.equal(r.calculatedRows[3].totalEnergy, 120);
  assert.equal(r.calculatedRows[15].totalEnergy, 42);
  assert.equal(r.calculatedRows[25].totalEnergy, 40);
  assert.equal(r.calculatedRows[19].totalEnergy, 110);
  assert.equal(r.worksheet.derived.pipingAll, 42);
  assert.equal(r.subAreasSumKWh, 312);
  assert.equal(r.gapKWh, 112);
  assert.deepEqual(draft, before);
  draft.rows[15].end[1] = '';
  const incomplete = calculateDraft(draft);
  assert.equal(incomplete.calculatedRows[15].totalEnergy, null);
  assert.equal(incomplete.calculatedRows[19].totalEnergy, 110);
  assert.equal(incomplete.subAreasSumKWh, null);
});

test('legacy and current text exports import into the same layout, without accepting mixed layouts', () => {
  const old = legacyDraft(),
    next = migrateMeterLayout(old);
  for (const side of ['start', 'end']) {
    const imported = parseReading(legacyText(old, side), 'JRE');
    assert.equal(imported.success, true);
    assert.deepEqual(
      imported.values,
      next.rows.map((r) => r[side]),
    );
    assert.equal(exportRawReading(next, side).text, '');
    const filled = fillNewJreMeters(next);
    const raw = exportRawReading(filled, side);
    assert.deepEqual(
      parseReading(raw.text, 'JRE').values,
      filled.rows.map((r) => r[side]),
    );
    assert.match(raw.text, /26\. Warehouse Area: [\d.,]+ \(Ratio 40\)\n/);
  }
  const mixed = legacyText(old, 'end').replace('4. Window: ', '4. Window: 1 + ');
  assert.equal(parseReading(mixed, 'JRE').success, false);
  const unavailable = legacyText(old, 'end').replace(/^4\. Window:.*$/m, '4. Window: -');
  const parsed = parseReading(unavailable, 'JRE');
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.values[3], ['-', '-', '-', '-', '-', old.rows[25].end[2]]);
});

test('moved ratio warnings retain their actual meter coordinates and malformed drafts are rejected', () => {
  const d = legacyDraft();
  d.importIssues = [
    {
      code: 'RATIO_MISMATCH',
      rowIndex: 25,
      meterIndex: 2,
      message:
        'Warehouse Area, meter 3: input ratio 90, template ratio 1. Using the template ratio.',
    },
  ];
  const restore = (draft) =>
    restoreDrafts(
      JSON.stringify({ version: 4, drafts: { JRE: draft, UNILAND: createDraft('UNILAND') } }),
    ).JRE;
  const next = restore(d);
  assert.equal(next.importIssues[0].rowIndex, 3);
  assert.equal(next.importIssues[0].meterIndex, 5);
  assert.equal(next.importIssues[0].inputRatio, 90);
  assert.match(next.importIssues[0].message, /Window, meter 6/);
  assert.throws(() => restore({ ...d, meterLayout: 2 }));
  assert.throws(() => restore({ ...d, meterLayout: 99 }));
  d.rows[25].end.pop();
  assert.throws(() => restore(d));
});

test('stored graph output stays immutable and stale clients must review regrouped reports', () => {
  const old = legacyDraft();
  assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
  const snapshot = reportSnapshot(fillNewJreMeters(migrateMeterLayout(old)));
  const original = structuredClone(snapshot);
  const metric = graphValues(snapshot, 'JRE');
  assert.equal(metric.w2, 120);
  snapshot.draft = old;
  assert.deepEqual(graphValues(snapshot, 'JRE'), metric);
  assert.deepEqual(snapshot.output, original.output);
});

test('UNILAND legacy drafts preserve every original observation and leave new equipment blank', () => {
  const current = exampleDraft('UNILAND');
  const old = structuredClone(current);
  delete old.meterLayout;
  old.rows = PLANT_SCHEMAS.UNILAND.rows
    .map((row, i) => ({ row, values: current.rows[i] }))
    .filter(({ row }) => row.legacyIndex < 28)
    .sort((a, b) => a.row.legacyIndex - b.row.legacyIndex)
    .map(({ values }) => ({ ...values, start: [values.start[0]], end: [values.end[0]] }));
  old.importIssues = [
    { rowIndex: 27, meterIndex: 0, code: 'RATIO_MISMATCH', message: 'Review ratio' },
  ];
  const original = JSON.stringify(old);
  const migrated = migrateMeterLayout(old);
  for (const [i, row] of PLANT_SCHEMAS.UNILAND.rows.entries()) {
    if (row.legacyIndex < 28) {
      for (const side of ['start', 'end']) {
        assert.equal(migrated.rows[i][side][0], old.rows[row.legacyIndex][side][0]);
        assert.ok(migrated.rows[i][side].slice(1).every((v) => v === ''));
      }
    } else
      for (const side of ['start', 'end']) assert.ok(migrated.rows[i][side].every((v) => v === ''));
  }
  assert.equal(migrated.importIssues[0].rowIndex, 33);
  assert.equal(JSON.stringify(old), original);
  assert.deepEqual(migrateMeterLayout(migrated), migrated);
  const restored = restoreDrafts(
    JSON.stringify({ version: 4, drafts: { JRE: createDraft('JRE'), UNILAND: old } }),
  ).UNILAND;
  assert.equal(calculateDraft(restored).success, false);
  assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
  old.meterLayout = 99;
  assert.throws(() => migrateMeterLayout(old), /Unknown meter layout/);
});

test('UNILAND Piping and Office calculate separately and worksheet combines HE and Piping only', () => {
  const d = exampleDraft('UNILAND');
  d.rows[12] = { start: ['10', '100', '200'], end: ['10.25', '103', '207'], inactive: false };
  d.rows[15] = { start: ['100'], end: ['115'], inactive: false };
  const result = calculateDraft(d);
  assert.equal(result.success, true);
  assert.match(result.mainText, /13\. Piping: 20 kWh/);
  assert.match(result.mainText, /16\. New Office Building A: 15 kWh/);
  assert.equal(result.worksheet.values[4], 50);
  const graph = graphValues(reportSnapshot(d), 'UNILAND');
  assert.equal(graph.r28, 20);
  assert.equal(graph.r29, 15);
  assert.equal(graph.r12, 10); // Energy Area retains its old graph identity.
  assert.equal(graph.w4, 50);
  assert.match(exportRawReading(d).text, /13\. Piping: 10.25 \(Ratio 40\) \+ 103 \+ 207/);
});

test('old UNILAND report numbers and worksheet output remain readable without recalculation', () => {
  const snapshot = {
    output: {
      reportText: '13. Energy Area: 123.45 kWh\n28. Refrigant and LPG area  : 80 KWh',
      worksheetText: 'UNILAND ELECTRICAL WORKSHEET:\nHE & Piping: 456',
    },
  };
  const before = JSON.stringify(snapshot);
  const values = graphValues(snapshot, 'UNILAND');
  assert.equal(values.r12, 123.45);
  assert.equal(values.r27, 80);
  assert.equal(values.w4, 456);
  assert.equal(values.r28, null);
  assert.equal(values.r29, null);
  assert.equal(JSON.stringify(snapshot), before);
});

const rows = PLANT_SCHEMAS.UNILAND.rows;
const index = (name) => rows.findIndex((row) => row.name === name);
const added = ['SV window', 'Painting', 'Dryer'];

test('layout-3 daily and work drafts preserve every old slot, metadata and warnings exactly once', () => {
  for (const work of [false, true]) {
    const current = exampleDraft('UNILAND');
    const old = layout3Draft(
      work
        ? { ...createWorkingHoursDraft('UNILAND', current.startDate), rows: current.rows }
        : current,
    );
    old.rows[26].start[0] = '123,450000';
    old.rows[26].end[0] = '124.';
    old.importIssues = [
      {
        code: 'RATIO_MISMATCH',
        rowIndex: 30,
        meterIndex: 0,
        inputRatio: 2,
        message: 'Review factor',
      },
    ];
    const before = JSON.stringify(old);
    const migrated = migrateMeterLayout(old);
    for (const [i, row] of rows.entries()) {
      if (row.layout3No) assert.deepEqual(migrated.rows[i], old.rows[Number(row.layout3No) - 1]);
      else assert.deepEqual(migrated.rows[i], { start: [''], end: [''], inactive: false });
    }
    assert.equal(migrated.meterLayout, 4);
    assert.equal(migrated.importIssues[0].rowIndex, index('Refrigant and LPG area'));
    assert.deepEqual(migrateMeterLayout(migrated), migrated);
    assert.equal(JSON.stringify(old), before);
    assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
    const workspace = {
      version: 4,
      drafts: { JRE: exampleDraft('JRE'), UNILAND: work ? current : old },
    };
    if (work) workspace.workingHours = { JRE: createWorkingHoursDraft('JRE'), UNILAND: old };
    const restored = restoreWorkspace(JSON.stringify(workspace));
    assert.deepEqual(
      (work ? restored.workingHours : restored.drafts).UNILAND.rows[index('SV window')].start,
      [''],
    );
    assert.equal(calculateDraft(migrated).success, false);
    assert.throws(() => migrateMeterLayout({ ...old, rows: old.rows.slice(1) }), /Invalid legacy/);
  }
});

test('new direct kWh readings join daily/work reports, exports and graph choices without changing worksheet columns', () => {
  const d = exampleDraft('UNILAND');
  for (const [name, start, end] of [
    ['SV window', '10,000001', '11.500001'],
    ['Painting', '100', '108'],
    ['Dryer', '25', '25'],
  ]) {
    d.rows[index(name)].start = [start];
    d.rows[index(name)].end = [end];
  }
  for (const draft of [d, { ...createWorkingHoursDraft('UNILAND', d.startDate), rows: d.rows }]) {
    const report = calculateDraft(draft);
    assert.equal(report.success, true);
    assert.equal(report.calculatedRows[index('SV window')].totalEnergy, 1.5);
    assert.equal(report.calculatedRows[index('Painting')].totalEnergy, 8);
    assert.equal(report.calculatedRows[index('Dryer')].totalEnergy, 0);
    assert.match(report.reportSectionText, /SV window: 1.5 kWh/);
    assert.match(report.reportSectionText, /Painting: 8 kWh/);
    assert.match(report.reportSectionText, /Dryer: 0 kWh/);
    assert.equal(report.worksheet.values.length, 16);
    const graph = graphValues(reportSnapshot(draft), 'UNILAND');
    assert.equal(graph.r31, 1.5);
    assert.equal(graph.r32, 8);
    assert.equal(graph.r33, 0);
    assert.equal(graph.w9, report.calculatedRows[index('Injection Molding')].totalEnergy);
    for (const name of added) {
      assert.ok(GRAPH_METRICS.UNILAND.some((metric) => metric.label === name));
      assert.ok(exportRawReading(draft).text.includes(name + ':'));
      assert.ok(formatBlankReadingTemplate('UNILAND').includes(name + ': ____'));
    }
    assert.equal(WORKSHEET_ROWS.UNILAND[8], index('Machine Stamping'));
    const parsed = parseReading(exportRawReading(draft).text, 'UNILAND');
    assert.equal(parsed.success, true);
    assert.deepEqual(
      parsed.values,
      draft.rows.map((row) => row.end),
    );
  }
  d.rows[index('Painting')].end[0] = '';
  assert.equal(calculateDraft(d).success, false);
  assert.equal(exportRawReading(d).text, '');
  d.rows[index('Painting')].end[0] = '99';
  assert.equal(calculateDraft(d).calculatedRows[index('Painting')].totalEnergy, null);
});

test('optional Pagi/Sore labels and repeated row numbers accept one complete observation without fabricating a time', () => {
  const d = exampleDraft('UNILAND');
  for (const label of ['', ' ( Pagi )', ' ( Sore )', ' (pagi)']) {
    const text = unilandInput(d, 'end')
      .replace(d.endDate, '18/09/2026' + label)
      .replace(/^[0-9]+\./gm, '21.');
    const parsed = parseReading(text, 'UNILAND');
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.equal(parsed.date, '2026-09-18');
    assert.equal(parsed.time, undefined);
    assert.deepEqual(parsed.omittedRows, [1, 2, 3]);
    for (const name of added) assert.deepEqual(parsed.values[index(name)], d.rows[index(name)].end);
  }
  const text = unilandInput(d, 'end');
  assert.equal(parseReading(text + '\n' + d.endDate + ' (Sore)', 'UNILAND').success, false);
  assert.equal(parseReading(text + '\nSV window: 1', 'UNILAND').success, false);
  assert.equal(parseReading(text.replace(/^.*Painting:.*\n/m, ''), 'UNILAND').success, true);
});

test('old report graph keys and new partial backups stay independent of positional row insertion', () => {
  const old = {
    output: {
      reportText:
        '23. Nitrogen Area: 12 kWh\n25. 10HP Enthalpy Difference Lab (2): 8 kWh\n31. Refrigant and LPG area  : 40 KWh',
      worksheetText: 'UNILAND ELECTRICAL WORKSHEET:\nMachine Stamping: 25',
    },
  };
  const before = JSON.stringify(old);
  const graph = graphValues(old, 'UNILAND');
  assert.equal(graph.r20, 12);
  assert.equal(graph.r30, 8);
  assert.equal(graph.r27, 40);
  assert.equal(graph.w8, 25);
  for (const key of ['r31', 'r32', 'r33']) assert.equal(graph[key], null);
  assert.equal(JSON.stringify(old), before);
  const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
  const d = exampleDraft('UNILAND');
  d.rows[index('Dryer')].end[0] = '123.';
  const workspace = { version: 4, drafts: { JRE: exampleDraft('JRE'), UNILAND: d } };
  const backup = createDraftBackup(workspace, owner);
  const restored = restoreDraftBackup(backup, owner);
  assert.equal(restored.drafts.UNILAND.rows[index('Dryer')].end[0], '123.');
  d.rows[index('Dryer')].end[0] = '123,250000';
  assert.equal(nextDayDraft(d).rows[index('Dryer')].start[0], '123,250000');
});

test('UNILAND operator input accepts all triple meters, shared ratios, duplicate lab pair and omitted Trafo', () => {
  const d = exampleDraft('UNILAND');
  for (const side of ['start', 'end']) {
    const parsed = parseReading(unilandInput(d, side), 'UNILAND');
    assert.equal(parsed.success, true, JSON.stringify(parsed.issues));
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.omittedRows, [1, 2, 3]);
    assert.equal(parsed.suppliedRows.includes(1), false);
    for (const index of parsed.suppliedRows)
      assert.deepEqual(parsed.values[index], d.rows[index][side]);
  }
  const missing = unilandInput(d, 'end').replace(/^\d+\. Indoor:.*\n/m, '');
  assert.equal(parseReading(missing, 'UNILAND').success, false);
  const extra = unilandInput(d, 'end') + '\n29. 10HP Enthalpy Difference Lab: 1';
  assert.equal(parseReading(extra, 'UNILAND').success, false);
});

test('all three UNILAND converted deltas are summed at scaled precision; HE and labs remain distinct', () => {
  const d = exampleDraft('UNILAND');
  for (const index of [4, 5, 6, 7, 8, 11]) {
    d.rows[index].start = ['100', '200', '300'];
    d.rows[index].end = ['101.5', '202', '303'];
  }
  const result = calculateDraft(d);
  for (const [index, value] of [
    [4, 1.04],
    [5, 0.52],
    [6, 1.04],
    [7, 0.13],
    [8, 0.13],
    [11, 6.5],
  ])
    assert.equal(result.calculatedRows[index].totalEnergy, value);
  assert.notEqual(result.calculatedRows[24].name, result.calculatedRows[25].name);
  const old = {
    output: {
      reportText: '30. Refrigant and LPG area  : 12 KWh\n25. 20HP Test chamber Lab: 13 kWh',
    },
  };
  assert.equal(graphValues(old, 'UNILAND').r27, 12);
  const graphs = graphValues(
    { output: { reportText: result.reportSectionText, worksheetText: result.worksheetText } },
    'UNILAND',
  );
  assert.equal(graphs.r30, result.calculatedRows[25].totalEnergy);
});

test('layout-2 draft upgrades preserve original primary values and leave new component/lab slots blank', () => {
  const current = exampleDraft('UNILAND');
  const old = { ...structuredClone(current), meterLayout: 2 };
  old.rows = PLANT_SCHEMAS.UNILAND.rows
    .filter((row) => row.previousNo)
    .map((row) => {
      const value = current.rows[PLANT_SCHEMAS.UNILAND.rows.indexOf(row)];
      return [4, 5, 6, 7, 8, 11].includes(row.legacyIndex)
        ? { ...value, start: [value.start[0]], end: [value.end[0]] }
        : value;
    });
  const before = JSON.stringify(old);
  const restored = restoreDrafts(
    JSON.stringify({ version: 4, drafts: { JRE: createDraft('JRE'), UNILAND: old } }),
  ).UNILAND;
  for (const index of [4, 5, 6, 7, 8, 11]) {
    assert.equal(restored.rows[index].start[0], old.rows[index].start[0]);
    assert.deepEqual(restored.rows[index].start.slice(1), ['', '']);
  }
  assert.deepEqual(restored.rows[25].start, ['']);
  assert.equal(JSON.stringify(old), before);
  assert.equal(calculateDraft(restored).success, false);
});
