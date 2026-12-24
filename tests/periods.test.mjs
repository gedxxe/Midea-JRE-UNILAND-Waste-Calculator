import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDraft,
  createWorkingHoursDraft,
  calculateDraft,
  generateFullIndonesiaReport,
  createNightShiftDraft,
  selectReport,
  combineReportSelections,
  REPORT_OPTIONS,
} from '../engine.js';
import {
  changeDraftPeriod,
  restoreDrafts,
  restoreWorkspace,
  emptyWorkingHours,
  nextDayDraft,
  useDailyMorning,
  createDraftBackup,
  restoreDraftBackup,
} from '../storage.js';
import {
  formatReadingColumn,
  exportRawReading,
  formatBlankReadingTemplate,
} from '../raw-export.js';
import { parseReading } from '../importer.js';
import { utilityPeriods } from './fixtures/shift-utilities.mjs';
import { exampleDraft } from '../examples.js';
import { reportSnapshot } from '../server/report-data.js';
import { graphRecords, graphSegments, graphValues } from '../graph-data.js';
import { graphPeriodLabel } from '../graph-presentation.js';
import { workMinutes, reportLinkKey } from '../reading-period.js';
import {
  emptyNightShifts,
  changeShiftPair,
  nextShiftPair,
  syncShiftReading,
  reconcileShiftPair,
  seedElectricity,
  shareElectricityEdits,
  seedUtilityReadings,
  shareUtilityEdits,
  utilityConflicts,
  refillConflicts,
  electricityConflicts,
  columnEdits,
} from '../observations.js';

const changeDay = (day, date, startTime, endTime, ...origin) =>
  changeShiftPair(
    day,
    createNightShiftDraft(day.plantKey, day.startDate, day.endTime),
    'workingHours',
    date,
    startTime,
    endTime,
    origin,
  ).day;
import { reportPeriods } from './fixtures/report-periods.mjs';

function filled(plant) {
  const d = createDraft(plant, '2026-10-03', '2026-10-04');
  d.rows.forEach((r) => {
    r.start.fill('100,000001');
    r.end.fill('125.000002');
    r.inactive = true;
  });
  d.utilities[0] = { value: '99', note: 'previous period' };
  return d;
}

test('period changes carry only matching dates for both factories, without mutating the source', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const d = filled(plant),
      before = structuredClone(d);
    const next = changeDraftPeriod(d, '2026-10-04', '2026-10-05');
    next.rows.forEach((r, i) => {
      assert.deepEqual(r.start, d.rows[i].end);
      assert.ok(r.end.every((v) => v === (plant === 'JRE' && i === 31 ? '0' : '')));
      assert.equal(r.inactive, false);
    });
    assert.ok(next.utilities.every((u) => u.value === '' && u.note === ''));
    assert.deepEqual(d, before);
    const gap = changeDraftPeriod(d, '2026-10-05', '2026-10-06');
    assert.ok(
      gap.rows.every((r, i) =>
        [...r.start, ...r.end].every((v) => v === (plant === 'JRE' && i === 31 ? '0' : '')),
      ),
    );
    const drafts = { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND'), [plant]: next };
    assert.deepEqual(restoreDrafts(JSON.stringify({ version: 4, drafts }))[plant].rows, next.rows);
  }
});

test('either date-edit order retains the matching endpoint, and restoring the original period restores utilities', () => {
  const d = filled('JRE');
  for (const [start, end] of [
    ['2026-10-04', '2026-10-04'],
    ['2026-10-03', '2026-10-05'],
  ]) {
    const intermediate = changeDraftPeriod(d, start, end);
    const next = changeDraftPeriod(intermediate, '2026-10-04', '2026-10-05', d);
    assert.deepEqual(
      next.rows.map((r) => r.start),
      d.rows.map((r) => r.end),
    );
    assert.ok(next.rows.every((r, i) => r.end.every((v) => v === (i === 31 ? '0' : ''))));
    assert.deepEqual(changeDraftPeriod(next, d.startDate, d.endDate, d), d);
  }
  assert.deepEqual(changeDraftPeriod(d, d.startDate, d.endDate), d);
  const undated = createDraft('JRE');
  undated.rows[0].start[0] = '1';
  assert.equal(changeDraftPeriod(undated, '2026-10-04', '2026-10-05').rows[0].start[0], '1');
});

test('gas observations and temperatures follow endpoints but refills never move to another period', () => {
  const d = filled('JRE');
  d.gas.entries[3] = {
    enabled: true,
    start: { reading: '600', temperature: '33,5' },
    end: { reading: '500', temperature: '34' },
    refills: [
      {
        before: { reading: '550', temperature: '33' },
        after: { reading: '590', temperature: '34' },
      },
    ],
  };
  const next = changeDraftPeriod(d, '2026-10-04', '2026-10-05');
  assert.deepEqual(next.gas.entries[3], {
    enabled: true,
    start: { reading: '500', temperature: '34' },
    end: { reading: '', temperature: '', unit: 'kg' },
    refills: [],
  });
  const longer = changeDraftPeriod(d, d.startDate, '2026-10-06');
  assert.deepEqual(longer.gas.entries[3].start, d.gas.entries[3].start);
  assert.deepEqual(longer.gas.entries[3].refills, []);
});

