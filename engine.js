import {
  meterConfigView,
  configForFactory,
  JRE_METER_LAYOUT,
  UNILAND_METER_LAYOUT,
} from './meter-config.js';
import {
  formatNumber,
  decimalText,
  scaledReading,
  scaledMeterFactor,
  round,
  formatSignedNumber,
  dayDiff,
  shiftDate,
  formatReportPeriod,
  formatReportDate,
} from './numbers.js';
import {
  UTILITY_LAYOUT,
  utilityConflicts,
  refillConflicts,
  electricityConflicts,
} from './observations.js';
import {
  isWorkingHours,
  periodKind,
  workPeriodError,
  workPeriodTitle,
  observationTime,
} from './reading-period.js';
import {
  createGasDraft,
  calculateGas,
  gasCalibration,
  gasUsageText,
  gasObservations,
  validGasVersion,
  JRE_GAS_INPUT_VERSION,
} from './gas.js';
import {
  UTILITIES,
  beforeMeterReporting,
  beforeMeterSlotReporting,
  emptyMeterRow,
} from './schema.js';
import {
  calculateWater,
  calculateAirCompressor,
  calculateAdditionalReadings,
} from './utilities.js';
import { buildWorksheet, worksheetPreview } from './excel-row.js';

// Revalidate saved import warnings against today's schema, without changing readings.
export function currentRatioIssues(plant, issues, config) {
  const schema = meterConfigView(plant, config);
  return (Array.isArray(issues) ? issues : []).flatMap((item) => {
    if (!item || item.code !== 'RATIO_MISMATCH' || typeof item.message !== 'string') return [];
    const { rowIndex, meterIndex } = item;
    if (!Number.isInteger(rowIndex) || !Number.isInteger(meterIndex)) return [];
    const row = schema.rows.find((row) => row.storageIndex === rowIndex),
      activeIndex = row?.slots.findIndex((slot) => slot.storageIndex === meterIndex),
      factor = row?.factors[activeIndex];
    if (factor === undefined) return [];
    const prefix = `${row.name}, meter ${activeIndex + 1}: input ratio `;
    // Version-4 drafts originally stored only the parser's English message.
    const legacy = item.message.startsWith(prefix)
      ? item.message
          .slice(prefix.length)
          .match(/^(\S+), template ratio \S+\. Using the template ratio\.$/)
      : null;
    const inputRatio =
      typeof item.inputRatio === 'number' ? item.inputRatio : legacy ? Number(legacy[1]) : null;
    if (inputRatio === factor) return [];
    return [
      {
        code: 'RATIO_MISMATCH',
        level: 'WARNING',
        rowIndex,
        meterIndex,
        ...(Number.isFinite(inputRatio) ? { inputRatio } : {}),
        message:
          inputRatio !== null && !Number.isNaN(inputRatio)
            ? `${prefix}${inputRatio}, template ratio ${factor}. Using the template ratio.`
            : item.message.slice(0, 500),
      },
    ];
  });
}

export function groupIncludedMeters(children) {
  const groups = new Map();
  for (const child of children) {
    const key = child.rowId ?? child.name;
    if (!groups.has(key))
      groups.set(key, { name: child.name, rowIndex: child.rowIndex, meters: [], energy: 0 });
    const group = groups.get(key);
    group.meters.push(child.meterIndex + 1);
    group.energy =
      group.energy === null || child.energy === null ? null : group.energy + child.energy;
  }
  return [...groups.values()];
}
function meterCheckLabel(item) {
  return item.name + (item.meterIndex === null ? '' : ', meter ' + (item.meterIndex + 1));
}
export function comparisonMessage(comparison, unavailable = false) {
  const { parent, children, total, excess } = comparison;
  const label = meterCheckLabel(parent);
  const groups = groupIncludedMeters(
    unavailable ? children.filter((c) => c.energy === null) : children,
  );
  const names = groups
    .map(
      (g) =>
        g.name +
        ', meter' +
        (g.meters.length === 1 ? ' ' : 's ') +
        g.meters.join(', ') +
        (unavailable ? '' : ' = ' + formatNumber(g.energy, 8) + ' ' + parent.unit),
    )
    .join('; ');
  return unavailable
    ? label + ': enter valid readings for ' + names + ' to calculate net usage.'
    : label +
        ': included meters use ' +
        formatNumber(total, 8) +
        ' ' +
        parent.unit +
        ", above this meter's " +
        formatNumber(parent.energy, 8) +
        ' ' +
        parent.unit +
        ' by ' +
        formatNumber(excess, 8) +
        ' ' +
        parent.unit +
        '. Included: ' +
        names +
        '. Check these readings for the same period.';
}

