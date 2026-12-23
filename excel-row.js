import { normalizeName, round, formatNumber, decimalText, scaledReading } from './numbers.js';
import { configForFactory } from './meter-config.js';
import { GASES, gasMassText } from './gas.js';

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

// The saved worksheet row: a golden baseline checks that its text never changes.
export function worksheetRowToTSV(worksheet) {
  return worksheet.values.map(formatWorksheetCell).join('\t');
}

export function worksheetPreview(worksheet) {
  return worksheet.headers
    .map((header, i) => `${header}: ${formatWorksheetCell(worksheet.values[i])}`)
    .join('\n');
}

const row = (column, name, unit = 'kWh') => ({ column, name, unit, source: 'row' });
const blank = (column, name, source = 'unmapped') => ({ column, name, source });
const utility = (column, name, unit, index, gas) => ({
  column,
  name,
  unit,
  index,
  gas,
  source: 'utility',
});

// Column positions from Daily Monitoring, header row 3. Keep every slot, including separators.
export const EXCEL_LAYOUTS = {
  JRE: {
    start: 'E',
    end: 'BA',
    separator: 'AR',
    columns: [
      ...['T1', 'T2', 'T3', 'T4'].map((name, index) => ({
        column: String.fromCharCode(69 + index),
        name,
        unit: 'kWh',
        source: 'additional',
        index,
      })),
      { column: 'I', name: 'Sub-meter minus main meter', unit: 'kWh', source: 'gapKWh' },
      { column: 'J', name: 'Sub-meter total', unit: 'kWh', source: 'subAreasSumKWh' },
      row('K', 'Indoor'),
      row('L', 'Outdoor'),
      row('M', 'Window'),
      row('N', 'Dehumidifier'),
      row('O', 'Heat Exchanger'),
      row('P', 'Piping Building 1#'),
      row('Q', 'Piping Building 3#'),
      row('R', 'Injection Molding'),
      row('S', 'Crusher Machine'),
      row('T', 'Cooling Tower and Water Pump Injection Molding'),
      row('U', 'Area Repair Injection Molding'),
      row('V', 'Electricity Building 3#'),
      row('W', 'Nitrogen and Refrigerant Station'),
      row('X', 'New Air Compressor 1#'),
      row('Y', 'New Air Compressor 2#'),
      row('Z', 'Dryer and Cooling Tower New Air Compressor'),
      row('AA', 'Air Compressor 1#'),
      { column: 'AB', name: 'Flow Meter Air Compressor', unit: 'Nm³', source: 'airFlow' },
      {
        column: 'AC',
        name: 'Air Compressor electricity / flow',
        unit: 'kWh/Nm³',
        source: 'airRatio',
      },
      row('AD', 'Structural Laboratory'),
      row('AE', 'Test Control Room'),
      row('AF', 'IQC and OQC Room'),
      row('AG', 'New Laboratory'),
      row('AH', 'Crane Hoist Building 3#'),
      row('AI', 'Charging Forklift Building 3#'),
      row('AJ', 'Electricity Building 2#'),
      row('AK', 'Charging Forklift Building 2'),
      row('AL', 'All Office Building'),
      row('AM', 'Warehouse Area'),
      row('AN', 'Warehouse Lighting'),
      row('AO', 'Server Room'),
      row('AP', 'Utility Area'),
      row('AQ', 'Heater LPG'),
      blank('AR', '', 'separator'),
      utility('AS', 'LPG', 'kg', 0, 'LPG'),
      utility('AT', 'Oxygen', 'kg', 1, 'O2'),
      utility('AU', 'Nitrogen', 'kg', 2, 'N2'),
      utility('AV', 'Refrigerant R32', 'kg', 3, 'R32'),
      blank('AW', 'Helium Indoor'),
      blank('AX', 'Helium Outdoor'),
      blank('AY', 'Helium Dehumidifier'),
      blank('AZ', 'Helium Window'),
      { column: 'BA', name: 'Clean Water Total', unit: 'm³', source: 'water', index: 4 },
    ],
  },
  UNILAND: {
    start: 'BE',
    end: 'CV',
    separator: 'CO',
    columns: [
      row('BE', 'Indoor'),
      blank('BF', 'Jaringan Indoor'),
      row('BG', 'Outdoor'),
      row('BH', 'Heat Exchanger'),
      row('BI', 'Building A', 'MWh'),
      blank('BJ', 'DP External A'),
      row('BK', 'Building B', 'MWh'),
      row('BL', 'PP hydrant', 'MWh'),
      row('BM', 'SDP pompa', 'MWh'),
      row('BN', 'Dp power house', 'MWh'),
      blank('BO', 'Server Room'),
      row('BP', 'Trafo 1', 'MWh'),
      row('BQ', 'Trafo 2', 'MWh'),
      row('BR', 'Trafo 3', 'MWh'),
      row('BS', 'Piping'),
      row('BT', 'Energy Area'),
      row('BU', 'New Office Building A'),
      row('BV', 'Line PCB Trial Product'),
      row('BW', 'Vacum box indoor'),
      row('BX', 'Vacum box outdoor'),
      row('BY', 'Compressor 1#'),
      row('BZ', 'Compressor 2#'),
      row('CA', 'Line compressor outdoor'),
      row('CB', 'SV window'),
      row('CC', 'Injection Molding'),
      row('CD', 'Nitrogen Area'),
      row('CE', 'Refrigant and LPG area'),
      row('CF', '10HP Enthalpy Difference Lab'),
      row('CG', '20HP Test chamber Lab'),
      row('CH', 'Painting'),
      row('CI', 'Dryer'),
      blank('CJ', 'Spot Welding Machine'),
      row('CK', 'Machine Stamping'),
      row('CL', 'OQC- Testing Room B'),
      row('CM', 'IQC- Testing Room B'),
      row('CN', 'Charger Forklift Area'),
      blank('CO', '', 'separator'),
      utility('CP', 'Air Compressor', 'Nm³', 1),
      utility('CQ', 'Nitrogen', 'mmH2O', 3, 'N2'),
      utility('CR', 'Oxygen', 'mmWC', 2, 'O2'),
      utility('CS', 'LPG', 'Nm³ / %', 0, 'LPG'),
      { column: 'CT', name: 'Non-Production Water', unit: 'm³', source: 'water', index: 4 },
      utility('CU', 'R454B', 'mm', 6),
      utility('CV', 'R32', 'mm', 5, 'R32'),
    ],
  },
};
for (const layout of Object.values(EXCEL_LAYOUTS)) {
  layout.columns.forEach(Object.freeze);
  Object.freeze(layout.columns);
  Object.freeze(layout);
}
Object.freeze(EXCEL_LAYOUTS);

