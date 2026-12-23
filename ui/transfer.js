import { isWorkingHours, observationLabel, observationTime, validTime } from '../reading-period.js';
import {
  formatReadingColumn,
  parseRawReading,
  exportRawReading,
  exportAllRawReadings,
  formatBlankReadingTemplate,
} from '../raw-export.js';
import { meterConfigView } from '../meter-config.js';
import { importFeedback, readingText, t } from '../i18n/index.js';
import { $ } from './dom.js';
import { createLazyGlassSurface, createDialogMotion } from './dialog-motion.js';
import { createDraftBackup, restoreDraftBackup, MAX_BACKUP_BYTES } from '../storage.js';

export function createImportEditor({ current, prepare, apply, toast, lookup, getConfig }) {
  let texts = {},
    lastParsed = null,
    generation = 0;
  const keepPeriod = () => !isWorkingHours(current()) && $('import-keep-period').checked;
  const destination = (parsed, side) => prepare?.(parsed, side, keepPeriod()) || current();
  const parse = (text, side) => parseRawReading(text, current(), side, destination, { lookup });
  const feedback = (parsed) => importFeedback(parsed, current().plantKey, getConfig?.(current()));
  function preview() {
    $('import-period-option').hidden = isWorkingHours(current());
    $('import-target').textContent = '';
    try {
      const side = $('import-side').value;
      const parsed = parse($('import-text').value, side);
      if (!parsed.date) return;
      if (!parsed.time && isWorkingHours(current())) parsed.time = current()[side + 'Time'];
      const target = destination(parsed, side);
      for (const option of $('import-side').options)
        option.textContent = `${t(option.value === 'start' ? 'startReading' : 'endReading')} (${observationLabel(target, option.value)})`;
      $('import-target').textContent = readingText('target', {
        start: target.startDate + ' ' + observationTime(target, 'start'),
        end: target.endDate + ' ' + observationTime(target, 'end'),
      });
    } catch {
      /* Validation feedback is shown by Apply. */
    }
  }
  function refreshLabels() {
    const draft = current();
    const schema = meterConfigView(draft.plantKey, getConfig?.(draft));
    $('import-format').textContent = readingText('format', {
      plant: schema.name,
      rows: schema.rows.length,
      meters: schema.rows.reduce((n, row) => n + row.factors.length, 0),
    });
    for (const option of $('import-side').options) {
      const side = option.value;
      option.textContent = `${t(side === 'start' ? 'startReading' : 'endReading')} (${observationLabel(draft, side)})`;
    }
    if (lastParsed) $('import-feedback').textContent = feedback(lastParsed);
    preview();
  }
  function render() {
    refreshLabels();
    const draft = current();
    const side = $('import-side').value;
    lastParsed = null;
    $('import-text').value =
      texts[side] ??
      formatReadingColumn(draft, side, getConfig?.(draft)).text +
        (draft.plantKey === 'JRE'
          ? '\n\nAir Compressor Flow: ' + (draft.airCompressor?.[side] || '____') + ' Nm³'
          : '');
    $('import-text').scrollTop = 0;
    $('import-feedback').textContent = '';
    preview();
  }
  function reset() {
    generation++;
    texts = {};
    lastParsed = null;
    $('import-keep-period').checked = false;
    $('import-target').textContent = '';
    $('import-text').value = '';
    $('import-feedback').textContent = '';
  }
  $('open-import').addEventListener('click', () => {
    reset();
    render();
    $('import-dialog').showModal();
  });
  $('import-side').addEventListener('change', render);
  $('import-keep-period').addEventListener('change', preview);
  $('import-text').addEventListener('input', () => {
    texts[$('import-side').value] = $('import-text').value;
    lastParsed = null;
    $('import-feedback').textContent = '';
    preview();
  });
  $('import-dialog').addEventListener('close', reset);
  $('apply-import').addEventListener('click', async () => {
    const ticket = generation;
    const text = $('import-text').value;
    const keep = keepPeriod();
    let parsed = parse(text, $('import-side').value);
    lastParsed = parsed;
    $('import-feedback').textContent = feedback(parsed);
    if (!parsed.success) return;
    const side = $('import-side').value;
    if (isWorkingHours(current()) && !parsed.time) parsed.time = current()[side + 'Time'];
    if (
      (!isWorkingHours(current()) && parsed.time && parsed.time !== '08:00') ||
      (isWorkingHours(current()) && !validTime(parsed.time))
    ) {
      $('import-feedback').textContent = t('workImportTime');
      return;
    }
    $('import-dialog').inert = true;
    try {
      parsed =
        (await apply(
          parsed,
          side,
          text,
          () => ticket === generation && $('import-dialog').open,
          keep,
        )) || parsed;
      if (ticket !== generation) return;
      if (!parsed.success) {
        lastParsed = parsed;
        $('import-feedback').textContent = feedback(parsed);
        return;
      }
    } catch (error) {
      if (ticket !== generation) return;
      $('import-feedback').textContent =
        error.message === 'shiftConflict' ? t('shiftConflict') : readingText('loadFailed');
      return;
    } finally {
      $('import-dialog').inert = false;
    }
    $('import-dialog').close();
    toast(
      readingText('imported', { count: parsed.valueCount }) +
        (parsed.emptyCount ? ' ' + readingText('kept') : '') +
        (parsed.issues.some((i) => i.level === 'WARNING') ? ' ' + t('importedWarnings') : '') +
        (parsed.issues.some((i) => i.level === 'NOTICE')
          ? ' ' +
            importFeedback(
              { issues: parsed.issues.filter((i) => i.level === 'NOTICE') },
              current().plantKey,
            )
          : ''),
    );
  });
  return { reset, refreshLabels };
}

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