export function createDraft(plantKey, startDate = '', endDate = '', config) {
  const { document, version } = configForFactory(plantKey, config);
  return {
    gas: createGasDraft(plantKey),
    meterLayout: plantKey === 'JRE' ? JRE_METER_LAYOUT : UNILAND_METER_LAYOUT,
    ...(version > 0 ? { meterConfigVersion: version } : {}),
    plantKey,
    startDate,
    endDate,
    rows: document.rows.map((row) => emptyMeterRow(row, startDate, endDate)),
    utilities: UTILITIES[plantKey].map(() => ({ value: '', note: '' })),
    ...(plantKey === 'JRE' ? { airCompressor: { start: '', end: '' } } : {}),
  };
}

export function createWorkingHoursDraft(
  plantKey,
  date = '',
  startTime = '08:00',
  endTime = '17:00',
  config,
) {
  return {
    ...createDraft(plantKey, date, date, config),
    periodKind: 'workingHours',
    utilityLayout: UTILITY_LAYOUT,
    startTime,
    endTime,
  };
}

export function createNightShiftDraft(
  plantKey,
  date = '',
  startTime = '17:00',
  endTime = '08:00',
  config,
) {
  return {
    ...createDraft(plantKey, date, date ? shiftDate(date, 1) : '', config),
    periodKind: 'nightShift',
    utilityLayout: UTILITY_LAYOUT,
    startTime,
    endTime,
  };
}

export function formatRowValue(plantKey, row) {
  if (!row || row.missing || !Number.isFinite(row.totalEnergy)) return '-';
  if (plantKey === 'JRE') return row.totalEnergy === 0 ? '0' : row.totalEnergy.toFixed(2);
  return formatNumber(row.totalEnergy, 8);
}

function issue(
  issues,
  code,
  message,
  rowIndex = null,
  meterIndex = null,
  level = 'WARNING',
  target = null,
  comparison = null,
) {
  issues.push({
    code,
    message,
    rowIndex,
    meterIndex,
    level,
    ...(target ? { target } : {}),
    ...(comparison ? { comparison } : {}),
  });
}