for (const plant of ['JRE', 'UNILAND'])
  test(`${plant} carries the original End when editing Start first, then retains it in either date order`, () => {
    const [origin] = utilityPeriods(plant);
    if (plant === 'JRE') {
      origin.airCompressor = { start: '50.00', end: '62,125' };
      origin.additionalReadings = Array.from({ length: 4 }, (_, i) => ({
        start: String(100 + i),
        end: String(120.5 + i),
      }));
    }
    const nextDate = '2026-09-18';
    const expectStart = (draft) => {
      assert.equal(draft.rows[0].start[0], origin.rows[0].end[0]);
      assert.equal(draft.water.start, origin.water.end);
      assert.deepEqual(draft.gas.entries[3].start, origin.gas.entries[3].end);
      assert.equal(draft.airCompressor?.start, origin.airCompressor?.end);
      assert.deepEqual(
        draft.additionalReadings?.map((point) => point.start),
        origin.additionalReadings?.map((point) => point.end),
      );
    };
    const coincident = changeDraftPeriod(origin, origin.endDate, origin.endDate, origin);
    expectStart(coincident);
    assert.equal(coincident.rows[0].end[0], origin.rows[0].end[0]);
    assert.notEqual(coincident.gas.entries[3].start, coincident.gas.entries[3].end);
    const endFirst = changeDraftPeriod(origin, origin.startDate, nextDate, origin);
    for (const intermediate of [coincident, endFirst]) {
      const final = changeDraftPeriod(intermediate, origin.endDate, nextDate, origin);
      expectStart(final);
      assert.equal(final.rows[0].end[0], '');
      assert.equal(final.water.end, '');
      assert.equal(final.gas.entries[3].end.reading, '');
      assert.equal(final.airCompressor?.end, origin.airCompressor && '');
      assert.ok(final.additionalReadings?.every((point) => point.end === '') ?? true);
    }
    // A reading edit ends the date-edit sequence and makes the current draft the origin.
    coincident.rows[0].start[0] = '';
    coincident.gas.entries[3].start = { ...coincident.gas.entries[3].start, reading: '' };
    const edited = changeDraftPeriod(coincident, origin.endDate, nextDate);
    assert.equal(edited.rows[0].start[0], '');
    assert.equal(edited.gas.entries[3].start.reading, '');
    assert.equal(coincident.rows[0].end[0], origin.rows[0].end[0]);
    assert.deepEqual(coincident.gas.entries[3].end, origin.gas.entries[3].end);
  });

test('import editor accepts partial columns without making blank cells exportable or supplied', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const d = filled(plant);
    assert.equal(formatReadingColumn(d, 'start').text, exportRawReading(d, 'start').text);
    d.rows[0].end[0] = '';
    const result = formatReadingColumn(d, 'end');
    assert.ok(result.text.includes('04/10/2026\n\n1. Total: '));
    assert.ok(result.issues.some((i) => i.code === 'EMPTY'));
    assert.equal(exportRawReading(d, 'end').text, '');
    const parsed = parseReading(result.text, plant);
    assert.equal(parsed.success, true);
    assert.equal(parsed.suppliedMeters[0][0], false);
    assert.equal(parsed.values[0][0], '');
  }
});

const owner = 'b89c2b90-bbee-4a90-bd68-a0e9fc761352';
function work(plant = 'JRE') {
  const sample = exampleDraft(plant);
  return { ...createWorkingHoursDraft(plant, sample.startDate), rows: sample.rows };
}
const workspace = () => ({
  version: 4,
  drafts: { JRE: exampleDraft('JRE'), UNILAND: exampleDraft('UNILAND') },
  workingHours: emptyWorkingHours(),
});

test('both work modes use unchanged electricity factors, Structural, worksheet and gap rules', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const daily = calculateDraft(exampleDraft(plant)),
      draft = work(plant),
      result = calculateDraft(draft);
    assert.equal(result.success, true);
    assert.deepEqual(result.calculatedRows, daily.calculatedRows);
    assert.equal(result.gapKWh, daily.gapKWh);
    assert.deepEqual(result.worksheet, daily.worksheet);
    assert.equal(workMinutes(draft), 540);
    assert.match(result.mainText.split('\n')[0], /AFTER PRODUCTION.*08:00 to .*17:00 WIB/);
    assert.doesNotMatch(result.mainText, /24 HOURS|^\* LPG:|^\* Water:/m);
    const snapshot = reportSnapshot(draft);
    assert.equal(snapshot.draft.endDate, snapshot.draft.startDate);
    assert.equal(snapshot.draft.endTime, '17:00');
    assert.equal(snapshot.output.reportText, result.reportSectionText);
  }
});

test('work periods reject overnight, mismatched dates, unknown modes, malformed times and invalid gas observations', () => {
  for (const changes of [
    { endTime: '' },
    { endTime: '25:00' },
    { endTime: '08:00' },
    { endTime: '07:00' },
    { startTime: '08:00:01' },
    { endDate: '2026-09-17' },
    { periodKind: 'shift' },
  ])
    assert.equal(calculateDraft({ ...work(), ...changes }).success, false);
  const d = work();
  d.utilities[0].value = '5';
  assert.match(reportSnapshot(d).output.reportText, /LPG: 5/);
  d.utilities[0].value = '';
  d.water = { start: '10', end: '20' };
  assert.equal(calculateDraft(d).success, true);
  assert.match(calculateDraft(d).mainText, /Water: 10 m³/);
  delete d.water;
  d.gas.entries[0].enabled = true;
  assert.equal(calculateDraft(d).success, false);
  const jre = calculateDraft(work()),
    uniland = calculateDraft(work('UNILAND'));
  assert.match(generateFullIndonesiaReport(jre, uniland), /AFTER PRODUCTION/);
  assert.throws(
    () => generateFullIndonesiaReport(jre, calculateDraft(exampleDraft('UNILAND'))),
    /must match/,
  );
  const changed = work('UNILAND');
  changed.endTime = '17:15';
  assert.throws(() => generateFullIndonesiaReport(jre, calculateDraft(changed)), /must match/);
});

test('date and time changes never relabel readings and Undo origin supports consecutive corrections', () => {
  const d = work();
  d.additionalReadings = [
    { start: '10', end: '12' },
    ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
  ];
  const next = changeDay(d, d.startDate, '08:00', '17:15');
  assert.deepEqual(next.rows[0].start, d.rows[0].start);
  assert.deepEqual(next.rows[0].end, ['']);
  assert.equal(next.additionalReadings[0].end, '');
  const corrected = changeDay(next, d.startDate, '08:00', '17:00', d);
  assert.deepEqual(corrected.rows, d.rows);
  assert.deepEqual(corrected.additionalReadings, d.additionalReadings);
  const tomorrow = nextDayDraft(d);
  assert.equal(tomorrow.startDate, '2026-09-17');
  assert.equal(tomorrow.startTime, '08:00');
  assert.equal(tomorrow.endTime, '17:00');
  assert.ok(
    tomorrow.rows.every((r, i) => [...r.start, ...r.end].every((v) => v === (i === 31 ? '0' : ''))),
  );
  assert.deepEqual(changeDay(d, '2026-09-17', '08:00', '17:00').rows, tomorrow.rows);
});

