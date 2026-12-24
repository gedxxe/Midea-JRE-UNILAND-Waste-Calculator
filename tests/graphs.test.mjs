import test from 'node:test';
import assert from 'node:assert/strict';
import {
  graphValues,
  graphRecords,
  graphSegments,
  monthRange,
  adjacentMonth,
  monthlyPeriods,
} from '../graph-data.js';
import {
  defaultGraphs,
  GRAPH_METRICS,
  validGraph,
  periodLabel,
  graphYAxis,
} from '../graph-schema.js';
import { reportSnapshot } from '../server/report-data.js';
import { positiveMeterConfig } from './fixtures/meter-config-positive.mjs';
import { electricityConflicts, seedElectricity, utilityConflicts } from '../observations.js';
import { graphsHandler, workingDailyRows } from '../server/graphs.js';
import { sessionCookie } from '../server/auth.js';
import { shiftDate } from '../numbers.js';
import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from '../engine.js';
import { calculateGas, gasCalibration } from '../gas.js';
import { exampleDraft } from '../examples.js';
import {
  graphValueLabel,
  smoothPath,
  metricLabel,
  graphTitleField,
  graphDepartment,
  upgradeGraph,
  graphPeriodLabel,
} from '../graph-presentation.js';
import { PLANT_SCHEMAS } from '../schema.js';
import { metricLabels } from '../i18n/graphs.js';

const saved = (plant = 'JRE') => reportSnapshot(exampleDraft(plant));

function gasWorkingRows(plant) {
  const daily = createDraft(plant, '2026-09-10', '2026-09-11');
  const day = createWorkingHoursDraft(plant, '2026-09-10');
  const night = createNightShiftDraft(plant, '2026-09-10');
  for (const draft of [daily, day, night]) {
    draft.rows.forEach((r) => {
      r.start.fill('100');
      r.end.fill('120');
    });
    draft.gas.entries.forEach((entry, i) => {
      const point = (reading) => ({
        reading,
        temperature: i === 3 && plant === 'UNILAND' ? '25' : '',
        ...(i === 3 && plant === 'JRE' ? { unit: 'kg' } : {}),
      });
      const [a, b, c] = i === 0 ? ['70', '60', '65'] : ['1600', '1400', '1500'];
      entry.enabled = draft !== daily;
      entry.start = point(draft === night ? c : a);
      entry.end = point(draft === day ? c : b);
      entry.refills = draft === day ? [{ before: point(b), after: point(c) }] : [];
    });
  }
  const row = (draft, id) => ({
    id,
    revision: 1,
    start_date: draft.startDate,
    end_date: draft.endDate,
    report_kind: draft.periodKind || 'daily',
    autosaved: true,
    snapshot: reportSnapshot(draft, { allowPartial: true }),
  });
  return { rows: [row(daily, 'daily')], shifts: [row(day, 'day'), row(night, 'night')] };
}

test('daily gas gaps use an exact saved shift partition including refills, without changing stored records', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const { rows, shifts } = gasWorkingRows(plant),
      before = structuredClone({ rows, shifts });
    const original = graphValues(rows[0].snapshot, plant);
    const records = graphRecords(
      workingDailyRows(rows, plant, undefined, undefined, shifts),
      plant,
    );
    assert.equal(records.length, 1);
    const keys = gasCalibration(plant).gases.map((gas) =>
      plant === 'JRE' ? 'u' + gas.utilityIndex : 'kg' + gas.utilityIndex,
    );
    assert.deepEqual(records[0].gasProjected, keys);
    for (const [i, key] of keys.entries()) {
      assert.equal(original[key], null);
      const entry = structuredClone(rows[0].snapshot.draft.gas.entries[i]);
      entry.enabled = true;
      entry.refills = shifts[0].snapshot.draft.gas.entries[i].refills;
      assert.equal(
        records[0].values[key],
        Number(calculateGas(gasCalibration(plant).gases[i].id, entry, plant).kg.toFixed(6)),
      );
    }
    assert.equal(records[0].values.r0, original.r0);
    assert.deepEqual(records[0].sourcePeriods, ['daily', 'day', 'night']);
    assert.deepEqual({ rows, shifts }, before);
    assert.equal(JSON.stringify(records).includes('"draft"'), false);
    assert.deepEqual(workingDailyRows(rows, plant), rows);
  }
});

