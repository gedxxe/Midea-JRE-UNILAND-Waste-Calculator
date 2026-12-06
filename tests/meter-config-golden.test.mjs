import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { calculateDraft, createWorkingHoursDraft } from '../engine.js';
import { buildExcelRow, excelRowToTSV } from '../excel-row.js';
import { graphRecords, graphValues } from '../graph-data.js';
import { monthlyPeriods } from '../graph-month.js';
import { migrateMeterLayout } from '../meter-layout.js';
import { exportRawReading, formatBlankReadingTemplate } from '../raw-export.js';
import { exportAllRawReadings } from '../raw-meter-export.js';
import { PLANT_SCHEMAS } from '../schema.js';
import { worksheetRowToTSV } from '../worksheet.js';
import { reportSnapshot } from '../server/report-data.js';
import {
  layout2Draft,
  layout3JreDraft,
  layout4JreDraft,
  layout5JreDraft,
  layout6JreDraft,
  legacyDraft,
} from './fixtures/legacy-layout.mjs';
import { reportPeriods } from './fixtures/report-periods.mjs';
import { layout3Draft } from './fixtures/uniland-input.mjs';

const base = '8cb355b66ea4d820f75766198ca3dd14702229af';
const fixtures = new URL('./fixtures/meter-config-golden/', import.meta.url);

function jreLayouts(draft) {
  const old = legacyDraft();
  const legacy = { ...draft, rows: old.rows, meterLayout: 1 };
  const layout7 = structuredClone(draft);
  layout7.meterLayout = 7;
  delete layout7.airCompressor;
  layout7.utilities.pop();
  return [
    legacy,
    layout2Draft(draft),
    layout3JreDraft(draft),
    layout4JreDraft(draft),
    layout5JreDraft(draft),
    layout6JreDraft(draft),
    layout7,
    draft,
  ];
}

function unilandLayouts(draft) {
  const old = (version, position) => ({
    ...draft,
    meterLayout: version,
    rows: PLANT_SCHEMAS.UNILAND.rows
      .map((row, index) => ({ row, readings: draft.rows[index], position: position(row) }))
      .filter((entry) => Number.isFinite(entry.position))
      .sort((a, b) => a.position - b.position)
      .map(({ row, readings }) =>
        version === 1 || [4, 5, 6, 7, 8, 11].includes(row.legacyIndex)
          ? { ...readings, start: readings.start.slice(0, 1), end: readings.end.slice(0, 1) }
          : readings,
      ),
  });
  return [
    old(1, (row) => (row.legacyIndex < 28 ? row.legacyIndex : NaN)),
    old(2, (row) => Number(row.previousNo)),
    layout3Draft(draft),
    draft,
  ];
}

function scenarios(factory) {
  const cases = new Map();
  for (const draft of reportPeriods(factory, '2026-11-13')) {
    const mode = draft.periodKind ?? 'daily';
    const layouts = factory === 'JRE' ? jreLayouts(draft) : unilandLayouts(draft);
    for (const old of layouts) cases.set(`${mode}-layout-${old.meterLayout}`, old);
    const { meterLayout, ...unmarked } = layouts[0];
    cases.set(`${mode}-layout-${meterLayout}-unmarked`, unmarked);
  }
  const combined = reportPeriods(factory, '2026-10-24')[0];
  combined.endDate = '2026-11-14';
  cases.set('combined', combined);
  if (factory === 'UNILAND') return cases;

  for (const [name, draft] of [
    ['lighting-before', reportPeriods(factory, '2026-10-24')[2]],
    ['lighting-active', reportPeriods(factory, '2026-10-25')[2]],
    ['air-before', reportPeriods(factory, '2026-11-11')[0]],
    ['air-active', reportPeriods(factory, '2026-11-12')[0]],
  ]) {
    draft.airCompressor = { start: '100,1250', end: '302.125' };
    cases.set(name, draft);
  }
  for (const start of ['16:59', '17:00', '17:01']) {
    const draft = createWorkingHoursDraft(factory, '2026-11-06', start, '20:00');
    draft.rows = structuredClone(reportPeriods(factory, '2026-11-06')[1].rows);
    cases.set(`outdoor-${start}`, draft);
  }

  const floor = reportPeriods(factory, '2026-11-13')[0];
  floor.rows[19].end[0] = '1001';
  cases.set('structural-floor', floor);
  const dependencies = structuredClone(floor);
  dependencies.rows[2].start[2] = '';
  dependencies.rows[4].start[1] = '-';
  dependencies.rows[5].end[0] = '999';
  dependencies.rows[15].end[2] = '1001';
  dependencies.rows[19].end[0] = '999';
  dependencies.rows[31].start[0] = 'invalid';
  cases.set('deduction-gaps-and-decreases', dependencies);
  const negative = reportPeriods(factory, '2026-11-13')[0];
  negative.rows[3].end[0] = '1000';
  negative.rows[9].end[0] = '1001';
  negative.rows[15].end[2] = '1001';
  negative.rows[18].end[0] = '1001';
  negative.rows[25].end[0] = '1000';
  cases.set('negative-nets', negative);
  const inactive = reportPeriods(factory, '2026-11-13')[0];
  inactive.rows[11].start[0] = '-';
  inactive.rows[13].end[0] = '-';
  cases.set('unavailable-unconfirmed', inactive);
  const confirmed = structuredClone(inactive);
  confirmed.rows[11].inactive = true;
  confirmed.rows[13].inactive = true;
  cases.set('unavailable-confirmed-inactive', confirmed);
  return cases;
}

