import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraftBackup,
  restoreDraftBackup,
  mergePeriodEdits,
  restoreDrafts,
  nextDayDraft,
  restoreWorkspace,
  changeDraftPeriod,
} from '../storage.js';
import { utilityPeriods } from './fixtures/shift-utilities.mjs';
import {
  projectGasPeriod,
  seedUtilityReadings,
  shareUtilityEdits,
  utilityConflicts,
} from '../observations.js';
import {
  exportAllRawReadings,
  exportRawReading,
  formatBlankReadingTemplate,
} from '../raw-export.js';
import { buildExcelRow } from '../excel-row.js';
import { graphValues, graphSegments } from '../graph-data.js';
import {
  convertGas,
  calculateGas,
  createGasDraft,
  restoreGasDraft,
  GAS_TABLE_VERSION,
  JRE_GAS_INPUT_VERSION,
  gasPoint,
  gasUsageText,
  gasMassText,
  gasCalibration,
} from '../gas.js';
import { GAS_TABLES, R32_TEMPERATURES } from '../gas-tables.js';
import { createDraft, calculateDraft } from '../engine.js';
import { exampleDraft } from '../examples.js';
import { reportSnapshot } from '../server/report-data.js';
import { createHash } from 'node:crypto';

const point = (reading, temperature) => ({
  reading: String(reading),
  temperature: String(temperature ?? ''),
  ...(temperature !== undefined ? { unit: 'mm' } : {}),
});
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + ' vs ' + b);
const entry = () => ({ enabled: true, start: point(60), end: point(40), refills: [] });