test('explicit morning copy uses matching daily 08:00 observations only and leaves evening/gas untouched', () => {
  const daily = exampleDraft('JRE'),
    d = work();
  d.importIssues = [
    {
      code: 'RATIO_MISMATCH',
      rowIndex: 0,
      meterIndex: 0,
      inputRatio: 7,
      message: 'Synthetic ratio mismatch',
    },
  ];
  daily.importIssues = [
    {
      code: 'RATIO_MISMATCH',
      rowIndex: 0,
      meterIndex: 0,
      inputRatio: 8,
      message: 'Synthetic ratio mismatch',
    },
  ];
  d.startDate = d.endDate = daily.endDate;
  const before = JSON.stringify(daily);
  const copied = useDailyMorning(d, daily);
  assert.deepEqual(
    copied.importIssues.map((i) => i.inputRatio),
    [7, 8],
  );
  assert.deepEqual(copied.rows[0].start, daily.rows[0].end);
  assert.deepEqual(copied.rows[0].end, d.rows[0].end);
  assert.equal(JSON.stringify(daily), before);
  assert.throws(
    () => useDailyMorning({ ...d, startTime: '08:15' }, daily),
    /workMorningUnavailable/,
  );
  assert.throws(
    () => useDailyMorning({ ...d, startDate: '2026-09-18' }, daily),
    /workMorningUnavailable/,
  );
});

test('incomplete work observations, daily drafts and all report references round trip independently', () => {
  const input = workspace();
  input.workingHours.JRE = work();
  input.workingHours.JRE.endTime = '';
  input.workingHours.JRE.rows[0].end[0] = '';
  input.reportLinks = {
    JREWork: { id: owner, revision: 1, startDate: '2026-09-16', endDate: '2026-09-16' },
  };
  const restored = restoreWorkspace(JSON.stringify(input));
  assert.deepEqual(restored.workingHours.JRE.rows, input.workingHours.JRE.rows);
  assert.equal(restored.workingHours.JRE.endTime, '');
  assert.deepEqual(restored.reportLinks, input.reportLinks);
  const backup = restoreDraftBackup(createDraftBackup(input, owner), owner);
  assert.deepEqual(backup.workingHours, restored.workingHours);
  assert.deepEqual(backup.reportLinks, {});
  delete input.workingHours;
  const legacy = restoreWorkspace(JSON.stringify(input));
  const oldBackup = JSON.parse(createDraftBackup(input, owner));
  oldBackup.version = 1;
  assert.equal(restoreDraftBackup(JSON.stringify(oldBackup), owner).workingHours, undefined);
  assert.equal(legacy.workingHours, undefined);
  assert.deepEqual(restoreDrafts(JSON.stringify(input)), legacy.drafts);
  input.drafts.JRE = work();
  assert.throws(() => restoreWorkspace(JSON.stringify(input)), /Daily drafts/);
});

test('time-tagged raw export round trips exactly; invalid or duplicate times fail atomically', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const d = work(plant);
    for (const side of ['start', 'end']) {
      const raw = exportRawReading(d, side);
      assert.equal(raw.issues.length, 0);
      const parsed = parseReading(raw.text, plant);
      assert.equal(parsed.success, true);
      assert.equal(parsed.time, d[side + 'Time']);
      assert.deepEqual(
        parsed.values,
        d.rows.map((row) => row[side]),
      );
      assert.equal(
        parseReading(
          raw.text.replace('Reading time:', 'Reading time: 99:99 WIB\nReading time:'),
          plant,
        ).success,
        false,
      );
    }
    d.endTime = '';
    assert.equal(exportRawReading(d).text, '');
    const blank = formatBlankReadingTemplate(plant, true);
    assert.match(blank, /Reading time: HH:MM WIB/);
    assert.doesNotMatch(blank, /17:00|08:00/);
  }
});

test('work graph points keep actual timestamps without averaging or inventing overnight energy', () => {
  const records = graphRecords(
    [16, 17, 19].map((day) => {
      const d = work();
      d.startDate = d.endDate = '2026-09-' + day;
      d.endTime = '17:15';
      const snapshot = reportSnapshot(d);
      snapshot.period = { kind: 'workingHours', startTime: d.startTime, endTime: d.endTime };
      return {
        id: String(day),
        revision: 1,
        start_date: d.startDate,
        end_date: d.endDate,
        snapshot,
      };
    }),
    'JRE',
  );
  assert.equal(records[0].minutes, 555);
  assert.equal(records[0].values.r0, 3000);
  assert.match(graphPeriodLabel(records[0], 'en'), /08:00 → 17:15 WIB \(9.25 hours\)/);
  assert.equal(records[0].readingEndDate, '2026-09-16');
  assert.deepEqual(
    graphSegments(records, 'r0').map((s) => s.length),
    [2, 1],
  );
});

for (const plant of ['JRE', 'UNILAND'])
  for (const [mode, make] of [
    ['daily', createDraft],
    ['workingHours', createWorkingHoursDraft],
    ['nightShift', createNightShiftDraft],
  ])
    test(`${plant} ${mode} keeps coincident electricity columns independent`, () => {
      const date = '2026-09-16';
      const draft = make(plant, date, mode === 'daily' ? date : '08:00');
      draft.endDate = date;
      if (mode !== 'daily') draft.endTime = draft.startTime;
      draft.rows[0].end[0] = '123.400';
      const fields = [{ ri: 0, mi: 0, side: 'start' }];
      for (const value of ['', '100.200']) {
        draft.rows[0].start[0] = value;
        const [shared] = shareElectricityEdits([draft], mode, fields);
        assert.deepEqual(shared.rows[0], draft.rows[0]);
        assert.deepEqual(seedElectricity([shared])[0].rows[0], draft.rows[0]);
      }
    });

test('temporarily equal shift times do not copy electricity into both columns or hide the original reading', () => {
  const { day, night } = pair('UNILAND');
  const temporary = changeShiftPair(day, night, 'workingHours', day.startDate, '17:00', '17:00');
  assert.equal(temporary.day.rows[0].start[0], '');
  assert.equal(temporary.day.rows[0].end[0], day.rows[0].end[0]);
  const corrected = changeShiftPair(
    temporary.day,
    temporary.night,
    'workingHours',
    day.startDate,
    '16:00',
    '17:00',
    [day, night],
  );
  assert.equal(corrected.day.rows[0].end[0], day.rows[0].end[0]);
});
function pair(plant = 'JRE') {
  const day = {
    ...createWorkingHoursDraft(plant, '2026-09-16'),
    rows: structuredClone(exampleDraft(plant).rows),
  };
  const night = syncShiftReading(day, createNightShiftDraft(plant, day.startDate));
  night.rows.forEach((r, i) => {
    r.end = r.start.map((v) => String(Number(v) + 10));
    r.inactive = day.rows[i].inactive;
  });
  return { day, night };
}