test('gas projection rejects missing, overlapping, conflicting and out-of-window evidence, and preserves zero/manual values', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const { rows, shifts } = gasWorkingRows(plant);
    const key = plant === 'JRE' ? 'u0' : 'kg0';
    const values = (s, r = rows) =>
      graphRecords(workingDailyRows(r, plant, undefined, undefined, s), plant)[0];
    assert.equal(values(shifts.slice(0, 1)).values[key], null);
    assert.equal(values([...shifts, structuredClone(shifts[0])]).values[key], null);
    const outside = structuredClone(shifts);
    outside[0].snapshot.draft.startTime = '07:00';
    assert.equal(values(outside).values[key], null);
    const conflict = structuredClone(shifts);
    conflict[1].snapshot.draft.gas.entries[0].start.reading = '66';
    assert.equal(values(conflict).values[key], null);
    assert.ok(Number.isFinite(values(conflict).values[plant === 'JRE' ? 'u1' : 'kg2']));
    const invalid = structuredClone(shifts);
    invalid[0].snapshot.draft.gas.entries[0].refills[0].after.reading = '59';
    assert.equal(values(invalid).values[key], null);
    const manual = structuredClone(rows);
    manual[0].snapshot.draft.utilities[0].value = '-';
    assert.equal(values(shifts, manual).values[key], null);
    const zero = structuredClone(rows);
    zero[0].snapshot.draft.gas.entries[0].enabled = true;
    zero[0].snapshot.draft.gas.entries[0].end = structuredClone(
      zero[0].snapshot.draft.gas.entries[0].start,
    );
    zero[0].snapshot = reportSnapshot(zero[0].snapshot.draft, { allowPartial: true });
    assert.equal(values(shifts, zero).values[key], 0);
    const mismatched = structuredClone(rows);
    mismatched[0].snapshot.draft.gas.entries[0].end.reading = '61';
    assert.equal(values(shifts, mismatched).values[key], null);
    const ownRefill = structuredClone(rows);
    ownRefill[0].snapshot.draft.gas.entries[0].refills = [
      { before: { reading: '55', temperature: '' }, after: { reading: '65', temperature: '' } },
    ];
    assert.equal(values(shifts, ownRefill).values[key], null);
  }
});

test('stock gains retain their plus notation and stay separate from consumption lines', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const prefix = PLANT_SCHEMAS[plant].utilityPrefix;
    const snapshot = {
      output: {
        reportText:
          prefix + ' Nitrogen: +12.345 Kg (measured stock increase)\n' + prefix + ' Water: 0 m³',
        worksheetText: '',
      },
    };
    const key = plant === 'JRE' ? 'u2' : 'kg3';
    const record = graphRecords(
      [{ id: 'gain', start_date: '2026-09-10', end_date: '2026-09-11', snapshot }],
      plant,
    )[0];
    assert.equal(record.values[key], 12.345);
    assert.deepEqual(record.stockIncrease, [key]);
    assert.equal(graphValueLabel(record, key), '+12.345');
    assert.deepEqual(graphSegments([record], key), []);
    assert.equal(record.values.u4, 0);
    assert.equal(
      graphValues({ output: { reportText: prefix + ' Nitrogen: +12.345 Kg' } }, plant)[key],
      null,
    );
    assert.equal(
      graphValues({ output: { reportText: prefix + ' Nitrogen: -' } }, plant)[key],
      null,
    );
  }
});

test('graphs need only immutable report and worksheet text, not private raw snapshot fields', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const snapshot = saved(plant);
    const projection = {
      output: {
        reportText: snapshot.output.reportText,
        worksheetText: snapshot.output.worksheetText,
      },
    };
    assert.deepEqual(graphValues(projection, plant), graphValues(snapshot, plant));
    assert.ok(
      Buffer.byteLength(JSON.stringify(projection)) < Buffer.byteLength(JSON.stringify(snapshot)),
    );
  }
});

