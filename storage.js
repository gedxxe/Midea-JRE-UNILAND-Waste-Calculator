import {
  UTILITY_LAYOUT,
  reconcileShiftPair,
  matchingElectricityFields,
  columnEdits,
  valueAt,
  utilityEditsBetween,
  shareElectricityEdits,
  shareUtilityEdits,
} from './observations.js';
import { restoreGasDraft, nextGasDay, copyGasPoint, gasPointUnit, syncGasVersion } from './gas.js';
import {
  isWorkingHours,
  isNightShift,
  periodKind,
  validTime,
  observationTime,
} from './reading-period.js';
import {
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  currentRatioIssues,
} from './engine.js';
import {
  migrateMeterLayout,
  meterConfigForDraft,
  meterConfigView,
  remapMeterDraft,
} from './meter-config.js';
import {
  restoreWater,
  nextWaterDay,
  restoreAirCompressor,
  nextAirCompressorDay,
  restoreAdditionalReadings,
  nextAdditionalReadings,
  emptyAdditionalReadings,
} from './utilities.js';
import { validDate, shiftDate, decimalText, dayDiff } from './numbers.js';
import { beforeMeterReporting } from './schema.js';

export const STORAGE_KEY = 'midea_energy_draft_v4';

// PostgreSQL cannot store NUL or half of a surrogate pair. One such character in a note would
// stop every save of the account.
export const storableText = (text) => text.replace(/[\0\uD800-\uDFFF]/gu, '');