for (const plant of ['JRE', 'UNILAND'])
  for (const kind of ['workingHours', 'nightShift'])
    test(`${plant} ${kind} carries a uniquely observed End into Start in either edit order`, () => {
      const [, day, night] = utilityPeriods(plant);
      if (plant === 'JRE') {
        day.airCompressor = { start: '45.00', end: '50.50' };
        night.airCompressor = { start: '50.50', end: '61,125' };
        day.additionalReadings = Array.from({ length: 4 }, (_, i) => ({
          start: String(100 + i),
          end: String(120.5 + i),
        }));
        night.additionalReadings = day.additionalReadings.map((point, i) => ({
          start: point.end,
          end: String(140.5 + i),
        }));
      }
      const isNight = kind === 'nightShift';
      const previous = isNight ? night : day;
      const finalDate = isNight ? night.endDate : day.startDate;
      const start = previous.endTime;
      const end = isNight ? '07:30' : '21:00';
      const move = (pair, date, first, last) =>
        changeShiftPair(pair.day, pair.night, kind, date, first, last, [day, night]);
      const earlier = { day, night };
      for (const intermediate of [
        move(earlier, previous.startDate, start, previous.endTime),
        move(earlier, finalDate, previous.startTime, end),
      ]) {
        const moved = move(intermediate, finalDate, start, end);
        const draft = isNight ? moved.night : moved.day;
        assert.equal(draft.rows[0].start[0], previous.rows[0].end[0]);
        assert.equal(draft.rows[0].end[0], '');
        assert.deepEqual(draft.water, { start: previous.water.end, end: '' });
        assert.deepEqual(draft.gas.entries[3].start, previous.gas.entries[3].end);
        assert.equal(draft.gas.entries[3].end.reading, '');
        assert.deepEqual(
          draft.airCompressor,
          previous.airCompressor && { start: previous.airCompressor.end, end: '' },
        );
        assert.deepEqual(
          draft.additionalReadings,
          previous.additionalReadings?.map((point) => ({ start: point.end, end: '' })),
        );
      }
    });
test('Day and Night subtract real cumulative readings and retain the start date, units and utilities boundary', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const { day, night } = pair(plant),
      d = calculateDraft(day),
      n = calculateDraft(night);
    assert.equal(d.success, true);
    assert.equal(n.success, true);
    assert.equal(workMinutes(day), 540);
    assert.equal(workMinutes(night), 900);
    assert.equal(n.reportDate, '2026-09-16');
    assert.match(n.mainText.split('\n')[0], /NIGHT SHIFT.*2026-09-16 17:00 to 2026-09-17 08:00/);
    assert.equal(n.totalDirectEnergy, plant === 'JRE' ? 10 : 32);
    assert.equal(reportSnapshot(night).output.reportText, n.reportSectionText);
    assert.doesNotMatch(n.mainText, /^\* LPG:|^\* Water:|24 HOURS/m);
    assert.notEqual(reportLinkKey(day), reportLinkKey(night));
    const noDelta = structuredClone(night);
    noDelta.rows[0].end = [...noDelta.rows[0].start];
    assert.equal(calculateDraft(noDelta).totalDirectEnergy, 0);
    for (const changes of [
      { endDate: night.startDate },
      { endTime: '17:00' },
      { startTime: '' },
      { endDate: '2026-09-18' },
    ])
      assert.equal(calculateDraft({ ...night, ...changes }).success, false);
    night.water = { start: '1', end: '2' };
    assert.equal(calculateDraft(night).success, true);
    assert.match(calculateDraft(night).mainText, /Water: 1 m³/);
  }
});
test('shared evening and JRE additional readings update in both directions without copying period confirmations', () => {
  let { day, night } = pair();
  day.additionalReadings = Array.from({ length: 4 }, () => ({ start: '1', end: '2' }));
  night = syncShiftReading(day, night);
  assert.equal(night.additionalReadings[0].start, '2');
  night.rows[0].start[0] = '123.';
  night.additionalReadings[0].start = '3';
  night.rows[11].inactive = true;
  const updated = syncShiftReading(night, day);
  assert.equal(updated.rows[0].end[0], '123.');
  assert.equal(updated.additionalReadings[0].end, '3');
  assert.equal(updated.rows[11].inactive, day.rows[11].inactive);
  assert.deepEqual(updated.rows[0].start, day.rows[0].start);
  const foreign = { ...night, startDate: '2026-09-18', endDate: '2026-09-19' };
  assert.deepEqual(syncShiftReading(foreign, day), day);
});
test('paired date/time edits and Next day retain only exact timestamp matches including next-morning T readings', () => {
  const { day, night } = pair();
  night.additionalReadings = Array.from({ length: 4 }, () => ({ start: '2', end: '5' }));
  const next = nextShiftPair(day, night);
  assert.equal(next.day.startDate, '2026-09-17');
  assert.equal(next.night.endDate, '2026-09-18');
  assert.deepEqual(next.day.rows[0].start, night.rows[0].end);
  assert.equal(next.day.additionalReadings[0].start, '5');
  assert.equal(next.day.rows[0].end[0], '');
  assert.equal(next.night.rows[0].start[0], '');
  assert.equal(next.night.rows[0].end[0], '');
  const moved = changeShiftPair(day, night, 'nightShift', day.startDate, '17:15', '08:00');
  assert.equal(moved.day.endTime, '17:15');
  assert.equal(moved.day.rows[0].end[0], '');
  assert.equal(moved.night.rows[0].start[0], '');
  assert.deepEqual(moved.night.rows[0].end, night.rows[0].end);
  const undone = changeShiftPair(
    moved.day,
    moved.night,
    'nightShift',
    day.startDate,
    '17:00',
    '08:00',
    [day, night],
  );
  assert.deepEqual(undone.day.rows, day.rows);
  assert.deepEqual(undone.night.rows, night.rows);
});
test('workspace and private backup preserve all three modes, partials and shared conflicts atomically', () => {
  const p = pair(),
    w = {
      version: 4,
      drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
      workingHours: emptyWorkingHours(),
      nightShifts: emptyNightShifts(),
    };
  w.workingHours.JRE = p.day;
  w.nightShifts.JRE = p.night;
  w.nightShifts.JRE.rows[0].end[0] = '123.';
  const restored = restoreWorkspace(JSON.stringify(w));
  assert.deepEqual(restored.nightShifts.JRE.rows, w.nightShifts.JRE.rows);
  assert.deepEqual(
    restoreDraftBackup(createDraftBackup(w, owner), owner).nightShifts,
    restored.nightShifts,
  );
  const old = structuredClone(w);
  delete old.nightShifts;
  assert.equal(restoreWorkspace(JSON.stringify(old)).nightShifts, undefined);
  const before = JSON.stringify(w);
  w.nightShifts.JRE.rows[0].start[0] = '999';
  assert.throws(() => restoreWorkspace(JSON.stringify(w)), /shiftConflict/);
  assert.notEqual(JSON.stringify(w), before);
  const missing = pair();
  missing.night.rows[0].start[0] = '';
  assert.deepEqual(
    reconcileShiftPair(missing.day, missing.night).night.rows[0].start,
    missing.day.rows[0].end,
  );
  missing.night.rows[0].start[0] = missing.day.rows[0].end[0] + '.0';
  assert.doesNotThrow(() => reconcileShiftPair(missing.day, missing.night));
});
test('Night raw columns retain actual dates and optional date labels never guess a reading time', () => {
  const { night } = pair();
  for (const side of ['start', 'end']) {
    const raw = exportRawReading(night, side),
      parsed = parseReading(raw.text, 'JRE');
    assert.equal(parsed.success, true);
    assert.equal(parsed.date, night[side + 'Date']);
    assert.equal(parsed.time, night[side + 'Time']);
    for (const label of [' (Morning)', ' (Afternoon)', ' ( Sore/night shift )', ' day shift']) {
      const plain = raw.text
        .replace(/^Reading time:.*\n/m, '')
        .replace(/16\/09\/2026|17\/09\/2026/, (x) => x + label);
      const result = parseReading(plain, 'JRE');
      assert.equal(result.success, true);
      assert.equal(result.time, undefined);
    }
  }
});
test('Night graphs use immutable saved output and real next-date reading time without daily utility series', () => {
  const { night } = pair('UNILAND'),
    snapshot = reportSnapshot(night);
  snapshot.period = { kind: 'nightShift', startTime: night.startTime, endTime: night.endTime };
  const [r] = graphRecords(
    [
      {
        id: 'synthetic',
        revision: 1,
        start_date: night.startDate,
        end_date: night.endDate,
        snapshot,
      },
    ],
    'UNILAND',
  );
  assert.equal(r.periodKind, 'nightShift');
  assert.equal(r.readingEndDate, '2026-09-17');
  assert.equal(r.minutes, 900);
  assert.equal(r.values.r0, 32000);
  assert.match(graphPeriodLabel(r, 'en'), /2026-09-17 08:00 WIB \(15 hours\)/);
  night.rows[0].end[0] = '999999';
  assert.equal(r.values.r0, 32000);
});