test('Air Compressor 1 server snapshots apply x40 once and graphs preserve older saved output', () => {
  const draft = exampleDraft('JRE');
  draft.rows[11].start = ['100.25'];
  draft.rows[11].end = ['101.75'];
  draft.rows[11].factor = 1;
  const snapshot = reportSnapshot(draft);
  assert.match(snapshot.output.reportText, /12\. Air Compressor 1#: 60\.00 kWh/);
  assert.equal(snapshot.draft.rows[11].end[0], '101.75');
  const metric = GRAPH_METRICS.JRE.find((m) => m.label === 'Air Compressor 1#').key;
  assert.equal(graphValues(snapshot, 'JRE')[metric], 60);
  const historical = structuredClone(snapshot);
  historical.engineVersion = '0.9.1-alpha';
  historical.output.reportText = historical.output.reportText.replace(
    '12. Air Compressor 1#: 60.00',
    '12. Air Compressor 1#: 1.50',
  );
  assert.equal(graphValues(historical, 'JRE')[metric], 1.5);
  draft.rows[11].end = [...draft.rows[11].start];
  draft.importIssues = [
    {
      code: 'RATIO_MISMATCH',
      level: 'WARNING',
      rowIndex: 11,
      meterIndex: 0,
      message:
        'Air Compressor 1#, meter 1: input ratio 40, template ratio 1. Using the template ratio.',
    },
  ];
  const zero = reportSnapshot(draft);
  assert.equal(zero.output.checks, '');
  assert.equal(graphValues(zero, 'JRE')[metric], 0);
  assert.deepEqual(zero.draft.importIssues, []);
});

test('new Structural snapshots graph net usage while historical snapshots retain their saved values', () => {
  const draft = exampleDraft('JRE');
  const structural = PLANT_SCHEMAS.JRE.rows.findIndex(
    (row) => row.name === 'Structural Laboratory',
  );
  const piping = PLANT_SCHEMAS.JRE.rows.findIndex((row) => row.name === 'Piping Building 1#');
  draft.rows[structural].start = ['1000'];
  draft.rows[structural].end = ['1150'];
  draft.rows[piping].start = ['10', '1000', '1000'];
  draft.rows[piping].end = ['11', '1000', '1020'];
  const snapshot = reportSnapshot(draft);
  assert.match(snapshot.output.reportText, /20\. Structural Laboratory: 110\.00 kWh/);
  assert.equal(graphValues(snapshot, 'JRE').w11, 110);
  assert.deepEqual(snapshot.draft.rows[structural], draft.rows[structural]);
  const historical = structuredClone(snapshot);
  historical.engineVersion = '0.9.0-alpha';
  historical.output.worksheetText = historical.output.worksheetText.replace(
    /^Structural:.*$/m,
    'Structural: 150',
  );
  historical.output.reportText = historical.output.reportText.replace(
    'Structural Laboratory: 110.00',
    'Structural Laboratory: 150.00',
  );
  assert.equal(graphValues(historical, 'JRE').w11, 150);
  draft.rows[piping].end = ['20', '1000', '1020'];
  const floored = reportSnapshot(draft);
  assert.equal(graphValues(floored, 'JRE').w11, 0);
  assert.match(floored.output.reportText, /20\. Structural Laboratory: 0 kWh/);
  assert.equal(graphValues(historical, 'JRE').w11, 150);
  const unavailable = structuredClone(floored);
  unavailable.engineVersion = '0.11.10-alpha';
  unavailable.output.worksheetText = unavailable.output.worksheetText.replace(
    /^Structural:.*$/m,
    'Structural: -',
  );
  unavailable.output.reportText = unavailable.output.reportText.replace(
    'Structural Laboratory: 0 kWh',
    'Structural Laboratory: -',
  );
  const before = structuredClone(unavailable);
  assert.equal(graphValues(unavailable, 'JRE').w11, null);
  assert.deepEqual(unavailable, before);
});

test('period labels show every included consumption date without treating the final reading as another day', () => {
  assert.equal(periodLabel('2026-09-18', '2026-09-21'), '18–20/09');
  assert.equal(periodLabel('2026-09-18', '2026-09-19'), '18/09');
  assert.equal(periodLabel('2026-09-30', '2026-10-03'), '30/09–02/10');
  assert.equal(periodLabel('2026-12-31', '2027-01-03'), '31/12/26–02/01/27');
  assert.equal(periodLabel('2028-02-28', '2028-03-01'), '28–29/02');
});

test('manual axis bounds validate saved layouts, retain exact limits and detect clipped values', () => {
  const values = [null, 0, 150, 210];
  const auto = graphYAxis(values);
  assert.equal(auto.min, 0);
  assert.ok(auto.max >= 210);
  const manual = graphYAxis(values, { mode: 'manual', min: 100, max: 200 });
  assert.equal(manual.min, 100);
  assert.equal(manual.max, 200);
  assert.equal(manual.clipped, true);
  assert.equal(manual.ticks.length, 6);
  assert.equal(graphYAxis(values, { mode: 'manual', min: 10, max: 10 }), null);
  assert.equal(graphYAxis(values, { mode: 'manual', min: 0, max: 1e-100 }), null);
  const old = { ...defaultGraphs('JRE')[0] };
  delete old.yAxis;
  assert.deepEqual(validGraph('JRE', old).yAxis, { mode: 'auto' });
  assert.equal(validGraph('JRE', { ...old, yAxis: { mode: 'manual', min: -1, max: 10 } }), null);
  assert.deepEqual(values, [null, 0, 150, 210]);
});
test('workbook graph presets keep 9 JRE and 7 UNILAND charts and correct Window aliases', () => {
  assert.equal(defaultGraphs('JRE').length, 9);
  assert.equal(defaultGraphs('UNILAND').length, 7);
  assert.equal(GRAPH_METRICS.JRE.find((m) => m.key === 'w2').label, 'Window A');
  assert.equal(GRAPH_METRICS.JRE.find((m) => m.key === 'w3').label, 'Window B');
  assert.deepEqual(defaultGraphs('JRE')[0].series, ['w1', 'w2', 'w3', 'w4']);
  for (const plant of ['JRE', 'UNILAND'])
    for (const graph of defaultGraphs(plant)) assert.deepEqual(validGraph(plant, graph), graph);
});
test('graph data uses saved results even if raw readings or the current engine differ', () => {
  const snapshot = saved();
  const original = graphValues(snapshot, 'JRE');
  snapshot.draft.rows[0].start[0] = '999999';
  snapshot.draft.rows[0].end[0] = '';
  assert.deepEqual(graphValues(snapshot, 'JRE'), original);
  snapshot.output.worksheetText = snapshot.output.worksheetText.replace(
    /^Indoor:.*$/m,
    'Indoor: 123.456',
  );
  assert.equal(graphValues(snapshot, 'JRE').w0, 123.456);
  assert.equal(original.w5, original.w6 + original.w7);
});
test('missing, unavailable or malformed saved values remain gaps; actual zero remains zero', () => {
  const snapshot = saved();
  snapshot.output.worksheetText = snapshot.output.worksheetText
    .replace(/^Indoor:.*$/m, 'Indoor: -')
    .replace(/^Outdoor:.*$/m, 'Outdoor: 0');
  let values = graphValues(snapshot, 'JRE');
  assert.equal(values.w0, null);
  assert.equal(values.w1, 0);
  snapshot.output.worksheetText += '\nOutdoor: 100';
  values = graphValues(snapshot, 'JRE');
  assert.equal(values.w1, null);
  assert.ok(Object.values(graphValues({}, 'JRE')).every((v) => v === null));
  snapshot.output.worksheetText = 'JRE ELECTRICAL WORKSHEET:\nIndoor: 123 garbage';
  assert.equal(graphValues(snapshot, 'JRE').w0, null);
});
test('UNILAND grouped values follow the worksheet and MWh meters normalize to kWh', () => {
  const snapshot = saved('UNILAND'),
    values = graphValues(snapshot, 'UNILAND');
  assert.equal(values.w0, values.w2 + values.w5);
  assert.equal(values.w1, values.w3 + values.w6 + values.w7);
  assert.equal(
    values.r0,
    Number(/^1\. Total: ([\d.]+) MWh$/m.exec(snapshot.output.reportText)[1]) * 1000,
  );
  snapshot.output.reportText += '\n* Oxygen: 12.5 mmWc (checked)';
  assert.equal(graphValues(snapshot, 'UNILAND').u2, 12.5);
});
test('saved gas calculation is charted as kg, separate from electricity and raw tank level', () => {
  const draft = exampleDraft('JRE');
  draft.gas.entries[3] = {
    enabled: true,
    start: { reading: '587', temperature: '33.5', unit: 'mm' },
    end: { reading: '550', temperature: '33.5', unit: 'mm' },
    refills: [],
  };
  const values = graphValues(reportSnapshot(draft), 'JRE');
  assert.equal(values.u3, 154.2086);
  const graph = { ...defaultGraphs('JRE')[0], series: ['u3'] };
  assert.equal(validGraph('JRE', graph), null);
  graph.unit = 'kg';
  assert.ok(validGraph('JRE', graph));
  graph.series = ['u3', 'w0'];
  assert.equal(validGraph('JRE', graph), null);
});
test('chronological segments break on missing dates, null values and overlapping periods', () => {
  const row = (start, end, values = { w0: 10 }) => ({
    startDate: start,
    endDate: end,
    days: 1,
    overlap: false,
    values,
  });
  const rows = [
    row('2026-09-01', '2026-09-02'),
    row('2026-09-02', '2026-09-03'),
    row('2026-09-04', '2026-09-05'),
    row('2026-09-05', '2026-09-06', { w0: null }),
    row('2026-09-06', '2026-09-07', { w0: 0 }),
  ];
  assert.deepEqual(
    graphSegments(rows, 'w0').map((s) => s.length),
    [2, 1, 1],
  );
  const records = graphRecords(
    [
      { id: 'a', revision: 2, start_date: '2026-09-01', end_date: '2026-09-03', snapshot: saved() },
      { id: 'b', revision: 1, start_date: '2026-09-02', end_date: '2026-09-03', snapshot: saved() },
      { id: 'c', revision: 1, start_date: '2026-09-03', end_date: '2026-09-04', snapshot: saved() },
    ],
    'JRE',
  );
  assert.deepEqual(
    records.map((r) => r.overlap),
    [true, true, false],
  );
  assert.equal(records[0].days, 2);
  assert.equal(graphSegments(records, 'w0').flat().length, 1);
});

function emptyCombinedRows() {
  return [
    {
      id: 'empty',
      revision: 1,
      start_date: '2026-09-03',
      end_date: '2026-09-05',
      autosaved: true,
      snapshot: { ...saved(), complete: false, output: { reportText: '', worksheetText: '' } },
    },
    {
      id: 'day-a',
      revision: 2,
      start_date: '2026-09-03',
      end_date: '2026-09-04',
      snapshot: saved(),
    },
    {
      id: 'day-b',
      revision: 1,
      start_date: '2026-09-04',
      end_date: '2026-09-05',
      snapshot: saved(),
    },
  ];
}
test('an empty combined copy cannot hide adjacent saved daily points or split their line', () => {
  const rows = emptyCombinedRows(),
    before = structuredClone(rows),
    records = graphRecords(rows, 'JRE');
  assert.equal(records.filter((r) => r.overlap).length, 0);
  assert.equal(records.find((r) => r.id === 'empty').noValues, true);
  assert.deepEqual(
    graphSegments(records, 'w0').map((part) => part.map((r) => r.id)),
    [['day-a', 'day-b']],
  );
  assert.deepEqual(rows, before);
});
test('numeric combined periods, including recorded zero, retain genuine overlap protection', () => {
  for (const zero of [false, true]) {
    const rows = emptyCombinedRows();
    rows[0].snapshot = saved();
    if (zero)
      rows[0].snapshot.output = {
        reportText: '',
        worksheetText: 'JRE ELECTRICAL WORKSHEET:\nIndoor: 0',
      };
    const records = graphRecords(rows, 'JRE');
    assert.equal(records.find((r) => r.id === 'empty').noValues, false);
    assert.equal(records.filter((r) => r.overlap).length, 3);
    assert.deepEqual(graphSegments(records, 'w0'), []);
  }
});

function nestedWorkingRows(plant) {
  return [13, 14, 15].map((day, i) => {
    const d = createDraft(plant, `2026-11-${day}`, '2026-11-16');
    d.rows.forEach((row) => {
      row.start.fill(String(1000 + i * 100));
      row.end.fill('1300');
    });
    d.water = { start: String(100 + i * 10), end: '130' };
    if (plant === 'JRE') d.airCompressor = { start: String(1000 + i * 10), end: '1030' };
    return {
      id: 'synthetic-' + day,
      revision: 1,
      start_date: d.startDate,
      end_date: d.endDate,
      autosaved: true,
      snapshot: reportSnapshot(d, { allowPartial: true }),
    };
  });
}

test('nested working copies project exact adjacent daily readings without rewriting any stored copy', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const rows = nestedWorkingRows(plant),
      before = structuredClone(rows);
    const projected = workingDailyRows(rows, plant, '2026-11-01', '2026-11-30');
    const records = graphRecords(projected, plant);
    assert.equal(records.filter((r) => r.overlap).length, 0);
    assert.equal(records.filter((r) => r.dailyCoverage).length, 2);
    const days = records.filter((r) => !r.superseded);
    assert.deepEqual(
      days.map((r) => [r.startDate, r.endDate]),
      [
        ['2026-11-13', '2026-11-14'],
        ['2026-11-14', '2026-11-15'],
        ['2026-11-15', '2026-11-16'],
      ],
    );
    assert.deepEqual(
      days.map((r) => r.values.r0),
      plant === 'JRE' ? [100, 100, 100] : [320000, 320000, 320000],
    );
    assert.equal(days[0].values.u4, 10);
    assert.equal(days[0].values.u0, null);
    assert.equal(days[0].derived, true);
    assert.deepEqual(
      graphSegments(records, 'r0').map((s) => s.length),
      [3],
    );
    assert.ok(days[0].sourcePeriods.includes('synthetic-13'));
    assert.equal('draft' in days[0], false);
    assert.deepEqual(rows, before);
    const clipped = graphRecords(workingDailyRows(rows, plant, '2026-11-14', '2026-11-14'), plant);
    assert.ok(clipped.filter((r) => r.derived).every((r) => r.startDate === '2026-11-14'));
  }
});

