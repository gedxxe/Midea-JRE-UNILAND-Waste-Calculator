import { createDraft } from './engine.js';
import { meterConfigView } from './meter-config.js';
import { beforeMeterReporting, beforeMeterSlotReporting } from './meter-activation.js';

export function exampleDraft(plant, config) {
  const draft = createDraft(plant, '2026-09-16', '2026-09-17', config);
  const { rows } = meterConfigView(plant, config);
  rows.forEach((row) => {
    const ri = row.storageIndex;
    const input = draft.rows[ri];
    row.factors.forEach((factor, index) => {
      const mi = row.slots[index].storageIndex;
      if (beforeMeterSlotReporting(row, draft, index)) {
        input.start[mi] = input.end[mi] = '';
        return;
      }
      if (beforeMeterReporting(row, draft.startDate)) {
        input.start[mi] = input.end[mi] = '0';
        return;
      }
      input.start[mi] = String(1000 + ri * 100 + mi * 10);
      input.end[mi] = String(1000 + ri * 100 + mi * 10 + (factor >= 40 ? 0.5 : 10));
    });
  });
  const total = rows.find(({ isTotal }) => isTotal);
  const primary = total.slots[0].storageIndex;
  if (plant === 'JRE') draft.rows[total.storageIndex].start[primary] = '100000';
  if (plant === 'JRE') {
    rows.forEach((row) => {
      if (row.deductMeters) {
        const slot = row.netMeter ?? 0;
        const mi = row.slots[slot].storageIndex;
        const included = row.deductMeters.reduce((sum, { name, meter }) => {
          const source = rows.find((item) => item.name === name);
          const input = draft.rows[source.storageIndex];
          const position = source.slots[meter].storageIndex;
          return (
            sum +
            (Number(input.end[position]) - Number(input.start[position])) * source.factors[meter]
          );
        }, 0);
        draft.rows[row.storageIndex].end[mi] = String(
          Number(draft.rows[row.storageIndex].start[mi]) +
            Math.max(50, included + 10) / row.factors[slot],
        );
      }
    });
  }
  draft.rows[total.storageIndex].end[primary] = plant === 'JRE' ? '103000' : '1003.78';
  return draft;
}