function capture(input) {
  const draft = migrateMeterLayout(input);
  const report = calculateDraft(draft);
  const snapshot = reportSnapshot(draft, { allowPartial: true });
  const excel = buildExcelRow(draft, report);
  const factory = draft.plantKey;
  const shift = draft.periodKind !== undefined;
  const records = graphRecords(
    [
      {
        id: 'synthetic-period',
        revision: 1,
        start_date: draft.startDate,
        end_date: draft.endDate,
        snapshot: {
          ...snapshot,
          period: { kind: draft.periodKind, startTime: draft.startTime, endTime: draft.endTime },
        },
      },
    ],
    factory,
  );
  return JSON.parse(
    JSON.stringify({
      meterLayout: draft.meterLayout,
      complete: snapshot.complete,
      report: snapshot.output.reportText,
      worksheetText: snapshot.output.worksheetText,
      worksheetCells: report.worksheet.values,
      worksheetTSV: worksheetRowToTSV(report.worksheet),
      excelCells: Object.fromEntries(
        excel.columns.map(({ column }, index) => [column, excel.values[index]]),
      ),
      excelTSV: excelRowToTSV(excel),
      raw: Object.fromEntries(
        ['start', 'end'].map((side) => [side, exportRawReading(draft, side)]),
      ),
      fullRaw: Object.fromEntries(
        ['start', 'end'].map((side) => [side, exportAllRawReadings(draft, side)]),
      ),
      // The welcome and workspace buttons use the same formatter and dialog in the base.
      templates: {
        public: formatBlankReadingTemplate(factory, shift),
        signedIn: formatBlankReadingTemplate(factory, shift),
      },
      graph: graphValues(snapshot, factory, { stockIncreases: true }),
      monthly: monthlyPeriods(draft.startDate.slice(0, 7), records),
    }),
  );
}

function fixture(name) {
  return JSON.parse(readFileSync(new URL(name + '.json', fixtures), 'utf8'));
}

const factories = ['JRE', 'UNILAND'];
if (process.argv.includes('--capture')) {
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), base);
  mkdirSync(fixtures, { recursive: true });
  const write = (name, value) =>
    writeFileSync(new URL(name + '.json', fixtures), JSON.stringify(value, null, 2) + '\n');
  write('manifest', { base, factories });
  for (const factory of factories) {
    write(
      factory,
      Object.fromEntries([...scenarios(factory)].map(([name, input]) => [name, capture(input)])),
    );
  }
} else {
  test('golden manifest identifies the unchanged baseline', () => {
    assert.deepEqual(fixture('manifest'), { base, factories });
  });
  for (const factory of factories) {
    const expected = fixture(factory);
    for (const [name, input] of scenarios(factory)) {
      test(`${factory} ${name} matches the meter configuration golden baseline`, () => {
        const before = structuredClone(input);
        assert.ok(Object.hasOwn(expected, name));
        const actual = capture(input);
        assert.deepEqual(actual, expected[name]);
        assert.deepEqual(Object.keys(actual.graph), Object.keys(expected[name].graph));
        assert.deepEqual(input, before);
      });
    }
  }
}