// JSONB may reorder object keys. Arrays and every stored value remain significant.
export function sameWorkspace(left, right) {
  const canonical = (input) =>
    JSON.stringify(input, (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    );
  return canonical(left) === canonical(right);
}

// `strict` refuses different values for one shared reading, for backup files.
export function restoreWorkspace(raw, lookup, strict = false) {
  const saved = JSON.parse(raw);
  if (saved.autosaveLayout !== undefined && saved.autosaveLayout !== 1)
    throw Error('Unknown autosave format.');
  const autosave = saved.autosaveLayout === 1 ? { autosaveLayout: 1 } : {};
  const drafts = restoreDrafts(raw, lookup),
    reportLinks = {};
  if (Object.values(drafts).some(isWorkingHours))
    throw new Error('Daily drafts must use daily periods.');
  for (const plant of ['JRE', 'UNILAND', 'JREWork', 'UNILANDWork', 'JRENight', 'UNILANDNight']) {
    const link = saved.reportLinks?.[plant];
    if (
      link &&
      /^[0-9a-f-]{36}$/i.test(link.id || '') &&
      Number.isSafeInteger(link.revision) &&
      link.revision > 0 &&
      validDate(link.startDate) &&
      validDate(link.endDate)
    )
      reportLinks[plant] = {
        id: link.id,
        revision: link.revision,
        startDate: link.startDate,
        endDate: link.endDate,
      };
  }
  if (saved.workingHours !== undefined) {
    const workingHours = restoreDrafts(
      JSON.stringify({ version: 4, drafts: saved.workingHours }),
      lookup,
    );
    if (Object.values(workingHours).some((d) => periodKind(d) !== 'workingHours'))
      throw new Error('Invalid working-hours workspace.');
    let nightShifts;
    if (saved.nightShifts !== undefined) {
      nightShifts = restoreDrafts(
        JSON.stringify({ version: 4, drafts: saved.nightShifts }),
        lookup,
      );
      if (Object.values(nightShifts).some((d) => !isNightShift(d)))
        throw Error('Invalid Night workspace.');
      for (const plant of ['JRE', 'UNILAND']) {
        try {
          const pair = reconcileShiftPair(workingHours[plant], nightShifts[plant], lookup);
          workingHours[plant] = pair.day;
          nightShifts[plant] = pair.night;
        } catch (error) {
          // Both values stay until the operator corrects them. Autosave must not stop for it.
          if (strict || !saved.autosaveLayout) throw error;
        }
      }
    }
    return {
      version: 4,
      ...autosave,
      drafts,
      workingHours,
      ...(nightShifts ? { nightShifts } : {}),
      reportLinks,
    };
  }
  if (saved.nightShifts !== undefined) throw Error('Day workspace required with Night drafts.');
  return { version: 4, ...autosave, drafts, reportLinks };
}

export function emptyWorkingHours() {
  return { JRE: createWorkingHoursDraft('JRE'), UNILAND: createWorkingHoursDraft('UNILAND') };
}

function mappedIssues(source, target, lookup) {
  if (!source.importIssues?.length) return [];
  if (source.meterConfigVersion === target.meterConfigVersion) return source.importIssues;
  return remapMeterDraft(
    source,
    meterConfigForDraft(source, lookup),
    meterConfigForDraft(target, lookup),
  ).importIssues;
}

function copyMeterColumn(target, side, source, key, lookup, retainUndatedDefault = false) {
  for (const [from, to] of matchingElectricityFields(source, target, lookup)) {
    const value = source.rows[from.ri][key][from.mi];
    if (value || !retainUndatedDefault || source[key + 'Date'])
      target.rows[to.ri][side][to.mi] = value;
  }
}

export function useDailyMorning(work, daily, lookup) {
  if (
    !isWorkingHours(work) ||
    isNightShift(work) ||
    work.startTime !== '08:00' ||
    !validDate(work.startDate) ||
    daily.plantKey !== work.plantKey ||
    isWorkingHours(daily)
  )
    throw new Error('workMorningUnavailable');
  const side = ['start', 'end'].find((key) => daily[key + 'Date'] === work.startDate);
  if (!side || !daily.rows.some((row) => row[side].some((value) => value.trim())))
    throw new Error('workMorningUnavailable');
  const next = structuredClone(work);
  copyMeterColumn(next, 'start', daily, side, lookup);
  next.rows.forEach((row) => {
    row.inactive = false;
  });
  if (daily.additionalReadings || next.additionalReadings) {
    next.additionalReadings ??= emptyAdditionalReadings();
    next.additionalReadings.forEach((row, i) => {
      row.start = daily.additionalReadings?.[i]?.[side] || '';
    });
  }
  next.importIssues = currentRatioIssues(
    work.plantKey,
    [...(work.importIssues || []), ...mappedIssues(daily, next, lookup)],
    meterConfigForDraft(work, lookup),
  ).filter(
    (item, i, all) =>
      all.findIndex((other) => JSON.stringify(other) === JSON.stringify(item)) === i,
  );
  next.isExample = daily.isExample || work.isExample;
  return next;
}
export function restoreDrafts(raw, lookup) {
  const saved = JSON.parse(raw, (_, value) =>
    typeof value === 'string' ? storableText(value) : value,
  );
  if (saved.version !== 4) throw new Error('Draft version does not match.');
  const result = {};
  for (const plant of ['JRE', 'UNILAND']) {
    const rawDraft = saved.drafts?.[plant];
    if (!rawDraft) throw new Error('Invalid draft dates.');
    const config = meterConfigForDraft(rawDraft, lookup);
    const input = migrateMeterLayout(rawDraft, config);
    const draft = createDraft(plant, '', '', config);
    if (
      !input ||
      !['startDate', 'endDate'].every((key) => input[key] === '' || validDate(input[key]))
    )
      throw new Error('Invalid draft dates.');
    if (
      input.rows?.length !== draft.rows.length ||
      input.utilities?.length !== draft.utilities.length
    )
      throw new Error('Draft meter layout does not match.');
    draft.gas = restoreGasDraft(input.gas, plant);
    if (input.water !== undefined) draft.water = restoreWater(input.water);
    if (plant === 'JRE') {
      if (input.airCompressor === undefined) throw Error('Missing Air Compressor readings.');
      draft.airCompressor = restoreAirCompressor(input.airCompressor);
    }
    // Retain legacy UNILAND pairs for recovery, without using them in new reports.
    if (input.additionalReadings !== undefined)
      draft.additionalReadings = restoreAdditionalReadings(input.additionalReadings);
    if (!['daily', 'workingHours', 'nightShift'].includes(periodKind(input)))
      throw new Error('Invalid reading mode.');
    if (isWorkingHours(input)) {
      if (!['startTime', 'endTime'].every((key) => input[key] === '' || validTime(input[key])))
        throw new Error('Invalid reading time.');
      if (input.utilityLayout !== undefined && input.utilityLayout !== UTILITY_LAYOUT)
        throw Error('Unknown shift utility format.');
      draft.utilityLayout = UTILITY_LAYOUT;
      draft.periodKind = periodKind(input);
      draft.startTime = input.startTime;
      draft.endTime = input.endTime;
    }
    draft.isExample = input.isExample === true;
    draft.startDate = input.startDate;
    draft.endDate = input.endDate;
    draft.rows.forEach((row, ri) => {
      for (const side of ['start', 'end']) {
        const values = input.rows[ri]?.[side];
        if (
          !Array.isArray(values) ||
          values.length !== row[side].length ||
          values.some((v) => typeof v !== 'string' || v.length > 50)
        )
          throw new Error('Invalid draft readings.');
        row[side] = [...values];
      }
      row.inactive = input.rows[ri].inactive === true;
    });
    draft.utilities.forEach((value, i) => {
      for (const field of ['value', 'note']) {
        const text = input.utilities[i]?.[field];
        if (typeof text !== 'string' || text.length > 500)
          throw new Error('Invalid draft utility.');
        value[field] = text;
      }
    });
    draft.importIssues = config.version
      ? (remapMeterDraft(input, config, config).importIssues ?? [])
      : currentRatioIssues(plant, input.importIssues, config);
    result[plant] = draft;
  }
  return result;
}

export function nextDayDraft(draft, lookup) {
  const config = meterConfigForDraft(draft, lookup);
  if (isWorkingHours(draft)) {
    if (!validDate(draft.startDate)) throw new Error('Enter a valid work date.');
    return createWorkingHoursDraft(
      draft.plantKey,
      shiftDate(draft.startDate, 1),
      draft.startTime,
      draft.endTime,
      config,
    );
  }
  if (!validDate(draft.endDate)) throw new Error('Enter a valid end date.');
  const end = meterConfigView(draft.plantKey, config).rows.flatMap((row) =>
    row.slots.map((slot, index) => ({
      value: draft.rows[row.storageIndex].end[slot.storageIndex].trim(),
      optional: row.zeroWhenUnavailable?.includes(index),
    })),
  );
  if (end.some(({ value, optional }) => !value && !optional))
    throw new Error('Complete all end readings before moving to the next day.');
  if (
    end.some(
      ({ value, optional }) => value !== '-' && decimalText(value) === null && (value || !optional),
    )
  )
    throw new Error('Correct invalid end readings before moving to the next day.');
  const next = createDraft(draft.plantKey, draft.endDate, shiftDate(draft.endDate, 1), config);
  next.gas = nextGasDay(draft.gas, draft.plantKey);
  if (draft.water) next.water = nextWaterDay(draft.water);
  if (draft.airCompressor) next.airCompressor = nextAirCompressorDay(draft.airCompressor);
  if (draft.additionalReadings)
    next.additionalReadings =
      draft.plantKey === 'JRE'
        ? nextAdditionalReadings(draft.additionalReadings)
        : draft.additionalReadings.map(({ end }) => ({ start: end, end: '' }));
  copyMeterColumn(next, 'start', draft, 'end', lookup);
  return next;
}

// Retain the original endpoints while the operator edits the two date fields.
export function changeDraftPeriod(draft, startDate, endDate, origin = draft, lookup) {
  if (draft.startDate === startDate && draft.endDate === endDate) return structuredClone(draft);
  if (
    origin.plantKey === draft.plantKey &&
    origin.startDate === startDate &&
    origin.endDate === endDate
  )
    return structuredClone(origin);
  const next = createDraft(draft.plantKey, startDate, endDate, meterConfigForDraft(draft, lookup));
  next.isExample = draft.isExample;
  next.importIssues = [];
  if (draft.additionalReadings || origin.additionalReadings)
    next.additionalReadings = emptyAdditionalReadings();
  if (draft.water || origin.water) next.water = { start: '', end: '' };
  if (draft.airCompressor || origin.airCompressor) next.airCompressor = { start: '', end: '' };
  const coincident = startDate === endDate;
  const candidates = draft.startDate === draft.endDate ? [origin, draft] : [draft, origin];
  for (const side of ['start', 'end']) {
    const date = next[side + 'Date'];
    let source;
    for (const candidate of candidates) {
      if (candidate.plantKey !== draft.plantKey) continue;
      const opposite = side === 'start' ? 'end' : 'start';
      // Only Start can carry the original End into a same-date draft.
      const sides =
        candidate.startDate === candidate.endDate ||
        (coincident && (side === 'end' || candidate !== origin))
          ? [side]
          : [side, opposite];
      const match = sides.find((key) => date && candidate[key + 'Date'] === date);
      if (match) {
        source = { draft: candidate, side: match };
        break;
      }
    }
    // Undated input can be assigned its first date without discarding it.
    if (!source && !draft[side + 'Date']) source = { draft, side };
    if (source) {
      next.additionalReadings?.forEach((row, i) => {
        row[side] = source.draft.additionalReadings?.[i]?.[source.side] || '';
      });
      if (next.water) next.water[side] = source.draft.water?.[source.side] || '';
      if (next.airCompressor)
        next.airCompressor[side] = source.draft.airCompressor?.[source.side] || '';
      for (const issue of mappedIssues(source.draft, next, lookup)) {
        if (
          !next.importIssues.some((existing) => JSON.stringify(existing) === JSON.stringify(issue))
        )
          next.importIssues.push(structuredClone(issue));
      }
      copyMeterColumn(next, side, source.draft, source.side, lookup, true);
      next.gas?.entries.forEach((entry, i) => {
        const old = source.draft.gas?.entries[i];
        if (old) entry[side] = copyGasPoint(old[source.side], source.draft.gas, draft.plantKey, i);
      });
    }
  }
  next.gas?.entries.forEach((entry, i) => {
    entry.enabled = draft.gas?.entries[i]?.enabled === true;
  });
  // The first dates of a draft do not start another period.
  if (['startDate', 'endDate'].every((key) => !draft[key] || draft[key] === next[key])) {
    next.utilities = structuredClone(draft.utilities);
    const point = (value, i) => copyGasPoint(value, draft.gas, draft.plantKey, i);
    next.gas?.entries.forEach((entry, i) => {
      entry.refills = (draft.gas?.entries[i]?.refills ?? []).map((event) => ({
        before: point(event.before, i),
        after: point(event.after, i),
      }));
    });
  }
  return next;
}

// Saved periods: keys, queue and merge.
export const PERIOD_BATCH_SIZE = 8;
export const WORKSPACE_COLLECTIONS = ['drafts', 'workingHours', 'nightShifts'];

// Dates name a saved document. Incomplete dates remain in the active workspace.
export function periodKey(draft) {
  if (!draft || !['JRE', 'UNILAND'].includes(draft.plantKey)) return null;
  const kind = periodKind(draft);
  if (!validDate(draft.startDate) || !validDate(draft.endDate)) return null;
  if (
    kind === 'daily'
      ? dayDiff(draft.startDate, draft.endDate) < 1
      : kind === 'workingHours'
        ? draft.endDate !== draft.startDate
        : kind === 'nightShift'
          ? draft.endDate !== shiftDate(draft.startDate, 1)
          : true
  )
    return null;
  return [draft.plantKey, kind, draft.startDate, draft.endDate].join(':');
}
export function workspaceDrafts(workspace) {
  return WORKSPACE_COLLECTIONS.flatMap((collection) =>
    ['JRE', 'UNILAND'].map((plant) => workspace?.[collection]?.[plant]).filter(Boolean),
  );
}
export function hasEnteredData(draft, lookup) {
  const config = draft && meterConfigForDraft(draft, lookup);
  const entered = (value) => typeof value === 'string' && value.trim() !== '';
  return Boolean(
    draft &&
    (draft.rows?.some(
      (row, ri) =>
        row.inactive ||
        ['start', 'end'].some((side) =>
          row[side].some(
            (value) =>
              entered(value) &&
              !(
                value === '0' &&
                beforeMeterReporting(config.document.rows[ri]?.rules, draft[side + 'Date'])
              ),
          ),
        ),
    ) ||
      draft.utilities?.some((item) => entered(item.value) || entered(item.note)) ||
      [draft.water?.start, draft.water?.end].some(entered) ||
      [draft.airCompressor?.start, draft.airCompressor?.end].some(entered) ||
      draft.additionalReadings?.some((item) => entered(item.start) || entered(item.end)) ||
      draft.gas?.entries?.some(
        (entry) =>
          entry.enabled ||
          entry.refills?.length ||
          [entry.start, entry.end].some(
            (point) => entered(point?.reading) || entered(point?.temperature),
          ),
      )),
  );
}
export function restorePeriodDraft(input, lookup) {
  const plant = input?.plantKey;
  if (!['JRE', 'UNILAND'].includes(plant)) throw Error('Invalid period factory.');
  return restoreDrafts(
    JSON.stringify({
      version: 4,
      drafts: { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND'), [plant]: input },
    }),
    lookup,
  )[plant];
}
export function queueDepartedPeriods(queue, before, after) {
  const pending = new Map(queue.map((draft) => [periodKey(draft), draft]));
  for (const collection of WORKSPACE_COLLECTIONS)
    for (const plant of ['JRE', 'UNILAND']) {
      const old = before?.[collection]?.[plant],
        next = after?.[collection]?.[plant];
      const key = periodKey(old);
      if (key && key !== periodKey(next) && !old.isExample) pending.set(key, structuredClone(old));
    }
  return [...pending.values()];
}
export function samePeriodContent(left, right) {
  return sameWorkspace(left?.draft, right?.draft) && sameWorkspace(left?.output, right?.output);
}
export function restorePeriodQueue(input = [], lookup) {
  if (!Array.isArray(input) || input.length > 1024) throw Error('Invalid period journal.');
  const unique = new Map();
  for (const value of input) {
    const draft = restorePeriodDraft(value, lookup),
      key = periodKey(draft);
    if (!key) throw Error('Invalid journal period.');
    unique.set(key, draft);
  }
  return [...unique.values()];
}

// Convert copies of one draft to their newest version, so that readings in meters added by a
// later version are never dropped.
function alignVersions(copies, lookup) {
  if (copies.every((d) => d.meterConfigVersion === copies[0].meterConfigVersion)) return copies;
  const newest = copies.reduce((best, draft) =>
    (draft.meterConfigVersion ?? 0) > (best.meterConfigVersion ?? 0) ? draft : best,
  );
  const target = meterConfigForDraft(newest, lookup);
  return copies.map((draft) =>
    (draft.meterConfigVersion ?? 0) === target.version
      ? draft
      : remapMeterDraft(draft, meterConfigForDraft(draft, lookup), target),
  );
}

// A shift time belongs to its readings. A copy with another time gives none to the merged period.
function assertReadingTimes(result, stored, edited) {
  const readings = (draft, side) => [
    ...draft.rows.flatMap((row) => row[side]),
    ...(draft.additionalReadings ?? emptyAdditionalReadings()).map((row) => row[side]),
    draft.water?.[side] ?? '',
    draft.airCompressor?.[side] ?? '',
    ...draft.gas.entries.map((entry) => entry[side].reading),
  ];
  for (const side of ['start', 'end']) {
    const time = side + 'Time';
    if (stored[time] === edited[time]) continue;
    const kept = readings(result[time] === stored[time] ? stored : edited, side);
    if (readings(result, side).some((value, i) => value.trim() && value !== kept[i]))
      throw Error('DRAFT_CONFLICT');
  }
}

// The start time decides the version. A version without the meter would drop its reading.
function assertKnownMeters(result, kept, lookup) {
  const rows = (draft) => meterConfigForDraft(draft, lookup).document.rows;
  const known = new Set(rows(kept).flatMap(({ meters }) => meters.map(({ id }) => id)));
  rows(result).forEach(({ meters }, row) =>
    meters.forEach(({ id }, i) => {
      if (!known.has(id) && ['start', 'end'].some((side) => result.rows[row][side][i].trim()))
        throw Error('DRAFT_CONFLICT');
    }),
  );
}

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
    const merged = mergePeriodEdits(...alignVersions([stored, seed, edited], lookup));
    if (stored.startTime !== edited.startTime)
      assertKnownMeters(merged, merged.startTime === stored.startTime ? stored : edited, lookup);
    return merged;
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
    if (result.plantKey) assertReadingTimes(result, stored, edited);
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

const blankFlow = () => ({ start: '', end: '' });
const BLANK_COLLECTIONS = {
  water: blankFlow,
  airCompressor: blankFlow,
  additionalReadings: emptyAdditionalReadings,
};
// Undo: a field that is still as the action left it returns, a later change stays.
function undoFields(before, after, now) {
  if (sameWorkspace(now, after)) return structuredClone(before);
  if (sameWorkspace(before, after)) return structuredClone(now);
  const copies = [before, after, now];
  const kept = structuredClone(now);
  if (copies.every(Array.isArray)) {
    if (now.length !== after.length) return kept;
    if (before.length === after.length)
      return now.map((value, i) => undoFields(before[i], after[i], value));
    // One refill was added or removed.
    const removed = before.length > after.length,
      [long, short] = removed ? [before, after] : [after, before];
    const at = long.findIndex((value, i) => !sameWorkspace(value, short[i]));
    const rest = long.filter((_, i) => i !== at);
    if (sameWorkspace(rest, short)) {
      if (removed) kept.splice(at, 0, structuredClone(before[at]));
      else if (sameWorkspace(now[at], after[at])) kept.splice(at, 1);
    }
    return kept;
  }
  if (!copies.every((value) => value && typeof value === 'object' && !Array.isArray(value)))
    return kept;
  const point = copies.every((value) => typeof value.temperature === 'string');
  if (point && gasPointUnit(before) !== gasPointUnit(now)) return kept;
  const result = {};
  for (const key of new Set(copies.flatMap(Object.keys))) {
    let old = before[key];
    // Older drafts may omit a whole collection. The action made it, and only a part changed since.
    if (old === undefined && after[key] && !sameWorkspace(after[key], now[key]))
      old = BLANK_COLLECTIONS[key]?.();
    const value = undoFields(old, after[key], now[key]);
    if (value !== undefined) result[key] = value;
  }
  if (point && result.reading.trim()) delete result.cleared;
  // A tank with a later reading stays on.
  if (now.refills && ['start', 'end', 'refills'].some((k) => !sameWorkspace(now[k], after[k])))
    result.enabled = before.enabled || now.enabled;
  return result;
}

// Take back one action. The three copies are workspaces with their pendingPeriods.
export function undoWorkspace(before, after, now, lookup) {
  const workspace = structuredClone(now),
    baseline = {};
  let changed = false;
  for (const plant of ['JRE', 'UNILAND']) {
    const slots = WORKSPACE_COLLECTIONS.map((collection) => {
      const [b, a, n] = [before, after, now].map((copy) => copy[collection][plant]);
      const [left, live] = alignVersions([a, n], lookup);
      const moved = ['startDate', 'endDate', 'startTime', 'endTime'].some((k) => b[k] !== a[k]);
      return { collection, b, a, n, left, live, moved, later: !sameWorkspace(left, live) };
    });
    if (slots.every(({ a, b }) => sameWorkspace(a, b))) continue;
    // Later readings of a new period need a record of their own. Without one the factory stays.
    const recorded = ({ b, n }) => !n.isExample && periodKey(n) && periodKey(n) !== periodKey(b);
    if (slots.some((slot) => slot.moved && slot.later && !recorded(slot))) continue;
    let periods = slots.map(({ b, a, n, moved }) => {
      if (moved) return structuredClone(b);
      const draft = undoFields(...alignVersions([b, a, n], lookup));
      syncGasVersion(draft.gas, plant);
      return draft;
    });
    // A later reading also stays in every other mode with the same date and time.
    for (const { left, live, later } of slots) {
      if (!later) continue;
      const source = { ...live, isExample: false, importIssues: [] },
        kind = periodKind(live);
      const edits = columnEdits(live, undefined, undefined, lookup).filter(
        (edit) => valueAt(live, edit, edit.side) !== valueAt(left, edit, edit.side),
      );
      periods = shareElectricityEdits([source, ...periods], kind, edits, lookup);
      periods = shareUtilityEdits(periods, kind, utilityEditsBetween(left, live)).slice(1);
    }
    const [old, left, live] = [before, after, now].map(
      (copy) =>
        new Map(
          copy.pendingPeriods.filter((d) => d.plantKey === plant).map((d) => [periodKey(d), d]),
        ),
    );
    for (const key of new Set([...old.keys(), ...left.keys()])) {
      if (sameWorkspace(old.get(key), left.get(key))) continue;
      if (live.has(key) && !sameWorkspace(live.get(key), left.get(key))) continue;
      if (old.has(key)) live.set(key, old.get(key));
      else live.delete(key);
    }
    slots.forEach(({ collection, b, n, moved, later }, i) => {
      if (!sameWorkspace(periods[i], n)) changed = true;
      workspace[collection][plant] = periods[i];
      if (!moved) return;
      if (later) live.set(periodKey(n), n);
      const sent = left.get(periodKey(b));
      if (sent) (baseline[collection] ??= {})[plant] = sent;
    });
    workspace.pendingPeriods = [
      ...workspace.pendingPeriods.filter((d) => d.plantKey !== plant),
      ...structuredClone([...live.values()]),
    ];
    for (const key of [plant, plant + 'Work', plant + 'Night']) {
      const link = undoFields(...[before, after, now].map((copy) => copy.reportLinks[key]));
      if (link) workspace.reportLinks[key] = link;
      else delete workspace.reportLinks[key];
    }
  }
  return { workspace, baseline, changed };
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

// A restored backup may hold an older copy of a period that waits for the account and is not
// on the page. Its blank fields take the waiting readings. Returns the new queue.
export function fillRestoredPeriods(workspace, waiting, restored, lookup) {
  const held = new Map(waiting.map((draft) => [periodKey(draft), draft])),
    queue = new Map(held);
  const fill = (draft) => {
    const old = held.get(periodKey(draft));
    if (!old) return draft;
    // The dates name the period, not its times. Readings must not move to another time.
    if (old.startTime !== draft.startTime || old.endTime !== draft.endTime)
      throw Error('shiftConflict');
    const [before, blank, now] = alignVersions(
      [old, emptyPeriodBaseline(draft, lookup), draft],
      lookup,
    );
    for (const [key, empty] of Object.entries(BLANK_COLLECTIONS))
      if (now[key]) blank[key] ??= empty();
    const filled = undoFields(before, blank, now);
    syncGasVersion(filled.gas, filled.plantKey);
    return filled;
  };
  for (const draft of restored) queue.set(periodKey(draft), fill(draft));
  for (const collection of WORKSPACE_COLLECTIONS)
    for (const plant of ['JRE', 'UNILAND'])
      workspace[collection][plant] = fill(workspace[collection][plant]);
  for (const draft of workspaceDrafts(workspace)) queue.delete(periodKey(draft));
  return [...queue.values()];
}

export function prepareMeterDraftEdit(draft, catalog) {
  const time = observationTime(draft, 'start');
  const source = meterConfigForDraft(draft, catalog.get);
  // The server expects version 0 for a draft without a valid start.
  const target =
    validDate(draft.startDate) && validTime(time)
      ? catalog.resolve(draft.plantKey, `${draft.startDate}T${time}+07:00`)
      : catalog.get(draft.plantKey, 0);
  if (source.version === target.version) return { draft, changed: false };
  return { draft: remapMeterDraft(draft, source, target), changed: true, source, target };
}

// Backup files.
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
const LEGACY_MAX_BYTES = 256 * 1024;
const FORMAT = 'midea-energy-draft-backup';
const validOwner = (id) => /^[0-9a-f-]{36}$/i.test(id || '');
const size = (raw) => new TextEncoder().encode(raw).length;

export function createDraftBackup(
  workspace,
  ownerId,
  createdAt = new Date().toISOString(),
  lookup,
) {
  if (!validOwner(ownerId)) throw new Error('backupAccount');
  const { drafts, workingHours, nightShifts, autosaveLayout } = restoreWorkspace(
    JSON.stringify(workspace),
    lookup,
    true,
  );
  const pendingPeriods = restorePeriodQueue(workspace.pendingPeriods, lookup);
  const raw = JSON.stringify(
    {
      format: FORMAT,
      version: 5,
      ownerId,
      createdAt,
      workspace: {
        version: 4,
        drafts,
        ...(autosaveLayout ? { autosaveLayout } : {}),
        ...(workingHours ? { workingHours } : {}),
        ...(nightShifts ? { nightShifts } : {}),
      },
      pendingPeriods,
    },
    null,
    2,
  );
  if (size(raw) > MAX_BACKUP_BYTES) throw new Error('backupInvalid');
  return raw;
}
export function restoreDraftBackup(raw, ownerId, lookup) {
  if (typeof raw !== 'string' || size(raw) > MAX_BACKUP_BYTES) throw new Error('backupInvalid');
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new Error('backupInvalid');
  }
  if (
    input?.format !== FORMAT ||
    ![1, 2, 3, 4, 5].includes(input.version) ||
    (input.version < 5 && size(raw) > LEGACY_MAX_BYTES)
  )
    throw new Error('backupInvalid');
  if (!validOwner(ownerId) || input.ownerId !== ownerId) throw new Error('backupAccount');
  try {
    return {
      ...restoreWorkspace(JSON.stringify(input.workspace), lookup, true),
      reportLinks: {},
      ...(input.version === 5
        ? { pendingPeriods: restorePeriodQueue(input.pendingPeriods, lookup) }
        : {}),
    };
  } catch (error) {
    throw new Error(error.message === 'shiftConflict' ? 'shiftConflict' : 'backupInvalid');
  }
}
