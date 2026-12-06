import { validDate } from './numbers.js';
import { observationTime, validTime } from './reading-period.js';

export function beforeMeterSlotReporting(row, draft, meter) {
  const from = row?.meterReportFrom?.[meter];
  const time = observationTime(draft, 'start');
  return (
    !!from && validDate(draft.startDate) && validTime(time) && draft.startDate + 'T' + time < from
  );
}

// A reporting rule, not an inferred installation time or a measured observation.
export function beforeMeterReporting(row, date) {
  return !!row?.reportFrom && validDate(date) && date < row.reportFrom;
}
export function emptyMeterRow(row, startDate = '', endDate = '') {
  const slots = row.meters ?? row.factors;
  const seed = (date) =>
    slots.map((meter) =>
      !row.archived && !meter.archived && beforeMeterReporting(row.rules ?? row, date) ? '0' : '',
    );
  return {
    start: seed(startDate),
    end: seed(endDate),
    inactive: false,
  };
}