test('shared observation identity includes the factory and cannot transfer between plants', () => {
  const jre = pair('JRE'),
    uniland = pair('UNILAND');
  assert.deepEqual(syncShiftReading(jre.day, uniland.night), uniland.night);
  assert.throws(
    () => changeShiftPair(jre.day, uniland.night, 'workingHours', '2026-09-16', '08:00', '17:00'),
    /factories must match/,
  );
});

const choices = { daily: 1, dailyAfter: 2, all: 3, after: 1, night: 1 };

test('coincident shift boundaries do not copy or clear cumulative Water and Air Compressor fields', () => {
  const periods = utilityPeriods();
  const day = periods[1];
  day.airCompressor = { start: '10.00', end: '25.00' };
  const coincident = changeDay(day, day.startDate, day.startTime, day.startTime);
  assert.deepEqual(coincident.water, { start: '1000', end: '' });
  assert.deepEqual(coincident.airCompressor, { start: '10.00', end: '' });

  const draft = { ...day, endTime: day.startTime };
  const drafts = [periods[0], draft, periods[2]];
  for (const field of ['water', 'airCompressor']) {
    draft[field] = { ...draft[field], start: '' };
    const shared = shareUtilityEdits(drafts, 'workingHours', [{ kind: field, side: 'start' }]);
    assert.deepEqual(seedUtilityReadings(shared)[1][field], draft[field]);
    assert.deepEqual(shared[0][field], drafts[0][field]);
  }
});

test('gas, Water and manual utility values calculate and report within each selected period for both plants', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const periods = utilityPeriods(plant),
      before = structuredClone(periods),
      results = periods.map(calculateDraft);
    for (const [i, result] of results.entries()) {
      assert.equal(result.success, true);
      assert.equal(result.gasResults.length, 4);
      assert.equal(result.waterResult.value, String([30, 10, 20][i]));
      assert.match(result.reportSectionText, /Water: (10|20|30) m³/);
      assert.match(result.reportSectionText, /LPG: [\d.]+ Kg/);
      const saved = reportSnapshot(periods[i]);
      assert.deepEqual(saved.draft.gas, periods[i].gas);
      assert.equal(graphValues(saved, plant).u4, [30, 10, 20][i]);
      const raw = exportRawReading(periods[i], 'end').text;
      assert.doesNotMatch(raw, /^(?:[*-] )?(?:Water|LPG|Oxygen):/m);
    }
    for (let i = 0; i < 4; i++)
      assert.ok(
        Math.abs(
          results[0].gasResults[i].kg - results[1].gasResults[i].kg - results[2].gasResults[i].kg,
        ) < 0.000001,
      );
    for (const [option, count] of Object.entries(choices)) {
      const selected = selectReport(periods, option);
      assert.equal(selected.success, true, option);
      assert.equal(selected.text.split('\n').filter((l) => /^[*-] Water:/.test(l)).length, count);
      assert.equal(selected.text.split('\n').filter((l) => /^[*-] LPG:/.test(l)).length, count);
    }
    assert.deepEqual(periods, before);
  }
});

