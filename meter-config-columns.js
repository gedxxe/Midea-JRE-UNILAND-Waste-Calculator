import { columnNumber } from './meter-config.js';

export { columnNumber };

export function columnLetter(number) {
  if (!Number.isInteger(number) || number < 1 || number > 16384)
    throw new RangeError('Excel column is outside A–XFD');
  let letter = '';
  while (number > 0) {
    number--;
    letter = String.fromCharCode(65 + (number % 26)) + letter;
    number = Math.floor(number / 26);
  }
  return letter;
}

export function normalizeColumnInput(text) {
  if (typeof text !== 'string') return null;
  const letter = text.trim().toUpperCase();
  return Number.isFinite(columnNumber(letter)) ? letter : null;
}

function layout(start, columns) {
  return {
    startColumn: columnLetter(start),
    columns: columns.map((column, index) => ({ ...column, column: columnLetter(start + index) })),
  };
}

export function assignColumnLetter(excel, index, letter) {
  const target = columnNumber(normalizeColumnInput(letter));
  if (!Number.isFinite(target)) return { ok: false, code: 'EXCEL_COLUMN_FORMAT' };
  const { columns } = excel;
  if (!Number.isInteger(index) || index < 0 || index >= columns.length)
    return { ok: false, code: 'EXCEL_COLUMN_INDEX' };

  const start = columnNumber(excel.startColumn);
  const origin = start + index;
  if (target === origin) return { ok: true, excel: layout(start, columns), change: 'none' };

  const first = Math.min(start, target);
  const last = Math.max(start + columns.length - 1, target);
  const blank = { kind: 'blank' };
  const next = Array.from(
    { length: last - first + 1 },
    (_, i) => columns[first + i - start] ?? blank,
  );
  const destination = next[target - first];
  const removable = (column) => column.kind === 'blank' && !column.name;
  next[target - first] = columns[index];
  next[origin - first] = destination;

  let left = 0;
  let right = next.length;
  while (left < right && removable(next[left])) left++;
  while (left < right && removable(next[right - 1])) right--;
  if (left === right) {
    left = target - first;
    right = left + 1;
  }
  if (right - left > 128) return { ok: false, code: 'EXCEL_TOO_MANY_COLUMNS' };

  return {
    ok: true,
    excel: layout(first + left, next.slice(left, right)),
    change: removable(destination) ? 'moved' : 'swapped',
  };
}

export function setStartColumn(excel, letter) {
  const start = columnNumber(normalizeColumnInput(letter));
  if (!Number.isFinite(start) || start + excel.columns.length - 1 > 16384)
    return { ok: false, code: 'EXCEL_COLUMN_FORMAT' };
  return {
    ok: true,
    excel: layout(start, excel.columns),
    change: excel.startColumn === columnLetter(start) ? 'none' : 'moved',
  };
}
