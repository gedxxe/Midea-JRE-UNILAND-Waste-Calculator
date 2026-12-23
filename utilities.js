import {
  scaledReading,
  formatNumber,
  decimalText,
  scaledMeterFactor,
  validDate,
} from './numbers.js';
import { observationTime } from './reading-period.js';
import { meterConfigView } from './meter-config.js';

// Water: cumulative m³.
export function restoreWater(input) {
  if (input === undefined) return undefined;
  if (
    !input ||
    !['start', 'end'].every((side) => typeof input[side] === 'string' && input[side].length <= 50)
  )
    throw new Error('Invalid water readings.');
  return { start: input.start, end: input.end };
}

export function calculateWater(input) {
  const start = input?.start?.trim() || '',
    end = input?.end?.trim() || '';
  if (!start && !end) return { active: false, value: '', error: null };
  if (!start || !end) return { active: true, value: '', error: 'waterIncomplete' };
  const a = scaledReading(start),
    b = scaledReading(end);
  if ((start !== '-' && a === null) || (end !== '-' && b === null))
    return { active: true, value: '', error: 'waterInvalid' };
  if (start === '-' || end === '-') return { active: true, value: '-', error: null };
  if (b < a) return { active: true, value: '-', error: 'waterDecreased' };
  return { active: true, value: formatNumber(Number(b - a) / 1e6, 6), error: null };
}

export function nextWaterDay(input) {
  if (!input) return undefined;
  if (!input.start.trim() && !input.end.trim()) return { start: '', end: '' };
  if (input.end.trim() !== '-' && decimalText(input.end) === null)
    throw new Error('Complete a valid end water reading before moving to the next day.');
  return { start: input.end, end: '' };
}

// T1 to T4: extra JRE electricity meters.
export const ADDITIONAL_METERS = ['T1', 'T2', 'T3', 'T4'];
export const emptyAdditionalReadings = () => ADDITIONAL_METERS.map(() => ({ start: '', end: '' }));

export function restoreAdditionalReadings(input) {
  if (input === undefined) return undefined;
  if (
    !Array.isArray(input) ||
    input.length !== 4 ||
    input.some(
      (row) =>
        !row ||
        ['start', 'end'].some((side) => typeof row[side] !== 'string' || row[side].length > 50),
    )
  )
    throw new Error('Invalid additional readings.');
  return input.map(({ start, end }) => ({ start, end }));
}

export function calculateAdditionalReadings(input) {
  return ADDITIONAL_METERS.map((name, i) => {
    const start = input?.[i]?.start?.trim() || '',
      end = input?.[i]?.end?.trim() || '';
    let value = '',
      error = null;
    const active = Boolean(start || end);
    if (active) {
      const a = scaledReading(start),
        b = scaledReading(end);
      if (!start || !end) error = 'additionalIncomplete';
      else if ((start !== '-' && a === null) || (end !== '-' && b === null))
        error = 'additionalInvalid';
      else if (start === '-' || end === '-') {
        value = '-';
        error = 'additionalUnavailable';
      } else if (b < a) {
        value = '-';
        error = 'additionalDecreased';
      } else value = formatNumber(Number(b - a) / 1e6, 6);
    }
    return { name, active, value, error };
  });
}

export function nextAdditionalReadings(input) {
  if (!input) return undefined;
  return input.map(({ start, end }, i) => {
    if ((start.trim() || end.trim()) && end.trim() !== '-' && decimalText(end) === null)
      throw new Error(
        `${ADDITIONAL_METERS[i]}: complete a valid end reading before moving to the next day.`,
      );
    return { start: end, end: '' };
  });
}

// Air Compressor flow: cumulative Nm³, reported from this first baseline.
const AIR_FLOW_FROM = '2026-11-12T08:00';
export const COMPRESSOR_EQUIPMENT = Object.freeze([
  'New Air Compressor 1#',
  'New Air Compressor 2#',
  'Dryer and Cooling Tower New Air Compressor',
  'Air Compressor 1#',
]);
export function restoreAirCompressor(input) {
  try {
    return restoreWater(input);
  } catch {
    throw Error('Invalid Air Compressor readings.');
  }
}
export function nextAirCompressorDay(input) {
  try {
    return nextWaterDay(input);
  } catch {
    throw Error('Complete a valid end Air Compressor reading before moving to the next day.');
  }
}

const scaledText = (v) =>
  (v / 1000000n).toString() +
  (v % 1000000n ? '.' + (v % 1000000n).toString().padStart(6, '0').replace(/0+$/, '') : '');

export function calculateAirCompressor(draft, rows = [], config) {
  const applicable =
    draft.plantKey === 'JRE' &&
    validDate(draft.startDate) &&
    draft.startDate + 'T' + observationTime(draft, 'start') >= AIR_FLOW_FROM;
  const flow = calculateWater(draft.airCompressor);
  const result = { ...flow, applicable, ratio: '', electricity: '' };
  if (!applicable) return { ...result, active: false, value: '' };
  if (flow.active && !flow.error && flow.value !== '-')
    result.value = scaledText(
      scaledReading(draft.airCompressor.end) - scaledReading(draft.airCompressor.start),
    );
  const denominator = scaledReading(result.value);
  if (flow.error || denominator === null || denominator === 0n) return result;
  const view = meterConfigView(draft.plantKey, config, draft.meterConfigVersion ?? 0);
  const compressors = view.compressorEquipment.map((id) => view.rows.find((row) => row.id === id));
  const digits = Math.max(
    0,
    ...compressors.flatMap((row) =>
      row.factorTexts.map((factor) => factor.split('.')[1]?.length ?? 0),
    ),
  );
  const scale = 10n ** BigInt(digits);
  let energy = 0n;
  for (const equipment of compressors) {
    const row = rows.find((row) =>
      view.version ? row.id === equipment.id : row.name === equipment.name,
    );
    if (!row || row.missing || !Number.isFinite(row.totalEnergy)) return result;
    if (row.totalEnergy === 0) continue;
    const input = draft.rows[equipment.storageIndex];
    for (const [slot, { storageIndex: meter }] of equipment.slots.entries()) {
      const start = scaledReading(input.start[meter]),
        end = scaledReading(input.end[meter]);
      if (start === null || end === null || end < start) return result;
      energy += (end - start) * scaledMeterFactor(equipment.factorTexts[slot], digits);
    }
  }
  result.electricity = scaledText((energy + scale / 2n) / scale);
  // Round the ratio to six places without floating-point subtraction or division by zero.
  const divisor = denominator * scale;
  const ratio = (energy * 1000000n + divisor / 2n) / divisor;
  result.ratio = scaledText(ratio);
  return result;
}