test('combined periods with missing or contradictory endpoints retain overlap checks; zeros remain measured', () => {
  const rows = nestedWorkingRows('JRE');
  const singleton = [rows[0]];
  assert.deepEqual(workingDailyRows(singleton, 'JRE'), singleton);
  const bad = structuredClone(rows);
  bad[1].snapshot.draft.rows[0].end[0] = '1301';
  const before = structuredClone(bad);
  const records = graphRecords(workingDailyRows(bad, 'JRE'), 'JRE');
  assert.equal(
    records.some((r) => r.dailyCoverage),
    false,
  );
  assert.ok(records.some((r) => r.overlap));
  assert.deepEqual(bad, before);
  const zero = nestedWorkingRows('JRE');
  zero.forEach((row) => {
    row.snapshot.draft.rows.forEach((r) => {
      r.start.fill('1000');
      r.end.fill('1000');
    });
    row.snapshot = reportSnapshot(row.snapshot.draft, { allowPartial: true });
  });
  const projected = graphRecords(workingDailyRows(zero, 'JRE'), 'JRE');
  assert.deepEqual(
    projected.filter((r) => !r.superseded).map((r) => r.values.r0),
    [0, 0, 0],
  );
  const checkpoint = rows.map((row) => ({ ...row, autosaved: false }));
  assert.deepEqual(workingDailyRows(checkpoint, 'JRE'), checkpoint);
});

