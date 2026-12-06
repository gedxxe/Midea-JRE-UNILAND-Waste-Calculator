import { observationLabel } from '../reading-period.js';
import { exportRawReading } from '../raw-export.js';
import { exportAllRawReadings } from '../raw-meter-export.js';
import { meterConfigView } from '../meter-config.js';
import { t } from '../i18n/index.js';
import { $ } from './dom.js';

export function createRawExport({ current, toast, getConfig }) {
  let generation = 0;
  function render() {
    if (!$('raw-export-dialog').open) return;
    const draft = current();
    for (const option of $('raw-export-side').options)
      option.textContent =
        t(option.value === 'start' ? 'startReading' : 'endReading') +
        ' (' +
        observationLabel(draft, option.value) +
        ')';
    const formatter =
      $('raw-export-scope').value === 'electricity' ? exportRawReading : exportAllRawReadings;
    const config = getConfig?.(draft);
    const result = formatter(draft, $('raw-export-side').value, config);
    if ($('raw-export-preview').value !== result.text) generation++;
    $('raw-export-preview').value = result.text;
    $('copy-raw-export').disabled = !result.text;
    $('raw-export-plant').textContent = draft.plantKey;
    $('raw-export-example').hidden = !draft.isExample;
    const issue = result.issues[0];
    $('raw-export-status').textContent = !issue
      ? result.notices?.length
        ? t('rawMissingShown')
        : ''
      : issue.code === 'RAW_INVALID'
        ? t('rawExtraInvalid', { field: issue.label })
        : issue.code === 'TIME'
          ? t('workTimeRequired')
          : issue.code === 'DATE'
            ? t('rawDateRequired')
            : issue.code === 'SHAPE'
              ? t('rawLayoutInvalid')
              : t(issue.code === 'EMPTY' ? 'rawEmpty' : 'rawInvalid', {
                  equipment: meterConfigView(draft.plantKey, config).document.rows[issue.rowIndex]
                    ?.name,
                  meter: issue.meterIndex + 1,
                });
  }
  function reset() {
    generation++;
    $('raw-export-dialog').close();
    $('raw-export-preview').value = '';
    $('raw-export-status').textContent = '';
    $('copy-raw-export').disabled = true;
  }
  $('open-raw-export').addEventListener('click', () => {
    $('raw-export-side').value = 'end';
    $('raw-export-scope').value = 'all';
    $('raw-export-dialog').showModal();
    render();
  });
  $('raw-export-side').addEventListener('change', render);
  $('raw-export-scope').addEventListener('change', render);
  $('raw-export-dialog').addEventListener('close', () => {
    generation++;
    $('raw-export-preview').value = '';
    $('raw-export-status').textContent = '';
    $('copy-raw-export').disabled = true;
  });
  $('copy-raw-export').addEventListener('click', async () => {
    render();
    const text = $('raw-export-preview').value;
    if (!text) return;
    const epoch = generation;
    try {
      await navigator.clipboard.writeText(text);
      if (epoch === generation) toast(t('copied'));
    } catch {
      if (epoch !== generation) return;
      $('raw-export-preview').focus();
      $('raw-export-preview').select();
      toast(t('clipboard'));
    }
  });
  return { render, reset };
}