test('conversion reproduces every source mass node including upper and lower boundaries', () => {
  assert.deepEqual(
    Object.values(GAS_TABLES).map((a) => a.length),
    [100, 422, 306, 140],
  );
  for (const [gas, rows] of Object.entries(GAS_TABLES))
    for (const row of rows) {
      if (gas === 'R32')
        R32_TEMPERATURES.forEach((temp, i) =>
          near(convertGas(gas, point(row[0], temp)).kg, row[i + 1]),
        );
      else near(convertGas(gas, point(row[0])).kg, row[1]);
    }
});
test('workbook examples and two-axis R32 interpolation match independent reference calculations', () => {
  near(convertGas('R32', point(587, 40)).kg, 1563.51);
  near(convertGas('R32', point(587, '33,5')).kg, 1617.0336);
  near(convertGas('O2', point('1378,1')).kg, 4239.3803);
  near(convertGas('N2', point(1378.1)).kg, 4292.0498);
  near(convertGas('LPG', point(52.5)).kg, 9103.105);
});
test('conversion refuses missing, malformed and out-of-table readings; zero is not assumed', () => {
  for (const value of ['', '1e3', '1,2.3', '12 kg', '1.0000001', '-1', '0', '100.001'])
    assert.ok(convertGas('LPG', point(value)).error, value);
  for (const temp of ['', '-20.1', '50.1', '1e1', 'NaN', '30 C'])
    assert.ok(convertGas('R32', point(500, temp)).error, temp);
  assert.equal(convertGas('R32', point('-', '')).unavailable, true);
  assert.ok(convertGas('R32', point(49, 40)).error);
  assert.ok(convertGas('R32', point(6968, 40)).error);
});
test('consumption converts individual observations and counts each refill once', () => {
  const e = entry();
  const mass = (n) => convertGas('LPG', point(n)).kg;
  near(calculateGas('LPG', e).kg, mass(60) - mass(40));
  e.refills = [
    { before: point(50), after: point(80) },
    { before: point(60), after: point(90) },
  ];
  near(
    calculateGas('LPG', e).kg,
    mass(60) + (mass(80) - mass(50)) + (mass(90) - mass(60)) - mass(40),
  );
  e.refills[1].after.reading = '';
  assert.equal(calculateGas('LPG', e).kg, null);
  e.refills[1].after.reading = '-';
  assert.equal(calculateGas('LPG', e).unavailable, true);
});
test('inventory increases warn without blocking; reversed refills still block consumption', () => {
  const e = entry();
  e.end = point(80);
  const increase = calculateGas('LPG', e);
  assert.equal(increase.errors.length, 0);
  assert.ok(increase.kg < 0);
  assert.deepEqual(increase.warnings, [{ point: 'end', code: 'gasStockIncrease' }]);
  e.end = point(40);
  e.refills = [{ before: point(50), after: point(45) }];
  assert.equal(calculateGas('LPG', e).kg, null);
  e.refills = [{ before: point(70), after: point(90) }];
  const beforeRefill = calculateGas('LPG', e);
  assert.equal(beforeRefill.errors.length, 0);
  assert.ok(beforeRefill.kg > 0);
  assert.equal(beforeRefill.warnings[0].point, 'before0');
});
test('old manual drafts remain byte-compatible and new raw observations survive restore/next day', () => {
  const drafts = { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') };
  delete drafts.JRE.gas;
  const old = calculateDraft(drafts.JRE).reportSectionText;
  const restore = () => restoreDrafts(JSON.stringify({ version: 4, drafts })).JRE;
  assert.equal(calculateDraft(restore()).reportSectionText, old);
  drafts.JRE.gas = createGasDraft();
  drafts.JRE.gas.entries[3] = {
    enabled: true,
    start: point('587', '33,5'),
    end: point('550', '33.5'),
    refills: [],
  };
  assert.deepEqual(restore().gas, drafts.JRE.gas);
  const next = nextDayDraft(restore());
  assert.deepEqual(next.gas.entries[3].start, drafts.JRE.gas.entries[3].end);
  assert.deepEqual(next.gas.entries[3].end, { ...point(''), unit: 'kg' });
  assert.deepEqual(next.gas.entries[3].refills, []);
  drafts.JRE.gas.entries[3].end.temperature = '';
  assert.throws(() => nextDayDraft(drafts.JRE), /temperature/);
});
test('server owns conversion and calibration, preserves raw data, and blocks incomplete gas', () => {
  const d = exampleDraft('JRE');
  d.gas.entries[0] = entry();
  d.utilities[0].value = '999999';
  d.gas.entries[0].kg = 999999;
  const s = reportSnapshot(d);
  assert.deepEqual(s.draft.gas.entries[0], entry());
  near(s.output.gas[0].kg, calculateGas('LPG', entry()).kg);
  assert.ok(
    s.output.reportText.includes('- LPG: ' + String(Number(s.output.gas[0].kg.toFixed(6))) + ' Kg'),
  );
  d.gas.entries[0].end.reading = '';
  assert.throws(() => reportSnapshot(d), /INCOMPLETE_REPORT/);
  d.gas.version = 'forged';
  assert.throws(() => reportSnapshot(d), /INVALID_REPORT/);
  const legacy = createDraft('UNILAND');
  assert.ok(legacy.gas.entries.every((entry) => !entry.enabled));
});
test('malformed or excessive events cannot enter saved drafts', () => {
  const g = createGasDraft();
  assert.notEqual(g.version, GAS_TABLE_VERSION);
  assert.equal(g.entries[3].start.unit, 'kg');
  g.entries[0].refills = Array.from({ length: 11 }, () => ({
    before: point(40),
    after: point(60),
  }));
  assert.throws(() => restoreGasDraft(g));
  g.entries[0].refills = [{ before: point(40) }];
  assert.throws(() => restoreGasDraft(g));
  g.entries[0].refills = [];
  g.entries[0].start.reading = 40;
  assert.throws(() => restoreGasDraft(g));
});

const kg = (reading) => ({ reading: String(reading), temperature: '', unit: 'kg' });
const mm = (reading, temperature = '33.5') => ({
  reading: String(reading),
  temperature,
  unit: 'mm',
});
const kgEntry = (start = '1500', end = '1200', refills = []) => ({
  enabled: true,
  start: kg(start),
  end: kg(end),
  refills,
});

test('new JRE R32 observations default to kg; UNILAND remains legacy mm', () => {
  assert.deepEqual(createGasDraft('JRE').entries[3].start, kg(''));
  assert.deepEqual(createGasDraft('UNILAND').entries[3].start, { reading: '', temperature: '' });
  assert.equal(createGasDraft('JRE').version, JRE_GAS_INPUT_VERSION);
  const missing = createGasDraft();
  delete missing.entries[3].start.unit;
  assert.throws(() => restoreGasDraft(missing), /unit/);
  assert.equal(restoreGasDraft(createGasDraft()).entries[3].start.reading, '');
  const malformed = exampleDraft('JRE');
  delete malformed.gas.entries[3].end.unit;
  assert.throws(() => reportSnapshot(malformed), /INVALID_REPORT/);
  assert.ok(exportAllRawReadings(malformed).issues.length);
  assert.equal(convertGas('R32', kg('0')).kg, 0);
  assert.equal(convertGas('R32', kg('25000.125')).kg, 25000.125);
  assert.equal(convertGas('R32', kg('12'), 'UNILAND').error, 'gasUnit');
  assert.equal(convertGas('O2', kg('12')).error, 'gasUnit');
  for (const bad of ['-1', '1e3', '10kg', '1000000000000.000001', '0.0000001'])
    assert.ok(convertGas('R32', kg(bad)).error, bad);
  assert.equal(convertGas('R32', kg('-')).unavailable, true);
  assert.equal(calculateGas('R32', kgEntry()).kg, 300);
  assert.equal(calculateGas('R32', kgEntry('1000000000000', '999999999999.999999')).kg, 0.000001);
  assert.equal(
    calculateGas('R32', kgEntry('1000000000000', '0.000001')).kgText,
    '999999999999.999999',
  );
  assert.equal(calculateGas('R32', kgEntry('20,000001', '10,000002')).kg, 9.999999);
});

test('direct stock uses measured refill additions and retains nonblocking increases', () => {
  const e = kgEntry('1500', '1600', [{ before: kg('1000'), after: kg('1800') }]);
  const r = calculateGas('R32', e);
  assert.equal(r.kg, 700);
  assert.equal(r.refillKg, 800);
  assert.deepEqual(r.errors, []);
  const increase = calculateGas('R32', kgEntry('1000', '1150'));
  assert.equal(increase.kg, -150);
  assert.equal(increase.warnings[0].code, 'gasStockIncrease');
  const draft = exampleDraft('JRE');
  draft.gas.entries[3] = kgEntry('1000', '1150');
  const snapshot = reportSnapshot(draft);
  assert.match(snapshot.output.reportText, /Refrigerant R32: \+150 Kg \(measured stock increase\)/);
  assert.equal(graphValues(snapshot, 'JRE').u3, null);
  assert.equal(
    calculateGas('R32', kgEntry('100', '50', [{ before: kg('90'), after: kg('80') }])).kg,
    null,
  );
  assert.equal(calculateGas('R32', kgEntry('100', '')).errors[0].code, 'gasEmpty');
  assert.equal(calculateGas('R32', kgEntry('100', '-')).unavailable, true);
});

test('legacy mm values retain raw units and temperature; mixed stock observations convert only mm', () => {
  const g = createGasDraft();
  g.version = GAS_TABLE_VERSION;
  g.entries[3] = {
    enabled: true,
    start: mm('587', '33,5'),
    end: mm('550'),
    refills: [{ before: mm('560'), after: mm('600') }],
  };
  const before = JSON.stringify(g),
    restored = restoreGasDraft(g);
  assert.equal(restored.version, JRE_GAS_INPUT_VERSION);
  assert.deepEqual(restored.entries[3], g.entries[3]);
  assert.equal(JSON.stringify(g), before);
  assert.deepEqual(calculateGas('R32', g.entries[3]), calculateGas('R32', restored.entries[3]));
  const e = { ...kgEntry(), start: mm('587', '33.5') };
  assert.equal(calculateGas('R32', e).kg, convertGas('R32', e.start).kg - 1200);
  assert.equal(convertGas('R32', mm('587', '')).error, 'gasTemperature');
  g.entries[3].end = kg('100');
  assert.throws(() => restoreGasDraft(g), /unit/);
  assert.throws(
    () =>
      restoreGasDraft(
        { ...createGasDraft('UNILAND'), entries: createGasDraft().entries },
        'UNILAND',
      ),
    /unit/,
  );
});

test('unit-aware shared observations preserve matching points, detect conflicts and retain units across dates', () => {
  const p = utilityPeriods('JRE');
  p[1].gas.entries[3].end = kg('750.125');
  const shared = shareUtilityEdits(p, 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'reading' },
  ]);
  assert.deepEqual(shared[2].gas.entries[3].start, kg('750.125'));
  shared[2].gas.entries[3].start.temperature = '30';
  assert.equal(
    utilityConflicts(shared).some((c) => c.kind === 'gas' && c.index === 3),
    false,
  );
  shared[2].gas.entries[3].start = mm('750.125');
  assert.ok(utilityConflicts(shared).some((c) => c.kind === 'gas' && c.index === 3));
  shared[2].gas.entries[3].start = gasPoint('R32');
  assert.deepEqual(seedUtilityReadings(shared)[2].gas.entries[3].start, kg('750.125'));
  const retained = utilityPeriods('JRE');
  retained[1].gas.entries[3].end = kg('');
  retained[2].gas.entries[3].start = mm('700', '30');
  retained[2].gas.entries[3].enabled = false;
  const unitChoice = shareUtilityEdits(retained, 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'unit' },
  ]);
  assert.deepEqual(unitChoice[2].gas.entries[3].start, mm('700', '30'));
  const temperatureOnly = shareUtilityEdits(retained, 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'temperature' },
  ]);
  assert.deepEqual(temperatureOnly[2].gas.entries[3].start, mm('700', '30'));
  const d = exampleDraft('JRE');
  d.gas.entries[3] = kgEntry('1500', '1200');
  const next = changeDraftPeriod(d, d.endDate, '2026-09-18');
  assert.deepEqual(next.gas.entries[3].start, kg('1200'));
  assert.deepEqual(next.gas.entries[3].end, kg(''));
  const stored = mm('100'),
    seed = kg(''),
    edited = kg('100');
  assert.throws(() => mergePeriodEdits(stored, seed, edited), /DRAFT_CONFLICT/);
  assert.deepEqual(mergePeriodEdits(mm('', ''), seed, edited), edited);
});