test('dated conflict checks inspect only the requested observation and preserve the complete input', () => {
  const rows = nestedWorkingRows('JRE');
  const a = rows[0].snapshot.draft,
    b = structuredClone(a);
  b.rows[0].end[0] = '1301';
  b.water.end = '131';
  const drafts = [a, b],
    before = structuredClone(drafts);
  assert.ok(electricityConflicts(drafts).length);
  assert.ok(utilityConflicts(drafts).length);
  assert.deepEqual(electricityConflicts(drafts, '2026-11-13'), []);
  assert.deepEqual(utilityConflicts(drafts, '2026-11-13'), []);
  assert.ok(electricityConflicts(drafts, '2026-11-16').length);
  assert.ok(utilityConflicts(drafts, '2026-11-16').length);
  assert.deepEqual(drafts, before);
});

test('daily Water alone cannot hide a combined electricity result with a missing intermediate meter', () => {
  const rows = nestedWorkingRows('JRE');
  rows[1].snapshot.draft.rows[0].start[0] = '';
  rows[1].snapshot = reportSnapshot(rows[1].snapshot.draft, { allowPartial: true });
  const before = structuredClone(rows);
  const projected = workingDailyRows(rows, 'JRE');
  assert.equal(projected.find((row) => row.id === rows[0].id).dailyCoverage, undefined);
  const records = graphRecords(projected, 'JRE');
  assert.ok(records.some((row) => row.overlap));
  assert.equal(
    records.find((row) => row.derived && row.startDate === '2026-11-13').values.r0,
    null,
  );
  assert.deepEqual(rows, before);
});

