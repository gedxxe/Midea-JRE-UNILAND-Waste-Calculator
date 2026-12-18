import {
  observationTime,
  observationStamp as stamp,
  sharedObservationStamp as sharedStamp,
  periodKind,
} from './reading-period.js';
import { scaledReading, dayDiff } from './numbers.js';
import {
  gasPoint,
  gasPointUnit,
  syncGasVersion,
  copyGasPoint,
  gasCalibration,
  calculateGas,
} from './gas.js';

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