function number(value) {
  if (typeof value === 'string') value = value.trim();
  if (value === '' || value === undefined || value === null) return '';
  if (value === '-') return '-';
  if (typeof value === 'number') return Number.isFinite(value) ? formatNumber(value, 8) : '-';
  const normalized = decimalText(value);
  if (normalized === null) return '-';
  const [whole, fraction = ''] = normalized.split('.');
  const decimals = fraction.replace(/0+$/, '');
  return BigInt(whole).toString() + (decimals ? '.' + decimals : '');
}

function rawGasBalance(draft, id, result) {
  if (result.kg === null || result.errors.length || result.unavailable) return '-';
  const entry = draft.gas?.entries[GASES.findIndex((gas) => gas.id === id)];
  if (!entry) return '-';
  const start = scaledReading(entry.start.reading),
    end = scaledReading(entry.end.reading);
  if (start === null || end === null) return '-';
  let balance = start - end;
  for (const refill of entry.refills) {
    const before = scaledReading(refill.before.reading),
      after = scaledReading(refill.after.reading);
    if (before === null || after === null) return '-';
    balance += after - before;
  }
  return formatNumber(Number(balance) / 1e6, 6);
}

export function buildExcelRow(draft, report, config) {
  const { document, version } = configForFactory(
    draft.plantKey,
    config,
    draft.meterConfigVersion ?? 0,
  );
  if (report.plantKey !== draft.plantKey) throw new RangeError('Unknown Excel layout');
  const layout = {
    start: document.excel.startColumn,
    end: document.excel.columns.at(-1).column,
    separator: document.excel.columns.find(({ kind }) => kind === 'separator')?.column,
    columns: document.excel.columns.map(({ kind, ref, ...column }) => {
      const source = { equipment: 'row', blank: 'unmapped' }[kind] ?? kind;
      return {
        ...column,
        source,
        ...(source === 'utility' ? { gas: column.gas } : {}),
        ...(version > 0 && ref ? { ref } : {}),
      };
    }),
  };
  // Exact names are the workbook contract; do not normalize them or select a later duplicate.
  const rowKey = (row) => (version ? row.id : row.name);
  const columnKey = (column) => (version ? column.ref : column.name);
  const rowsByName = new Map(),
    gasesById = new Map();
  for (const row of report.calculatedRows)
    if (!rowsByName.has(rowKey(row))) rowsByName.set(rowKey(row), row);
  for (const gas of report.gasResults) if (!gasesById.has(gas.gas)) gasesById.set(gas.gas, gas);
  const notes = layout.columns
    .filter((c) => c.source === 'unmapped' && c.name)
    .map((c) => ({ column: c.column, name: c.name, code: 'unmapped' }));
  const mapped = new Set(layout.columns.filter((c) => c.source === 'row').map(columnKey));
  for (const source of report.calculatedRows)
    if (!source.isTotal && source.name !== 'Total' && !mapped.has(rowKey(source)))
      notes.push({ name: source.name, code: 'unmappedRow' });
  const columns = layout.columns.map((column) =>
    draft.plantKey === 'UNILAND' && column.source === 'utility' && column.gas === 'LPG'
      ? { ...column, unit: gasesById.has('LPG') ? '%' : 'Nm³' }
      : column,
  );
  const values = columns.map((column) => {
    if (column.source === 'separator' || column.source === 'unmapped') return '';
    if (column.source === 'row') {
      const found = rowsByName.get(columnKey(column));
      if (found && String(found.unit).toLowerCase() !== column.unit.toLowerCase()) {
        notes.push({ column: column.column, name: column.name, code: 'unit' });
        return '-';
      }
      return found && !found.missing ? number(found.totalEnergy) : '-';
    }
    if (column.source === 'airFlow') return number(report.airCompressorResult?.value);
    if (column.source === 'airRatio') return number(report.airCompressorResult?.ratio);
    if (column.source === 'additional')
      return number(report.additionalReadings[column.index]?.value);
    if (column.source === 'water')
      return number(
        report.waterResult?.active
          ? report.waterResult.value
          : draft.utilities[column.index]?.value,
      );
    if (column.source === 'utility') {
      const gas = gasesById.get(column.gas);
      const value = gas
        ? draft.plantKey === 'UNILAND'
          ? rawGasBalance(draft, column.gas, gas)
          : gas.kg === null
            ? '-'
            : gasMassText(gas.kg, gas.kgText)
        : number(draft.utilities[column.index]?.value);
      if (gas && value !== '-' && Number(value) < 0)
        notes.push({ column: column.column, name: column.name, code: 'stockIncrease' });
      return value;
    }
    return report[column.source] === null ? '-' : number(report[column.source]);
  });
  return { ...layout, columns, values, notes };
}

export function excelRowToTSV(row) {
  return row.values.join('\t');
}

export function excelRowPreview(row) {
  return row.columns
    .map(
      (column, index) =>
        column.column +
        ': ' +
        (column.source === 'separator' ? 'Separator' : column.name) +
        (column.unit ? ' (' + column.unit + ')' : '') +
        ' = ' +
        (column.source === 'gapKWh' && Number(row.values[index]) > 0 ? '+' : '') +
        row.values[index],
    )
    .join('\n');
}