test('the automatic Warehouse Lighting zero is no daily value and does not keep a combined period', () => {
  const stored = (id, start, end, fill) => {
    const d = createDraft('JRE', start, end);
    fill(d);
    return {
      id,
      revision: 1,
      start_date: start,
      end_date: end,
      autosaved: true,
      snapshot: reportSnapshot(d, { allowPartial: true }),
    };
  };
  const meter = (start, end) => (d) => {
    d.rows[10].start[0] = start;
    d.rows[10].end[0] = end;
  };
  const derived = (rows) =>
    workingDailyRows(rows, 'JRE')
      .filter((row) => row.derived)
      .map((row) => row.start_date);
  // The first day comes from the longer periods, also when a stored day holds one lone reading.
  for (const month of ['2026-09', '2026-11']) {
    const day = (n) => `${month}-0${n}`;
    const rows = [
      stored('long', day(1), day(3), meter('10', '30')),
      stored('next', day(2), day(4), meter('15', '40')),
      stored('thin', day(1), day(2), (d) => {
        d.rows[2].start[0] = '7';
      }),
    ];
    assert.deepEqual(derived(rows), [day(1), day(2), day(3)], month);
  }
  // Two days without any common meter give no derived day.
  const apart = [
    stored('a', '2026-09-01', '2026-09-03', meter('10', '')),
    stored('b', '2026-09-02', '2026-09-04', (d) => {
      d.rows[2].start[0] = '7';
    }),
  ];
  assert.deepEqual(derived(apart), []);
  // The longer period starts before the reporting date, its second day does not.
  const across = [
    stored('both', '2026-10-24', '2026-10-26', meter('10', '30')),
    stored('one', '2026-10-24', '2026-10-25', meter('10', '15')),
    stored('two', '2026-10-25', '2026-10-26', meter('15', '30')),
  ];
  assert.equal(workingDailyRows(across, 'JRE')[0].dailyCoverage, true);
});

test('monthly calendars validate boundaries, leap years and month navigation', () => {
  assert.deepEqual(monthRange('2024-02'), { start: '2024-02-01', end: '2024-02-29', days: 29 });
  assert.equal(monthRange('2026-02').days, 28);
  for (const value of ['2026-00', '2026-13', '2026-1', '1999-12', '2100-01', '<img>', ''])
    assert.equal(monthRange(value), null);
  assert.equal(adjacentMonth('2026-12', 1), '2027-01');
  assert.equal(adjacentMonth('2000-01', -1), '');
  assert.equal(adjacentMonth('2099-12', 1), '');
});
test('monthly periods preserve a full combined total and leave absent days empty', () => {
  const record = { startDate: '2026-09-18', endDate: '2026-09-21', days: 3, values: { w0: 321.5 } };
  const rows = [
    record,
    { startDate: '2026-09-01', endDate: '2026-09-02', days: 1, values: { w0: 0 } },
  ];
  const before = JSON.stringify(rows),
    result = monthlyPeriods('2026-09', rows);
  assert.equal(
    result.cells.reduce((n, c) => n + c.span, 0),
    30,
  );
  const slot = result.cells.find((c) => c.date === '2026-09-18');
  assert.equal(slot.span, 3);
  assert.equal(slot.record, record);
  assert.equal(slot.record.values.w0, 321.5);
  assert.equal(
    result.cells.find((c) => c.date === '2026-09-19'),
    undefined,
  );
  assert.equal(result.cells.find((c) => c.date === '2026-09-02').record, null);
  assert.equal(result.cells[0].record.values.w0, 0);
  assert.equal(JSON.stringify(rows), before);
  const cross = { startDate: '2026-09-30', endDate: '2026-10-03', days: 3, values: { w0: 90 } };
  assert.equal(monthlyPeriods('2026-09', [cross]).cells.at(-1).record.values.w0, 90);
  assert.equal(monthlyPeriods('2026-09', [cross]).cells.at(-1).span, 1);
  assert.equal(monthlyPeriods('2026-10', [cross]).count, 0);
});
test('ambiguous, replaced and invalid saved periods never become matrix consumption', () => {
  const rows = [
    { startDate: '2026-09-01', endDate: '2026-09-04' },
    { startDate: '2026-09-02', endDate: '2026-09-03' },
    { startDate: '2026-09-05', endDate: '2026-09-06', superseded: true },
    { startDate: '2026-09-07', endDate: '2026-09-08', overlap: true },
    { startDate: '2026-09-09', endDate: '2026-09-09' },
  ];
  const result = monthlyPeriods('2026-09', rows);
  assert.equal(result.count, 0);
  assert.equal(result.excluded.length, 5);
  assert.ok(result.cells.every((c) => c.record === null && c.span === 1));
});
test('smooth chart paths pass through saved points without overshooting adjacent values', () => {
  assert.equal(smoothPath([]), '');
  assert.equal(smoothPath([[0, 4]]), 'M0 4');
  assert.equal(
    smoothPath([
      [0, 4],
      [2, 8],
    ]),
    'M0 4L2 8',
  );
  const cases = [
    [0, 100, 0, 100, 100, 0],
    [1000, 0, 0, 1, 900, 1],
    [0, 1, 2, 3, 4, 5],
  ];
  for (let seed = 0; seed < 80; seed++)
    cases.push(Array.from({ length: 8 }, (_, i) => Math.sin(seed * 13 + i * seed + 2) * 500));
  for (const values of cases) {
    const points = values.map((value, i) => [i * i + 3 * i, value]),
      before = JSON.stringify(points);
    const path = smoothPath(points),
      sections = path.split('C').slice(1);
    assert.equal(sections.length, points.length - 1);
    assert.ok(!/NaN|Infinity/.test(path));
    sections.forEach((section, i) => {
      const [x1, y1, x2, y2, x3, y3] = section.split(' ').map(Number),
        [x0, y0] = points[i];
      assert.equal(x3, points[i + 1][0]);
      assert.equal(y3, points[i + 1][1]);
      for (let step = 0; step <= 50; step++) {
        const t = step / 50,
          u = 1 - t,
          y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        assert.ok(
          y >= Math.min(y0, y3) - 1e-9 && y <= Math.max(y0, y3) + 1e-9,
          'Curve must remain within adjacent values',
        );
      }
      assert.ok(x1 >= x0 && x2 >= x1 && x3 >= x2);
    });
    assert.equal(JSON.stringify(points), before);
  }
});