test('shared gas readings include R32 temperature while manual amounts, enable switches and refill lists remain period-scoped', () => {
  const p = utilityPeriods();
  p[1].gas.entries[3].end = { reading: '850', temperature: '33.25' };
  p[2].gas.entries[3].start = { reading: '900', temperature: '34' };
  p[1].utilities[0].value = '123';
  p[1].gas.entries[0].refills = [
    { before: { reading: '60', temperature: '' }, after: { reading: '75', temperature: '' } },
  ];
  const old = structuredClone(p);
  let next = shareUtilityEdits(p, 'workingHours', [
    { kind: 'gas', index: 3, side: 'end', field: 'reading' },
    { kind: 'gas', index: 3, side: 'end', field: 'temperature' },
  ]);
  assert.deepEqual(next[2].gas.entries[3].start, p[1].gas.entries[3].end);
  assert.equal(next[2].utilities[0].value, p[2].utilities[0].value);
  assert.deepEqual(next[2].gas.entries[0].refills, []);
  assert.equal(next[2].gas.entries[0].enabled, p[2].gas.entries[0].enabled);
  assert.deepEqual(p, old);
  next = shareUtilityEdits(next, 'workingHours', [{ kind: 'water', side: 'end' }]);
  assert.equal(next[2].water.start, p[1].water.end);
  assert.equal(next[2].water.end, p[2].water.end);
});

test('seeding shares only unambiguous observations and retains conflicting legacy stock or temperature', () => {
  const p = utilityPeriods();
  p[2].gas.entries[3].start = { reading: '', temperature: '', unit: 'mm' };
  const seeded = seedUtilityReadings(p);
  assert.deepEqual(seeded[2].gas.entries[3].start, p[1].gas.entries[3].end);
  p[2].gas.entries[3].start = { reading: '900', temperature: '35', unit: 'mm' };
  const kept = seedUtilityReadings(p);
  assert.deepEqual(kept[2].gas.entries[3].start, p[2].gas.entries[3].start);
  assert.ok(utilityConflicts(kept).some((c) => c.kind === 'gas' && c.index === 3));
  assert.equal(selectReport(kept, 'all').error, 'selectionReadings');
  assert.equal(selectReport(kept, 'night').success, true);
  p[2].startTime = '17:15';
  assert.equal(utilityConflicts(p).length, 0);
});

test('refill corrections are counted once per report and bundles reject omitted, duplicated or reordered events', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const p = utilityPeriods(plant),
      [daily, after, night] = p.map((d) => d.gas.entries[0]);
    const event = (before, end) => ({
      before: { reading: before, temperature: '' },
      after: { reading: end, temperature: '' },
    });
    after.start.reading = daily.start.reading = '80';
    after.end.reading = night.start.reading = '85';
    night.end.reading = daily.end.reading = '90';
    after.refills = [event('70', '90')];
    night.refills = [event('80', '95')];
    daily.refills = structuredClone([...after.refills, ...night.refills]);
    assert.equal(refillConflicts(p), false);
    assert.equal(selectReport(p, 'all').success, true);
    const r = p.map(calculateDraft);
    assert.ok(
      Math.abs(r[0].gasResults[0].kg - r[1].gasResults[0].kg - r[2].gasResults[0].kg) < 0.000001,
    );
    daily.refills = [];
    assert.equal(selectReport(p, 'all').error, 'selectionRefills');
    assert.equal(selectReport(p, 'after').success, true);
    daily.refills = structuredClone([...night.refills, ...after.refills]);
    assert.equal(selectReport(p, 'all').error, 'selectionRefills');
  }
});

test('date/time movement, next day and Undo origins preserve shared morning stock and clear other-period totals/events', () => {
  const [daily, after, night] = utilityPeriods();
  after.gas.entries[0].refills = [
    { before: { reading: '70', temperature: '' }, after: { reading: '80', temperature: '' } },
  ];
  after.utilities[0].value = '12';
  const same = changeShiftPair(
    after,
    night,
    'workingHours',
    after.startDate,
    after.startTime,
    after.endTime,
  );
  assert.deepEqual(same.day.gas, after.gas);
  assert.equal(same.day.utilities[0].value, '12');
  const moved = changeShiftPair(after, night, 'workingHours', after.startDate, '08:00', '17:15');
  assert.equal(moved.day.gas.entries[0].end.reading, '');
  assert.deepEqual(moved.day.gas.entries[0].refills, []);
  assert.equal(moved.day.utilities[0].value, '');
  const back = changeShiftPair(
    moved.day,
    moved.night,
    'workingHours',
    after.startDate,
    '08:00',
    '17:00',
    [after, night],
  );
  assert.deepEqual(back.day.gas, after.gas);
  assert.equal(back.day.utilities[0].value, '12');
  const next = nextShiftPair(after, night);
  assert.deepEqual(next.day.gas.entries[3].start, night.gas.entries[3].end);
  assert.equal(next.day.water.start, night.water.end);
  assert.equal(next.day.water.end, '');
  assert.equal(next.day.gas.entries[0].enabled, true);
  assert.deepEqual(next.day.gas.entries[0].refills, []);
  assert.equal(next.night.gas.entries[0].start.reading, '');
  assert.deepEqual(changeDay(after, after.startDate, '08:00', '17:00').gas, after.gas);
});

test('an unchanged shift period keeps two values for one shared time', () => {
  for (const plant of ['JRE', 'UNILAND'])
    for (const kind of ['workingHours', 'nightShift']) {
      const day = createWorkingHoursDraft(plant, '2026-11-20', '08:00', '17:00'),
        night = createNightShiftDraft(plant, '2026-11-20', '17:00', '08:00');
      day.rows[0].end[0] = '160';
      night.rows[0].start[0] = '150';
      day.rows[1].end[0] = '7';
      const times = kind === 'nightShift' ? ['17:00', '08:00'] : ['08:00', '17:00'];
      const same = () => changeShiftPair(day, night, kind, '2026-11-20', ...times);
      assert.equal(same().day.rows[0].end[0], '160');
      assert.equal(same().night.rows[0].start[0], '150');
      day.water = { start: '', end: '16' };
      night.water = { start: '15', end: '' };
      assert.deepEqual([same().day.water.end, same().night.water.start], ['16', '15']);
      day.rows[0].end[0] = '150';
      night.water.start = '16';
      assert.equal(same().night.rows[1].start[0], '7');
    }
});

test('legacy manual Water is not reverse-converted, inactive utility drafts do not enable themselves and factories do not share', () => {
  const p = utilityPeriods();
  delete p[0].water;
  p[0].utilities[4].value = '55';
  p[1].water.start = '1002';
  const shared = shareUtilityEdits(p, 'workingHours', [{ kind: 'water', side: 'start' }]);
  assert.equal(shared[0].water, undefined);
  assert.equal(shared[0].utilities[4].value, '55');
  const other = createNightShiftDraft('UNILAND', p[1].startDate);
  assert.equal(
    shareUtilityEdits([p[1], other], 'workingHours', [
      { kind: 'gas', index: 0, side: 'end', field: 'reading' },
    ])[1].gas.entries[0].start.reading,
    '',
  );
  const disabled = createWorkingHoursDraft('JRE', p[0].startDate);
  const seeded = seedUtilityReadings([p[0], disabled]);
  assert.equal(seeded[1].gas.entries[0].enabled, false);
  assert.equal(seeded[1].water, undefined);
  assert.equal(seeded[1].utilities[0].value, '');
});