export function calculateDraft(draft, config) {
  // Retain calculateDraft as an Array.map callback for built-in drafts.
  if (typeof config === 'number') config = undefined;
  const schema = meterConfigView(draft.plantKey, config, draft.meterConfigVersion ?? 0);
  const digits = Math.max(
    2,
    ...schema.rows.flatMap((row) => row.factorTexts.map((text) => text.split('.')[1]?.length ?? 0)),
  );
  const energy = (value) => Number(value) / 10 ** (6 + digits);
  const issues = currentRatioIssues(draft.plantKey, draft.importIssues, schema);
  const importedIssues = issues.length;
  const days = dayDiff(draft.startDate, draft.endDate);
  const working = isWorkingHours(draft);
  if (!['daily', 'workingHours', 'nightShift'].includes(periodKind(draft)))
    issue(issues, 'DATE_KIND', 'Unknown reading mode.', null, null, 'ERROR');
  if (working) {
    const error = workPeriodError(draft);
    if (error) issue(issues, 'DATE_WORK', error, null, null, 'ERROR');
  } else if (days === null)
    issue(issues, 'DATE_INVALID', 'Enter valid start and end dates.', null, null, 'ERROR');
  else if (days <= 0)
    issue(issues, 'DATE_ORDER', 'End date must be after start date.', null, null, 'ERROR');
  else if (days !== 1)
    issue(
      issues,
      'DATE_GAP',
      `This reading covers ${days} days. Please confirm both reading dates for this combined period.`,
      null,
      null,
      'NOTICE',
    );

  const scaledEnergy = new Map();
  const scaledMeters = new Map();
  const calculatedRows = schema.rows.map((row, ri) => {
    const stored = draft.rows[row.storageIndex];
    const count = schema.document.rows[row.storageIndex].meters.length;
    const input =
      stored && stored.start?.length === count && stored.end?.length === count
        ? {
            start: row.slots.map(({ storageIndex }) => stored.start[storageIndex]),
            end: row.slots.map(({ storageIndex }) => stored.end[storageIndex]),
            inactive: stored.inactive,
          }
        : null;
    const meters = [];
    let missing = false;
    let energyScaled = 0n;
    const beforeReporting = beforeMeterReporting(row, draft.startDate);
    if (
      !input ||
      input.start?.length !== row.factors.length ||
      input.end?.length !== row.factors.length
    ) {
      issue(
        issues,
        'METER_COUNT',
        `${row.name}: both readings must contain ${row.factors.length} meters.`,
        ri,
        null,
        'ERROR',
      );
      return { ...row, missing: true, totalEnergy: null, meters };
    }
    row.factors.forEach((factor, mi) => {
      const start = String(input.start[mi]).trim();
      const end = String(input.end[mi]).trim();
      const label = `${row.name}, meter ${mi + 1}`;
      const meter = { index: mi + 1, start, end, factor, energy: null };
      meters.push(meter);
      if (beforeReporting || beforeMeterSlotReporting(row, draft, mi)) {
        if ([start, end].some((value) => value && value !== '-' && scaledReading(value) === null)) {
          missing = true;
          issue(
            issues,
            'INVALID_READING',
            label + ': use valid nonnegative readings.',
            ri,
            mi,
            'ERROR',
          );
        } else {
          meter.energy = 0;
          scaledMeters.set(row.name + ':' + mi, 0n);
        }
        return;
      }
      if (
        row.zeroWhenUnavailable?.includes(mi) &&
        [start, end].some((v) => !v || v === '-') &&
        [start, end].every((v) => !v || v === '-' || scaledReading(v) !== null)
      ) {
        meter.energy = 0;
        meter.unavailable = true;
        scaledMeters.set(row.name + ':' + mi, 0n);
        issue(
          issues,
          'OPTIONAL_METER_UNAVAILABLE',
          label + ': no complete reading pair. Contribution is 0 kWh; this is not a measured zero.',
          ri,
          mi,
          'NOTICE',
        );
        return;
      }
      if (!start || !end) {
        missing = true;
        issue(
          issues,
          'EMPTY_READING',
          `${label}: ${!start && !end ? 'start and end readings are' : !start ? 'start reading is' : 'end reading is'} empty.`,
          ri,
          mi,
          'ERROR',
        );
        return;
      }
      // Only the two JRE exceptions may use an operator-confirmed inactive state.
      const unavailable =
        (start === '-' || end === '-') &&
        [start, end].every((v) => v === '-' || decimalText(v) !== null);
      if (row.allowInactive && input.inactive && unavailable) {
        meter.energy = 0;
        return;
      }
      if (unavailable) {
        missing = true;
        issue(issues, 'UNAVAILABLE', `${label}: data unavailable (${start} to ${end}).`, ri, mi);
        return;
      }
      const a = scaledReading(start);
      const b = scaledReading(end);
      if (a === null || b === null) {
        missing = true;
        issue(
          issues,
          'INVALID_READING',
          `${label}: use nonnegative numbers without thousands separators, up to 6 decimals and a maximum of 1000000000000.`,
          ri,
          mi,
          'ERROR',
        );
        return;
      }
      const delta = b - a;
      if (delta < 0n) {
        missing = true;
        issue(
          issues,
          'READING_DECREASE',
          `${label}: reading decreased from ${start} to ${end}. Check the numbers, meter reset, or rollover.`,
          ri,
          mi,
        );
        return;
      }
      const diff = Number(delta) / 1e6;
      if (diff > Math.max(100, (Number(a) / 1e6) * 0.5)) {
        issue(
          issues,
          'SUSPICIOUS_JUMP',
          `${label}: reading changed from ${start} to ${end}. Increase exceeds 100 and 50% of the start reading; check raw data.`,
          ri,
          mi,
        );
      }
      // All deductions use one exact coefficient scale; v0 retains its 1e-8 conversion.
      const converted = delta * scaledMeterFactor(row.factorTexts[mi], digits);
      scaledMeters.set(`${row.name}:${mi}`, converted);
      energyScaled += converted;
      meter.energy = energy(converted);
      meter.diff = diff;
    });
    if (!missing) scaledEnergy.set(row.name, energyScaled);
    return {
      ...row,
      meters,
      missing,
      totalEnergy: missing ? null : energy(energyScaled),
    };
  });

  // Subtract included branch usage before rounding, reporting or adding sub-meter totals.
  calculatedRows.forEach((row, ri) => {
    if (!row.deductMeters) return;
    const mi = row.netMeter;
    const target = mi === undefined ? null : row.meters[mi];
    if (target) target.grossEnergy = target.energy;
    row.grossEnergy = row.totalEnergy;
    row.deductions = row.deductMeters.map(({ name, meter }) => {
      const value = scaledMeters.get(name + ':' + meter);
      return { name, meter, energy: value === undefined ? null : energy(value) };
    });
    const missingSources = row.deductMeters.filter(
      ({ name, meter }) => !scaledMeters.has(name + ':' + meter),
    );
    const included = missingSources.length
      ? undefined
      : row.deductMeters.reduce(
          (sum, { name, meter }) => sum + scaledMeters.get(name + ':' + meter),
          0n,
        );
    row.deductedEnergy = included === undefined ? null : energy(included);
    if (mi !== undefined && !target) return;
    if (target ? target.energy === null : row.missing) return;
    const comparison = {
      parent: {
        name: row.name,
        rowIndex: ri,
        meterIndex: mi ?? null,
        energy: target ? target.grossEnergy : row.grossEnergy,
        unit: row.unit,
      },
      children: row.deductions.map((d) => ({
        name: d.name,
        rowIndex: schema.rows.findIndex((r) => r.name === d.name),
        meterIndex: d.meter,
        energy: d.energy,
      })),
      total: row.deductedEnergy,
      excess: null,
    };
    if (included === undefined) {
      row.missing = true;
      row.totalEnergy = null;
      if (target) target.energy = null;
      issue(
        issues,
        'DEPENDENCY_UNAVAILABLE',
        comparisonMessage(comparison, true),
        ri,
        mi ?? null,
        'WARNING',
        null,
        comparison,
      );
      return;
    }
    let net =
      (target ? scaledMeters.get(`${row.name}:${mi}`) : scaledEnergy.get(row.name)) - included;
    if (net < 0n && row.floorNetAtZero && mi === undefined) net = 0n;
    if (net < 0n) {
      comparison.excess = energy(-net);
      row.missing = true;
      row.totalEnergy = null;
      if (target) target.energy = null;
      issue(
        issues,
        'NET_USAGE_NEGATIVE',
        comparisonMessage(comparison),
        ri,
        mi ?? null,
        'WARNING',
        null,
        comparison,
      );
      return;
    }
    if (target) target.energy = energy(net);
    if (!row.missing)
      row.totalEnergy = energy(target ? scaledEnergy.get(row.name) - included : net);
  });

  const gasResults = [];
  const waterResult = calculateWater(draft.water);
  const airCompressorResult = calculateAirCompressor(draft, calculatedRows, schema);
  const utilities = [];
  const calibration = gasCalibration(draft.plantKey);
  if (
    draft.gas &&
    (!validGasVersion(draft.gas.version, draft.plantKey) ||
      (draft.plantKey === 'JRE' &&
        draft.gas.entries[3] &&
        gasObservations(draft.gas.entries[3]).some((p) =>
          draft.gas.version === JRE_GAS_INPUT_VERSION
            ? !['kg', 'mm'].includes(p?.unit)
            : p?.unit === 'kg',
        )))
  )
    issue(issues, 'GAS_VERSION', 'Unknown gas input format or unit.', null, null, 'ERROR');
  UTILITIES[draft.plantKey].forEach(([name, unit], i) => {
    let { value = '', note = '' } = draft.utilities?.[i] || {};
    let stockIncrease = false;
    if (draft.plantKey === 'JRE' && i === 5) {
      if (!airCompressorResult.applicable) return;
      value = airCompressorResult.value;
      if (airCompressorResult.error)
        issue(
          issues,
          'AIR_FLOW_READING',
          'Air Compressor: ' +
            {
              waterIncomplete: 'enter both cumulative readings in Nm³.',
              waterInvalid: 'use nonnegative readings with up to six decimal places.',
              waterDecreased: 'the flow reading decreased. Check the readings or a meter reset.',
            }[airCompressorResult.error],
          null,
          null,
          value === '-' ? 'WARNING' : 'ERROR',
          { kind: 'airCompressor' },
        );
      else if (value === '-')
        issue(
          issues,
          'AIR_FLOW_UNAVAILABLE',
          'Air Compressor: a flow reading is unavailable. Enter both readings to calculate consumption.',
          null,
          null,
          'WARNING',
          { kind: 'airCompressor' },
        );
    }
    if (i === 4 && waterResult.active) {
      value = waterResult.value;
      if (waterResult.error) {
        const messages = {
          waterIncomplete: 'Water: enter both flow-meter readings.',
          waterInvalid: 'Water: use nonnegative decimal readings with up to six decimal places.',
          waterDecreased:
            'Water: the flow-meter reading decreased. Check readings or a meter reset.',
        };
        issue(
          issues,
          'WATER_READING',
          messages[waterResult.error],
          null,
          null,
          waterResult.error === 'waterDecreased' ? 'WARNING' : 'ERROR',
          { kind: 'water' },
        );
      } else if (value === '-')
        issue(
          issues,
          'WATER_UNAVAILABLE',
          'Water: a flow-meter reading is unavailable.',
          null,
          null,
          'WARNING',
          { kind: 'water' },
        );
    }
    const gasIndex = calibration.gases.findIndex((gas) => gas.utilityIndex === i);
    if (gasIndex >= 0 && draft.gas?.entries[gasIndex]?.enabled) {
      const gas = calibration.gases[gasIndex];
      const result = calculateGas(gas.id, draft.gas.entries[gasIndex], draft.plantKey);
      gasResults.push({
        gas: gas.id,
        calibration: result.directStock ? 'direct-kg' : calibration.version,
        ...result,
      });
      unit = 'Kg';
      for (const error of result.errors)
        issue(
          issues,
          'GAS_INVALID',
          name +
            ': ' +
            error.point +
            '. ' +
            {
              gasEmpty: 'Enter the raw gas reading.',
              gasNumber: 'Use a decimal reading without unit suffixes.',
              gasRange: 'Reading is outside the reference table range.',
              gasTemperature: 'Enter R32 temperature from -20 to 50 C.',
              gasUnit: 'Unsupported gas reading unit.',
              gasSequence: result.directStock
                ? 'Stock decreased during refill. Check readings and refill order.'
                : 'Converted stock decreased during refill. Check readings, temperatures, and refill order.',
            }[error.code],
          null,
          null,
          'ERROR',
          {
            kind: 'gas',
            gas: gas.id,
            point: error.point,
            field: error.code === 'gasTemperature' ? 'temperature' : 'reading',
          },
        );
      for (const warning of result.warnings)
        issue(
          issues,
          'GAS_STOCK_INCREASE',
          name +
            ': ' +
            warning.point +
            (result.directStock
              ? '. Stock increased outside a recorded refill. Check readings and any missing refill.'
              : '. Converted stock increased outside a recorded refill. Check readings, temperatures and any missing refill; measurement conditions may affect the estimate.'),
          null,
          null,
          'WARNING',
          { kind: 'gas', gas: gas.id, point: warning.point, field: 'reading' },
        );
      if (result.unavailable)
        issue(
          issues,
          'GAS_UNAVAILABLE',
          name + ': a tank reading is unavailable.',
          null,
          null,
          'WARNING',
          {
            kind: 'gas',
            gas: gas.id,
            point: Object.keys(result.points).find((key) => result.points[key].unavailable),
            field: 'reading',
          },
        );
      value = gasUsageText(result.kg, result.kgText);
      stockIncrease = value.startsWith('+');
    }
    if (!String(value).trim()) {
      if (String(note).trim())
        issue(
          issues,
          'UTILITY_VALUE',
          `${name}: a note was entered without a value.`,
          null,
          null,
          'ERROR',
          { kind: i === 4 ? 'water' : 'utility', index: i },
        );
      return;
    }
    const normalized = decimalText(value);
    if (value !== '-' && normalized === null) {
      issue(issues, 'UTILITY_INVALID', `${name}: invalid utility value.`, null, null, 'ERROR', {
        kind: i === 4 ? 'water' : 'utility',
        index: i,
      });
      return;
    }
    const cleanNote = String(note)
      .trim()
      .replace(/[\r\n\t]+/g, ' ');
    utilities.push(
      `${schema.utilityPrefix} ${name}: ${stockIncrease ? '+' : ''}${value === '-' ? '-' : formatNumber(Number(normalized))}${unit ? ` ${unit}` : ''}${stockIncrease ? ' (measured stock increase)' : ''}${cleanNote ? ` (${cleanNote})` : ''}`,
    );
  });

  const total = calculatedRows.find((row) => row.isTotal);
  const totalDirectEnergy = total.totalEnergy;
  const subRows = calculatedRows.filter((row) => !row.isTotal);
  const completeSubmeters = subRows.every((row) => !row.missing);
  const subAreasSumKWh =
    draft.plantKey === 'JRE' && completeSubmeters
      ? round(
          subRows.reduce((sum, row) => sum + row.totalEnergy, 0),
          8,
        )
      : null;
  const gapKWh =
    subAreasSumKWh !== null && totalDirectEnergy !== null
      ? round(subAreasSumKWh - totalDirectEnergy, 8)
      : null;
  const gapPercent =
    gapKWh !== null && totalDirectEnergy !== 0 ? (gapKWh / totalDirectEnergy) * 100 : null;
  // Both reports use the historian date, confirmed by the operator.
  const reportDate = draft.startDate;
  const duration = days === 1 ? '24 HOURS' : days > 0 ? `${days} DAYS` : 'PERIOD UNKNOWN';
  const lines = [
    `${schema.reportPrefix}) ${schema.name} (${working ? workPeriodTitle(draft) : formatReportPeriod(draft.startDate, draft.endDate) + ' - ' + duration})`,
  ];
  for (const row of calculatedRows) {
    lines.push(
      `${row.no}. ${row.displayName || row.name}: ${formatRowValue(draft.plantKey, row)}${row.missing ? '' : ` ${row.unit}`}`,
    );
  }
  lines.push(...utilities);
  const excludedMeters = issues.filter((item) => item.code === 'OPTIONAL_METER_UNAVAILABLE');
  if (excludedMeters.length) lines.push('', ...excludedMeters.map((item) => item.message));
  const additionalReadings =
    draft.plantKey === 'JRE' ? calculateAdditionalReadings(draft.additionalReadings) : [];
  const additionalNotes = [];
  for (const result of additionalReadings) {
    if (!result.active) continue;
    if (result.error) {
      const messages = {
        additionalIncomplete: 'enter both start and end readings.',
        additionalInvalid: 'use nonnegative decimal readings with up to six decimal places.',
        additionalUnavailable: 'a reading is unavailable.',
        additionalDecreased: 'the reading decreased. Check readings or a meter reset.',
      };
      issue(
        issues,
        'ADDITIONAL_READING',
        `${result.name}: ${messages[result.error]}`,
        null,
        null,
        ['additionalIncomplete', 'additionalInvalid'].includes(result.error) ? 'ERROR' : 'WARNING',
      );
    }
    additionalNotes.push(`${result.name} consumption: ${result.value || '-'} kWh`);
  }
  if (additionalNotes.length) lines.push('', 'Additional readings:', ...additionalNotes);
  const mainText = lines.join('\n');
  const warnings = issues.filter((item) => item.level !== 'NOTICE');
  const checks = warnings.length
    ? `CHECK RAW DATA:\n${warnings.map((item) => `- ${item.message}`).join('\n')}`
    : '';
  const crossCheckText =
    draft.plantKey === 'JRE'
      ? [
          'CROSS-CHECK:',
          `${schema.version ? 'Sub-meter total' : `Sub-meter 2-${schema.rows.length}`}: ${subAreasSumKWh === null ? 'incomplete' : `${subAreasSumKWh.toFixed(2)} kWh`}`,
          `Main Total: ${totalDirectEnergy === null ? '-' : `${totalDirectEnergy.toFixed(2)} kWh`}`,
          `Gap: ${gapKWh === null ? '-' : `${formatSignedNumber(gapKWh)} kWh`}`,
          `Gap: ${gapPercent === null ? '-' : `${formatSignedNumber(gapPercent)}%`}`,
        ].join('\n')
      : '';
  const worksheet = buildWorksheet(draft.plantKey, reportDate, calculatedRows, schema);
  if (schema.version) {
    const storedCoordinates = (item) => {
      const row = schema.rows[item.rowIndex];
      if (!row) return;
      item.rowId = row.id;
      item.rowIndex = row.storageIndex;
      if (item.meterIndex !== null) {
        item.meterId = row.slots[item.meterIndex].id;
        item.meterIndex = row.slots[item.meterIndex].storageIndex;
      }
    };
    for (const item of issues.slice(importedIssues)) {
      storedCoordinates(item);
      if (item.comparison) {
        storedCoordinates(item.comparison.parent);
        item.comparison.children.forEach(storedCoordinates);
      }
    }
  }
  return {
    plantKey: draft.plantKey,
    reportDate,
    ...(working
      ? { periodKind: periodKind(draft), startTime: draft.startTime, endTime: draft.endTime }
      : {}),
    startDate: draft.startDate,
    endDate: draft.endDate,
    success: !issues.some((item) => item.level === 'ERROR'),
    issues,
    calculatedRows,
    gasResults,
    waterResult,
    airCompressorResult,
    additionalReadings,
    mainText,
    reportSectionText: [mainText, crossCheckText, checks].filter(Boolean).join('\n\n'),
    checks,
    crossCheckText,
    worksheet,
    worksheetText: `${draft.plantKey} ELECTRICAL WORKSHEET:\n${worksheetPreview(worksheet)}`,
    totalDirectEnergy,
    totalDirectUnit: total.unit,
    subAreasSumKWh,
    gapKWh,
    gapPercent,
    completeRows: calculatedRows.filter((row) => !row.missing).length,
  };
}

