import { normalizeName, round, formatNumber } from './numbers.js';
import { configForFactory } from './meter-config.js';

export const BUILTIN_WORKSHEET_HEADERS = {
  JRE: [
    'Date',
    'Indoor',
    'Outdoor',
    'Window',
    'Dehumidifier',
    'Heat Exchanger',
    'Piping All',
    'Piping #1',
    'Piping #3',
    'Injection',
    'Crusher',
    'Cooling',
    'Structural',
    'Control Room',
    'IQC & OQC',
    'New Lab',
    'Warehouse',
    'Charger Fork',
    'Office',
  ],
  UNILAND: [
    'Indoor Area',
    'Outdoor Area',
    'Indoor',
    'Outdoor',
    'HE & Piping',
    'Vacuum Box Indoor',
    'Vacuum Box Outdoor',
    'Outdoor Line Compressor Area',
    'Machine Stamping',
    'Injection Molding',
    'PCB Trial Line',
    '10HP Enthalpy Lab',
    '20HP Climate Chamber',
    'OQC Testing Room B',
    'IQC Testing Room B',
    'Charger Forklift Area',
  ],
};

export function buildWorksheet(plantKey, reportDate, rows, config) {
  const { document, version } = configForFactory(plantKey, config);
  const known = new Map(
    document.rows.filter((row) => !row.archived).map(({ name, id }) => [normalizeName(name), id]),
  );
  const byId = new Map();
  for (const row of rows) {
    const id = row.id ?? (version === 0 ? known.get(normalizeName(row.name)) : undefined);
    if (id && !byId.has(id))
      byId.set(id, !row.missing && Number.isFinite(row.totalEnergy) ? row.totalEnergy : null);
  }
  const { dateHeader, columns } = document.worksheet;
  const headers = columns.map(({ header }) => header);
  const values = columns.map(({ kind, operands }) => {
    const items = operands.map((id) => byId.get(id) ?? null);
    if (kind === 'equipment') return items[0];
    return items.includes(null)
      ? null
      : round(
          items.reduce((sum, value) => sum + value),
          8,
        );
  });
  const derived =
    plantKey === 'JRE'
      ? { pipingAll: values[5] }
      : { indoorArea: values[0], outdoorArea: values[1] };
  if (dateHeader) {
    headers.unshift(dateHeader);
    values.unshift(reportDate || '');
  }
  return { headers, values, derived };
}

function formatWorksheetCell(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  if (Math.abs(value) < 1e-9) return '0';
  return formatNumber(value, 8);
}

export function worksheetRowToTSV(worksheet) {
  return worksheet.values.map(formatWorksheetCell).join('\t');
}

export function worksheetPreview(worksheet) {
  return worksheet.headers
    .map((header, i) => `${header}: ${formatWorksheetCell(worksheet.values[i])}`)
    .join('\n');
}
