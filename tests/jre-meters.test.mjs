import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
} from '../engine.js';
import { exportRawReading, formatBlankReadingTemplate } from '../raw-export.js';
import { parseReading } from '../importer.js';
import { reportSnapshot } from '../server/report-data.js';
import { graphValues } from '../graph-data.js';
import { PLANT_SCHEMAS } from '../schema.js';
import {
  restoreDrafts,
  restoreWorkspace,
  changeDraftPeriod,
  createDraftBackup,
  restoreDraftBackup,
  hasEnteredData,
  nextDayDraft,
} from '../storage.js';
import { migrateMeterLayout } from '../meter-config.js';
import {
  legacyDraft,
  legacyText,
  layout2Draft,
  layout4JreDraft,
  layout3JreDraft,
  layout5JreDraft,
} from './fixtures/legacy-layout.mjs';
import { reportPeriods } from './fixtures/report-periods.mjs';
import { exampleDraft } from '../examples.js';
import { seedElectricity, shareElectricityEdits, electricityConflicts } from '../observations.js';
import { GRAPH_METRICS } from '../graph-schema.js';

function entered(make = createDraft) {
  const draft = make('JRE', '2026-10-20', ...(make === createDraft ? ['2026-10-21'] : []));
  draft.rows.forEach((row) => {
    row.start.fill('1000');
    row.end.fill('1000');
  });
  draft.rows[0].end[0] = '5000';
  draft.rows[1].end = ['1001', '1002'];
  draft.rows[2].end = ['1003', '1004', '1000'];
  draft.rows[3].end = ['1005', '1001', '1002', '1003', '1004', '1000'];
  draft.rows[5].start = ['20', '100', '200', '300'];
  draft.rows[5].end = ['21.25', '110', '220', '330'];
  draft.rows[10].end[0] = '1075';
  draft.rows[18].end[0] = '2000';
  return draft;
}
const building2 = (result) => result.calculatedRows[18];