for (const [plant, kind, index] of [
  ['UNILAND', 'daily', 0],
  ['UNILAND', 'workingHours', 1],
  ['UNILAND', 'nightShift', 2],
  ['JRE', 'daily', 0],
])
  test(`${plant} ${kind} coincident endpoints keep independent gas observations`, () => {
    const periods = utilityPeriods(plant);
    const draft = periods[index];
    draft.endDate = draft.startDate;
    draft.endTime = draft.startTime;
    if (plant === 'JRE') draft.gas.entries[3].start = kg('1500.125');
    for (const [i, entry] of draft.gas.entries.entries()) {
      entry.refills = [{ before: { ...entry.start }, after: { ...entry.end } }];
      const expected = { ...structuredClone(entry), start: { ...entry.start, reading: '' } };
      expected.start.cleared = true;
      entry.start.reading = '';
      const shared = shareUtilityEdits(periods, kind, [
        { kind: 'gas', index: i, side: 'start', field: 'reading' },
      ]);
      assert.deepEqual(shared[index].gas.entries[i], expected);
      assert.deepEqual(seedUtilityReadings(shared)[index].gas.entries[i], expected);
      assert.deepEqual(
        shared.filter((_, j) => j !== index),
        periods.filter((_, j) => j !== index),
      );
    }
  });

