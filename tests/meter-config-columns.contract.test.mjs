import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateDraft } from '../engine.js';
import { buildExcelRow, excelRowToTSV } from '../excel-row.js';
import { validateMeterConfig } from '../meter-config.js';
import {
  assignColumnLetter,
  columnLetter,
  columnNumber,
  normalizeColumnInput,
  setStartColumn,
} from '../meter-config-columns.js';
import { buildBuiltinMeterConfig } from '../meter-config-seed.js';
import { reportPeriods } from './fixtures/report-periods.mjs';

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
