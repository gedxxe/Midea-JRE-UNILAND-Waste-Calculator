import { isWorkingHours, validTime } from './reading-period.js';
import { configForFactory, meterConfigView, publicMeterConfigProjection } from './meter-config.js';
import { decimalText, validDate } from './numbers.js';

function ratioAnnotation(row, meterIndex) {
  if (row.ratioLabel?.includes('/')) {
    const [numerator, denominator] = row.ratioLabel.split('/');
    return ` ((Ratio ${numerator})/${denominator})`;
  }
  return row.factors[meterIndex] === 1 ? '' : ` (Ratio ${row.factors[meterIndex]})`;
}

// Schema only: never read a draft, session, date or previously entered value.
export function formatBlankReadingTemplate(
  plantKey,
  working = false,
  config,
  { includeNotes = false, projection } = {},
) {
  const selected = projection ? null : configForFactory(plantKey, config);
  const version = projection?.version ?? selected?.version ?? 0;
  const visible = projection ?? publicMeterConfigProjection(selected.document);
  if (visible.factory !== plantKey) throw new RangeError('Unknown factory');
  const rows = visible.rows.map((row) => ({
    ...row,
    no: row.reportNo,
    factors: row.meters.map(({ factor }) => (factor.kind === 'direct' ? 1 : factor.value)),
  }));
  const lines = rows.map(
    (row) =>
      `${row.no}. ${row.name}: ${row.factors.map((_, mi) => '____' + ratioAnnotation(row, mi)).join(' + ')}`,
  );
  const notes =
    includeNotes &&
    selected?.document.rows
      .filter((row) => !row.archived && row.notes)
      .map(({ name, notes }) => `# Equipment note for ${name}: ${notes.replace(/\s*\n\s*/g, ' ')}`);
  return `${visible.name ?? plantKey}${version ? `\nMeter config version: ${version}` : ''}\n\nDD/MM/YYYY${working ? '\nReading time: HH:MM WIB' : ''}\n\n${lines.join('\n')}${plantKey === 'JRE' ? '\n\nAir Compressor Flow: ____ Nm³' : ''}${notes?.length ? '\n\n' + notes.join('\n') : ''}`;
}

// Export one cumulative reading column. Never apply factors or compare endpoints.
export function exportRawReading(draft, side = 'end', config) {
  const result = formatReadingColumn(draft, side, config);
  return result.issues.length ? { ...result, text: '' } : result;
}

// The import editor also needs an editable template for incomplete columns.
// Keep empty cells empty; exportRawReading validates filled exports before copying.
export function formatReadingColumn(draft, side, config) {
  const schema = ['JRE', 'UNILAND'].includes(draft?.plantKey)
    ? meterConfigView(draft.plantKey, config, draft.meterConfigVersion ?? 0)
    : null;
  if (
    !schema?.rows ||
    !['start', 'end'].includes(side) ||
    draft.rows?.length !== schema.document.rows.length
  )
    return { text: '', issues: [{ code: 'SHAPE' }] };
  const date = draft[side + 'Date'];
  const issues = validDate(date) ? [] : [{ code: 'DATE' }];
  const time = isWorkingHours(draft) ? draft[side + 'Time'] : null;
  if (time !== null && !validTime(time)) issues.push({ code: 'TIME' });
  const lines = schema.rows.map((row) => {
    const rowIndex = row.storageIndex;
    const values = draft.rows[rowIndex]?.[side];
    if (!Array.isArray(values) || values.length !== schema.document.rows[rowIndex].meters.length) {
      issues.push({ code: 'SHAPE', rowIndex });
      return '';
    }
    const terms = row.slots.map(({ storageIndex: meterIndex }, slot) => {
      const value = values[meterIndex];
      const raw = typeof value === 'string' ? value.trim() : '';
      if (!raw && row.zeroWhenUnavailable?.includes(slot))
        return '____' + ratioAnnotation(row, slot);
      if (!raw || (raw !== '-' && decimalText(raw) === null))
        issues.push({ code: raw ? 'INVALID' : 'EMPTY', rowIndex, meterIndex });
      // A leading plus is redundant and would collide with the meter separator.
      const reading = raw.replace(/^\+/, '');
      return reading + ratioAnnotation(row, slot);
    });
    return `${row.no}. ${row.name}: ${terms.join(' + ')}`;
  });
  const [year, month, day] = validDate(date) ? date.split('-') : [];
  const dateText = validDate(date) ? `${day}/${month}/${year}` : '';
  return {
    text: `${schema.name}${schema.version ? `\nMeter config version: ${schema.version}` : ''}\n\n${dateText}${time !== null ? '\nReading time: ' + time + ' WIB' : ''}\n\n${lines.join('\n')}`,
    issues,
  };
}