test('a deliberately cleared gas observation survives restore and seeding from an older shift', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const [daily, archived, night] = utilityPeriods(plant);
    const entry = daily.gas.entries[0];
    entry.start.reading = '';
    const [cleared] = shareUtilityEdits([daily], 'daily', [
      { kind: 'gas', index: 0, side: 'start', field: 'reading' },
    ]);
    cleared.gas = restoreGasDraft(JSON.parse(JSON.stringify(cleared.gas)), plant);
    const reopened = seedUtilityReadings([cleared, archived])[0];
    assert.equal(reopened.gas.entries[0].start.reading, '');
    assert.deepEqual(reopened.gas.entries[0].end, entry.end);
    assert.equal(seedUtilityReadings([daily, archived])[0].gas.entries[0].start.reading, '80');
    const moved = changeDraftPeriod(cleared, cleared.startDate, '2026-09-18');
    assert.deepEqual(moved.gas.entries[0].start, { reading: '', temperature: '', cleared: true });
    assert.ok(Number.isFinite(projectGasPeriod(daily, [archived, night]).values[0].kg));
    assert.equal(projectGasPeriod(cleared, [archived, night]).values[0], null);
  }
});

test('clearing a JRE R32 reading leaves a conflicting native-unit observation in the matching shift', () => {
  const periods = utilityPeriods('JRE');
  periods[1].gas.entries[3].end = kg('');
  const untouched = periods[2].gas.entries[3].start;
  const shared = shareUtilityEdits(periods, 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'reading' },
  ]);
  assert.deepEqual(shared[2].gas.entries[3].start, untouched);
  assert.deepEqual(seedUtilityReadings(shared)[1].gas.entries[3].end, {
    ...kg(''),
    cleared: true,
  });
});

test('an R32 level clear remains intentional when its unit changes and an archived shift still has a level', () => {
  const periods = utilityPeriods('JRE');
  periods[1].gas.entries[3].end.reading = '';
  const shared = shareUtilityEdits(periods.slice(0, 2), 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'reading' },
  ]);
  shared[1].gas.entries[3].end.unit = 'kg';
  const switched = shareUtilityEdits(shared, 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'unit' },
  ]);
  switched[1].gas = restoreGasDraft(switched[1].gas);
  const point = seedUtilityReadings([...switched, periods[2]])[1].gas.entries[3].end;
  assert.equal(point.reading, '');
  assert.equal(point.temperature, '34');
  assert.equal(point.unit, 'kg');
});