test('all current graph metrics have explicit display labels in three languages without changing canonical identities', () => {
  const before = structuredClone(GRAPH_METRICS);
  for (const metrics of Object.values(GRAPH_METRICS))
    for (const metric of metrics) {
      assert.equal(metricLabels[metric.label]?.length, 3, metric.label);
      for (const language of ['en', 'zh-CN', 'id']) assert.ok(metricLabel(metric, language).trim());
    }
  assert.equal(
    metricLabel(
      GRAPH_METRICS.JRE.find((m) => m.key === 'w2'),
      'en',
    ),
    'Window A',
  );
  assert.equal(
    metricLabel(
      GRAPH_METRICS.JRE.find((m) => m.key === 'w3'),
      'zh-CN',
    ),
    '窗机 B',
  );
  assert.notEqual(
    metricLabel(
      GRAPH_METRICS.JRE.find((m) => m.key === 'w16'),
      'en',
    ),
    metricLabel(
      GRAPH_METRICS.JRE.find((m) => m.key === 'r30'),
      'en',
    ),
  );
  assert.deepEqual(GRAPH_METRICS, before);
});

test('browser layout upgrades shorten known preset titles and retain all workbook selections, bounds and chart counts', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const old = defaultGraphs(plant),
      before = structuredClone(old),
      next = old.map((c) => upgradeGraph(plant, c));
    assert.equal(next.length, plant === 'JRE' ? 9 : 7);
    assert.deepEqual(
      next.map((c) => c.series),
      old.map((c) => c.series),
    );
    for (const config of next) {
      assert.deepEqual(validGraph(plant, config), config);
      assert.deepEqual(upgradeGraph(plant, config), config);
      for (const language of ['en', 'zh-CN', 'id']) {
        const title = config[graphTitleField(language)];
        assert.ok(title.startsWith(plant + ' · '));
        assert.ok(title.length < 55);
      }
    }
    assert.equal(next.filter((c) => graphDepartment(plant, c) === 'branch').length, 2);
    assert.deepEqual(old, before);
  }
});

test('custom legacy titles and manual axes survive a display upgrade without editing the source layout', () => {
  const old = {
    ...defaultGraphs('JRE')[0],
    titleEn: 'Custom <title> & trend',
    titleZh: '自定义图表',
    yAxis: { mode: 'manual', min: 100, max: 250 },
  };
  const before = structuredClone(old),
    next = upgradeGraph('JRE', old);
  assert.equal(next.titleEn, old.titleEn);
  assert.equal(next.titleZh, old.titleZh);
  assert.equal(next.titleId, 'JRE · Lini Produksi');
  assert.deepEqual(next.yAxis, old.yAxis);
  assert.deepEqual(next.series, old.series);
  assert.deepEqual(old, before);
  next.titleId = 'Grafik Utility';
  assert.equal(upgradeGraph('JRE', next).titleId, 'Grafik Utility');
  for (const titleId of [null, 42, 'x'.repeat(161)])
    assert.equal(upgradeGraph('JRE', { ...old, titleId }), null);
});

