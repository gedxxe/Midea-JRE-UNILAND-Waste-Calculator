import {
  observationTime,
  sharedObservationStamp as point,
  periodKind,
  observationStamp as stamp,
  sharedObservationStamp as sharedStamp,
  isNightShift,
  observationStamp,
  sharedObservationStamp,
  workPeriodError,
} from './reading-period.js';
import { scaledReading, dayDiff, shiftDate } from './numbers.js';
import { emptyAdditionalReadings } from './utilities.js';
import {
  activeMeterCoordinates,
  meterConfigForDraft,
  meterConfigView,
  remapMeterDraft,
} from './meter-config.js';
import {
  gasPoint,
  gasPointUnit,
  syncGasVersion,
  copyGasPoint,
  gasCalibration,
  calculateGas,
} from './gas.js';
import { createWorkingHoursDraft, createNightShiftDraft } from './engine.js';

// Electricity readings shared by exact factory, date and time.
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
export function valueAt(draft, field, side) {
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
      if (!point(target, side)) continue;
      const shared = matches(periods, target, side);
      const slots = fields(target, side, lookup);
      if (target.plantKey === 'JRE' && !target.additionalReadings)
        for (let index = 0; index < 4; index++) slots.push({ index, side, value: '' });
      for (const field of slots) {
        if (field.value.trim()) continue;
        const candidates = [];
        const sources = [];
        for (const { draft: source, side: key } of shared) {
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
      const shared = matches(periods, draft, side);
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
        for (const { draft: source, side: key } of shared) {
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

// Gas, Water and flow readings shared the same way.
export const UTILITY_LAYOUT = 1;
export const hasUtilityData = (d) =>
  d.utilities.some((v) => v.value.trim() || v.note.trim()) ||
  flowFields.some((field) => Boolean(d[field]?.start.trim() || d[field]?.end.trim())) ||
  d.gas.entries.some((e) => e.enabled || e.refills.length || hasPoint(e.start) || hasPoint(e.end));
const sides = ['start', 'end'];
const flowFields = ['water', 'airCompressor'];
const numeric = (value, temperature = false) => {
  const text = value.trim();
  if (temperature && /^[+-]?\d+(?:[.,]\d{1,6})?$/.test(text))
    return String(Number(text.replace(',', '.')));
  return scaledReading(text)?.toString() ?? text;
};
const pointId = (p) =>
  JSON.stringify([
    gasPointUnit(p),
    numeric(p.reading),
    p.unit === 'kg' ? '' : numeric(p.temperature, true),
  ]);
const hasPoint = (p) => Boolean(p?.reading.trim() || (p?.unit !== 'kg' && p?.temperature.trim()));
function rememberGasClear(point) {
  if (point.reading.trim()) delete point.cleared;
  else point.cleared = true;
}
const legacyWater = (d) => !d.water && Boolean(d.utilities[4].value.trim());

// A complete, unambiguous shift partition can supply a daily gas balance without
// assigning untimed refill events to guessed dates or changing the saved draft.
export function projectGasPeriod(target, periods) {
  if (periodKind(target) !== 'daily' || dayDiff(target.startDate, target.endDate) !== 1)
    return null;
  const start = stamp(target, 'start'),
    end = stamp(target, 'end');
  if (!start || !end || start >= end) return null;
  const candidates = periods.filter(
    (d) =>
      d.plantKey === target.plantKey &&
      periodKind(d) !== 'daily' &&
      stamp(d, 'start') &&
      stamp(d, 'end') &&
      stamp(d, 'start') >= start &&
      stamp(d, 'end') <= end &&
      stamp(d, 'start') < stamp(d, 'end'),
  );
  const chain = [];
  let cursor = start;
  while (cursor < end) {
    const next = candidates.filter((d) => stamp(d, 'start') === cursor);
    if (next.length !== 1) return null;
    chain.push(next[0]);
    cursor = stamp(next[0], 'end');
  }
  if (cursor !== end || chain.length !== candidates.length) return null;
  const values = gasCalibration(target.plantKey).gases.map((gas, index) => {
    const own = target.gas.entries[index];
    if (own.start.cleared || own.end.cleared) return null;
    if (!own.enabled && target.utilities[gas.utilityIndex].value.trim()) return null;
    const entries = chain.map((d) => d.gas.entries[index]);
    if (
      entries.some(
        (entry) =>
          !entry.enabled || !Number.isFinite(calculateGas(gas.id, entry, target.plantKey).kg),
      )
    )
      return null;
    const first = entries[0].start,
      last = entries.at(-1).end;
    if (
      (hasPoint(own.start) && pointId(own.start) !== pointId(first)) ||
      (hasPoint(own.end) && pointId(own.end) !== pointId(last)) ||
      entries.some((entry, i) => i > 0 && pointId(entries[i - 1].end) !== pointId(entry.start))
    )
      return null;
    const refills = entries.flatMap((entry) => entry.refills);
    const bundle = (events) =>
      JSON.stringify(events.map((event) => [pointId(event.before), pointId(event.after)]));
    if (own.refills.length && bundle(own.refills) !== bundle(refills)) return null;
    const result = calculateGas(
      gas.id,
      { enabled: true, start: first, end: last, refills },
      target.plantKey,
    );
    return Number.isFinite(result.kg) ? result : null;
  });
  return { values, sources: chain };
}
function matches(periods, target, side) {
  const time = sharedStamp(target, side);
  if (!time) return [];
  return periods.flatMap((d) =>
    sides.filter((key) => sharedStamp(d, key) === time).map((key) => ({ draft: d, side: key })),
  );
}

// Seed empty observations only.
export function seedUtilityReadings(periods, targets = periods) {
  const next = structuredClone(targets);
  for (const target of next)
    for (const side of sides) {
      const sources = matches(periods, target, side);
      for (const field of flowFields)
        if (target[field] && !target[field][side].trim()) {
          const values = sources.map((s) => s.draft[field]?.[s.side] || '').filter((v) => v.trim());
          if (new Set(values.map((v) => numeric(v))).size === 1) target[field][side] = values[0];
        }
      target.gas.entries.forEach((entry, index) => {
        if (entry[side].cleared || hasPoint(entry[side])) return;
        const points = sources
          .filter((s) => s.draft.gas.entries[index].enabled)
          .map((s) =>
            copyGasPoint(s.draft.gas.entries[index][s.side], s.draft.gas, s.draft.plantKey, index),
          )
          .filter(hasPoint);
        if (new Set(points.map(pointId)).size === 1) entry[side] = { ...points[0] };
      });
    }
  next.forEach((d) => syncGasVersion(d.gas, d.plantKey));
  return next;
}

export function utilityEditsBetween(before, after) {
  const edits = [];
  for (const side of sides) {
    for (const kind of flowFields)
      if ((before[kind]?.[side] || '') !== (after[kind]?.[side] || '')) edits.push({ kind, side });
    after.gas.entries.forEach((entry, index) => {
      for (const field of ['reading', 'temperature', 'unit'])
        if (entry[side][field] !== before.gas.entries[index][side][field])
          edits.push({ kind: 'gas', index, side, field });
    });
  }
  return edits;
}

export function shareUtilityEdits(periods, kind, edits) {
  const next = structuredClone(periods),
    source = next.find((d) => periodKind(d) === kind);
  if (!source) return next;
  for (const edit of edits) {
    if (!sides.includes(edit.side)) continue;
    const gasEdit = edit.kind === 'gas' && ['reading', 'temperature'].includes(edit.field);
    if (gasEdit) rememberGasClear(source.gas.entries[edit.index][edit.side]);
    for (const { draft: target, side } of matches(next, source, edit.side)) {
      if (
        flowFields.includes(edit.kind) &&
        (edit.kind !== 'water' || !legacyWater(target)) &&
        (edit.kind !== 'airCompressor' || target.plantKey === 'JRE')
      ) {
        target[edit.kind] ??= { start: '', end: '' };
        target[edit.kind][side] = source[edit.kind]?.[edit.side] || '';
      } else if (edit.kind === 'gas' && ['reading', 'temperature', 'unit'].includes(edit.field)) {
        const from = source.gas.entries[edit.index][edit.side],
          to = target.gas.entries[edit.index][side];
        // Choosing a unit or editing temperature must not erase a retained observation.
        if (
          hasPoint(to) &&
          (edit.field === 'unit' ||
            (gasPointUnit(from) !== gasPointUnit(to) && (edit.field !== 'reading' || from.cleared)))
        )
          continue;
        if (edit.field === 'unit' || gasPointUnit(from) !== gasPointUnit(to))
          target.gas.entries[edit.index][side] = copyGasPoint(
            from,
            source.gas,
            source.plantKey,
            edit.index,
          );
        else {
          to[edit.field] = from[edit.field];
          rememberGasClear(to);
        }
      }
    }
  }
  next.forEach((d) => syncGasVersion(d.gas, d.plantKey));
  return next;
}

export function utilityConflicts(periods, date) {
  const conflicts = [],
    seen = new Set();
  for (const draft of periods)
    for (const side of sides) {
      const time = sharedStamp(draft, side);
      if (!time || seen.has(time) || (date && draft[side + 'Date'] !== date)) continue;
      seen.add(time);
      const sources = matches(periods, draft, side);
      for (const field of flowFields) {
        const values = sources.map((s) => s.draft[field]?.[s.side] || '').filter((v) => v.trim());
        if (new Set(values.map((v) => numeric(v))).size > 1) conflicts.push({ kind: field, side });
      }
      draft.gas.entries.forEach((_, index) => {
        const points = sources
          .filter((s) => s.draft.gas.entries[index].enabled)
          .map((s) => s.draft.gas.entries[index][s.side])
          .filter(hasPoint);
        if (new Set(points.map(pointId)).size > 1) conflicts.push({ kind: 'gas', index, side });
      });
    }
  return conflicts;
}

// Untimed refills stay with their period.
export function refillConflicts(periods) {
  const daily = periods.find((d) => periodKind(d) === 'daily'),
    after = periods.find((d) => periodKind(d) === 'workingHours'),
    night = periods.find((d) => periodKind(d) === 'nightShift');
  if (!daily || !after) return false;
  const eventId = (event) => JSON.stringify([pointId(event.before), pointId(event.after)]);
  return daily.gas.entries.some((entry, i) => {
    const day = after.gas.entries[i],
      end = night?.gas.entries[i];
    if (!entry.enabled || !day.enabled || (night && !end.enabled)) return false;
    const events = [...day.refills, ...(end?.refills || [])].map(eventId),
      all = entry.refills.map(eventId);
    return (night && events.length !== all.length) || events.some((event, j) => event !== all[j]);
  });
}

// Date/time changes retain only exact observations. Manual amounts and untimed refills stay period-scoped.
export function moveUtilityPeriod(target, previous, sources) {
  const periodSource = [previous, ...sources].find(
    (candidate) =>
      candidate.plantKey === target.plantKey &&
      periodKind(candidate) === periodKind(target) &&
      sides.every(
        (side) =>
          (!candidate[side + 'Date'] || candidate[side + 'Date'] === target[side + 'Date']) &&
          observationTime(candidate, side) === observationTime(target, side),
      ),
  );
  if (periodSource) {
    target.utilities = structuredClone(periodSource.utilities);
    for (const field of flowFields)
      if (periodSource[field]) target[field] = { ...periodSource[field] };
    target.gas = structuredClone(periodSource.gas);
  } else {
    target.gas.entries.forEach((entry, i) => {
      entry.enabled = previous.gas.entries[i].enabled;
    });
    for (const field of flowFields) if (previous[field]) target[field] = { start: '', end: '' };
  }
  for (const side of sides) {
    const candidates = matches([previous, ...sources], target, side);
    const time = stamp(target, side);
    const ambiguous =
      time &&
      time === stamp(previous, side) &&
      !(sharedStamp(previous, side) && sharedStamp(target, side));
    const carried =
      ambiguous &&
      side === 'start' &&
      candidates.find((s) => s.side === 'end' && periodKind(s.draft) === periodKind(previous));
    const ownDraft = carried?.draft || previous;
    if (
      (ambiguous && !carried) ||
      (!previous[side + 'Date'] &&
        observationTime(previous, side) === observationTime(target, side))
    )
      candidates.unshift({ draft: previous, side });
    for (const field of flowFields) {
      if (
        !target[field] &&
        (field !== 'water' || !legacyWater(previous)) &&
        candidates.some((s) => s.draft[field]?.[s.side]?.trim())
      )
        target[field] = { start: '', end: '' };
      if (target[field]) {
        const own = candidates.find(
          (s) =>
            s.draft === ownDraft && s.draft[field] && (ambiguous || s.draft[field][s.side].trim()),
        );
        const values = candidates
          .map((s) => s.draft[field]?.[s.side] || '')
          .filter((v) => v.trim());
        target[field][side] = own
          ? own.draft[field][own.side]
          : new Set(values.map((v) => numeric(v))).size === 1
            ? values[0]
            : '';
      }
    }
    target.gas.entries.forEach((entry, i) => {
      const points = candidates
        .map((s) => ({ s, p: s.draft.gas.entries[i][s.side] }))
        .filter(({ s, p }) => (ambiguous && s.draft === ownDraft) || p.cleared || hasPoint(p));
      const own = points.find(({ s }) => s.draft === ownDraft);
      entry[side] = own
        ? copyGasPoint(own.p, own.s.draft.gas, own.s.draft.plantKey, i)
        : new Set(points.map(({ p }) => pointId(p))).size === 1
          ? copyGasPoint(points[0].p, points[0].s.draft.gas, points[0].s.draft.plantKey, i)
          : gasPoint(i === 3 ? 'R32' : undefined, target.plantKey);
    });
  }
  syncGasVersion(target.gas, target.plantKey);
  return target;
}

// After production and Night as a pair.
const samePoint = (a, side, b, key) => {
  const stamp = sharedObservationStamp(a, side);
  return Boolean(stamp && stamp === sharedObservationStamp(b, key));
};
function copyPoint(target, side, source, key, lookup) {
  for (const [from, to] of matchingElectricityFields(source, target, lookup)) {
    const value = source.rows[from.ri][key][from.mi];
    if (value || source[key + 'Date']) target.rows[to.ri][side][to.mi] = value;
  }
  if (source.additionalReadings || target.additionalReadings) {
    target.additionalReadings ??= emptyAdditionalReadings();
    target.additionalReadings.forEach((row, i) => {
      row[side] = source.additionalReadings?.[i]?.[key] || '';
    });
  }
  const mapped =
    source.importIssues?.length && source.meterConfigVersion !== target.meterConfigVersion
      ? remapMeterDraft(
          source,
          meterConfigForDraft(source, lookup),
          meterConfigForDraft(target, lookup),
        )
      : source;
  target.importIssues = [
    ...new Map(
      [...(target.importIssues || []), ...(mapped.importIssues || [])].map((x) => [
        JSON.stringify(x),
        structuredClone(x),
      ]),
    ).values(),
  ];
  target.isExample = target.isExample || source.isExample;
}
export function emptyNightShifts() {
  return { JRE: createNightShiftDraft('JRE'), UNILAND: createNightShiftDraft('UNILAND') };
}
// Only identical timestamps share readings. Confirmation flags belong to the period.
export function syncShiftReading(source, companion, lookup) {
  const next = structuredClone(companion);
  for (const side of ['start', 'end'])
    for (const key of ['start', 'end'])
      if (samePoint(next, side, source, key)) copyPoint(next, side, source, key, lookup);
  return moveUtilityPeriod(next, companion, [source, companion]);
}
// A time is part of an observation's identity. Never relabel a 17:00 reading as 08:00.
export function changeShiftPair(day, night, kind, date, startTime, endTime, origin = [], lookup) {
  if (day.plantKey !== night.plantKey) throw Error('Shift factories must match.');
  const morning = kind === 'nightShift' ? day.startTime : startTime;
  const evening = kind === 'nightShift' ? startTime : endTime;
  const nextMorning = kind === 'nightShift' ? endTime : night.endTime;
  const nextDay = createWorkingHoursDraft(
    day.plantKey,
    date,
    morning,
    evening,
    meterConfigForDraft(day, lookup),
  );
  const nextNight = createNightShiftDraft(
    day.plantKey,
    date,
    evening,
    nextMorning,
    meterConfigForDraft(night, lookup),
  );
  const unchanged = [
    [day, nextDay],
    [night, nextNight],
  ].every(([before, after]) =>
    ['startDate', 'endDate', 'startTime', 'endTime'].every((key) => before[key] === after[key]),
  );
  if (unchanged)
    try {
      return reconcileShiftPair(day, night, lookup);
    } catch {
      // Two values for one shared time stay until the operator corrects them.
      return { day: structuredClone(day), night: structuredClone(night) };
    }
  for (const target of [nextDay, nextNight]) {
    const previous = isNightShift(target) ? night : day;
    target.isExample = previous.isExample;
    for (const side of ['start', 'end']) {
      let found = false;
      for (const source of [day, night, ...origin]) {
        if (source.plantKey !== target.plantKey) continue;
        const key = ['start', 'end'].find((key) => samePoint(target, side, source, key));
        if (key) {
          copyPoint(target, side, source, key, lookup);
          found = true;
          break;
        }
      }
      if (!found) {
        const stamp = observationStamp(target, side);
        if (
          (stamp && stamp === observationStamp(previous, side)) ||
          (!previous[side + 'Date'] && previous[side + 'Time'] === target[side + 'Time'])
        )
          copyPoint(target, side, previous, side, lookup);
      }
    }
    moveUtilityPeriod(target, previous, [day, night, ...origin]);
    if (
      previous.startDate === target.startDate &&
      previous.endDate === target.endDate &&
      previous.startTime === target.startTime &&
      previous.endTime === target.endTime
    )
      target.rows.forEach((row, i) => {
        row.inactive = previous.rows[i].inactive;
      });
  }
  return reconcileShiftPair(nextDay, nextNight, lookup);
}
export function nextShiftPair(day, night, lookup) {
  if (workPeriodError(day) || workPeriodError(night) || day.startDate !== night.startDate)
    throw Error('Check both shift dates and times before moving to the next day.');
  const date = shiftDate(day.startDate, 1);
  return changeShiftPair(day, night, 'workingHours', date, night.endTime, day.endTime, [], lookup);
}
const equivalent = (a, b) =>
  a === b || (scaledReading(a) !== null && scaledReading(a) === scaledReading(b));
// Restore may merge missing shared cells, but conflicting saved observations are never overwritten.
export function reconcileShiftPair(day, night, lookup) {
  const a = structuredClone(day),
    b = structuredClone(night);
  for (const side of ['start', 'end'])
    for (const key of ['start', 'end']) {
      if (!samePoint(a, side, b, key)) continue;
      const merge = (x, y) => {
        if (x.trim() && y.trim() && !equivalent(x, y)) throw Error('shiftConflict');
        return x.trim() ? x : y;
      };
      for (const [left, right] of matchingElectricityFields(a, b, lookup)) {
        const value = merge(a.rows[left.ri][side][left.mi], b.rows[right.ri][key][right.mi]);
        a.rows[left.ri][side][left.mi] = b.rows[right.ri][key][right.mi] = value;
      }
      if (a.additionalReadings || b.additionalReadings) {
        a.additionalReadings ??= emptyAdditionalReadings();
        b.additionalReadings ??= emptyAdditionalReadings();
        a.additionalReadings.forEach((row, i) => {
          const value = merge(row[side], b.additionalReadings[i][key]);
          row[side] = b.additionalReadings[i][key] = value;
        });
      }
    }
  if (utilityConflicts([a, b]).length) throw Error('shiftConflict');
  const [dayResult, nightResult] = seedUtilityReadings([a, b]);
  return { day: dayResult, night: nightResult };
}
