import test from 'node:test';
import assert from 'node:assert/strict';
import { createDraft } from '../engine.js';
import { changeDraftPeriod, restoreDrafts } from '../storage.js';
import { formatReadingColumn, exportRawReading } from '../raw-export.js';
import { parseReading } from '../importer.js';
import { utilityPeriods } from './fixtures/shift-utilities.mjs';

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