test('localized graph periods preserve combined dates and exact overnight timestamps', () => {
  const daily = { startDate: '2026-09-18', endDate: '2026-09-21', days: 3 };
  assert.match(graphPeriodLabel(daily, 'en'), /3 days\)$/);
  assert.match(graphPeriodLabel(daily, 'zh-CN'), /3 天\)$/);
  assert.match(graphPeriodLabel(daily, 'id'), /3 hari\)$/);
  const night = {
    ...daily,
    kind: 'nightShift',
    startTime: '17:00',
    endTime: '08:00',
    readingEndDate: '2026-09-19',
    minutes: 900,
  };
  for (const [language, unit] of [
    ['en', 'hours'],
    ['zh-CN', '小时'],
    ['id', 'jam'],
  ]) {
    const label = graphPeriodLabel(night, language);
    assert.ok(label.includes('2026-09-18 17:00 → 2026-09-19 08:00 WIB'));
    assert.ok(label.endsWith('15 ' + unit + ')'));
  }
  assert.equal(graphPeriodLabel(daily, 'en'), '2026-09-18 08:00 → 2026-09-21 08:00 (3 days)');
});
test('periods that share a date are found once for each side, not again for every cell', () => {
  let reads = 0;
  const period = (startDate, endDate) => {
    const draft = createDraft('JRE', startDate, endDate);
    draft.rows.forEach((row) => row.start.fill('100'));
    return Object.defineProperty(draft, 'startDate', { get: () => (reads++, startDate) });
  };
  const periods = [period('2026-05-01', '2026-05-02'), period('2026-05-01', '2026-05-04')];
  assert.deepEqual(electricityConflicts(periods), []);
  const [seeded] = seedElectricity(periods, [createDraft('JRE', '2026-05-01', '2026-05-03')]);
  assert.ok(seeded.rows.flatMap((row) => row.start).filter((value) => value === '100').length > 40);
  assert.ok(reads < 100, reads + ' reads');
});

test('a long graph request lets other requests run in between and gives the same records', async () => {
  const rows = Array.from({ length: 200 }, (_, i) => {
    const start_date = shiftDate('2025-01-01', i),
      end_date = shiftDate(start_date, i % 9 ? 1 : 3);
    const draft = createDraft('JRE', start_date, end_date);
    draft.rows.forEach((row) => {
      row.start.fill(String(100 + i));
      row.end.fill(String(100 + i + (i % 9 ? 1 : 3)));
    });
    return {
      id: 'copy' + i,
      revision: 1,
      start_date,
      end_date,
      report_kind: 'daily',
      autosaved: true,
      checkpoint_revision: 0,
      snapshot: JSON.parse(JSON.stringify(reportSnapshot(draft, { allowPartial: true }))),
    };
  });
  const range = ['JRE', '2025-01-01', '2025-12-31'];
  const expected = graphRecords(workingDailyRows(rows, ...range), 'JRE');
  const origin = 'http://127.0.0.1:3000';
  const query = async (sql) => {
    if (sql.includes('meter_app.sessions')) return { rows: [{ id: 'operator' }] };
    if (sql.includes('rate_limits')) return { rows: [{ hits: 1 }] };
    return { rows: sql.includes('WITH documents') ? rows : [] };
  };
  const handler = graphsHandler(() => ({ query }), {
    APP_ORIGIN: origin,
    AUTH_SECRET: 'x'.repeat(40),
  });
  let turns = 0,
    running = true,
    answer;
  const other = () => {
    turns++;
    if (running) setImmediate(other);
  };
  setImmediate(other);
  await handler(
    {
      method: 'GET',
      url: '/api/graphs?plant=JRE&start=2025-01-01&end=2025-12-31',
      headers: {
        cookie: sessionCookie(origin, 'a'.repeat(43)).split(';')[0],
        'x-meter-user': 'operator',
      },
    },
    { setHeader() {}, end: (body) => (answer = JSON.parse(body)) },
  );
  running = false;
  assert.deepEqual(answer.records, JSON.parse(JSON.stringify(expected)));
  assert.ok(turns >= 3, turns + ' turns');
});

test('a longer period before a new meter version and a day after it stay in one graph', () => {
  const { resolver } = positiveMeterConfig('JRE');
  const config = resolver.get('JRE', 1);
  const row = (id, draft, version) => {
    draft.rows[version ? 1 : 0].start[0] = '100';
    draft.rows[version ? 1 : 0].end[0] = '130';
    const snapshot = reportSnapshot(draft, { allowPartial: true, config: version });
    if (version) snapshot.meterConfigVersion = 1;
    const { startDate: start_date, endDate: end_date } = draft;
    return { id, revision: 1, start_date, end_date, autosaved: true, snapshot };
  };
  const rows = [
    row('long', createDraft('JRE', '2026-12-02', '2026-12-04')),
    row('new', createDraft('JRE', '2026-12-05', '2026-12-06', config), config),
  ];
  const catalog = { resolver };
  const working = workingDailyRows(rows, 'JRE', '2026-12-01', '2026-12-31', [], catalog);
  const records = graphRecords(working, 'JRE', [], { lookup: resolver.get });
  assert.deepEqual(
    records.map((record) => [record.id, record.values['JRE:r0']]),
    [
      ['long', 30],
      ['new', 30],
    ],
  );
});
