import { createDraft, createWorkingHoursDraft, createNightShiftDraft } from './engine.js';
import { observationTime, periodKind, validTime } from './reading-period.js';
import { meterConfigForDraft, remapMeterDraft } from './meter-config.js';
import { validDate } from './numbers.js';
import { sameWorkspace } from './storage.js';
import { gasPointUnit, syncGasVersion } from './gas.js';
import { emptyAdditionalReadings } from './additional-readings.js';
// Preserve stored fields that have not been explicitly edited after navigation.
export function mergePeriodEdits(stored, seed, edited, lookup) {
  if (sameWorkspace(seed, edited)) return structuredClone(stored);
  if (
    edited?.plantKey &&
    seed?.plantKey &&
    stored?.plantKey &&
    (stored.meterConfigVersion !== edited.meterConfigVersion ||
      seed.meterConfigVersion !== edited.meterConfigVersion)
  ) {
    // Merge in the newest version among the three copies, so readings in meters added by a
    // later version are never dropped by converting the stored copy down.
    const copies = [stored, seed, edited];
    const newest = copies.reduce((best, draft) =>
      (draft.meterConfigVersion ?? 0) > (best.meterConfigVersion ?? 0) ? draft : best,
    );
    const target = meterConfigForDraft(newest, lookup);
    const toTarget = (draft) =>
      (draft.meterConfigVersion ?? 0) === target.version
        ? draft
        : remapMeterDraft(draft, meterConfigForDraft(draft, lookup), target);
    return mergePeriodEdits(toTarget(stored), toTarget(seed), toTarget(edited));
  }
  const point = [stored, seed, edited].every(
    (p) => p && typeof p.reading === 'string' && typeof p.temperature === 'string',
  );
  if (
    point &&
    gasPointUnit(stored) !== gasPointUnit(edited) &&
    (stored.reading.trim() || (stored.unit !== 'kg' && stored.temperature.trim())) &&
    !sameWorkspace(stored, seed)
  )
    throw Error('DRAFT_CONFLICT');
  if (
    Array.isArray(edited) &&
    Array.isArray(seed) &&
    Array.isArray(stored) &&
    edited.length === seed.length &&
    edited.length === stored.length
  )
    return edited.map((v, i) => mergePeriodEdits(stored[i], seed[i], v));
  if (
    edited &&
    seed &&
    stored &&
    typeof edited === 'object' &&
    typeof seed === 'object' &&
    typeof stored === 'object' &&
    !Array.isArray(edited)
  ) {
    const result = structuredClone(stored);
    for (const key of Object.keys(edited)) {
      if (sameWorkspace(seed[key], edited[key])) continue;
      // Refill positions can change during a concurrent edit.
      if (
        key === 'refills' &&
        !sameWorkspace(stored.refills, seed.refills) &&
        !sameWorkspace(stored.refills, edited.refills)
      )
        throw Error('DRAFT_CONFLICT');
      let baseline = seed[key];
      // Legacy drafts may omit the entire optional observation collection.
      if (baseline === undefined) {
        if (key === 'water' || key === 'airCompressor') baseline = { start: '', end: '' };
        if (key === 'additionalReadings') baseline = emptyAdditionalReadings();
      }
      result[key] = mergePeriodEdits(stored[key], baseline, edited[key]);
    }
    if (point) {
      if (edited.unit === undefined) delete result.unit;
      else result.unit = edited.unit;
      if (result.reading.trim()) delete result.cleared;
    }
    if (result.gas && result.plantKey) syncGasVersion(result.gas, result.plantKey);
    return result;
  }
  if (
    typeof stored === 'string' &&
    stored.trim() &&
    !sameWorkspace(stored, seed) &&
    !sameWorkspace(stored, edited)
  )
    throw Error('DRAFT_CONFLICT');
  return structuredClone(edited);
}

export function emptyPeriodBaseline(draft, lookup) {
  const kind = periodKind(draft);
  const config = meterConfigForDraft(draft, lookup);
  if (kind === 'daily') return createDraft(draft.plantKey, draft.startDate, draft.endDate, config);
  return (kind === 'nightShift' ? createNightShiftDraft : createWorkingHoursDraft)(
    draft.plantKey,
    draft.startDate,
    draft.startTime,
    draft.endTime,
    config,
  );
}

export function prepareMeterDraftEdit(draft, catalog) {
  const time = observationTime(draft, 'start');
  if (!validDate(draft.startDate) || !validTime(time)) return { draft, changed: false };
  const source = meterConfigForDraft(draft, catalog.get);
  const target = catalog.resolve(draft.plantKey, `${draft.startDate}T${time}+07:00`);
  if (source.version === target.version) return { draft, changed: false };
  if (source.version > target.version) throw Error('METER_CONFIG_CHANGED');
  return { draft: remapMeterDraft(draft, source, target), changed: true, source, target };
}
