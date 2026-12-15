import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignColumnLetter,
  columnLetter,
  columnNumber,
  normalizeColumnInput,
  setStartColumn,
} from '../meter-config-columns.js';
import { buildBuiltinMeterConfig, validateMeterConfig } from '../meter-config.js';

test('Excel column input uses the same bounds as the validator', () => {
  assert.equal(normalizeColumnInput(' aa '), 'AA');
  assert.equal(columnNumber('AA'), 27);
  assert.equal(columnLetter(16384), 'XFD');
  assert.equal(normalizeColumnInput('XFE'), null);
  assert.throws(() => columnLetter(16385), RangeError);
});

test('moving, swapping and shifting Excel columns preserves the published source descriptors', () => {
  const document = buildBuiltinMeterConfig('JRE');
  const original = structuredClone(document.excel);
  const move = assignColumnLetter(document.excel, 0, 'b');
  assert.equal(move.change, 'moved');
  assert.deepEqual(move.excel.columns.slice(0, 4), [
    { ...original.columns[0], column: 'B' },
    { column: 'C', kind: 'blank' },
    { column: 'D', kind: 'blank' },
    { column: 'E', kind: 'blank' },
  ]);
  const swap = assignColumnLetter(move.excel, 4, 'G');
  assert.equal(swap.change, 'swapped');
  const shift = setStartColumn(swap.excel, 'D');
  assert.equal(shift.excel.startColumn, 'D');
  assert.deepEqual(shift.excel.columns[4], { ...original.columns[2], column: 'H' });
  assert.deepEqual(shift.excel.columns[5], { ...original.columns[1], column: 'I' });
  assert.deepEqual(document.excel, original);

  const validation = validateMeterConfig(
    {
      factory: 'JRE',
      document: { ...document, excel: shift.excel },
      baseVersion: 0,
      effectiveFrom: '2026-12-12T08:00+07:00',
      reason: 'Match the workbook columns',
    },
    { nowWIB: '2026-12-15T08:00+07:00' },
  );
  assert.deepEqual(validation.issues, []);
  assert.deepEqual(validation.diff.excel.find(({ column }) => column === 'E')?.to, {
    kind: 'blank',
  });
});

test('named blanks swap without losing their names and the range limit applies after trimming', () => {
  const excel = {
    startColumn: 'A',
    columns: [
      { column: 'A', kind: 'separator' },
      { column: 'B', kind: 'blank', name: 'Helium' },
    ],
  };
  const swap = assignColumnLetter(excel, 0, 'B');
  assert.equal(swap.change, 'swapped');
  assert.deepEqual(swap.excel.columns[0], { column: 'A', kind: 'blank', name: 'Helium' });
  assert.deepEqual(assignColumnLetter(excel, 0, 'XFD'), {
    ok: false,
    code: 'EXCEL_TOO_MANY_COLUMNS',
  });
  const single = { startColumn: 'B', columns: [excel.columns[1]] };
  assert.equal(assignColumnLetter(single, 0, 'XFD').excel.startColumn, 'XFD');
  assert.deepEqual(setStartColumn(excel, 'XFD'), { ok: false, code: 'EXCEL_COLUMN_FORMAT' });
});
