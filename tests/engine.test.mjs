import test from 'node:test';
import assert from 'node:assert/strict';
import { PLANT_SCHEMAS } from '../schema.js';
import {
  createDraft,
  calculateDraft,
  generateFullIndonesiaReport,
  comparisonMessage,
  groupIncludedMeters,
} from '../engine.js';
import { scaledReading, shiftDate, formatSignedNumber, decimalText } from '../numbers.js';
import { buildWorksheet, worksheetRowToTSV, buildExcelRow } from '../excel-row.js';
import { parseReading, planTablePaste } from '../importer.js';
import { restoreDrafts, nextDayDraft, changeDraftPeriod, hasEnteredData } from '../storage.js';
import { exportRawReading, formatBlankReadingTemplate } from '../raw-export.js';
import { reportPeriods } from './fixtures/report-periods.mjs';
import {
  emptyAdditionalReadings,
  calculateAdditionalReadings,
  calculateWater,
} from '../utilities.js';
import { exampleDraft } from '../examples.js';
import { reportSnapshot } from '../server/report-data.js';
import { graphValues } from '../graph-data.js';
import { shareUtilityEdits, utilityConflicts, moveUtilityPeriod } from '../observations.js';

function complete(plant = 'JRE', start = '2026-09-16', end = '2026-09-17') {
  const draft = createDraft(plant, start, end);
  draft.rows.forEach((r) => {
    r.start.fill('1000');
    r.end.fill('1000');
  });
  return draft;
}
function set(draft, name, start, end) {
  const ri = PLANT_SCHEMAS[draft.plantKey].rows.findIndex((r) => r.name === name);
  draft.rows[ri].start = Array.isArray(start) ? start : [start];
  draft.rows[ri].end = Array.isArray(end) ? end : [end];
  return ri;
}
function value(result, name) {
  return result.calculatedRows.find((r) => r.name === name).totalEnergy;
}
function raw(draft, side = 'start') {
  return (
    `${side === 'start' ? draft.startDate : draft.endDate}\n` +
    PLANT_SCHEMAS[draft.plantKey].rows
      .map(
        (row, i) =>
          `${i + 1}. ${row.name}: ${draft.rows[i][side].map((n, mi) => `${n}${row.ratioLabel?.includes('/') ? ` ((Ratio ${row.ratioLabel.split('/')[0]})/1000)` : row.factors[mi] === 1 ? '' : ` (Ratio ${row.factors[mi]})`}`).join(' + ')}`,
      )
      .join('\n')
  );
}

test('legacy worksheets keep the first normalized name, missing values and zero without mutating rows', () => {
  const rows = [
    { name: ' INDOOR ', totalEnergy: 0, missing: false },
    { name: 'Indoor', totalEnergy: 900, missing: false },
    { name: 'Outdoor', totalEnergy: 4, missing: true },
    { name: ' outdoor ', totalEnergy: 999, missing: false },
    { name: 'vacum_box_indoor', totalEnergy: 2, missing: false },
  ];
  const before = structuredClone(rows);
  const jre = buildWorksheet('JRE', '2026-11-03', rows);
  assert.deepEqual(jre.values.slice(0, 3), ['2026-11-03', 0, null]);
  const uniland = buildWorksheet('UNILAND', '', rows);
  assert.deepEqual(uniland.values.slice(0, 4), [2, null, 0, null]);
  // Lookup state is local to each calculation, never retained across edits.
  rows[0].totalEnergy = 3;
  assert.equal(buildWorksheet('UNILAND', '', rows).values[0], 5);
  rows[0].totalEnergy = 0;
  assert.deepEqual(rows, before);
});

test('fixed schemas match every meter in the supplied templates', () => {
  assert.equal(PLANT_SCHEMAS.JRE.rows.length, 32);
  assert.equal(PLANT_SCHEMAS.UNILAND.rows.length, 34);
  const jre = PLANT_SCHEMAS.JRE.rows;
  assert.deepEqual(
    jre.map((r) => r.factors.length),
    [
      1, 2, 3, 6, 2, 4, 13, 1, 2, 1, 1, 1, 1, 1, 2, 3, 1, 1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 2, 1, 1, 1,
      1,
    ],
  );
  assert.deepEqual(jre[17].factors, [1000]);
  assert.deepEqual(jre[27].factors, [1000, 40]);
  assert.deepEqual(jre[0].factors, [1]);
  assert.deepEqual(
    PLANT_SCHEMAS.UNILAND.rows.map((r) => r.no),
    Array.from({ length: 34 }, (_, i) => String(i + 1)),
  );
});
test('JRE main, Office, Utility and Piping use the documented examples', () => {
  const d = complete();
  set(d, 'Total', '5079757', '5105040');
  set(d, 'All Office Building', '394,850', '395,250');
  set(d, 'Utility Area', ['660,610', '29,09'], ['660,700', '29,53']);
  set(d, 'Piping Building 1#', ['100', '1000', '1000'], ['100.25', '1000', '1000']);
  set(d, 'Piping Building 3#', '200', '205');
  set(d, 'Electricity Building 3#', '1000', '1200');
  set(d, 'Structural Laboratory', '1000', '1010');
  const r = calculateDraft(d);
  assert.equal(value(r, 'Total'), 25283);
  assert.equal(value(r, 'All Office Building'), 400);
  assert.equal(value(r, 'Utility Area'), 107.6);
  assert.equal(r.worksheet.derived.pipingAll, 210);
  assert.equal(value(r, 'Structural Laboratory'), 0);
  assert.equal(r.subAreasSumKWh, 717.6);
  assert.equal(r.gapKWh, -24565.4);
  assert.match(r.reportSectionText, /18\. All Office Building: 400\.00 kWh/);
  assert.match(r.reportSectionText, /28\. Utility Area: 107\.60 kWh/);
  assert.match(r.reportSectionText, /CROSS-CHECK:/);
  assert.equal(r.issues.length, 0);
});