export function initRawTemplate({
  getPlant,
  toast,
  getConfig,
  getPublicConfig,
  isSignedIn,
  configReady = () => true,
  loadConfig,
}) {
  const dialog = $('raw-template-dialog');
  const motion = createDialogMotion(dialog, { enter: () => createLazyGlassSurface(dialog) });
  const factory = $('raw-template-plant');
  const preview = $('raw-template-preview');
  let request = 0;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  preview.before(status);
  const render = () => {
    const ticket = ++request;
    const plant = factory.value;
    const shift = $('raw-template-kind').value !== 'daily';
    const signedIn = isSignedIn?.() === true;
    status.hidden = true;
    if (signedIn && !configReady() && loadConfig) {
      // Never show the built-in layout to a signed-in user while the published catalog loads.
      preview.value = '';
      status.textContent = t('meterConfigCatalogLoading');
      status.hidden = false;
      void loadConfig().then(() => {
        if (ticket === request && isSignedIn?.() && configReady()) render();
      });
      return;
    }
    preview.value = formatBlankReadingTemplate(
      plant,
      shift,
      signedIn ? getConfig?.(plant) : undefined,
      { includeNotes: signedIn },
    );
    if (!signedIn && getPublicConfig)
      void getPublicConfig(plant)
        .then((projection) => {
          if (projection && ticket === request && !isSignedIn?.())
            preview.value = formatBlankReadingTemplate(plant, shift, undefined, { projection });
        })
        .catch(() => {
          if (ticket !== request || isSignedIn?.()) return;
          status.textContent = t('meterConfigPublicFallback');
          status.hidden = false;
        });
    preview.scrollTop = 0;
  };
  for (const button of document.querySelectorAll('[data-open-raw-template]')) {
    button.addEventListener('click', () => {
      factory.value = getPlant();
      render();
      motion.open();
    });
  }
  factory.addEventListener('change', render);
  $('raw-template-kind').addEventListener('change', render);
  $('copy-raw-template').addEventListener('click', async () => {
    const text = preview.value;
    try {
      await navigator.clipboard.writeText(text);
      if (dialog.open && preview.value === text) toast(t('copied'));
    } catch {
      if (!dialog.open || preview.value !== text) return;
      preview.focus();
      preview.select();
      toast(t('clipboard'));
    }
  });
  $('download-raw-template').addEventListener('click', () => {
    const url = URL.createObjectURL(
      new Blob([preview.value], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${factory.value.toLowerCase()}${$('raw-template-kind').value !== 'daily' ? '-' + $('raw-template-kind').value : ''}-blank-readings.txt`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return {
    reset() {
      request++;
      dialog.close();
      preview.value = '';
      status.hidden = true;
    },
  };
}

export function createBackupControls({ read, apply, toast, lookup }) {
  let user = null,
    epoch = 0,
    ticket = 0;
  function reset(next) {
    epoch++;
    ticket++;
    user = next?.mustChangePassword ? null : next;
    $('draft-backup-file').value = '';
  }
  $('download-draft-backup').addEventListener('click', () => {
    if (!user) return;
    let url;
    try {
      const raw = createDraftBackup(read(), user.id, undefined, lookup);
      url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'midea-draft-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json';
      link.click();
      toast(t('backupDownloaded'));
    } catch {
      toast(t('backupInvalid'));
    } finally {
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  $('restore-draft-backup').addEventListener('click', () => {
    if (user) $('draft-backup-file').click();
  });
  $('draft-backup-file').addEventListener('change', async () => {
    const file = $('draft-backup-file').files[0];
    $('draft-backup-file').value = '';
    if (!user || !file) return;
    const identity = epoch,
      request = ++ticket,
      owner = user.id,
      before = JSON.stringify(read());
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('backupInvalid');
      const workspace = restoreDraftBackup(await file.text(), owner, lookup);
      if (identity !== epoch || request !== ticket) return;
      if (JSON.stringify(read()) !== before) {
        toast(t('backupChanged'));
        return;
      }
      if (!confirm(t(workspace.nightShifts ? 'backupConfirm' : 'backupLegacyConfirm'))) return;
      apply(workspace);
      toast(t('backupRestored'));
    } catch (error) {
      if (identity === epoch && request === ticket)
        toast(
          t(
            ['backupAccount', 'shiftConflict'].includes(error.message)
              ? error.message
              : 'backupInvalid',
          ),
        );
    }
  });
  return { reset };
}