export function generateFullIndonesiaReport(jre, uniland) {
  if (!jre?.success || !uniland?.success)
    throw new Error('Complete the readings and dates for both factories first.');
  if (
    periodKind(jre) !== periodKind(uniland) ||
    (isWorkingHours(jre) &&
      (jre.startTime !== uniland.startTime || jre.endTime !== uniland.endTime)) ||
    jre.startDate !== uniland.startDate ||
    jre.endDate !== uniland.endDate
  ) {
    throw new Error('JRE and UNILAND reading periods must match.');
  }
  const checkLines = [jre, uniland].flatMap((report) =>
    report.issues
      .filter((item) => item.level !== 'NOTICE')
      .map((item) => '- ' + report.plantKey + ': ' + item.message),
  );
  const sections = [jre.mainText, uniland.mainText, jre.crossCheckText];
  if (checkLines.length) sections.push('CHECK RAW DATA:\n' + checkLines.join('\n'));
  return (
    '[INDONESIA FACTORY ENERGY REPORT]\n\nSummary situation:\n' +
    sections.filter(Boolean).join('\n\n')
  );
}

export const REPORT_OPTIONS = {
  daily: ['daily'],
  dailyAfter: ['daily', 'workingHours'],
  all: ['daily', 'workingHours', 'nightShift'],
  after: ['workingHours'],
  night: ['nightShift'],
};
export const selectionForMode = (mode) =>
  mode === 'workingHours' ? 'after' : mode === 'nightShift' ? 'night' : 'daily';