test('Structural excludes converted Piping 1 usage once while preserving raw readings and main Total', () => {
  const d = complete();
  set(d, 'Total', '1000', '1200');
  set(d, 'Structural Laboratory', '1000', '1150');
  set(d, 'Piping Building 1#', ['10', '1000', '1000'], ['11', '1000', '1000']);
  set(d, 'Piping Building 3#', '100', '100.125');
  set(d, 'Electricity Building 3#', '1000', '1005');
  const original = structuredClone(d);
  const result = calculateDraft(d);
  assert.equal(value(result, 'Structural Laboratory'), 110);
  assert.equal(value(result, 'Piping Building 1#'), 40);
  assert.equal(value(result, 'Total'), 200);
  assert.equal(result.subAreasSumKWh, 155);
  assert.equal(result.gapKWh, -45);
  assert.equal(result.worksheet.values[result.worksheet.headers.indexOf('Structural')], 110);
  assert.match(result.mainText, /20\. Structural Laboratory: 110\.00 kWh/);
  assert.match(exportRawReading(d, 'end').text, /20\. Structural Laboratory: 1150/);
  assert.deepEqual(d, original);
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('Structural subtraction preserves small differences before output rounding', () => {
  const d = complete();
  set(d, 'Structural Laboratory', '0', '999999999960.000001');
  set(d, 'Piping Building 1#', ['0', '1000', '1000'], ['24999999999', '1000', '1000']);
  assert.equal(value(calculateDraft(d), 'Structural Laboratory'), 0.000001);
});

test('Structural stays unavailable for missing or invalid readings and floors only valid negative net usage', () => {
  for (const reading of ['', '-', 'bad', '9']) {
    const d = complete();
    set(d, 'Structural Laboratory', '1000', '1150');
    set(d, 'Piping Building 1#', ['10', '1000', '1000'], [reading, '1000', '1000']);
    const result = calculateDraft(d);
    assert.equal(value(result, 'Structural Laboratory'), null);
    assert.equal(result.subAreasSumKWh, null);
    assert.ok(result.issues.some((issue) => issue.code === 'DEPENDENCY_UNAVAILABLE'));
  }
  const d = complete();
  set(d, 'Structural Laboratory', '1000', '1010');
  set(d, 'Piping Building 1#', ['10', '1000', '1000'], ['11', '1000', '1000']);
  const result = calculateDraft(d);
  assert.equal(value(result, 'Structural Laboratory'), 0);
  assert.equal(result.gapKWh, 40);
  assert.match(result.mainText, /20\. Structural Laboratory: 0 kWh/);
  assert.ok(!result.issues.some((issue) => issue.code === 'NET_USAGE_NEGATIVE'));
  set(d, 'Structural Laboratory', '-', '1010');
  assert.equal(value(calculateDraft(d), 'Structural Laboratory'), null);
});
test('JRE Air Compressor 1 uses x40 while new compressors remain direct and raw exports stay raw', () => {
  const d = complete();
  set(d, 'Total', '1000', '1100');
  set(d, 'Air Compressor 1#', '100,25', '101,75');
  set(d, 'New Air Compressor 1#', '100.25', '101.75');
  set(d, 'New Air Compressor 2#', '100.25', '101.75');
  const r = calculateDraft(d);
  assert.equal(value(r, 'Air Compressor 1#'), 60);
  assert.equal(value(r, 'New Air Compressor 1#'), 1.5);
  assert.equal(value(r, 'New Air Compressor 2#'), 1.5);
  assert.equal(r.totalDirectEnergy, 100);
  assert.equal(r.subAreasSumKWh, 63);
  assert.equal(r.gapKWh, -37);
  assert.match(r.mainText, /12\. Air Compressor 1#: 60\.00 kWh/);
  const exported = exportRawReading(d, 'end').text;
  assert.match(exported, /12\. Air Compressor 1#: 101,75 \(Ratio 40\)/);
  const imported = parseReading(exported, 'JRE');
  assert.equal(imported.success, true);
  assert.deepEqual(imported.issues, []);
  set(d, 'Air Compressor 1#', '999999999.123456', '999999999.123457');
  assert.equal(value(calculateDraft(d), 'Air Compressor 1#'), 0.00004);
});

test('multi-meter factors apply to paired differences before adding', () => {
  const d = complete();
  set(
    d,
    'Window',
    ['100', '200', '300', '400', '500', '600'],
    ['110', '201', '302', '403', '504', '600'],
  );
  assert.equal(value(calculateDraft(d), 'Window'), 560);
});
test('UNILAND ratios, units, precision and worksheet sums match the examples', () => {
  const d = complete('UNILAND');
  set(d, 'Total', '712.33', '716.11');
  set(d, 'Building A', ['3691.4', '100', '200'], ['3695.72', '100', '200']);
  set(d, 'Indoor', '24095.65', '24228.1');
  set(d, 'Vacum box indoor', '100', '107.7');
  set(d, 'Outdoor', '1000', '1149.1');
  set(d, 'Vacum box outdoor', '2000', '2405.1');
  set(d, 'Line compressor outdoor', '200', '231.05');
  set(d, 'Refrigant and LPG area', '20.08', '22.31');
  set(d, 'Trafo 1', '10', '10.125');
  const r = calculateDraft(d);
  assert.equal(value(r, 'Total'), 12.096);
  assert.equal(value(r, 'Building A'), 0.6912);
  assert.equal(value(r, 'Trafo 1'), 0.125);
  assert.equal(value(r, 'Refrigant and LPG area'), 89.2);
  assert.equal(r.worksheet.derived.indoorArea, 140.15);
  assert.equal(r.worksheet.derived.outdoorArea, 585.25);
  assert.match(r.mainText, /2\. Trafo 1 : 0.125 MWh/);
  assert.match(r.mainText, /34\. Refrigant and LPG area  : 89.2 KWh/);
  assert.equal(r.worksheet.values.length, 16);
  assert.equal(r.worksheet.headers[0], 'Indoor Area');
});
test('both reports and JRE worksheet use the first reading date', () => {
  const jre = calculateDraft(complete());
  const uni = calculateDraft(complete('UNILAND'));
  assert.equal(jre.reportDate, '2026-09-16');
  assert.equal(uni.reportDate, '2026-09-16');
  assert.match(uni.mainText, /SEPTEMBER 16, 2026 - 24 HOURS/);
  assert.ok(worksheetRowToTSV(jre.worksheet).startsWith('2026-09-16\t'));
  assert.match(generateFullIndonesiaReport(jre, uni), /Summary situation:\nA\) JRE/);
});
test('combined report enforces both endpoints, even when report dates match', () => {
  const jre = calculateDraft(complete());
  const uni = calculateDraft(complete('UNILAND', '2026-09-16', '2026-09-18'));
  assert.throws(() => generateFullIndonesiaReport(jre, uni), /periods must match/);
  assert.match(uni.mainText, /16-17 SEPTEMBER 2026 - 2 DAYS/);
  assert.ok(uni.issues.some((i) => i.code === 'DATE_GAP'));
  assert.equal(uni.issues.find((i) => i.code === 'DATE_GAP').level, 'NOTICE');
  assert.equal(uni.checks, '');
  assert.throws(
    () => generateFullIndonesiaReport(jre, calculateDraft(createDraft('UNILAND'))),
    /Complete the readings/,
  );
});

test('weekend reports show inclusive dates and days without a raw-data warning', () => {
  for (const plant of ['JRE', 'UNILAND']) {
    const report = calculateDraft(complete(plant, '2026-09-18', '2026-09-21'));
    assert.match(report.mainText, /18-20 SEPTEMBER 2026 - 3 DAYS/);
    assert.doesNotMatch(report.reportSectionText, /72 HOURS|CHECK RAW DATA/);
    assert.equal(report.success, true);
    const crossing = calculateDraft(complete(plant, '2026-09-30', '2026-10-03'));
    assert.match(crossing.mainText, /30 SEPTEMBER 2026 - 2 OCTOBER 2026 - 3 DAYS/);
  }
});
test('zero main meter produces no invalid gap percentage', () => {
  const r = calculateDraft(complete());
  assert.equal(r.gapPercent, null);
  assert.match(r.mainText, /1\. Total: 0 kWh/);
  assert.doesNotMatch(r.reportSectionText, /NaN|Infinity/);
});

test('JRE gap is sub-meter minus main with signed percent relative to main', () => {
  const d = complete();
  set(d, 'Total', '1000', '1100');
  for (const [usage, gap] of [
    [80, -20],
    [100, 0],
    [120, 20],
  ]) {
    set(d, 'Crusher Machine', '1000', String(1000 + usage));
    const result = calculateDraft(d);
    assert.equal(result.gapKWh, gap);
    assert.equal(result.gapPercent, gap);
    assert.equal(result.totalDirectEnergy, 100);
    assert.equal(result.subAreasSumKWh, usage);
    assert.equal(result.issues.length, 0);
    const text = gap > 0 ? '+20.00' : gap < 0 ? '-20.00' : '0.00';
    assert.ok(result.crossCheckText.includes(`Gap: ${text} kWh`));
    assert.ok(result.crossCheckText.includes(`Gap: ${text}%`));
    assert.ok(
      generateFullIndonesiaReport(result, calculateDraft(complete('UNILAND'))).includes(
        `Gap: ${text} kWh`,
      ),
    );
  }
  set(d, 'Total', '1000', '1000');
  assert.equal(calculateDraft(d).gapKWh, 120);
  assert.equal(calculateDraft(d).gapPercent, null);
  set(d, 'Total', '-', '1000');
  assert.equal(calculateDraft(d).gapKWh, null);
  assert.equal(calculateDraft(d).gapPercent, null);
});

test('signed gap formatting keeps positive and negative signs but never displays signed zero', () => {
  for (const [value, text] of [
    [20, '+20.00'],
    [-20, '-20.00'],
    [0, '0.00'],
    [-0, '0.00'],
    [0.004, '0.00'],
    [-0.004, '0.00'],
    [0.006, '+0.01'],
    [-0.006, '-0.01'],
    [null, '-'],
    [NaN, '-'],
  ])
    assert.equal(formatSignedNumber(value), text);
});
test('missing meters never become zero or a misleading partial total', () => {
  const d = complete();
  set(d, 'Server Room', ['1', '-'], ['2', '3']);
  const r = calculateDraft(d);
  assert.equal(value(r, 'Server Room'), null);
  assert.equal(r.subAreasSumKWh, null);
  assert.equal(r.gapKWh, null);
  assert.match(r.mainText, /27\. Server Room: -\n/);
  assert.ok(r.issues.some((i) => i.code === 'UNAVAILABLE'));
  set(d, 'Server Room', '1', '2');
  assert.equal(calculateDraft(d).success, false);
});
test('JRE inactive exception needs confirmation and only applies to the two compressor rows', () => {
  const d = complete();
  const ri = set(d, 'Air Compressor 1#', '-', '-');
  assert.equal(value(calculateDraft(d), 'Air Compressor 1#'), null);
  d.rows[ri].inactive = true;
  assert.equal(value(calculateDraft(d), 'Air Compressor 1#'), 0);
  set(d, 'Air Compressor 1#', '-', '400');
  assert.equal(value(calculateDraft(d), 'Air Compressor 1#'), 0);
  const other = set(d, 'Crusher Machine', '-', '-');
  d.rows[other].inactive = true;
  assert.equal(value(calculateDraft(d), 'Crusher Machine'), null);
});
test('UNILAND missing Trafo and missing grouped worksheet components stay unavailable', () => {
  const d = complete('UNILAND');
  set(d, 'Trafo 1', '-', '-');
  set(d, 'Vacum box indoor', '-', '1');
  const r = calculateDraft(d);
  assert.equal(value(r, 'Trafo 1'), null);
  assert.equal(r.worksheet.derived.indoorArea, null);
  assert.ok(worksheetRowToTSV(r.worksheet).startsWith('-\t'));
});
test('decreasing meters are flagged and excluded, with valid equipment still calculated', () => {
  const d = complete();
  set(d, 'Total', '1000', '1200');
  set(d, 'Dehumidifier', ['2345', '1000'], ['345', '1000']);
  const r = calculateDraft(d);
  assert.equal(value(r, 'Dehumidifier'), null);
  assert.equal(value(r, 'Total'), 200);
  assert.match(r.reportSectionText, /reading decreased from 2345 to 345/);
  assert.equal(r.gapKWh, null);
});
test('large jumps produce a warning without modifying readings', () => {
  const d = complete();
  set(d, 'Dehumidifier', ['1000', '1000'], ['10000', '1000']);
  const r = calculateDraft(d);
  assert.equal(value(r, 'Dehumidifier'), 9000);
  assert.ok(r.issues.some((i) => i.code === 'SUSPICIOUS_JUMP'));
});
test('blank, invalid, ambiguous and negative raw values block copying', () => {
  for (const value of [
    '',
    '-1',
    '1,234.56',
    '1.2.3',
    '1 23',
    '123abc',
    '1e4',
    '1000000000001',
    '1.0000001',
  ]) {
    const d = complete();
    set(d, 'Total', value, '1234');
    assert.equal(calculateDraft(d).success, false, value);
  }
  assert.equal(decimalText('394,850'), '394.850');
  assert.equal(scaledReading('1000000000000'), 1000000000000000000n);
});
test('decimal subtraction preserves small changes in large counters', () => {
  const d = complete();
  set(d, 'All Office Building', '999999999.123456', '999999999.123457');
  assert.equal(value(calculateDraft(d), 'All Office Building'), 0.001);
  const u = complete('UNILAND');
  set(u, 'Building A', ['100.000001', '0', '0'], ['100.000002', '0', '0']);
  assert.match(calculateDraft(u).mainText, /Building A : 0.00000016 MWh/);
});
test('invalid or reversed dates cannot be copied', () => {
  for (const [start, end] of [
    ['2026-02-31', '2026-03-01'],
    ['2026-09-17', '2026-09-16'],
    ['2026-09-17', '2026-09-17'],
  ])
    assert.equal(calculateDraft(complete('JRE', start, end)).success, false);
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2028-02-28', 1), '2028-02-29');
});
test('utilities keep order, units, decimal normalization and water notes', () => {
  const d = complete();
  d.utilities[0].value = '2,50';
  d.utilities[4] = {
    value: '99,26',
    note: 'the process of filling the reservoir tank for hydrant water reserves',
  };
  const r = calculateDraft(d);
  assert.match(r.mainText, /- LPG: 2.5 Kg/);
  assert.match(r.mainText, /- Water: 99.26 m³ \(the process/);
  assert.doesNotMatch(r.mainText, /- Oxygen/);
  d.utilities[2].note = 'note without value';
  assert.equal(calculateDraft(d).success, false);
});
test('importer accepts decimal commas, metadata and wrapped injection readings', () => {
  const d = complete();
  const text =
    'Engineer\n[17/09/2026, 08:03] Engineer:\n' +
    raw(d).replace('7. Injection Molding: ', '7. Injection Molding:\n');
  const r = parseReading(text, 'JRE');
  assert.equal(r.success, true, JSON.stringify(r.issues));
  assert.equal(r.date, '2026-09-16');
  assert.equal(r.values[6].length, 13);
});
test('importer validates ratios and preserves their warning in calculated reports', () => {
  const d = complete();
  const parsed = parseReading(raw(d).replace('1000 (Ratio 1000)', '1000 (Ratio 1)'), 'JRE');
  assert.equal(parsed.success, true);
  assert.ok(parsed.issues.some((i) => i.code === 'RATIO_MISMATCH'));
  d.importIssues = parsed.issues;
  assert.match(calculateDraft(d).reportSectionText, /input ratio 1, template ratio 1000/);
});

test('equal compressor readings yield zero and obsolete ratio warnings disappear without changing raw data', () => {
  const d = complete();
  const old = {
    code: 'RATIO_MISMATCH',
    level: 'WARNING',
    rowIndex: 11,
    meterIndex: 0,
    message:
      'Air Compressor 1#, meter 1: input ratio 40, template ratio 1. Using the template ratio.',
  };
  for (const warning of [old, { ...old, inputRatio: 40 }]) {
    d.importIssues = [warning];
    const before = structuredClone(d);
    const result = calculateDraft(d);
    assert.equal(value(result, 'Air Compressor 1#'), 0);
    assert.equal(result.checks, '');
    assert.match(result.mainText, /12\. Air Compressor 1#: 0 kWh/);
    assert.deepEqual(d, before);
    const restored = restoreDrafts(
      JSON.stringify({ version: 4, drafts: { JRE: d, UNILAND: complete('UNILAND') } }),
    );
    assert.deepEqual(restored.JRE.rows, d.rows);
    assert.deepEqual(restored.JRE.importIssues, []);
  }
  d.importIssues = [
    {
      ...old,
      message: old.message.replace(
        'input ratio 40, template ratio 1',
        'input ratio 1, template ratio 250',
      ),
    },
  ];
  assert.match(calculateDraft(d).checks, /input ratio 1, template ratio 40/);
  const parsed = parseReading(
    raw(d).replace(
      '12. Air Compressor 1#: 1000 (Ratio 40)',
      '12. Air Compressor 1#: 1000 (Ratio 1)',
    ),
    'JRE',
  );
  assert.equal(parsed.issues[0].inputRatio, 1);
  d.importIssues = parsed.issues;
  assert.match(calculateDraft(d).checks, /input ratio 1, template ratio 40/);
});
test('importer blocks two days, duplicate equipment, missing meter and junk suffixes', () => {
  const text = raw(complete());
  for (const changed of [
    text + '\n' + text,
    text + '\n1. Total: 20',
    text.replace('27. Server Room: 1000 + 1000', '27. Server Room: 1000'),
    text.replace('1. Total: 1000', '1. Total: 1000 junk'),
    text.replace('1000 + 1000', '1000 + + 1000'),
  ])
    assert.equal(parseReading(changed, 'JRE').success, false);
});
test('TSV paste preserves matrix position and rejects entire oversized or malformed blocks', () => {
  const coords = [
    { ri: 0, mi: 0 },
    { ri: 1, mi: 0 },
    { ri: 1, mi: 1 },
  ];
  assert.deepEqual(
    planTablePaste('10\t20\n30\t40\n', coords, 1, 'start').map((c) => c.value),
    ['10', '20', '30', '40'],
  );
  assert.throws(() => planTablePaste('1\t2', coords, 0, 'end'));
  assert.throws(() => planTablePaste('1\n2\n3\n4', coords, 0, 'start'));
  assert.throws(() => planTablePaste('1\n2bad', coords, 0, 'start'));
});
test('saved drafts restore with exact readings and reject corrupt schema', () => {
  const drafts = { JRE: complete(), UNILAND: complete('UNILAND') };
  const saved = JSON.stringify({ version: 4, drafts });
  const restored = restoreDrafts(saved);
  assert.deepEqual(restored.JRE.rows, drafts.JRE.rows);
  drafts.JRE.rows[26].end = ['20'];
  assert.throws(() => restoreDrafts(JSON.stringify({ version: 4, drafts })));
  assert.throws(() => restoreDrafts('{broken'));
});
test('next day copies only the ending baseline and resets utilities and inactive confirmation', () => {
  const d = complete();
  d.utilities[0].value = '12';
  d.rows[11].inactive = true;
  const next = nextDayDraft(d);
  assert.equal(next.startDate, '2026-09-17');
  assert.equal(next.endDate, '2026-09-18');
  assert.deepEqual(next.rows[0].start, d.rows[0].end);
  assert.equal(next.rows[0].end[0], '');
  assert.equal(next.rows[11].inactive, false);
  assert.equal(next.utilities[0].value, '');
  assert.throws(() => nextDayDraft(createDraft('JRE', '2026-09-16', '2026-09-17')));
});

test('the cumulative maximum is checked exactly before floating-point rounding', () => {
  for (const value of ['1000000000000.000001', '1000000000000,000060', '+01000000000000.000001']) {
    assert.equal(decimalText(value), null, value);
    assert.equal(scaledReading(value), null, value);
  }
  assert.equal(scaledReading('1000000000000.000000'), 1000000000000000000n);
  assert.equal(scaledReading('999999999999.999999'), 999999999999999999n);
});

test('Building2 warning identifies the exact parent, grouped children and converted excess', () => {
  const d = reportPeriods('JRE', '2026-10-27')[0];
  d.rows[18].end[0] = '1001';
  const r = calculateDraft(d),
    note = r.issues.find((i) => i.code === 'NET_USAGE_NEGATIVE' && i.rowIndex === 18);
  assert.ok(note);
  assert.equal(note.comparison.parent.energy, 1);
  assert.equal(note.comparison.parent.rowIndex, 18);
  assert.equal(note.comparison.children.length, 10);
  const groups = groupIncludedMeters(note.comparison.children);
  assert.deepEqual(groups[0].meters, [1, 2, 3, 4]);
  assert.equal(groups.filter((g) => g.name === 'Heat Exchanger').length, 1);
  assert.equal(note.comparison.excess, note.comparison.total - 1);
  assert.ok(!note.message.includes('Heat Exchanger and Heat Exchanger'));
  assert.match(note.message, /Heat Exchanger, meters 1, 2, 3, 4/);
  assert.match(note.message, /1 kWh/);
});
test('component-net and missing-meter notes point to exact source components', () => {
  const d = reportPeriods('JRE', '2026-10-27')[0];
  d.rows[15].end[2] = '1001';
  let r = calculateDraft(d),
    note = r.issues.find((i) => i.code === 'NET_USAGE_NEGATIVE' && i.rowIndex === 15);
  assert.equal(note.comparison.parent.meterIndex, 2);
  assert.equal(note.comparison.parent.energy, 1);
  assert.deepEqual(
    note.comparison.children.map((c) => [c.rowIndex, c.meterIndex]),
    [[3, 5]],
  );
  d.rows[3].end[5] = '';
  r = calculateDraft(d);
  note = r.issues.find((i) => i.code === 'DEPENDENCY_UNAVAILABLE' && i.rowIndex === 15);
  assert.equal(note.comparison.children[0].energy, null);
  assert.match(note.message, /Window, meter 6/);
});
test('comparison descriptions use the supplied plant units without inventing relationships', () => {
  const c = {
    parent: { name: 'Building A', rowIndex: 4, meterIndex: null, energy: 0.1, unit: 'MWh' },
    children: [{ name: 'Included meter', rowIndex: 5, meterIndex: 1, energy: 0.10000001 }],
    total: 0.10000001,
    excess: 0.00000001,
  };
  assert.match(comparisonMessage(c), /0.00000001 MWh/);
  assert.match(comparisonMessage(c), /meter 2/);
});

test('JRE T1–T4 add precise unnumbered notes without changing meters, raw export, worksheet or graphs', () => {
  const d = exampleDraft('JRE'),
    before = calculateDraft(d),
    raw = exportRawReading(d).text;
  const previous = reportSnapshot(d);
  d.additionalReadings = [
    { start: '999999999.123456', end: '999999999.123457' },
    { start: '123,25', end: '126.75' },
    { start: '0', end: '0' },
    { start: '100', end: '115' },
  ];
  const result = calculateDraft(d),
    snapshot = reportSnapshot(d);
  assert.equal(result.success, true);
  assert.match(
    result.mainText,
    /Additional readings:\nT1 consumption: 0.000001 kWh\nT2 consumption: 3.5 kWh\nT3 consumption: 0 kWh\nT4 consumption: 15 kWh$/,
  );
  for (const key of [
    'calculatedRows',
    'totalDirectEnergy',
    'subAreasSumKWh',
    'gapKWh',
    'gapPercent',
    'worksheetText',
  ])
    assert.deepEqual(result[key], before[key]);
  assert.deepEqual(graphValues(snapshot, 'JRE'), graphValues(previous, 'JRE'));
  assert.equal(exportRawReading(d).text, raw);
  assert.doesNotMatch(formatBlankReadingTemplate('JRE'), /T[1-4]/);
  assert.deepEqual(snapshot.draft.additionalReadings, d.additionalReadings);
  assert.equal(snapshot.output.additionalReadings[1].value, '3.5');
  assert.match(
    generateFullIndonesiaReport(result, calculateDraft(exampleDraft('UNILAND'))),
    /T4 consumption: 15 kWh/,
  );
  const other = exampleDraft('UNILAND');
  other.additionalReadings = d.additionalReadings;
  assert.doesNotMatch(calculateDraft(other).mainText, /T[1-4] consumption/);
  assert.doesNotMatch(previous.output.reportText, /Additional readings/);
  d.endDate = '2026-09-19';
  const combinedPeriod = calculateDraft(d);
  assert.match(combinedPeriod.mainText, /3 DAYS/);
  assert.match(combinedPeriod.mainText, /T4 consumption: 15 kWh/);
});

test('empty optional pairs are omitted; partial and invalid pairs cannot become completed reports', () => {
  const d = exampleDraft('JRE');
  d.additionalReadings = emptyAdditionalReadings();
  assert.equal(calculateDraft(d).success, true);
  assert.doesNotMatch(calculateDraft(d).mainText, /Additional readings/);
  for (const end of ['', '1e3', '-1', '1,000.25', '1000000000001', '1.1234567']) {
    d.additionalReadings[0] = { start: '100', end };
    assert.equal(calculateDraft(d).success, false);
    assert.throws(() => reportSnapshot(d), /INCOMPLETE_REPORT/);
  }
  for (const end of ['-', '99']) {
    d.additionalReadings[0] = { start: '100', end };
    const result = calculateDraft(d);
    assert.equal(result.success, true);
    assert.match(result.mainText, /T1 consumption: - kWh/);
    assert.match(result.checks, /T1:/);
  }
  assert.equal(calculateAdditionalReadings()[0].active, false);
});

test('additional pairs survive partial draft restore and date movement without inventing observations', () => {
  const d = exampleDraft('JRE');
  const restore = (input) =>
    restoreDrafts(
      JSON.stringify({ version: 4, drafts: { UNILAND: createDraft('UNILAND'), JRE: input } }),
    ).JRE;
  assert.equal(restore(d).additionalReadings, undefined);
  d.additionalReadings = emptyAdditionalReadings();
  d.additionalReadings[0] = { start: '100,00', end: '120.50' };
  const next = nextDayDraft(d);
  assert.deepEqual(next.additionalReadings[0], { start: '120.50', end: '' });
  assert.deepEqual(
    changeDraftPeriod(d, d.endDate, next.endDate).additionalReadings,
    next.additionalReadings,
  );
  const interim = changeDraftPeriod(d, d.endDate, d.endDate);
  assert.deepEqual(
    changeDraftPeriod(interim, d.endDate, next.endDate, d).additionalReadings,
    next.additionalReadings,
  );
  assert.deepEqual(restore(next).additionalReadings, next.additionalReadings);
  assert.throws(() => nextDayDraft(restore(next)), /end readings/);
  d.additionalReadings[0].end = '';
  assert.throws(() => nextDayDraft(d), /T1/);
  assert.deepEqual(restore(d).additionalReadings, d.additionalReadings);
  d.additionalReadings[0].start = 123;
  assert.throws(() => restore(d), /additional readings/);
  d.additionalReadings = [];
  assert.throws(() => restore(d), /additional readings/);
});

test('legacy UNILAND pairs remain recoverable but never become JRE readings or new UNILAND notes', () => {
  const legacy = exampleDraft('UNILAND');
  legacy.additionalReadings = emptyAdditionalReadings();
  legacy.additionalReadings[0] = { start: '100.25', end: 'unfinished' };
  const before = structuredClone(legacy);
  const restored = restoreDrafts(
    JSON.stringify({ version: 4, drafts: { JRE: createDraft('JRE'), UNILAND: legacy } }),
  );
  assert.deepEqual(restored.UNILAND.additionalReadings, legacy.additionalReadings);
  assert.equal(restored.JRE.additionalReadings, undefined);
  const snapshot = reportSnapshot(restored.UNILAND);
  assert.deepEqual(snapshot.draft.additionalReadings, legacy.additionalReadings);
  assert.doesNotMatch(snapshot.output.reportText, /T[1-4] consumption|Additional readings/);
  assert.equal(calculateDraft(restored.UNILAND).success, true);
  assert.equal(nextDayDraft(restored.UNILAND).additionalReadings[0].start, 'unfinished');
  assert.deepEqual(legacy, before);
});

test('JRE air flow and compressor efficiency use the confirmed boundary in all modes', () => {
  for (const draft of reportPeriods('JRE', '2026-11-12')) {
    draft.airCompressor = { start: '999999999.123456', end: '1000000099.123456' };
    const report = calculateDraft(draft);
    const factor =
      draft.periodKind === 'workingHours' ? 4 : draft.periodKind === 'nightShift' ? 6 : 10;
    assert.equal(report.airCompressorResult.value, '100');
    assert.equal(report.airCompressorResult.electricity, String(factor * 44));
    assert.equal(report.airCompressorResult.ratio, String((factor * 44) / 100));
    assert.match(report.reportSectionText, /Air Compressor: 100 Nm³/);
    assert.equal(graphValues(reportSnapshot(draft), 'JRE').u5, 100);
    const excel = buildExcelRow(draft, report);
    assert.equal(excel.values[excel.columns.findIndex((c) => c.column === 'AB')], '100');
    assert.equal(
      excel.values[excel.columns.findIndex((c) => c.column === 'AC')],
      String((factor * 44) / 100),
    );
  }
  for (const draft of reportPeriods('JRE', '2026-11-11')) {
    draft.airCompressor = { start: '10', end: '20' };
    const result = calculateDraft(draft);
    assert.equal(result.airCompressorResult.applicable, false);
    assert.doesNotMatch(result.reportSectionText, /Air Compressor: 10 Nm³/);
    assert.deepEqual(draft.airCompressor, { start: '10', end: '20' });
  }
  const uniland = reportPeriods('UNILAND', '2026-11-12')[0];
  assert.equal(calculateDraft(uniland).airCompressorResult.applicable, false);
});

test('zero compressor inputs are valid; missing energy or zero flow never fabricates an efficiency', () => {
  const draft = reportPeriods('JRE', '2026-11-12')[0];
  for (const index of [11, 12, 13, 14]) draft.rows[index].end = [...draft.rows[index].start];
  draft.airCompressor = { start: '1', end: '101' };
  assert.equal(calculateDraft(draft).airCompressorResult.ratio, '0');
  draft.rows[12].end[0] = '';
  assert.equal(calculateDraft(draft).airCompressorResult.ratio, '');
  draft.airCompressor.end = '1';
  const report = calculateDraft(draft),
    excel = buildExcelRow(draft, report);
  assert.equal(report.airCompressorResult.value, '0');
  assert.equal(excel.values[excel.columns.findIndex((c) => c.column === 'AC')], '');
  assert.equal(excel.values.length, 49);
  for (const end of ['', '-', '0', 'bad']) {
    draft.airCompressor.end = end;
    assert.equal(calculateDraft(draft).airCompressorResult.ratio, '');
    assert.equal(reportSnapshot(draft, { allowPartial: true }).draft.airCompressor.end, end);
  }
});

test('air-only partial input is entered data and retains raw strings through restore and date movement', () => {
  const draft = createDraft('JRE', '2026-11-12', '2026-11-13');
  draft.airCompressor = { start: '0010,000001', end: '0020.000002' };
  assert.equal(hasEnteredData(draft), true);
  const saved = restoreDrafts(
    JSON.stringify({ version: 4, drafts: { JRE: draft, UNILAND: createDraft('UNILAND') } }),
  ).JRE;
  assert.deepEqual(saved.airCompressor, draft.airCompressor);
  assert.equal(calculateDraft(saved).airCompressorResult.value, '10.000001');
  assert.deepEqual(changeDraftPeriod(saved, '2026-11-13', '2026-11-14').airCompressor, {
    start: '0020.000002',
    end: '',
  });
  saved.rows.forEach((row) => row.end.fill('100'));
  assert.deepEqual(nextDayDraft(saved).airCompressor, { start: '0020.000002', end: '' });
  const old = structuredClone(draft);
  old.meterLayout = 7;
  delete old.airCompressor;
  old.utilities.pop();
  const restored = restoreDrafts(
    JSON.stringify({ version: 4, drafts: { JRE: old, UNILAND: createDraft('UNILAND') } }),
  ).JRE;
  assert.deepEqual(restored.rows, old.rows);
  assert.deepEqual(restored.utilities.slice(0, 5), old.utilities);
  assert.deepEqual(restored.airCompressor, { start: '', end: '' });
  delete draft.airCompressor;
  assert.throws(
    () =>
      restoreDrafts(
        JSON.stringify({ version: 4, drafts: { JRE: draft, UNILAND: createDraft('UNILAND') } }),
      ),
    /Air Compressor/,
  );
});

test('air observations share only matching timestamps and conflicting values remain conflicts', () => {
  const periods = reportPeriods('JRE', '2026-11-12');
  periods[1].airCompressor = { start: '10', end: '14' };
  const shared = shareUtilityEdits(periods, 'workingHours', [
    { kind: 'airCompressor', side: 'end' },
  ]);
  assert.equal(shared[2].airCompressor.start, '14');
  assert.equal(shared[0].airCompressor.end, '');
  shared[2].airCompressor.start = '15';
  assert.ok(utilityConflicts(shared).some((c) => c.kind === 'airCompressor'));
  const next = createDraft('JRE', '2026-11-13', '2026-11-14');
  shared[0].airCompressor.end = '20';
  assert.equal(moveUtilityPeriod(next, shared[0], []).airCompressor.start, '20');
});

for (const plant of ['JRE', 'UNILAND']) {
  test(
    plant +
      ' water uses cumulative end minus start with exact decimal subtraction and original report date',
    () => {
      const d = exampleDraft(plant);
      d.water = { start: '999999999.123456', end: '999999999.123457' };
      const result = calculateDraft(d);
      assert.equal(result.waterResult.value, '0.000001');
      assert.match(result.mainText, /SEPTEMBER 16, 2026/);
      assert.match(result.mainText, /Water: 0.000001 m³/);
      d.water = { start: '123,25', end: '126.75' };
      d.utilities[4].value = '999'; // Legacy/client totals never override raw readings.
      const snapshot = reportSnapshot(d);
      assert.match(snapshot.output.reportText, /Water: 3.5 m³/);
      assert.deepEqual(snapshot.draft.water, d.water);
      assert.equal(graphValues(snapshot, plant).u4, 3.5);
      assert.equal(calculateWater({ start: '0', end: '0' }).value, '0');
    },
  );

  test(
    plant +
      ' water stays optional, but partial or invalid readings cannot be saved as a completed report',
    () => {
      assert.equal(calculateWater(undefined).active, false);
      assert.equal(calculateWater({ start: '', end: '' }).active, false);
      const d = exampleDraft(plant);
      for (const end of ['', '1e3', '1,000.25', '-1', '1000000000001', '1.1234567']) {
        d.water = { start: '100', end };
        assert.equal(calculateDraft(d).success, false);
        assert.throws(() => reportSnapshot(d), /INCOMPLETE_REPORT/);
      }
      for (const end of ['-', '99']) {
        d.water = { start: '100', end };
        const result = calculateDraft(d);
        assert.equal(result.success, true);
        assert.match(result.mainText, /Water: - m³/);
        assert.ok(result.issues.some((i) => i.code.startsWith('WATER_')));
      }
    },
  );

  test(
    plant +
      ' water drafts survive restore, date changes and next day without inventing old raw readings',
    () => {
      const d = exampleDraft(plant);
      d.water = { start: '100,00', end: '120.50' };
      const restore = (input) =>
        restoreDrafts(
          JSON.stringify({
            version: 4,
            drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND'), [plant]: input },
          }),
        )[plant];
      assert.deepEqual(restore(d).water, d.water);
      const next = nextDayDraft(d);
      assert.deepEqual(next.water, { start: '120.50', end: '' });
      assert.deepEqual(changeDraftPeriod(d, d.endDate, next.endDate).water, next.water);
      d.water.end = '';
      assert.throws(() => nextDayDraft(d), /water reading/);
      d.water.start = 123;
      assert.throws(() => restore(d), /water readings/);
      delete d.water;
      d.utilities[4] = { value: '12.5', note: 'Existing saved consumption' };
      const legacy = restore(d);
      assert.equal(legacy.water, undefined);
      assert.match(calculateDraft(legacy).mainText, /Water: 12.5 m³/);
      assert.equal(nextDayDraft(legacy).water, undefined);
    },
  );
}
test('a malformed reading blocks the report, also beside an unavailable one', () => {
  for (const [start, end] of [
    ['12 kWh', '-'],
    ['-', '1.2.3'],
  ])
    for (const name of ['Crusher Machine', 'Air Compressor 1#']) {
      const d = complete();
      d.rows[set(d, name, start, end)].inactive = name !== 'Crusher Machine';
      const result = calculateDraft(d);
      assert.equal(result.success, false);
      assert.equal(value(result, name), null);
      assert.deepEqual(
        result.issues.map(({ code }) => code),
        ['INVALID_READING'],
      );
    }
});
test('a falling air flow counter is unavailable with a check note and does not block the report', () => {
  const d = complete('JRE', '2026-11-12', '2026-11-13');
  d.airCompressor = { start: '900', end: '5' };
  const result = calculateDraft(d);
  assert.equal(result.success, true);
  assert.match(result.mainText, /^- Air Compressor: - Nm³$/m);
  assert.deepEqual(
    result.issues.map(({ code, level }) => [code, level]),
    [['AIR_FLOW_READING', 'WARNING']],
  );
  assert.match(result.checks, /flow reading decreased/);
  const row = buildExcelRow(d, result);
  const cell = (column) => row.values[row.columns.findIndex((c) => c.column === column)];
  assert.deepEqual([cell('AB'), cell('AC')], ['-', '']);
});