test('JRE Building 2 deducts converted HE, specified branch meters and direct Nitrogen/Refrigerant Station in all periods', () => {
  for (const make of [createDraft, createWorkingHoursDraft, createNightShiftDraft]) {
    const draft = entered(make),
      before = structuredClone(draft),
      result = calculateDraft(draft),
      row = building2(result);
    assert.equal(result.success, true);
    assert.equal(result.calculatedRows[5].totalEnergy, 110);
    assert.equal(row.grossEnergy, 1000);
    assert.equal(row.deductedEnergy, 705);
    assert.equal(row.totalEnergy, 295);
    assert.equal(row.meters[0].energy, 1000);
    assert.deepEqual(
      row.deductions.map((item) => item.energy),
      [50, 10, 20, 30, 160, 120, 160, 80, 75, 0],
    );
    assert.equal(result.totalDirectEnergy, 4000);
    assert.equal(result.subAreasSumKWh, 1528);
    assert.equal(result.gapKWh, -2472);
    assert.match(result.reportSectionText, /19\. Electricity Building 2#: 295\.00 kWh/);
    assert.equal(result.worksheet.values.length, 19);
    assert.equal(result.worksheet.values[5], 110);
    assert.deepEqual(draft, before);
    const raw = exportRawReading(draft, 'end');
    assert.deepEqual(raw.issues, []);
    assert.match(raw.text, /19\. Electricity Building 2#: 2000\n/);
    assert.deepEqual(
      parseReading(raw.text, 'JRE').values,
      draft.rows.map((item) => item.end),
    );
    const saved = reportSnapshot(draft);
    assert.equal(graphValues(saved, 'JRE').r18, 295);
    assert.deepEqual(saved.draft.rows[18], before.rows[18]);
  }
});

test('Building 2 needs every included component, with no invented zero or partial cross-check', () => {
  for (const [ri, mi] of [
    [5, 0],
    [5, 1],
    [5, 2],
    [5, 3],
    [2, 1],
    [3, 3],
    [3, 4],
    [1, 1],
    [10, 0],
    [30, 0],
  ]) {
    for (const value of ['', '-', 'bad', '0']) {
      const draft = entered();
      draft.rows[ri].end[mi] = value;
      const result = calculateDraft(draft);
      assert.equal(building2(result).totalEnergy, null);
      assert.equal(result.subAreasSumKWh, null);
      assert.equal(result.gapKWh, null);
      assert.ok(
        result.issues.some(
          (issue) => issue.code === 'DEPENDENCY_UNAVAILABLE' && issue.rowIndex === 18,
        ),
      );
    }
  }
});

test('missing unrelated meters never invalidate valid Building 2 component deductions', () => {
  for (const [ri, mi] of [
    [1, 0],
    [2, 0],
    [3, 0],
    [3, 1],
    [3, 2],
    [3, 5],
    [15, 0],
  ]) {
    const draft = entered();
    draft.rows[ri].end[mi] = '';
    assert.equal(building2(calculateDraft(draft)).totalEnergy, 295);
  }
  const draft = entered();
  draft.rows[3].end[5] = '1001';
  draft.rows[15].end[2] = '1040';
  assert.equal(building2(calculateDraft(draft)).totalEnergy, 295);
});

test('Building 2 zero is valid while negative net and its own unavailable raw reading stay unavailable', () => {
  const draft = entered();
  draft.rows[18].end[0] = '1705';
  const zero = calculateDraft(draft);
  assert.equal(building2(zero).totalEnergy, 0);
  assert.match(zero.reportSectionText, /19\. Electricity Building 2#: 0 kWh/);
  draft.rows[18].end[0] = '1704.999999';
  const negative = calculateDraft(draft);
  assert.equal(building2(negative).totalEnergy, null);
  assert.equal(negative.gapKWh, null);
  assert.ok(
    negative.issues.some((issue) => issue.code === 'NET_USAGE_NEGATIVE' && issue.rowIndex === 18),
  );
  for (const value of ['', '-', 'bad', '999']) {
    draft.rows[18].end[0] = value;
    assert.equal(building2(calculateDraft(draft)).totalEnergy, null);
  }
});

test('Building 2 applies deductions at scaled precision before rounding near the cumulative maximum', () => {
  const draft = entered();
  draft.rows.forEach((row) => {
    row.start.fill('0');
    row.end.fill('0');
  });
  draft.rows[5].end[0] = '0,000001';
  draft.rows[10].end[0] = '0.000001';
  draft.rows[30].end[0] = '0.000001';
  draft.rows[18].start[0] = '999999999999.999957';
  draft.rows[18].end[0] = '1000000000000';
  assert.equal(building2(calculateDraft(draft)).totalEnergy, 0.000001);
});

test('historical Building 2 output and graph values remain immutable after the new deduction rule', () => {
  const saved = reportSnapshot(entered());
  saved.engineVersion = '0.11.9-alpha';
  saved.output.reportText = saved.output.reportText.replace(
    '19. Electricity Building 2#: 295.00 kWh',
    '19. Electricity Building 2#: 370.00 kWh',
  );
  const before = structuredClone(saved);
  assert.equal(graphValues(saved, 'JRE').r18, 370);
  assert.deepEqual(saved, before);
});

test('Station electricity is deducted once, remains a separate row and never uses the Nitrogen gas amount', () => {
  const draft = entered();
  draft.rows[10].end[0] = '1000';
  draft.utilities[2] = { value: '77.5', note: '' };
  const zero = calculateDraft(draft);
  assert.equal(building2(zero).totalEnergy, 370);
  draft.rows[10].end[0] = '1025';
  const raw = structuredClone(draft);
  const result = calculateDraft(draft);
  assert.equal(result.calculatedRows[10].totalEnergy, 25);
  assert.equal(building2(result).totalEnergy, 345);
  assert.equal(result.subAreasSumKWh, zero.subAreasSumKWh);
  assert.equal(result.totalDirectEnergy, zero.totalDirectEnergy);
  assert.match(result.reportSectionText, /11\. Nitrogen and Refrigerant Station: 25\.00 kWh/);
  assert.match(result.reportSectionText, /- Nitrogen: 77\.5 Kg/);
  assert.deepEqual(draft, raw);
});

// jre building3
{
  const index = (name) => PLANT_SCHEMAS.JRE.rows.findIndex((row) => row.name === name);
  function entered(make = createDraft) {
    const d = make('JRE', '2026-10-16', ...(make === createDraft ? ['2026-10-17'] : []));
    d.rows.forEach((r) => {
      r.start.fill('1000');
      r.end.fill('1000');
    });
    const set = (name, a, b) => {
      d.rows[index(name)].start = [].concat(a);
      d.rows[index(name)].end = [].concat(b);
    };
    set('Total', '1000', '2000');
    set('Dehumidifier', ['10', '2'], ['20', '3.5']);
    set('Piping Building 3#', '3', '5');
    set('Electricity Building 3#', '400', '700');
    set('Area Repair Injection Molding', '50', '65');
    return d;
  }
  const row = (report, name) => report.calculatedRows[index(name)];
  test('JRE Vacuum Box, Piping 3 and Repair use the requested factors in every electricity period', () => {
    for (const make of [createDraft, createWorkingHoursDraft, createNightShiftDraft]) {
      const d = entered(make),
        original = structuredClone(d),
        report = calculateDraft(d);
      assert.equal(report.success, true);
      assert.equal(row(report, 'Dehumidifier').totalEnergy, 70);
      assert.equal(row(report, 'Dehumidifier').meters[1].energy, 60);
      assert.equal(row(report, 'Piping Building 3#').totalEnergy, 80);
      assert.equal(row(report, 'Electricity Building 3#').grossEnergy, 300);
      assert.equal(row(report, 'Electricity Building 3#').deductedEnergy, 140);
      assert.equal(row(report, 'Electricity Building 3#').totalEnergy, 160);
      assert.equal(row(report, 'Area Repair Injection Molding').totalEnergy, 15);
      assert.equal(report.totalDirectEnergy, 1000);
      assert.equal(report.subAreasSumKWh, 325);
      assert.equal(report.gapKWh, -675);
      assert.match(report.reportSectionText, /Sub-meter 2-32: 325.00 kWh/);
      assert.match(report.mainText, /30\. Area Repair Injection Molding: 15.00 kWh/);
      assert.equal(report.worksheet.values.length, 19);
      assert.equal(report.worksheet.values[4], 70);
      assert.equal(report.worksheet.derived.pipingAll, 80);
      const snapshot = reportSnapshot(d);
      const graph = graphValues(snapshot, 'JRE');
      assert.equal(graph.w3, 70);
      assert.equal(graph.w7, 80);
      assert.equal(graph.r9, 160);
      assert.equal(graph.r29, 15);
      const raw = exportRawReading(d, 'end');
      assert.match(raw.text, /5\. Dehumidifier: 20 \+ 3.5 \(Ratio 40\)/);
      assert.match(raw.text, /10\. Electricity Building 3#: 700/);
      assert.match(raw.text, /17\. Piping Building 3#: 5 \(Ratio 40\)/);
      assert.deepEqual(
        parseReading(raw.text, 'JRE').values,
        d.rows.map((r) => r.end),
      );
      assert.deepEqual(d, original);
    }
  });
  test('Building 3 depends only on Vacuum Box and Piping 3, not the original Dehumidifier meter', () => {
    const d = entered();
    d.rows[4].start[0] = '';
    const report = calculateDraft(d);
    assert.equal(row(report, 'Dehumidifier').totalEnergy, null);
    assert.equal(row(report, 'Electricity Building 3#').totalEnergy, 160);
    assert.equal(report.subAreasSumKWh, null);
  });
  test('missing, unavailable or decreasing dependencies and negative net totals remain unavailable', () => {
    for (const target of [
      [4, 1],
      [16, 0],
    ])
      for (const value of ['', '-', 'bad', '1']) {
        const d = entered();
        d.rows[target[0]].end[target[1]] = value;
        const report = calculateDraft(d);
        assert.equal(row(report, 'Electricity Building 3#').totalEnergy, null);
        assert.equal(report.gapKWh, null);
        assert.ok(
          report.issues.some((i) => i.rowIndex === 9 && i.code === 'DEPENDENCY_UNAVAILABLE'),
        );
      }
    const d = entered();
    d.rows[9].end[0] = '539.999999';
    assert.ok(
      calculateDraft(d).issues.some((i) => i.rowIndex === 9 && i.code === 'NET_USAGE_NEGATIVE'),
    );
    d.rows[9].end[0] = '540';
    assert.equal(row(calculateDraft(d), 'Electricity Building 3#').totalEnergy, 0);
  });
  test('two included meters are subtracted at scaled precision before converting to numbers', () => {
    const d = entered();
    d.rows[9] = { start: ['0'], end: ['999999999960.000001'] };
    d.rows[4] = { start: ['0', '0'], end: ['0', '24999999998'] };
    d.rows[16] = { start: ['0'], end: ['1'] };
    assert.equal(row(calculateDraft(d), 'Electricity Building 3#').totalEnergy, 0.000001);
  });
  test('layouts 1 and 2 preserve all old raw strings and new blank slots across all modes', () => {
    for (const make of [createDraft, createWorkingHoursDraft, createNightShiftDraft]) {
      const old = layout2Draft(entered(make));
      old.water = { start: '123.', end: '' };
      old.additionalReadings = [
        { start: '1', end: '2' },
        ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
      ];
      old.rows[3].start[0] = '12,';
      const before = structuredClone(old),
        next = restoreDrafts(
          JSON.stringify({ version: 4, drafts: { JRE: old, UNILAND: createDraft('UNILAND') } }),
        ).JRE;
      assert.deepEqual(old, before);
      assert.equal(next.meterLayout, 8);
      assert.equal(next.rows.length, 32);
      assert.deepEqual(next.rows[4].start, [old.rows[4].start[0], '']);
      assert.deepEqual(next.rows[29].end, ['']);
      assert.deepEqual(next.water, old.water);
      assert.deepEqual(next.additionalReadings, old.additionalReadings);
      assert.equal(next.startTime, old.startTime);
      assert.equal(next.endTime, old.endTime);
      assert.deepEqual(next.rows[3].start, old.rows[3].start);
      assert.deepEqual(migrateMeterLayout(next), next);
      assert.equal(calculateDraft(next).success, false);
      assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
      assert.throws(() => reportSnapshot({ ...old, meterLayout: 8 }), /INVALID_REPORT/);
    }
    const old = legacyDraft(),
      next = migrateMeterLayout(old);
    assert.equal(next.rows[3].start[5], old.rows[25].start[2]);
    assert.equal(next.rows[15].start[1], old.rows[25].start[1]);
    assert.deepEqual(next.rows[4].end, [old.rows[4].end[0], '']);
  });
  test('older imports identify supplied cells and reject incompatible meter counts', () => {
    for (const old of [legacyDraft(), layout2Draft(entered())])
      for (const side of ['start', 'end']) {
        const raw = legacyText(old, side),
          result = parseReading(raw, 'JRE');
        assert.equal(result.success, true);
        assert.equal(result.values.length, 32);
        assert.deepEqual(result.suppliedMeters[4], [true, false]);
        assert.deepEqual(result.suppliedMeters[29], [false]);
        assert.deepEqual(
          result.values,
          migrateMeterLayout(old).rows.map((r) => r[side]),
        );
        const annotated = parseReading(
          raw.replace(/^(17\. Piping Building 3#:.*)$/m, '$1 (Ratio 40)'),
          'JRE',
        );
        assert.equal(annotated.success, true);
        assert.ok(!annotated.issues.some((i) => i.rowIndex === 16));
        assert.equal(
          parseReading(raw.replace(/^6\. Heat Exchanger:.*$/m, ''), 'JRE').success,
          false,
        );
        assert.equal(
          parseReading(raw + '\n30. Area Repair Injection Molding: 1', 'JRE').success,
          false,
        );
        assert.equal(
          parseReading(
            raw.replace(/^5\. Dehumidifier:.*$/m, '5. Dehumidifier: 1 + 2 (Ratio 40)'),
            'JRE',
          ).success,
          old.meterLayout === 2,
        );
      }
    const template = formatBlankReadingTemplate('JRE');
    assert.equal([...template.matchAll(/____/g)].length, 64);
    assert.match(template, /5\. Dehumidifier: ____ \+ ____ \(Ratio 40\)/);
    assert.match(template, /30\. Area Repair Injection Molding: ____\n/);
  });
  test('saved old graph output is read as approved, with no fabricated repair series or net recalculation', () => {
    const d = entered(),
      saved = reportSnapshot(d);
    saved.output.reportText = saved.output.reportText
      .replace('10. Electricity Building 3#: 160.00 kWh', '10. Electricity Building 3#: 300.00 kWh')
      .replace(/^30\. Area Repair Injection Molding:.*\n/m, '');
    const before = structuredClone(saved),
      values = graphValues(saved, 'JRE');
    assert.equal(values.r9, 300);
    assert.equal(values.r29, null);
    assert.deepEqual(saved, before);
  });
}

test('JRE Building 2 deducts direct Forklift Building 2 once in every period without changing the main or worksheet', () => {
  for (const draft of reportPeriods()) {
    const before = calculateDraft(draft);
    draft.rows[30].end[0] = String(Number(draft.rows[30].end[0]) + 2.125);
    const raw = structuredClone(draft),
      result = calculateDraft(draft);
    assert.equal(result.success, true);
    assert.equal(
      result.calculatedRows[30].totalEnergy,
      before.calculatedRows[30].totalEnergy + 2.125,
    );
    assert.equal(
      result.calculatedRows[18].totalEnergy,
      before.calculatedRows[18].totalEnergy - 2.125,
    );
    assert.equal(result.totalDirectEnergy, before.totalDirectEnergy);
    assert.equal(result.subAreasSumKWh, before.subAreasSumKWh);
    assert.equal(result.gapKWh, before.gapKWh);
    assert.deepEqual(result.worksheet, before.worksheet);
    assert.deepEqual(draft, raw);
    const saved = reportSnapshot(draft),
      values = graphValues(saved, 'JRE');
    assert.equal(values.r18, Number(result.calculatedRows[18].totalEnergy.toFixed(2)));
    assert.equal(values.r30, Number(result.calculatedRows[30].totalEnergy.toFixed(2)));
    assert.match(saved.output.reportText, /31\. Charging Forklift Building 2: /);
    assert.deepEqual(saved.draft.rows[30], raw.rows[30]);
  }
});

test('layout 4 upgrades add only a blank Forklift pair, retaining incomplete utilities, times and backup content', () => {
  const j = reportPeriods(),
    u = reportPeriods('UNILAND');
  const workspace = {
    version: 4,
    drafts: { JRE: j[0], UNILAND: u[0] },
    workingHours: { JRE: j[1], UNILAND: u[1] },
    nightShifts: { JRE: j[2], UNILAND: u[2] },
  };
  for (const collection of ['drafts', 'workingHours', 'nightShifts']) {
    const old = layout4JreDraft(workspace[collection].JRE);
    old.water = { start: '123,', end: '' };
    const side = collection === 'nightShifts' ? 'end' : 'start';
    old.rows[1][side][0] += '.';
    workspace[collection].JRE = old;
    const original = structuredClone(old),
      next = migrateMeterLayout(old);
    assert.equal(next.meterLayout, 8);
    assert.deepEqual(
      next.rows
        .slice(0, 30)
        .map((row, i) =>
          i === 2 ? { ...row, start: row.start.slice(0, 2), end: row.end.slice(0, 2) } : row,
        ),
      old.rows,
    );
    assert.deepEqual(next.rows[30], { start: [''], end: [''], inactive: false });
    assert.deepEqual(next.water, old.water);
    assert.equal(next.startTime, old.startTime);
    assert.equal(next.endTime, old.endTime);
    assert.deepEqual(old, original);
    assert.deepEqual(migrateMeterLayout(next), next);
    assert.equal(calculateDraft(next).success, false);
    assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
  }
  const restored = restoreWorkspace(JSON.stringify(workspace));
  const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
  const backup = createDraftBackup(restored, owner);
  assert.deepEqual(restoreDraftBackup(backup, owner), { ...restored, pendingPeriods: [] });
  const malformed = layout4JreDraft(j[0]);
  malformed.rows.pop();
  assert.throws(() => migrateMeterLayout(malformed), /Invalid legacy/);
});

test('older JRE text may omit added meters while required original rows stay mandatory', () => {
  const draft = reportPeriods()[0],
    old = layout4JreDraft(draft);
  for (const side of ['start', 'end']) {
    const text = legacyText(old, side),
      parsed = parseReading(text, 'JRE');
    assert.equal(parsed.success, true);
    assert.deepEqual(
      parsed.values.slice(0, 30),
      old.rows.map((row, i) => (i === 2 ? [...row[side], ''] : row[side])),
    );
    assert.deepEqual(parsed.values[30], ['']);
    assert.deepEqual(parsed.suppliedMeters[30], [false]);
    assert.deepEqual(parsed.omittedRows, [30, 31]);
    assert.equal(
      parseReading(text.replace(/^30\. Area Repair Injection Molding:.*$/m, ''), 'JRE').success,
      true,
    );
    const raw = exportRawReading(draft, side);
    assert.match(raw.text, /31\. Charging Forklift Building 2: 10\d\d\n/);
    assert.deepEqual(
      parseReading(raw.text, 'JRE').values,
      draft.rows.map((row) => row[side]),
    );
  }
  assert.match(formatBlankReadingTemplate('JRE'), /31\. Charging Forklift Building 2: ____\n/);
  const next = changeDraftPeriod(draft, draft.endDate, '2026-09-18');
  assert.deepEqual(next.rows[30].start, draft.rows[30].end);
  assert.deepEqual(next.rows[30].end, ['']);
  assert.equal(createDraft('UNILAND').rows.length, 34);
});

test('pre-Forklift saved reports keep their Building 2 result and have no invented Forklift history', () => {
  const saved = reportSnapshot(reportPeriods()[0]);
  saved.engineVersion = '0.11.12-alpha';
  saved.draft = layout4JreDraft(saved.draft);
  saved.output.reportText = saved.output.reportText
    .replace('19. Electricity Building 2#: 950.00 kWh', '19. Electricity Building 2#: 960.00 kWh')
    .replace(/^31\. Charging Forklift Building 2:.*\n/m, '');
  const original = structuredClone(saved),
    values = graphValues(saved, 'JRE');
  assert.equal(values.r18, 960);
  assert.equal(values.r30, null);
  assert.deepEqual(saved, original);
});

// jre piping
{
  function entered(make = createDraft) {
    const d = make('JRE', '2026-10-17', ...(make === createDraft ? ['2026-10-18'] : []));
    d.rows.forEach((r) => {
      r.start.fill('1000');
      r.end.fill('1000');
    });
    d.rows[0].end[0] = '2000';
    d.rows[3].start[5] = '2';
    d.rows[3].end[5] = '3.5';
    d.rows[15].start = ['10', '100', '200'];
    d.rows[15].end = ['10.5', '107', '300'];
    d.rows[19].end[0] = '1050';
    return d;
  }

  test('JRE Window Vacuum Box x40 is deducted only from Piping meter 3 in every period and saved output', () => {
    for (const make of [createDraft, createWorkingHoursDraft, createNightShiftDraft]) {
      const d = entered(make),
        before = structuredClone(d),
        r = calculateDraft(d),
        p = r.calculatedRows[15];
      assert.equal(r.success, true);
      assert.equal(r.calculatedRows[3].totalEnergy, 60);
      assert.equal(p.meters[2].grossEnergy, 100);
      assert.equal(p.meters[2].energy, 40);
      assert.equal(p.grossEnergy, 127);
      assert.equal(p.deductedEnergy, 60);
      assert.equal(p.totalEnergy, 67);
      assert.equal(r.calculatedRows[19].totalEnergy, 30);
      assert.equal(r.totalDirectEnergy, 1000);
      assert.equal(r.subAreasSumKWh, 157);
      assert.equal(r.gapKWh, -843);
      assert.equal(r.worksheet.derived.pipingAll, 67);
      assert.match(r.mainText, /16\. Piping Building 1#: 67.00 kWh/);
      const snapshot = reportSnapshot(d),
        saved = structuredClone(snapshot);
      const values = graphValues(snapshot, 'JRE');
      assert.equal(values.w2, 60);
      assert.equal(values.w5, 67);
      assert.equal(values.w6, 67);
      assert.deepEqual(snapshot, saved);
      assert.deepEqual(d, before);
      assert.equal(
        exportRawReading(d, 'end').text.includes(
          '16. Piping Building 1#: 10.5 (Ratio 40) + 107 + 300',
        ),
        true,
      );
      assert.match(exportRawReading(d, 'end').text, /3.5 \(Ratio 40\)/);
      assert.deepEqual(
        parseReading(exportRawReading(d, 'end').text, 'JRE').values,
        d.rows.map((row) => row.end),
      );
    }
  });

  test('Piping component validation cannot hide a negative net behind other positive Piping meters', () => {
    const d = entered();
    d.rows[15].end = ['10.5', '600', '259'];
    const r = calculateDraft(d);
    assert.equal(r.calculatedRows[15].meters[2].energy, null);
    assert.equal(r.calculatedRows[15].totalEnergy, null);
    assert.equal(r.calculatedRows[19].totalEnergy, 30);
    assert.equal(r.subAreasSumKWh, null);
    assert.ok(
      r.issues.some(
        (i) => i.code === 'NET_USAGE_NEGATIVE' && i.rowIndex === 15 && i.meterIndex === 2,
      ),
    );
    d.rows[15].end[2] = '260';
    assert.equal(calculateDraft(d).calculatedRows[15].meters[2].energy, 0);
  });

  test('Piping meter 3 requires only its raw pair and Window meter 6; unavailable readings stay unavailable', () => {
    for (const [ri, mi] of [
      [3, 5],
      [15, 2],
    ])
      for (const value of ['', '-', 'bad', '1']) {
        const d = entered();
        d.rows[ri].end[mi] = value;
        const r = calculateDraft(d);
        assert.equal(r.calculatedRows[15].meters[2].energy, null);
        assert.equal(r.calculatedRows[15].totalEnergy, null);
        assert.equal(r.calculatedRows[19].totalEnergy, 30);
        assert.equal(r.gapKWh, null);
      }
    for (const [ri, mi] of [
      [3, 0],
      [15, 1],
    ]) {
      const d = entered();
      d.rows[ri].end[mi] = '';
      assert.equal(calculateDraft(d).calculatedRows[15].meters[2].energy, 40);
    }
  });

  test('Piping meter 3 subtraction keeps six-place differences at the cumulative maximum scale', () => {
    const d = entered();
    d.rows[3].start[5] = '0';
    d.rows[3].end[5] = '24999999999';
    d.rows[15].start = ['0', '0', '0'];
    d.rows[15].end = ['0', '0', '999999999960.000001'];
    const r = calculateDraft(d);
    assert.equal(r.calculatedRows[15].totalEnergy, 0.000001);
    assert.equal(r.calculatedRows[15].meters[2].energy, 0.000001);
  });

  test('layout 3 upgrades preserve incomplete observations, old raw values and current-layout idempotence', () => {
    for (const make of [createDraft, createWorkingHoursDraft, createNightShiftDraft]) {
      const old = layout3JreDraft(entered(make));
      old.rows[15].start[1] = '100,';
      old.water = { start: '1.', end: '' };
      const before = structuredClone(old),
        next = migrateMeterLayout(old);
      assert.equal(next.meterLayout, 8);
      assert.deepEqual(next.rows[15].start, ['10', '100,', '']);
      assert.deepEqual(next.rows[15].end, ['10.5', '107', '']);
      assert.deepEqual(next.rows[3], old.rows[3]);
      assert.deepEqual(next.water, old.water);
      assert.deepEqual(old, before);
      assert.deepEqual(migrateMeterLayout(next), next);
      const restored = restoreDrafts(
        JSON.stringify({ version: 4, drafts: { JRE: old, UNILAND: createDraft('UNILAND') } }),
      ).JRE;
      assert.equal(restored.rows[15].end[2], '');
      assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
    }
  });

  test('old complete JRE imports omit only the new Piping meter and templates use 63 raw slots', () => {
    const old = layout3JreDraft(entered());
    for (const side of ['start', 'end']) {
      const parsed = parseReading(legacyText(old, side), 'JRE');
      assert.equal(parsed.success, true);
      assert.deepEqual(parsed.suppliedMeters[15], [true, true, false]);
      assert.deepEqual(parsed.values[15], [...old.rows[15][side], '']);
    }
    const template = formatBlankReadingTemplate('JRE');
    assert.equal([...template.matchAll(/____/g)].length, 64);
    assert.match(template, /16\. Piping Building 1#: ____ \(Ratio 40\) \+ ____ \+ ____/);
    assert.match(template, /4\. Window: .* \+ ____ \(Ratio 40\)\n/);
  });

  test('previous Window meter 6 ratio warnings are revalidated without changing cumulative readings', () => {
    const old = layout3JreDraft(entered());
    old.importIssues = [
      {
        code: 'RATIO_MISMATCH',
        rowIndex: 3,
        meterIndex: 5,
        message: 'Window, meter 6: input ratio 40, template ratio 1. Using the template ratio.',
      },
    ];
    const next = restoreDrafts(
      JSON.stringify({ version: 4, drafts: { JRE: old, UNILAND: createDraft('UNILAND') } }),
    ).JRE;
    assert.deepEqual(next.importIssues, []);
    assert.deepEqual(next.rows[3], old.rows[3]);
  });

  test('graph extraction preserves historical Window and Piping results after factors and layout change', () => {
    const d = entered(),
      saved = reportSnapshot(d);
    saved.draft = layout3JreDraft(d);
    saved.engineVersion = '0.11.4-alpha';
    saved.output.reportText = saved.output.reportText
      .replace('4. Window: 60.00 kWh', '4. Window: 1.50 kWh')
      .replace('16. Piping Building 1#: 67.00 kWh', '16. Piping Building 1#: 27.00 kWh');
    saved.output.worksheetText = saved.output.worksheetText
      .replace('Window: 60', 'Window: 1.5')
      .replace('Piping All: 67', 'Piping All: 27')
      .replace('Piping #1: 67', 'Piping #1: 27');
    const before = structuredClone(saved),
      values = graphValues(saved, 'JRE');
    assert.equal(values.w2, 1.5);
    assert.equal(values.w5, 27);
    assert.equal(values.w6, 27);
    assert.deepEqual(saved, before);
  });
}

// jre structural
{
  function entered(make = createDraft) {
    const d = make('JRE', '2026-10-21', ...(make === createDraft ? ['2026-10-22'] : []));
    d.rows.forEach((r) => {
      r.start.fill('1000');
      r.end.fill('1000');
    });
    d.rows[0].end[0] = '2000';
    d.rows[15].start[0] = '10';
    d.rows[15].end[0] = '11';
    d.rows[19].end[0] = '1030';
    return d;
  }
  const structural = (r) => r.calculatedRows[19];

  test('Structural floors only negative valid net, keeps equality and positive usage in all three periods', () => {
    for (const make of [createDraft, createWorkingHoursDraft, createNightShiftDraft]) {
      for (const [end, net] of [
        ['1030', 0],
        ['1040', 0],
        ['1050', 10],
      ]) {
        const draft = entered(make);
        draft.rows[19].end[0] = end;
        const before = structuredClone(draft),
          result = calculateDraft(draft),
          row = structural(result);
        assert.equal(result.success, true);
        assert.equal(row.totalEnergy, net);
        assert.equal(row.grossEnergy, Number(end) - 1000);
        assert.equal(row.meters[0].energy, Number(end) - 1000);
        assert.equal(row.deductedEnergy, 40);
        assert.equal(result.totalDirectEnergy, 1000);
        assert.equal(result.subAreasSumKWh, 40 + net);
        assert.equal(result.gapKWh, -960 + net);
        assert.equal(result.worksheet.values[result.worksheet.headers.indexOf('Structural')], net);
        assert.ok(!result.issues.some((i) => i.rowIndex === 19));
        assert.match(
          result.mainText,
          new RegExp('20\\. Structural Laboratory: ' + (net ? net.toFixed(2) : '0') + ' kWh'),
        );
        assert.equal(graphValues(reportSnapshot(draft), 'JRE').w11, net);
        assert.ok(
          exportRawReading(draft, 'end').text.includes('20. Structural Laboratory: ' + end),
        );
        assert.deepEqual(draft, before);
      }
    }
  });

  test('Structural never floors a missing, invalid, unavailable or decreasing parent/source observation', () => {
    for (const row of [15, 19])
      for (const side of ['start', 'end']) {
        for (const value of [
          '',
          '-',
          'bad',
          '1000000000000.000001',
          side === 'start' ? '999999' : '1',
        ]) {
          const draft = entered();
          draft.rows[row][side][0] = value;
          const result = calculateDraft(draft);
          assert.equal(structural(result).totalEnergy, null);
          assert.equal(result.subAreasSumKWh, null);
          assert.equal(result.gapKWh, null);
          assert.match(result.mainText, /20\. Structural Laboratory: -\n/);
        }
      }
  });

  test('Structural uses only Piping meter 1 even if other Piping components are large or unavailable', () => {
    for (const [ri, mi, value] of [
      [15, 1, '9000'],
      [15, 2, '9000'],
      [15, 1, ''],
      [15, 2, ''],
      [3, 5, ''],
    ]) {
      const draft = entered();
      draft.rows[ri].end[mi] = value;
      assert.equal(structural(calculateDraft(draft)).totalEnergy, 0);
      draft.rows[19].end[0] = '1050';
      assert.equal(structural(calculateDraft(draft)).totalEnergy, 10);
    }
  });

  test('Structural compares scaled usage before flooring at the cumulative maximum', () => {
    const draft = entered();
    draft.rows[15].start[0] = '0';
    draft.rows[15].end[0] = '24999999999.999999';
    draft.rows[19].start[0] = '0';
    for (const [end, net] of [
      ['999999999999.999959', 0],
      ['999999999999.999960', 0],
      ['999999999999.999961', 0.000001],
    ]) {
      draft.rows[19].end[0] = end;
      assert.equal(structural(calculateDraft(draft)).totalEnergy, net);
    }
  });

  test('Structural zero exception cannot turn negative Building 2, Building 3 or Piping nets into zero', () => {
    const draft = entered();
    draft.rows[5].end[0] = '1001';
    draft.rows[16].end[0] = '1001';
    draft.rows[3].end[5] = '1001';
    const result = calculateDraft(draft);
    assert.equal(structural(result).totalEnergy, 0);
    for (const ri of [9, 15, 18]) {
      assert.equal(result.calculatedRows[ri].totalEnergy, null);
      assert.ok(result.issues.some((i) => i.rowIndex === ri && i.code === 'NET_USAGE_NEGATIVE'));
    }
  });

  test('Structural compares consumption rather than the absolute cumulative counter', () => {
    const draft = entered();
    draft.rows[19].start[0] = '5000000';
    draft.rows[19].end[0] = '5000005';
    assert.equal(structural(calculateDraft(draft)).totalEnergy, 0);
    draft.rows[19].start[0] = '10';
    draft.rows[19].end[0] = '60';
    draft.rows[15].start[0] = '10000';
    draft.rows[15].end[0] = '10001';
    assert.equal(structural(calculateDraft(draft)).totalEnergy, 10);
  });
}

// jre warehouse
{
  function entered(date = '2026-10-25') {
    return reportPeriods('JRE', date).map((d, i) => {
      d.rows[25].start = [['1000', '1000', '1008'][i]];
      d.rows[25].end = [['1020', '1008', '1020'][i]];
      d.rows[31].start = [['10', '10', '11.5'][i]];
      d.rows[31].end = [['14', '11.5', '14'][i]];
      return d;
    });
  }
  test('Warehouse Lighting x40 is separate row32 and deducted once from Warehouse in all modes', () => {
    for (const [i, d] of entered().entries()) {
      const raw = structuredClone(d),
        result = calculateDraft(d);
      const baseline = structuredClone(d);
      baseline.rows[31].end = [...baseline.rows[31].start];
      const gross = calculateDraft(baseline),
        amount = [160, 60, 100][i],
        net = [640, 260, 380][i];
      assert.equal(result.success, true);
      assert.equal(result.calculatedRows[31].name, 'Warehouse Lighting');
      assert.equal(result.calculatedRows[31].totalEnergy, amount);
      assert.equal(result.calculatedRows[25].totalEnergy, net);
      assert.equal(result.calculatedRows[25].grossEnergy, net + amount);
      assert.equal(result.totalDirectEnergy, gross.totalDirectEnergy);
      assert.equal(result.subAreasSumKWh, gross.subAreasSumKWh);
      assert.equal(result.gapKWh, gross.gapKWh);
      const saved = reportSnapshot(d),
        values = graphValues(saved, 'JRE');
      assert.equal(values.w15, net);
      assert.equal(values.r31, amount);
      assert.match(
        saved.output.reportText,
        new RegExp('32\\. Warehouse Lighting: ' + amount + '\\.00 kWh'),
      );
      assert.deepEqual(d, raw);
      assert.deepEqual(saved.draft.rows[31], raw.rows[31]);
      assert.equal(result.worksheet.values.length, gross.worksheet.values.length);
    }
    assert.equal(GRAPH_METRICS.JRE.find((m) => m.key === 'r31').department, 'logistic');
    assert.equal(createDraft('UNILAND').rows.length, 34);
    assert.equal(
      GRAPH_METRICS.UNILAND.some((m) => m.label === 'Warehouse Lighting'),
      false,
    );
  });
  test('report-start date controls zero before Oct25, including the 24-to-25 daily and night boundary', () => {
    for (const [i, d] of entered('2026-10-24').entries()) {
      d.rows[31].start = ['0'];
      d.rows[31].end = i === 1 ? ['0'] : ['10'];
      const raw = structuredClone(d),
        r = calculateDraft(d);
      assert.equal(r.success, true);
      assert.equal(r.calculatedRows[31].totalEnergy, 0);
      assert.equal(r.calculatedRows[25].totalEnergy, [800, 320, 480][i]);
      assert.match(reportSnapshot(d).output.reportText, /32\. Warehouse Lighting: 0 kWh/);
      assert.deepEqual(d, raw);
    }
    const combined = entered('2026-10-24')[0];
    combined.endDate = '2026-10-27';
    assert.equal(calculateDraft(combined).calculatedRows[31].totalEnergy, 0);
    const actual = entered()[0];
    actual.rows[31] = { start: ['0'], end: ['1.125'], inactive: false };
    assert.equal(calculateDraft(actual).calculatedRows[31].totalEnergy, 45);
    actual.startDate = 'not-a-date';
    assert.equal(calculateDraft(actual).success, false);
  });
  test('active Warehouse uses scaled deltas and never masks missing/decreasing or negative-net inputs', () => {
    const d = entered()[0];
    d.rows[25] = { start: ['1.000001'], end: ['1.000004'], inactive: false };
    d.rows[31] = { start: ['2.000001'], end: ['2.000002'], inactive: false };
    assert.equal(calculateDraft(d).calculatedRows[25].totalEnergy, 0.00008);
    for (const values of [
      ['', '2'],
      ['-', '2'],
      ['3', '2'],
      ['bad', '2'],
      ['0', '1'],
    ]) {
      d.rows[31].start = [values[0]];
      d.rows[31].end = [values[1]];
      const r = calculateDraft(d);
      if (['', 'bad'].includes(values[0])) assert.equal(r.success, false);
      assert.equal(r.calculatedRows[25].totalEnergy, null);
      assert.equal(r.calculatedRows[25].missing, true);
    }
    const pre = entered('2026-10-24')[0];
    pre.rows[31].start = ['bad'];
    assert.equal(calculateDraft(pre).success, false);
  });
  test('layout5 upgrades preserve old raw fields and add zeros only before the first recording date', () => {
    for (const date of ['2026-10-23', '2026-10-24', '2026-10-25'])
      for (const d of entered(date)) {
        const old = layout5JreDraft(d),
          raw = structuredClone(old),
          next = migrateMeterLayout(old);
        assert.equal(next.meterLayout, 8);
        assert.equal(next.rows.length, 32);
        assert.deepEqual(
          next.rows
            .slice(0, 31)
            .map((row, i) =>
              i === 2 ? { ...row, start: row.start.slice(0, 2), end: row.end.slice(0, 2) } : row,
            ),
          old.rows,
        );
        assert.deepEqual(old, raw);
        assert.deepEqual(next.rows[31].start, [date < '2026-10-25' ? '0' : '']);
        assert.deepEqual(next.rows[31].end, [d.endDate < '2026-10-25' ? '0' : '']);
        assert.deepEqual(migrateMeterLayout(next), next);
        assert.throws(() => reportSnapshot(old), /METER_LAYOUT_CHANGED/);
      }
  });
  test('historical zero defaults do not create an autosave record, but an actual zero on Oct25 does', () => {
    for (const d of [
      createDraft('JRE', '2026-10-23', '2026-10-24'),
      createWorkingHoursDraft('JRE', '2026-10-24'),
      createNightShiftDraft('JRE', '2026-10-24'),
    ])
      assert.equal(hasEnteredData(d), false);
    const boundary = createDraft('JRE', '2026-10-24', '2026-10-25');
    assert.deepEqual(boundary.rows[31].start, ['0']);
    assert.deepEqual(boundary.rows[31].end, ['']);
    assert.equal(hasEnteredData(boundary), false);
    boundary.rows[31].end = ['0'];
    assert.equal(hasEnteredData(boundary), true);
  });
  test('first Oct25 reading stays real and moves by exact timestamps instead of inheriting historical zeros', () => {
    const prior = createDraft('JRE', '2026-10-24', '2026-10-25'),
      day = createWorkingHoursDraft('JRE', '2026-10-25'),
      night = createNightShiftDraft('JRE', '2026-10-25');
    prior.rows[31].end = ['10'];
    const shared = seedElectricity([prior, day, night]);
    assert.deepEqual(shared[0].rows[31].start, ['0']);
    assert.deepEqual(shared[1].rows[31].start, ['10']);
    assert.deepEqual(shared[1].rows[31].end, ['']);
    shared[1].rows[31].end = ['11.5'];
    const edited = shareElectricityEdits(shared, 'workingHours', [{ ri: 31, mi: 0, side: 'end' }]);
    assert.deepEqual(edited[2].rows[31].start, ['11.5']);
    assert.deepEqual(electricityConflicts(edited), []);
    const full = entered('2026-10-24')[0];
    full.rows[31] = { start: ['0'], end: ['10'], inactive: false };
    const raw = exportRawReading(full, 'end');
    assert.match(raw.text, /32\. Warehouse Lighting: 10 \(Ratio 40\)$/);
    const next = nextDayDraft(full);
    assert.deepEqual(next.rows[31].start, ['10']);
    assert.deepEqual(next.rows[31].end, ['']);
    const changed = changeDraftPeriod(full, '2026-10-25', '2026-10-26');
    assert.deepEqual(changed.rows[31], next.rows[31]);
  });
  test('old 31-row imports retain absent Lighting provenance and templates always keep a blank x40 slot', () => {
    for (const date of ['2026-10-24', '2026-10-25']) {
      const d = entered(date)[0],
        old = layout5JreDraft(d);
      for (const side of ['start', 'end']) {
        const parsed = parseReading(legacyText(old, side), 'JRE');
        assert.equal(parsed.success, true);
        assert.deepEqual(parsed.omittedRows, [31]);
        assert.deepEqual(parsed.suppliedMeters[31], [false]);
        assert.deepEqual(parsed.values[31], [old[side + 'Date'] < '2026-10-25' ? '0' : '']);
      }
    }
    const template = formatBlankReadingTemplate('JRE');
    assert.match(template, /32\. Warehouse Lighting: ____ \(Ratio 40\)\n/);
    assert.equal([...template.matchAll(/____/g)].length, 64);
  });
  test('saved layout5 graph output remains unchanged with no invented Lighting history', () => {
    const d = entered()[0];
    d.rows[31].end = [...d.rows[31].start];
    const old = reportSnapshot(d);
    old.draft = layout5JreDraft(old.draft);
    old.output.reportText = old.output.reportText.replace(/^32\. Warehouse Lighting:.*\n/m, '');
    const before = structuredClone(old),
      values = graphValues(old, 'JRE');
    assert.equal(values.w15, 800);
    assert.equal(values.r31, null);
    assert.deepEqual(old, before);
  });

  test('the synthetic example converts deduction usage back into cumulative meter units', () => {
    const draft = exampleDraft('JRE'),
      result = calculateDraft(draft);
    assert.equal(result.success, true);
    assert.equal(result.calculatedRows[25].grossEnergy, 50);
    assert.equal(result.calculatedRows[25].totalEnergy, 50);
    assert.equal(result.calculatedRows[31].totalEnergy, 0);
    assert.ok(result.gapKWh < 0);
    assert.deepEqual(draft.rows[31], { start: ['0'], end: ['0'], inactive: false });
  });
}