const labels = { daily: '24 HOURS', workingHours: 'AFTER PRODUCTION', nightShift: 'NIGHT SHIFT' };
const samePoint = (a, side, b, key) =>
  a[side + 'Date'] === b[key + 'Date'] && observationTime(a, side) === observationTime(b, key);
export function selectReport(periods, selection, calculated = {}, lookup) {
  const kinds = REPORT_OPTIONS[selection];
  if (!kinds) throw Error('Unknown report option.');
  const selected = kinds.map((kind) => periods.find((d) => periodKind(d) === kind));
  if (selected.some((d) => !d)) return { success: false, error: 'selectionIncomplete', text: '' };
  const parts = selected.map((draft) => ({
    draft,
    report:
      calculated[periodKind(draft)] ||
      calculateDraft(draft, lookup?.(draft.plantKey, draft.meterConfigVersion ?? 0)),
  }));
  const result = { selection, parts, success: false, text: '' };
  if (parts.some((p) => !p.report.success)) return { ...result, error: 'selectionIncomplete' };
  if (kinds.length > 1) {
    const daily = selected[0],
      after = selected[1],
      night = selected[2];
    if (
      selected.some((d) => d.plantKey !== daily.plantKey) ||
      dayDiff(daily.startDate, daily.endDate) !== 1 ||
      !samePoint(daily, 'start', after, 'start') ||
      after.startDate !== after.endDate ||
      (night &&
        (!samePoint(after, 'end', night, 'start') || !samePoint(daily, 'end', night, 'end')))
    )
      return { ...result, error: 'selectionPeriod' };
    if (refillConflicts(selected)) return { ...result, error: 'selectionRefills' };
    if (utilityConflicts(selected).length) return { ...result, error: 'selectionReadings' };
    if (electricityConflicts(selected, undefined, lookup).length)
      return { ...result, error: 'selectionReadings' };
  }
  if (kinds.length === 1)
    return { ...result, success: true, text: parts[0].report.reportSectionText };
  const first = parts[0].report;
  const sections = parts.map(
    ({ draft, report }) =>
      labels[periodKind(draft)] + ':\n' + report.reportSectionText.split('\n').slice(1).join('\n'),
  );
  return {
    ...result,
    success: true,
    text:
      first.mainText.slice(0, 2) +
      ' ' +
      first.plantKey +
      ' (' +
      formatReportDate(first.startDate) +
      ')\n\n' +
      sections.join('\n\n'),
  };
}
export function combineReportSelections(jre, uniland) {
  if (!jre?.success || !uniland?.success || jre.selection !== uniland.selection)
    throw Error('selectionBoth');
  for (let i = 0; i < jre.parts.length; i++) {
    const a = jre.parts[i].draft,
      b = uniland.parts[i].draft;
    if (
      a.startDate !== b.startDate ||
      a.endDate !== b.endDate ||
      observationTime(a, 'start') !== observationTime(b, 'start') ||
      observationTime(a, 'end') !== observationTime(b, 'end')
    )
      throw Error('selectionPeriod');
  }
  if (jre.parts.length === 1)
    return generateFullIndonesiaReport(jre.parts[0].report, uniland.parts[0].report);
  return (
    '[INDONESIA FACTORY ENERGY REPORT]\n\nSummary situation:\n' + jre.text + '\n\n' + uniland.text
  );
}
