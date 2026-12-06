import { calculateWater, restoreWater, nextWaterDay } from './water.js';
import { scaledMeterFactor, scaledReading, validDate } from './numbers.js';
import { observationTime } from './reading-period.js';
import { meterConfigView } from './meter-config.js';

export const AIR_FLOW_FROM = '2026-11-12T08:00';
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