test('invalid observations and stock increases use the existing gas/Water rules in shifts', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const p = utilityPeriods(plant),
      night = p[2];
    night.gas.entries[2].end.reading = '1100';
    const result = calculateDraft(night);
    assert.equal(result.success, true);
    assert.ok(result.gasResults[2].kg < 0);
    assert.match(result.reportSectionText, /Nitrogen: \+[\d.]+ Kg \(measured stock increase\)/);
    const index = plant === 'JRE' ? 2 : 3;
    assert.equal(
      graphValues(reportSnapshot(night), plant)['kg' + index] ??
        graphValues(reportSnapshot(night), plant)['u' + index],
      null,
    );
    night.gas.entries[3].end.temperature = '';
    assert.equal(calculateDraft(night).success, false);
    night.gas.entries[3].end.temperature = '34.5';
    night.water.end = '';
    assert.equal(calculateDraft(night).success, false);
  }
});

test('new backups retain incomplete shift utilities, reject foreign/unknown formats and read older workspace snapshots', () => {
  const j = utilityPeriods(),
    u = utilityPeriods('UNILAND');
  j[1].gas.entries[3].end.temperature = '';
  const workspace = {
    version: 4,
    drafts: { JRE: j[0], UNILAND: u[0] },
    workingHours: { JRE: j[1], UNILAND: u[1] },
    nightShifts: { JRE: j[2], UNILAND: u[2] },
  };
  // Restore needs compatible shared observations, including incomplete temperatures.
  j[2].gas.entries[3].start.temperature = '';
  const backup = createDraftBackup(workspace, owner);
  assert.equal(JSON.parse(backup).version, 5);
  const restored = restoreDraftBackup(backup, owner);
  assert.deepEqual(restored.workingHours.JRE.gas, workspace.workingHours.JRE.gas);
  assert.equal(restored.workingHours.JRE.utilityLayout, 1);
  const legacy = structuredClone(workspace);
  for (const key of ['workingHours', 'nightShifts'])
    for (const d of Object.values(legacy[key])) delete d.utilityLayout;
  assert.equal(restoreWorkspace(JSON.stringify(legacy)).nightShifts.JRE.utilityLayout, 1);
  legacy.workingHours.JRE.utilityLayout = 2;
  assert.throws(() => restoreWorkspace(JSON.stringify(legacy)), /format/);
});