test('moving a daily endpoint onto the other endpoint does not duplicate its gas observations', () => {
  const [draft] = utilityPeriods('UNILAND');
  const next = changeDraftPeriod(draft, draft.startDate, draft.startDate);
  for (const [index, entry] of next.gas.entries.entries()) {
    assert.deepEqual(entry.start, draft.gas.entries[index].start);
    assert.deepEqual(entry.end, gasPoint(undefined, 'UNILAND'));
  }
  assert.deepEqual(next.water, { start: draft.water.start, end: '' });
  assert.deepEqual(next.rows[0].start, draft.rows[0].start);
  assert.ok(next.rows[0].end.every((value) => value === ''));
  const sameEnd = changeDraftPeriod(draft, draft.endDate, draft.endDate);
  const moved = changeDraftPeriod(sameEnd, draft.endDate, '2026-09-18', draft);
  for (const [index, entry] of moved.gas.entries.entries())
    assert.deepEqual(entry.start, draft.gas.entries[index].end);
});

test('R32 kg survives backup, snapshots, raw sharing and Excel without temperature conversion', () => {
  const d = exampleDraft('JRE');
  d.gas.entries[3] = kgEntry('1500.125', '1200.025');
  const workspace = restoreWorkspace(
    JSON.stringify({ version: 4, drafts: { JRE: d, UNILAND: exampleDraft('UNILAND') } }),
  );
  const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
  const backup = createDraftBackup(workspace, owner);
  const roundtrip = restoreDraftBackup(backup, owner);
  assert.deepEqual(roundtrip.drafts.JRE.gas.entries[3], d.gas.entries[3]);
  const result = calculateDraft(d);
  d.gas.entries[3].kgText = '999999';
  assert.equal(reportSnapshot(d).output.gas.find((g) => g.gas === 'R32').kgText, '300.1');
  assert.equal(result.gasResults.find((g) => g.gas === 'R32').kg, 300.1);
  assert.equal(result.gasResults.find((g) => g.gas === 'R32').calibration, 'direct-kg');
  assert.match(result.reportSectionText, /R32: 300.1 Kg/);
  const text = exportAllRawReadings(d, 'end').text;
  assert.match(text, /Refrigerant R32: 1200.025 kg/);
  assert.doesNotMatch(text, /Refrigerant R32:.*temperature/);
  const row = buildExcelRow(d, result);
  assert.equal(row.values[row.columns.findIndex((c) => c.column === 'AV')], '300.1');
});

