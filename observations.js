import { observationTime, validTime, periodKind } from './reading-period.js';
import { validDate, scaledReading } from './numbers.js';
import { emptyAdditionalReadings } from './additional-readings.js';
import {
  activeMeterCoordinates,
  meterConfigForDraft,
  meterConfigView,
  remapMeterDraft,
} from './meter-config.js';

const point = (draft, side) =>
  validDate(draft[side + 'Date']) && validTime(observationTime(draft, side))
    ? draft.plantKey + '|' + draft[side + 'Date'] + '|' + observationTime(draft, side)
    : null;
const identity = (value) =>
  scaledReading(value) === null ? value.trim() : scaledReading(value).toString();
function coordinates(draft, lookup) {
  return activeMeterCoordinates(
    meterConfigView(draft.plantKey, meterConfigForDraft(draft, lookup)),
  );
}

export function matchingElectricityFields(source, target, lookup) {
  const byId = new Map(coordinates(target, lookup).map((slot) => [slot.id, slot]));
  return coordinates(source, lookup).flatMap((slot) =>
    byId.has(slot.id) ? [[slot, byId.get(slot.id)]] : [],
  );
}

function translated(source, target, field, lookup) {
  if (
    field.index !== undefined ||
    (source.meterConfigVersion ?? 0) === (target.meterConfigVersion ?? 0)
  )
    return field;
  return matchingElectricityFields(source, target, lookup).find(
    ([slot]) => slot.ri === field.ri && slot.mi === field.mi,
  )?.[1];
}

function fields(draft, side, lookup) {
  const result = [];
  for (const { ri, mi } of coordinates(draft, lookup))
    result.push({ ri, mi, side, value: draft.rows[ri][side][mi] });
  if (draft.plantKey === 'JRE')
    draft.additionalReadings?.forEach((row, index) =>
      result.push({ index, side, value: row[side] }),
    );
  return result;
}
function provenance(target, source, lookup) {
  if (source.isExample) target.isExample = true;
  if (source.importIssues?.length) {
    const imported =
      (source.meterConfigVersion ?? 0) === (target.meterConfigVersion ?? 0)
        ? source
        : remapMeterDraft(
            source,
            meterConfigForDraft(source, lookup),
            meterConfigForDraft(target, lookup),
          );
    target.importIssues = [
      ...new Map(
        [...(target.importIssues || []), ...imported.importIssues].map((i) => [
          JSON.stringify(i),
          structuredClone(i),
        ]),
      ).values(),
    ];
  }
}
function valueAt(draft, field, side) {
  return field.index === undefined
    ? draft.rows[field.ri][side][field.mi]
    : draft.additionalReadings?.[field.index]?.[side] || '';
}
function put(draft, field, side, value) {
  if (field.index === undefined) draft.rows[field.ri][side][field.mi] = value;
  else {
    draft.additionalReadings ??= emptyAdditionalReadings();
    draft.additionalReadings[field.index][side] = value;
  }
}
// Copy only the cells the operator edited. Flags and daily utilities belong to their periods.
export function shareElectricityEdits(periods, kind, edits, lookup) {
  const next = periods.map((d) => structuredClone(d));
  const source = next.find((d) => periodKind(d) === kind);
  if (!source) return next;
  for (const field of edits) {
    const stamp = point(source, field.side);
    if (!stamp) continue;
    const value = valueAt(source, field, field.side);
    for (const target of next)
      for (const side of ['start', 'end'])
        if (point(target, side) === stamp) {
          const slot = translated(source, target, field, lookup);
          if (!slot) continue;
          put(target, slot, side, value);
          if (value.trim()) provenance(target, source, lookup);
        }
  }
  return next;
}
// Old Daily and shift drafts were independent. Fill only unambiguous empty cells.
export function seedElectricity(periods, targets = periods, lookup) {
  const next = targets.map((d) => structuredClone(d));
  for (const target of next)
    for (const side of ['start', 'end']) {
      const stamp = point(target, side);
      if (!stamp) continue;
      const slots = fields(target, side, lookup);
      if (target.plantKey === 'JRE' && !target.additionalReadings)
        for (let index = 0; index < 4; index++) slots.push({ index, side, value: '' });
      for (const field of slots) {
        if (field.value.trim()) continue;
        const candidates = [];
        const sources = [];
        for (const source of periods)
          for (const key of ['start', 'end'])
            if (point(source, key) === stamp) {
              const slot = translated(target, source, field, lookup);
              if (!slot) continue;
              const value = valueAt(source, slot, key);
              if (value.trim()) {
                candidates.push(value);
                sources.push(source);
              }
            }
        if (new Set(candidates.map(identity)).size === 1) {
          put(target, field, side, candidates[0]);
          sources.forEach((source) => provenance(target, source, lookup));
        }
      }
    }
  return next;
}
export function electricityConflicts(periods, date, lookup) {
  const conflicts = [],
    seen = new Set();
  for (const draft of periods)
    for (const side of ['start', 'end']) {
      const stamp = point(draft, side);
      if (!stamp || (date && draft[side + 'Date'] !== date)) continue;
      const ids = new Map(
        coordinates(draft, lookup).map((slot) => [slot.ri + ':' + slot.mi, slot.id]),
      );
      for (const field of fields(draft, side, lookup)) {
        const id =
          stamp +
          '|' +
          (field.index === undefined ? ids.get(field.ri + ':' + field.mi) : 'T' + field.index);
        if (seen.has(id)) continue;
        seen.add(id);
        const candidates = [];
        for (const source of periods)
          for (const key of ['start', 'end'])
            if (point(source, key) === stamp) {
              const slot = translated(draft, source, field, lookup);
              if (!slot) continue;
              const value = valueAt(source, slot, key);
              if (value.trim()) candidates.push(value);
            }
        if (new Set(candidates.map(identity)).size > 1)
          conflicts.push({
            ...field,
            date: draft[side + 'Date'],
            time: observationTime(draft, side),
          });
      }
    }
  return conflicts;
}
export function columnEdits(draft, sides = ['start', 'end'], suppliedRows, lookup) {
  return sides.flatMap((side) =>
    fields(draft, side, lookup)
      .filter((f) => f.index !== undefined || !suppliedRows || suppliedRows.includes(f.ri))
      .map(({ value, ...field }) => field),
  );
}