test('all five report options work for both factories; only entered utility values appear in their own period', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const periods = reportPeriods(plant),
      before = JSON.stringify(periods);
    for (const selection of Object.keys(REPORT_OPTIONS)) {
      const result = selectReport(periods, selection);
      assert.equal(result.success, true, selection);
      assert.equal(result.parts.length, REPORT_OPTIONS[selection].length);
      if (selection === 'daily')
        assert.equal(result.text, calculateDraft(periods[0]).reportSectionText);
      if (selection === 'dailyAfter') {
        assert.match(result.text, /24 HOURS:\n/);
        assert.match(result.text, /AFTER PRODUCTION:\n/);
        assert.doesNotMatch(result.text, /NIGHT SHIFT/);
      }
      if (selection === 'all') {
        assert.match(result.text, /24 HOURS:\n/);
        assert.match(result.text, /AFTER PRODUCTION:\n/);
        assert.match(result.text, /NIGHT SHIFT:\n/);
      }
      const utilities = result.text.split('\n').filter((line) => /^[*-] (LPG|Water):/.test(line));
      assert.equal(utilities.length, ['after', 'night'].includes(selection) ? 0 : 2);
      if (selection === 'after')
        assert.match(result.text, /AFTER PRODUCTION.*08:00 to .*17:00 WIB/);
      if (selection === 'night') assert.match(result.text, /NIGHT SHIFT.*17:00 to .*08:00 WIB/);
    }
    assert.equal(JSON.stringify(periods), before);
    const [daily, after, night] = periods.map(calculateDraft);
    assert.equal(daily.totalDirectEnergy, after.totalDirectEnergy + night.totalDirectEnergy);
  }
});
test('only selected periods control finalization; raw export does not need a consumption report', () => {
  const p = reportPeriods();
  p[2].rows[0].end[0] = '';
  assert.equal(selectReport(p, 'after').success, true);
  assert.equal(selectReport(p, 'dailyAfter').success, true);
  assert.equal(selectReport(p, 'all').success, false);
  assert.equal(selectReport(p, 'night').success, false);
  p[0].water.end = '';
  assert.equal(selectReport(p, 'dailyAfter').success, false);
  assert.equal(selectReport(p, 'after').success, true);
  p[1].rows.forEach((row) => row.start.fill(''));
  assert.equal(selectReport(p, 'after').success, false);
  assert.equal(exportRawReading(p[1], 'end').issues.length, 0);
  assert.equal(exportRawReading(p[1], 'start').text, '');
});
test('bundled reports reject mismatched dates, clock times and shared readings without averaging periods', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const p = reportPeriods(plant);
    p[0].endDate = '2026-09-18';
    assert.equal(selectReport(p, 'all').error, 'selectionPeriod');
    p[0].endDate = '2026-09-17';
    p[1].startTime = '08:15';
    assert.equal(selectReport(p, 'dailyAfter').error, 'selectionPeriod');
    p[1].startTime = '08:00';
    p[2].startTime = '17:15';
    assert.equal(selectReport(p, 'all').error, 'selectionPeriod');
    p[2].startTime = '17:00';
    p[0].rows[0].start[0] = '999';
    assert.equal(selectReport(p, 'all').error, 'selectionReadings');
    assert.equal(selectReport(p, 'after').success, true);
    p[0].rows[0].start[0] = '1000,000000';
    assert.equal(selectReport(p, 'all').success, true);
  }
});
test('combined factories use the selected sections and preserve the legacy daily report bytes', () => {
  const jre = reportPeriods(),
    uniland = reportPeriods('UNILAND');
  assert.equal(
    combineReportSelections(selectReport(jre, 'daily'), selectReport(uniland, 'daily')),
    generateFullIndonesiaReport(calculateDraft(jre[0]), calculateDraft(uniland[0])),
  );
  const both = combineReportSelections(selectReport(jre, 'all'), selectReport(uniland, 'all'));
  assert.match(both, /A\) JRE/);
  assert.match(both, /B\) UNILAND/);
  assert.equal(both.split('NIGHT SHIFT:').length, 3);
  uniland[2].endTime = '07:45';
  assert.throws(
    () => combineReportSelections(selectReport(jre, 'night'), selectReport(uniland, 'night')),
    /selectionPeriod/,
  );
});
test('empty cells reuse exact observations across all periods; conflicting old values remain untouched', () => {
  const p = reportPeriods();
  p[1].rows[0].start[0] = '';
  p[0].rows[0].end[0] = '';
  const seeded = seedElectricity(p);
  assert.equal(seeded[1].rows[0].start[0], '1000');
  assert.equal(seeded[0].rows[0].end[0], '1010');
  assert.equal(p[1].rows[0].start[0], '');
  assert.equal(p[0].rows[0].end[0], '');
  p[0].rows[0].start[0] = '999';
  p[1].rows[0].start[0] = '1000';
  const untouched = seedElectricity(p);
  assert.equal(untouched[0].rows[0].start[0], '999');
  assert.equal(untouched[1].rows[0].start[0], '1000');
  assert.equal(electricityConflicts(untouched).length, 1);
});
test('an explicit correction shares only edited cells; flags and gas/Water stay independent', () => {
  const p = reportPeriods();
  p[0].rows[1].start[0] = '999';
  p[1].rows[0].start[0] = '1001.25';
  p[0].rows[11].inactive = true;
  const before = JSON.stringify(p[0].gas),
    next = shareElectricityEdits(p, 'workingHours', [{ ri: 0, mi: 0, side: 'start' }]);
  assert.equal(next[0].rows[0].start[0], '1001.25');
  assert.equal(next[0].rows[1].start[0], '999');
  assert.equal(next[0].rows[11].inactive, true);
  assert.equal(next[1].rows[11].inactive, false);
  assert.equal(JSON.stringify(next[0].gas), before);
  assert.deepEqual(next[0].water, p[0].water);
  const cleared = shareElectricityEdits(
    next,
    'workingHours',
    [{ ri: 0, mi: 0, side: 'start' }].map((f) => {
      next[1].rows[0].start[0] = '';
      return f;
    }),
  );
  assert.equal(cleared[0].rows[0].start[0], '');
  assert.equal(seedElectricity(cleared)[0].rows[0].start[0], '');
});
test('factory, date and time define an observation; ambiguous blanks are never guessed', () => {
  const p = reportPeriods();
  p[1].startTime = '08:15';
  p[1].rows[0].start[0] = '1200';
  assert.equal(
    shareElectricityEdits(p, 'workingHours', [{ ri: 0, mi: 0, side: 'start' }])[0].rows[0].start[0],
    '1000',
  );
  const other = reportPeriods('UNILAND')[0];
  assert.equal(
    shareElectricityEdits([p[1], other], 'workingHours', [{ ri: 0, mi: 0, side: 'start' }])[1]
      .rows[0].start[0],
    '1000',
  );
  const same = { ...structuredClone(p[0]), endDate: '2026-09-18' };
  same.rows[0].start[0] = '999';
  const blank = createDraft('JRE', p[0].startDate, '2026-09-18');
  assert.equal(seedElectricity([p[0], same, blank])[2].rows[0].start[0], '');
});
test('JRE T1-T4 share only matching observations and stay excluded from raw exports and main totals', () => {
  const p = reportPeriods();
  p[1].additionalReadings = [
    { start: '1', end: '3' },
    ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
  ];
  p[2].additionalReadings = [
    { start: '3', end: '6' },
    ...Array.from({ length: 3 }, () => ({ start: '', end: '' })),
  ];
  const next = seedElectricity(p);
  assert.equal(next[0].additionalReadings[0].start, '1');
  assert.equal(next[0].additionalReadings[0].end, '6');
  assert.equal(calculateDraft(next[0]).totalDirectEnergy, calculateDraft(p[0]).totalDirectEnergy);
  assert.doesNotMatch(exportRawReading(next[0], 'end').text, /T1/);
  assert.match(selectReport(next, 'all').text, /T1 consumption: 5 kWh/);
});
test('source example and ratio-warning provenance survive reuse while saved output remains immutable', () => {
  const p = reportPeriods(),
    snapshot = reportSnapshot(p[0]),
    before = JSON.stringify(snapshot);
  p[1].rows[0].start[0] = '';
  p[0].isExample = true;
  p[0].importIssues = [
    {
      code: 'RATIO_MISMATCH',
      rowIndex: 0,
      meterIndex: 0,
      inputRatio: 7,
      message: 'Synthetic ratio mismatch',
    },
  ];
  const next = seedElectricity(p);
  assert.equal(next[1].isExample, true);
  assert.equal(next[1].importIssues[0].inputRatio, 7);
  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(columnEdits(p[0], ['start'], [0]).filter((f) => f.ri !== undefined).length, 1);
});

test('different values for one shared shift reading are saved, not refused', () => {
  const workspace = {
    version: 4,
    autosaveLayout: 1,
    drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') },
    workingHours: emptyWorkingHours(),
    nightShifts: emptyNightShifts(),
  };
  workspace.workingHours.JRE = createWorkingHoursDraft('JRE', '2026-10-05');
  workspace.nightShifts.JRE = createNightShiftDraft('JRE', '2026-10-05');
  workspace.workingHours.JRE.rows[0].end[0] = '160';
  workspace.nightShifts.JRE.rows[0].start[0] = '150';
  const restored = restoreWorkspace(JSON.stringify(workspace));
  assert.equal(restored.workingHours.JRE.rows[0].end[0], '160');
  assert.equal(restored.nightShifts.JRE.rows[0].start[0], '150');
  // A backup file with two values for one reading is still refused.
  const owner = '0d8ed4b6-5c2b-4f18-b91e-c051dfca530e';
  assert.throws(
    () => restoreWorkspace(JSON.stringify(workspace), undefined, true),
    /shiftConflict/,
  );
  assert.throws(() => createDraftBackup(workspace, owner), /shiftConflict/);
});