const pairs = {
  LPG: [point(50), point(51)],
  O2: [point(1000), point(1050)],
  N2: [point(1000), point(1050)],
  R32: [point(550, 40), point(550, 30)],
};
for (const plant of ['JRE', 'UNILAND']) {
  test(
    plant + ' keeps measured increases for every gas and never plots them as consumption',
    () => {
      const draft = exampleDraft(plant);
      const raw = exportRawReading(draft, 'end');
      const originalWorksheet = calculateDraft(draft).worksheetText;
      const manual = structuredClone(draft.utilities);
      const calibration = gasCalibration(plant);
      draft.gas.entries = calibration.gases.map(({ id }) => ({
        enabled: true,
        start: pairs[id][0],
        end: pairs[id][1],
        refills: [],
      }));
      const original = structuredClone(draft);
      const result = calculateDraft(draft);
      assert.equal(result.success, true);
      assert.equal(result.issues.filter((i) => i.code === 'GAS_STOCK_INCREASE').length, 4);
      assert.ok(
        result.issues
          .filter((i) => i.code === 'GAS_STOCK_INCREASE')
          .every((i) => i.level === 'WARNING' && i.target.kind === 'gas'),
      );
      const snapshot = reportSnapshot(draft);
      const graph = graphValues(snapshot, plant);
      for (const [i, gas] of calibration.gases.entries()) {
        const kg =
          convertGas(gas.id, pairs[gas.id][0], plant).kg -
          convertGas(gas.id, pairs[gas.id][1], plant).kg;
        assert.ok(kg < 0);
        near(result.gasResults[i].kg, kg);
        near(snapshot.output.gas[i].kg, kg);
        assert.equal(snapshot.output.gas[i].warnings[0].code, 'gasStockIncrease');
        assert.ok(
          snapshot.output.reportText.includes(
            ': +' + gasMassText(-kg) + ' Kg (measured stock increase)',
          ),
        );
        assert.equal(graph[(plant === 'JRE' ? 'u' : 'kg') + gas.utilityIndex], null);
      }
      assert.equal(result.worksheetText, originalWorksheet);
      assert.deepEqual(exportRawReading(draft, 'end'), raw);
      assert.deepEqual(draft, original);
      assert.deepEqual(draft.utilities, manual);
      // Going back to ordinary consumption restores numeric graph output; history itself is untouched.
      draft.gas.entries.forEach((e) => ([e.start, e.end] = [e.end, e.start]));
      const normal = reportSnapshot(draft);
      const normalGraph = graphValues(normal, plant);
      for (const gas of calibration.gases)
        assert.ok(normalGraph[(plant === 'JRE' ? 'u' : 'kg') + gas.utilityIndex] > 0);
      assert.ok(!normal.output.reportText.includes('(measured stock increase)'));
    },
  );
  test(plant + ' counts refills once while preserving increases before and after refill', () => {
    const entry = {
      enabled: true,
      start: point(50),
      end: point(90),
      refills: [{ before: point(51), after: point(80) }],
    };
    const mass = (n) => convertGas('LPG', point(n), plant).kg;
    const result = calculateGas('LPG', entry, plant);
    near(result.refillKg, mass(80) - mass(51));
    near(result.kg, mass(50) + mass(80) - mass(51) - mass(90));
    assert.deepEqual(result.errors, []);
    assert.deepEqual(
      result.warnings.map((w) => w.point),
      ['before0', 'end'],
    );
    entry.end = point(40);
    const consumed = calculateGas('LPG', entry, plant);
    assert.ok(consumed.kg > 0);
    assert.equal(consumed.warnings[0].point, 'before0');
    assert.ok(!gasUsageText(consumed.kg).startsWith('+'));
    entry.refills[0].before = point(40);
    assert.deepEqual(calculateGas('LPG', entry, plant).warnings, []);
  });
  test(
    plant + ' keeps missing, unavailable and reversed refill validation despite stock notices',
    () => {
      const draft = exampleDraft(plant);
      const e = (draft.gas.entries[0] = {
        enabled: true,
        start: point(50),
        end: point(51),
        refills: [],
      });
      e.refills = [{ before: point(55), after: point(54) }];
      assert.equal(calculateGas('LPG', e, plant).kg, null);
      assert.throws(() => reportSnapshot(draft), /INCOMPLETE_REPORT/);
      e.refills[0].after = point('');
      assert.throws(() => reportSnapshot(draft), /INCOMPLETE_REPORT/);
      e.refills = [];
      e.end = point(101);
      assert.throws(() => reportSnapshot(draft), /INCOMPLETE_REPORT/);
      e.end = point('-');
      const unavailable = reportSnapshot(draft);
      assert.equal(unavailable.output.gas[0].kg, null);
      assert.ok(!unavailable.output.reportText.includes('(measured stock increase)'));
      draft.gas.entries[3] = {
        enabled: true,
        start: point(550, 40),
        end: point(550, ''),
        refills: [],
      };
      assert.throws(() => reportSnapshot(draft), /INCOMPLETE_REPORT/);
    },
  );
}
test('gas display distinguishes stock gains from consumption and normalizes rounded zero', () => {
  assert.equal(gasUsageText(-150), '+150');
  assert.equal(gasUsageText(150), '150');
  for (const kg of [0, -0, -0.0000004, 0.0000004]) assert.equal(gasUsageText(kg), '0');
  for (const kg of [null, undefined, NaN, Infinity]) assert.equal(gasUsageText(kg), '-');
});

for (const plant of ['JRE', 'UNILAND'])
  test(
    plant + ' graphs preserve ordinary consumption when a stock notice repeats the utility label',
    () => {
      const draft = exampleDraft(plant);
      draft.gas.entries[0] = {
        enabled: true,
        start: point(50),
        end: point(40),
        refills: [{ before: point(51), after: point(80) }],
      };
      const snapshot = reportSnapshot(draft);
      assert.ok(snapshot.output.gas[0].kg > 0);
      assert.equal(snapshot.output.gas[0].warnings[0].point, 'before0');
      assert.ok(snapshot.output.reportText.includes('CHECK RAW DATA:'));
      const key = plant === 'JRE' ? 'u0' : 'kg0';
      assert.equal(
        graphValues(snapshot, plant)[key],
        Number(gasMassText(snapshot.output.gas[0].kg)),
      );
      // Actual duplicate measurement lines stay ambiguous, even if their numbers agree.
      const lines = snapshot.output.reportText.split('\n');
      const measured = lines.find((l) => l.includes('LPG: ') && l.includes(' Kg'));
      const duplicate = structuredClone(snapshot);
      duplicate.output.reportText = [measured, ...lines].join('\n');
      assert.equal(graphValues(duplicate, plant)[key], null);
    },
  );

