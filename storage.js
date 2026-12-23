import {
  UTILITY_LAYOUT,
  moveUtilityPeriod,
  reconcileShiftPair,
  matchingElectricityFields,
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

export function restoreWorkspace(raw, lookup) {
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
        const pair = reconcileShiftPair(workingHours[plant], nightShifts[plant], lookup);
        workingHours[plant] = pair.day;
        nightShifts[plant] = pair.night;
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

// A time is part of an observation's identity. Never relabel a 17:00 reading as 08:00.
export function changeWorkPeriod(draft, date, startTime, endTime, origin = draft, lookup) {
  const next = (isNightShift(draft) ? createNightShiftDraft : createWorkingHoursDraft)(
    draft.plantKey,
    date,
    startTime,
    endTime,
    meterConfigForDraft(draft, lookup),
  );
  if (draft.additionalReadings || origin.additionalReadings)
    next.additionalReadings = emptyAdditionalReadings();
  next.importIssues = [];
  next.isExample = draft.isExample;
  for (const side of ['start', 'end']) {
    let source;
    for (const candidate of [draft, origin]) {
      if (!isWorkingHours(candidate) || candidate.plantKey !== draft.plantKey) continue;
      const match = ['start', 'end'].find(
        (key) =>
          next[side + 'Date'] &&
          candidate[key + 'Date'] === next[side + 'Date'] &&
          observationTime(candidate, key) === next[side + 'Time'],
      );
      if (match) {
        source = { draft: candidate, side: match };
        break;
      }
    }
    if (!source && !draft[side + 'Date'] && draft[side + 'Time'] === next[side + 'Time'])
      source = { draft, side };
    if (!source) continue;
    copyMeterColumn(next, side, source.draft, source.side, lookup);
    next.additionalReadings?.forEach((row, i) => {
      row[side] = source.draft.additionalReadings?.[i]?.[source.side] || '';
    });
    for (const item of mappedIssues(source.draft, next, lookup))
      if (!next.importIssues.some((old) => JSON.stringify(old) === JSON.stringify(item)))
        next.importIssues.push(structuredClone(item));
  }
  if (draft.startDate === date && draft.startTime === startTime && draft.endTime === endTime)
    next.rows = structuredClone(draft.rows);
  return moveUtilityPeriod(next, draft, [draft, origin]);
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
  const saved = JSON.parse(raw);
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
  return next;
}

export const AUTOSAVE_LAYOUT = 1;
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
      ...restoreWorkspace(JSON.stringify(input.workspace), lookup),
      reportLinks: {},
      ...(input.version === 5
        ? { pendingPeriods: restorePeriodQueue(input.pendingPeriods, lookup) }
        : {}),
    };
  } catch (error) {
    throw new Error(error.message === 'shiftConflict' ? 'shiftConflict' : 'backupInvalid');
  }
}