// uniland gas
{
  const plant = 'UNILAND';
  const point = (reading, temperature = '') => ({
    reading: String(reading),
    temperature: String(temperature),
  });
  const entry = () => ({ enabled: true, start: point(60), end: point(40), refills: [] });
  const near = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} vs ${expected}`);

  test('UNILAND calibration matches reviewed workbook columns and reproduces every source node', () => {
    // Digests of numeric columns extracted independently from workbook XML, not calculator samples.
    const hashes = {
      LPG: 'dc924543a3ca8a0aa11b63a8106dd3e764f2c93acadcb306afe9ec666738a92b',
      O2: 'df988c7dad6bfb3b4dc2a8ea1d2520f56b7616fc5e4f6a41243c9061a5fb54ef',
      N2: '7011cdc43ff2380e8100535be8c7f302a9a10cb83a69d3b0ef2ac1520fd06e3f',
      R32: '0a3fce80fc958ec50129cf00ecd9c91a2648f9b01670071569ac19927a90b94d',
    };
    for (const [id, rows] of Object.entries(gasCalibration(plant).tables)) {
      assert.equal(createHash('sha256').update(JSON.stringify(rows)).digest('hex'), hashes[id]);
      for (const row of rows)
        if (id === 'R32')
          R32_TEMPERATURES.forEach((t, i) =>
            near(convertGas(id, point(row[0], t), plant).kg, row[i + 1]),
          );
        else near(convertGas(id, point(row[0]), plant).kg, row[1]);
    }
    near(convertGas('LPG', point('52,5'), plant).kg, 4972.06);
    near(convertGas('O2', point(1378.1), plant).kg, 4117.605);
    near(convertGas('N2', point(1378.1), plant).kg, 4313.0745);
    near(convertGas('R32', point(587, '33,5'), plant).kg, 1617.0336);
    assert.equal(convertGas('O2', point(4320), plant).kg, 13640.07);
    assert.equal(convertGas('O2', point(4320), 'JRE').error, 'gasRange');
    assert.notEqual(
      convertGas('LPG', point(52.5), plant).kg,
      convertGas('LPG', point(52.5), 'JRE').kg,
    );
  });

  test('UNILAND respects source bounds, decimal inputs, missing observations and refill ordering', () => {
    for (const gas of gasCalibration(plant).gases) {
      for (const raw of ['', '1e2', '1,2.3', 'NaN', '10 kg', 0, gas.min - 0.1, gas.max + 0.1])
        assert.ok(convertGas(gas.id, point(raw, 30), plant).error);
      assert.equal(convertGas(gas.id, point('-'), plant).unavailable, true);
    }
    for (const t of ['', '-20.1', '50.1', '33.1234567'])
      assert.equal(convertGas('R32', point(500, t), plant).error, 'gasTemperature');
    const e = entry();
    e.refills = [
      { before: point(50), after: point(80) },
      { before: point(60), after: point(90) },
    ];
    const mass = (n) => convertGas('LPG', point(n), plant).kg;
    near(
      calculateGas('LPG', e, plant).kg,
      mass(60) + mass(80) - mass(50) + mass(90) - mass(60) - mass(40),
    );
    e.refills[1].after = point(40);
    assert.equal(calculateGas('LPG', e, plant).kg, null);
    e.refills[1].after = point('');
    assert.ok(calculateGas('LPG', e, plant).errors.length);
    e.refills[1].after = point('-');
    assert.equal(calculateGas('LPG', e, plant).unavailable, true);
    const thermal = {
      enabled: true,
      start: point(600, 30),
      end: point(550, 33.5),
      refills: [{ before: point(550, 35), after: point(650, 40) }],
    };
    const r = calculateGas('R32', thermal, plant);
    const kg = (p) => convertGas('R32', p, plant).kg;
    near(
      r.kg,
      kg(thermal.start) +
        kg(thermal.refills[0].after) -
        kg(thermal.refills[0].before) -
        kg(thermal.end),
    );
  });

  test('legacy UNILAND manual units stay intact; enabled tank gas maps to the correct utility in kg', () => {
    const draft = exampleDraft(plant);
    delete draft.gas;
    draft.utilities.forEach((u, i) => {
      u.value = String(i + 1);
      u.note = '';
    });
    const old = calculateDraft(draft).reportSectionText;
    const drafts = { JRE: exampleDraft('JRE'), UNILAND: draft };
    const restored = restoreDrafts(JSON.stringify({ version: 4, drafts })).UNILAND;
    assert.equal(calculateDraft(restored).reportSectionText, old);
    assert.ok(restored.gas.entries.every((e) => !e.enabled));
    const raw = exportRawReading(restored, 'end');
    const template = formatBlankReadingTemplate(plant);
    const utilities = structuredClone(restored.utilities);
    restored.gas.entries = [
      entry(),
      { ...entry(), start: point(1010), end: point(1000) },
      { ...entry(), start: point(1010), end: point(1000) },
      { ...entry(), start: point(587, 33.5), end: point(550, 33.5) },
    ];
    const snapshot = reportSnapshot(restored);
    assert.match(snapshot.output.reportText, /LPG: 1894.11 Kg/);
    assert.match(snapshot.output.reportText, /Oxygen: 34.5 Kg/);
    assert.match(snapshot.output.reportText, /Nitrogen: 34.44 Kg/);
    assert.match(snapshot.output.reportText, /R32: 154.2086 Kg/);
    assert.match(snapshot.output.reportText, /Air Compressor: 2 Nm3/);
    assert.match(snapshot.output.reportText, /Water: 5 m³/);
    assert.match(snapshot.output.reportText, /R454B: 7/);
    assert.deepEqual(restored.utilities, utilities);
    assert.deepEqual(exportRawReading(restored, 'end'), raw);
    assert.equal(formatBlankReadingTemplate(plant), template);
    restored.gas.entries.forEach((e) => {
      e.enabled = false;
    });
    assert.equal(calculateDraft(restored).reportSectionText, old);
  });

  test('UNILAND gas drafts preserve incomplete input and move observations by date with next-day validation', () => {
    const draft = exampleDraft(plant);
    draft.gas.entries[3] = {
      ...entry(),
      start: point('587', '33,5'),
      end: point('550', ''),
      refills: [{ before: point(''), after: point('') }],
    };
    const drafts = { JRE: exampleDraft('JRE'), UNILAND: draft };
    const restored = restoreDrafts(JSON.stringify({ version: 4, drafts })).UNILAND;
    assert.deepEqual(restored.gas, draft.gas);
    assert.throws(() => nextDayDraft(restored), /temperature/);
    const moved = changeDraftPeriod(restored, draft.endDate, '2026-10-10');
    assert.deepEqual(moved.gas.entries[3].start, point('550', ''));
    assert.deepEqual(moved.gas.entries[3].end, point(''));
    assert.deepEqual(moved.gas.entries[3].refills, []);
    assert.deepEqual(changeDraftPeriod(moved, draft.startDate, draft.endDate, restored), restored);
    restored.gas.entries[3].end.temperature = '33.5';
    const next = nextDayDraft(restored);
    assert.deepEqual(next.gas.entries[3].start, point('550', '33.5'));
    assert.deepEqual(next.gas.entries[3].refills, []);
    assert.deepEqual(
      next.utilities.map((u) => u.value),
      Array(7).fill(''),
    );
  });

  test('UNILAND snapshots reject cross-factory calibration and ignore forged masses', () => {
    const draft = exampleDraft(plant);
    draft.gas.entries[0] = { ...entry(), kg: 999999 };
    const saved = reportSnapshot(draft);
    near(saved.output.gas[0].kg, 1894.11);
    assert.equal(saved.output.gas[0].calibration, 'uniland-2026-10-v1');
    assert.equal(saved.draft.gas.entries[0].kg, undefined);
    assert.throws(() => restoreGasDraft(createGasDraft('JRE'), plant));
    assert.throws(() => restoreGasDraft(draft.gas, 'JRE'));
    draft.gas.entries[0].end.reading = '';
    assert.throws(() => reportSnapshot(draft), /INCOMPLETE_REPORT/);
    draft.gas.version = gasCalibration('JRE').version;
    assert.throws(() => reportSnapshot(draft), /INVALID_REPORT/);
    assert.equal(calculateDraft(draft).success, false);
  });

  test('UNILAND gas graphs separate kilograms from historical raw-unit utilities without recalculation', () => {
    const draft = exampleDraft(plant);
    draft.utilities[0] = { value: '123', note: '' };
    const old = reportSnapshot(draft);
    draft.gas.entries[0] = entry();
    const current = reportSnapshot(draft);
    const legacy = graphValues(old, plant),
      fresh = graphValues(current, plant);
    assert.equal(legacy.u0, 123);
    assert.equal(legacy.kg0, null);
    assert.equal(fresh.u0, null);
    near(fresh.kg0, 1894.11);
    current.output.reportText = current.output.reportText.replace('1894.11 Kg', '42 Kg');
    assert.equal(graphValues(current, plant).kg0, 42);
    const rows = [legacy, fresh].map((values, i) => ({
      values,
      startDate: `2026-09-0${i + 1}`,
      endDate: `2026-09-0${i + 2}`,
      days: 1,
    }));
    assert.equal(graphSegments(rows, 'kg0')[0].length, 1);
    assert.equal(graphSegments(rows, 'u0')[0].length, 1);
  });
}
