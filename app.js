import {
  periodKey,
  prepareMeterDraftEdit,
  STORAGE_KEY,
  restoreWorkspace,
  nextDayDraft,
  changeDraftPeriod,
  emptyWorkingHours,
  useDailyMorning,
  sameWorkspace,
  queueDepartedPeriods,
  undoWorkspace,
  fillRestoredPeriods,
  hasEnteredData,
  storableText,
} from './storage.js';
import { createIotReading } from './ui/iot.js';
import { initPageViews, createNavigation, showBuildInfo } from './ui/navigation.js';
import { fitResultsColumn, renderReadingChecks, createMeterTable } from './ui/table.js';
import { createPanelEffects } from './ui/panel-effects.js';
import { createDateEntry, createWorkingHoursPicker, createPeriodPicker } from './ui/period.js';
import { mountPanelIcons, setPanelIcon, $, node } from './ui/dom.js';
import {
  seedUtilityReadings,
  shareUtilityEdits,
  utilityConflicts,
  hasUtilityData,
  emptyNightShifts,
  changeShiftPair,
  nextShiftPair,
  syncShiftReading,
  seedElectricity,
  shareElectricityEdits,
  electricityConflicts,
  columnEdits,
  valueAt,
} from './observations.js';
import {
  isWorkingHours,
  isNightShift,
  periodKind,
  importDailyDates,
  observationTime,
  validTime,
} from './reading-period.js';
import {
  selectReport,
  combineReportSelections,
  selectionForMode,
  createDraft,
  createWorkingHoursDraft,
  createNightShiftDraft,
  calculateDraft,
  formatRowValue,
} from './engine.js';
import {
  createBackupControls,
  createRawExport,
  initRawTemplate,
  createImportEditor,
} from './ui/transfer.js';
import { createDraftAutosave } from './ui/drafts.js';
import { createGraphs } from './ui/graphs.js';
import { createGasPanel, createWaterPanel, createAdditionalReadingsPanel } from './ui/utilities.js';
import { parseRawReading } from './raw-export.js';
import { calculateAirCompressor } from './utilities.js';
import { createWelcome } from './ui/welcome.js';
import { createGuideLauncher } from './ui/guide-launcher.js';
import { createAccounts } from './ui/accounts.js';
import { t, setLanguage, getLanguage, translatePage, LANGUAGE_KEY } from './i18n/index.js';
import { meterConfigForDraft } from './meter-config.js';
import { createMeterConfigClient } from './ui/meter-config-client.js';
import { formatNumber, formatSignedNumber, validDate, shiftDate, dayDiff } from './numbers.js';
import { buildExcelRow, excelRowToTSV, excelRowPreview } from './excel-row.js';
import { NetworkClock, wibDate } from './clock.js';
import { exampleDraft } from './examples.js';

const guide = createGuideLauncher({ toast });
const meterConfig = createMeterConfigClient({
  fetch: (...args) => fetch(...args),
  identity: () => accountUser,
});
const lookupMeterConfig = (factory, version) => meterConfig.get(factory, version);
const meterConfigOf = (draft) => meterConfigForDraft(draft, lookupMeterConfig);
const versionAware = (user = accountUser) =>
  !!user && Object.hasOwn(user, 'canEditMeterConfig') && !user.mustChangePassword;

const table = createMeterTable({
  getPlant: () => plant,
  current: () => current(),
  getReport: () => reports[plant],
  getConfig: meterConfigOf,
  reviewEdit: () => reviewMeterEdit(),
  installDraft: (draft) => setCurrent(draft),
  changed,
  rememberUndo,
  toast,
});
const filterTable = () => table.filter();
const clock = new NetworkClock();
const panelEffects = createPanelEffects();
const iotReading = createIotReading({
  request: (...args) => accounts.request(...args),
  getUser: () => accounts.getUser(),
  opened: (view) => navigation?.opened(view),
});
fitResultsColumn(document.querySelector('.result-column'));
let plant = 'JRE';
let drafts = { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') };
let workingHours = emptyWorkingHours();
let nightShifts = emptyNightShifts();
let mode = 'daily';
let reports = {};
let finalReports = {};
let reportFollowsMode = true;
let undo = null;
let periodOrigin = null;
let dirty = false;
let saveStatus = 'unsaved';
let showValidation = false;
let toastTimer;
let lastSyncAttempt = -Infinity;
let clockDefaultsApplied = false;
let copyGeneration = 0;
const dateEntries = [];
const pendingDateGroups = new Set();
const hasPendingDate = () => dateEntries.some((entry) => entry.pending);
let dateEntryContext = null;
const currentDateContext = () =>
  JSON.stringify([
    accountUser?.id,
    plant,
    mode,
    current().startDate,
    current().endDate,
    current().startTime,
    current().endTime,
  ]);
const activeDrafts = () =>
  mode === 'nightShift' ? nightShifts : mode === 'workingHours' ? workingHours : drafts;
const current = () => activeDrafts()[plant];
const setCurrent = (draft) => {
  activeDrafts()[plant] = draft;
};
const periodsFor = (key) => [drafts[key], workingHours[key], nightShifts[key]];
function putPeriods(key, periods) {
  // Keep gas input references live when shared endpoints are reconciled.
  const existing = periodsFor(key);
  periods.forEach((next, i) => {
    for (const field of ['rows', 'additionalReadings', 'isExample', 'importIssues'])
      if (field in next) existing[i][field] = next[field];
      else delete existing[i][field];
    next.gas.entries.forEach((entry, index) => {
      for (const side of ['start', 'end']) {
        const point = existing[i].gas.entries[index][side];
        Object.assign(point, entry[side]);
        for (const field of ['cleared', 'unit']) if (!(field in entry[side])) delete point[field];
      }
    });
    existing[i].gas.version = next.gas.version;
    if (next.water) existing[i].water = { ...next.water };
    if (next.airCompressor) existing[i].airCompressor = { ...next.airCompressor };
  });
}
function seedSharedReadings() {
  for (const key of ['JRE', 'UNILAND'])
    putPeriods(
      key,
      seedUtilityReadings(seedElectricity(periodsFor(key), undefined, lookupMeterConfig)),
    );
}
function putPair(pair) {
  workingHours[plant] = pair.day;
  nightShifts[plant] = pair.night;
}
function ensureNight() {
  for (const key of ['JRE', 'UNILAND'])
    if (
      !nightShifts[key].startDate &&
      !nightShifts[key].endDate &&
      workingHours[key].startDate &&
      !nightShifts[key].rows.some((row) => [...row.start, ...row.end].some(Boolean)) &&
      !nightShifts[key].additionalReadings?.some((row) => row.start || row.end) &&
      !hasUtilityData(nightShifts[key])
    ) {
      nightShifts[key] = syncShiftReading(
        workingHours[key],
        createNightShiftDraft(key, workingHours[key].startDate, workingHours[key].endTime),
        lookupMeterConfig,
      );
    }
}
const workPicker = createWorkingHoursPicker({
  current,
  switchMode(value) {
    mode = value;
    periodOrigin = null;
    showValidation = false;
    rawExport.reset();
    importEditor.reset();
    $('import-dialog').close();
    if (mode !== 'daily' && clock.synchronized) {
      for (const key of ['JRE', 'UNILAND']) {
        const draft = workingHours[key];
        if (!draft.startDate && !draft.endDate && !hasEnteredData(draft, lookupMeterConfig))
          workingHours[key] = {
            ...draft,
            startDate: drafts[key].startDate || wibDate(clock.now()),
            endDate: drafts[key].startDate || wibDate(clock.now()),
          };
      }
      ensureNight();
      changed();
    }
    ensureNight();
    mountPlant();
  },
  changePeriod(...args) {
    try {
      changeWork(...args);
    } catch (error) {
      if (error.message !== 'shiftConflict') throw error;
      workPicker.sync();
      toast(t('shiftConflict'));
    }
  },
  copyMorning() {
    try {
      const review = reviewMeterEdit();
      if (!review) return;
      const next = useDailyMorning(review.draft, drafts[plant], lookupMeterConfig);
      if (
        current().rows.some((row) => row.start.some((v) => v.trim())) &&
        !confirm(t('workMorningConfirm'))
      )
        return;
      rememberUndo();
      setCurrent(next);
      changed(false, columnEdits(current(), ['start'], undefined, lookupMeterConfig));
      mountPlant();
      toast(t('workMorningCopied'));
    } catch {
      toast(t('workMorningUnavailable'));
    }
  },
});
const periodPicker = createPeriodPicker({
  current,
  apply(start, end) {
    changePeriod(start, end);
  },
});
const rawExport = createRawExport({ current, toast, getConfig: meterConfigOf });
const rawTemplate = initRawTemplate({
  getPlant: () => plant,
  toast,
  getConfig: (factory) => {
    const draft = activeDrafts()[factory];
    const time = observationTime(draft, 'start');
    const start =
      validDate(draft.startDate) && validTime(time)
        ? `${draft.startDate}T${time}`
        : new Date(clock.now() + 7 * 3600000).toISOString().slice(0, 16);
    return meterConfig.resolve(factory, start + '+07:00');
  },
  getPublicConfig: (factory) => meterConfig.publicConfig(factory),
  isSignedIn: () => !!accountUser && !accountUser.mustChangePassword,
  configReady: () => !versionAware() || meterConfig.isReady(),
  loadConfig: () => meterConfig.refresh({ force: true }),
});
function importPeriod(parsed, side, keepPeriod = false) {
  if (isWorkingHours(current())) {
    const date =
      isNightShift(current()) && side === 'end' ? shiftDate(parsed.date, -1) : parsed.date;
    const pair = changeShiftPair(
      workingHours[plant],
      nightShifts[plant],
      mode,
      date,
      side === 'start' ? parsed.time : current().startTime,
      side === 'end' ? parsed.time : current().endTime,
      periodOrigin ? (Array.isArray(periodOrigin) ? periodOrigin : [periodOrigin]) : [],
      lookupMeterConfig,
    );
    return { pair, draft: mode === 'nightShift' ? pair.night : pair.day };
  }
  const dates = importDailyDates(current(), parsed.date, side, keepPeriod);
  return {
    draft: changeDraftPeriod(
      current(),
      dates.startDate,
      dates.endDate,
      periodOrigin || current(),
      lookupMeterConfig,
    ),
  };
}
const importEditor = createImportEditor({
  current,
  lookup: lookupMeterConfig,
  getConfig: meterConfigOf,
  prepare: (parsed, side, keepPeriod) => importPeriod(parsed, side, keepPeriod).draft,
  toast,
  async apply(parsed, side, text, active, keepPeriod) {
    const plan = importPeriod(parsed, side, keepPeriod);
    if (!periodKey(plan.draft)) return { success: false, issues: [{ code: 'IMPORT_PERIOD' }] };
    const targets = plan.pair ? [plan.pair.day, plan.pair.night] : [plan.draft];
    const previous = plan.pair ? [workingHours[plant], nightShifts[plant]] : [current()];
    if (targets.some((draft, i) => periodKey(draft) !== periodKey(previous[i]))) {
      const owner = accounts.getUser()?.id,
        factory = plant,
        recording = mode;
      const ready = await autosave.navigate(
        targets,
        (loaded) => {
          if (owner !== accounts.getUser()?.id || factory !== plant || recording !== mode) return;
          if (plan.pair) {
            plan.pair = changeShiftPair(
              loaded[0],
              loaded[1],
              mode,
              plan.draft.startDate,
              plan.draft.startTime,
              plan.draft.endTime,
              [],
              lookupMeterConfig,
            );
            plan.draft = mode === 'nightShift' ? plan.pair.night : plan.pair.day;
          } else plan.draft = loaded[0];
        },
        !previous.some(periodKey),
      );
      if (
        !ready ||
        !active() ||
        owner !== accounts.getUser()?.id ||
        factory !== plant ||
        recording !== mode
      )
        return { success: false, issues: [{ code: 'IMPORT_LOAD' }] };
      // Validate against the loaded destination, so its opposite observation is retained.
      parsed = parseRawReading(text, plan.draft, side, undefined, { lookup: lookupMeterConfig });
      if (!parsed.success) return parsed;
    }
    const review = reviewMeterEdit(plan.draft);
    if (!review)
      return {
        success: false,
        issues: [{ code: 'METER_CONFIG_CHANGED', message: t('error_METER_CONFIG_CHANGED') }],
      };
    if (review.changed) {
      plan.draft = review.draft;
      if (plan.pair) plan.pair[mode === 'nightShift' ? 'night' : 'day'] = review.draft;
      parsed = parseRawReading(text, plan.draft, side, undefined, { lookup: lookupMeterConfig });
      if (!parsed.success) return parsed;
    }
    rememberUndo();
    if (plan.pair) putPair(plan.pair);
    else setCurrent(plan.draft);
    const edits = [];
    parsed.values.forEach((values, ri) =>
      values.forEach((value, mi) => {
        if (
          parsed.suppliedMeters?.[ri]?.[mi] ??
          (!parsed.suppliedRows || parsed.suppliedRows.includes(ri))
        ) {
          current().rows[ri][side][mi] = value;
          edits.push({ ri, mi, side });
        }
      }),
    );
    const utilityEdits = [];
    if (plant === 'JRE' && parsed.flowSupplied) {
      current().airCompressor ??= { start: '', end: '' };
      current().airCompressor[side] = parsed.flowReading;
      utilityEdits.push({ kind: 'airCompressor', side });
    }
    if (parsed.raw) {
      for (const field of ['additionalReadings', 'gas', 'water', 'airCompressor', 'utilities'])
        current()[field] = structuredClone(parsed.raw[field]);
      if (plant === 'JRE')
        current().additionalReadings.forEach((row, index) => {
          if (row[side]) edits.push({ index, side });
        });
      for (const kind of ['water', 'airCompressor'])
        if (current()[kind]?.[side]) utilityEdits.push({ kind, side });
      current().gas.entries.forEach((entry, index) => {
        if (!entry[side].reading && !entry[side].temperature) return;
        for (const field of ['reading', 'temperature', 'unit'])
          utilityEdits.push({ kind: 'gas', index, side, field });
      });
    }
    current().importIssues = [...(current().importIssues || []), ...parsed.issues];
    current().isExample = false;
    changed(false, edits, utilityEdits);
    mountPlant();
    return parsed;
  },
});
const gasPanel = createGasPanel({
  current,
  changed,
  rememberUndo,
  rebuildUtilities: () => table.buildUtilities(),
});
const waterPanel = createWaterPanel({ current, changed, rememberUndo });
const airPanel = createWaterPanel({
  current,
  changed,
  rememberUndo,
  field: 'airCompressor',
  prefix: 'air-flow',
  unit: 'Nm³',
  utilityIndex: 5,
  calculate: (draft, rows) => calculateAirCompressor(draft, rows, meterConfigOf(draft)),
});
const additionalPanel = createAdditionalReadingsPanel({ current, changed });
const backupControls = createBackupControls({
  lookup: lookupMeterConfig,
  read: () => autosave?.workspace() || { version: 4, drafts, workingHours, nightShifts },
  apply(workspace) {
    const restored = workspace.pendingPeriods || [];
    // Validate the entire merged workspace before replacing anything. Legacy backups keep Night.
    workspace = restoreWorkspace(
      JSON.stringify({
        ...workspace,
        workingHours: workspace.workingHours || workingHours,
        nightShifts: workspace.nightShifts || nightShifts,
      }),
      lookupMeterConfig,
      true,
    );
    // Periods that still wait for the account stay, with the draft that is replaced.
    const waiting = autosave.workspace();
    const pendingPeriods = fillRestoredPeriods(
      workspace,
      queueDepartedPeriods(waiting.pendingPeriods, waiting, workspace),
      restored,
      lookupMeterConfig,
    );
    rememberUndo();
    drafts = workspace.drafts;
    // Legacy backups predate this trial. Keep the current trial copy when absent.
    workingHours = workspace.workingHours || workingHours;
    nightShifts = workspace.nightShifts || nightShifts;
    periodOrigin = null;
    accounts.setLinks({});
    autosave.restorePeriods(pendingPeriods);
    rawExport.reset();
    importEditor.reset();
    $('import-dialog').close();
    mountPlant();
    changed();
  },
  toast,
});
let graphs, autosave;
let accountUser = null;
let meterEditor;
let catalogStartup = null;
const meterConfigButton = document.createElement('button');
meterConfigButton.type = 'button';
meterConfigButton.className = 'text-button';
meterConfigButton.hidden = true;
meterConfigButton.id = 'open-meter-config';
$('open-users').after(meterConfigButton);
meterConfigButton.addEventListener('click', async () => {
  const owner = accountUser;
  if (owner?.canEditMeterConfig !== true || meterConfigButton.getAttribute('aria-busy')) return;
  if (!meterConfig.isEnabled()) {
    // The catalog can take a few seconds after sign-in on a cold server. Keep the
    // entry visible and wait for it instead of hiding the control.
    meterConfigButton.setAttribute('aria-busy', 'true');
    meterConfigButton.textContent = t('meterConfigCatalogLoading');
    const ok = await meterConfig.refresh({ force: true });
    meterConfigButton.removeAttribute('aria-busy');
    renderMeterConfigControl();
    if (owner !== accountUser) return;
    if (!meterConfig.isEnabled()) {
      toast(t(ok ? 'meterConfigTurnedOff' : 'meterConfigLoading'));
      return;
    }
  }
  try {
    if (!meterEditor) {
      const [{ mountMeterConfigEditor }, { confirmMeterConfigChange }] = await Promise.all([
        import('./ui/meter-config-editor.js'),
        import('./ui/step-up-confirm.js'),
      ]);
      if (owner !== accountUser) return;
      meterEditor = mountMeterConfigEditor({
        getIdentity: () => accountUser,
        client: meterConfig,
        confirmPublish: confirmMeterConfigChange,
        onPublished: () => graphs?.saved(),
      });
    }
    $('account-session').open = false;
    await meterEditor.open(plant);
  } catch {
    if (owner === accountUser) toast(t('meterConfigLoading'));
  }
});
// Signed-in tables wait for the published catalog, then always show the configuration
// in force for the period start. A saved draft from an older version is remapped by
// meter id automatically (readings kept, archived values kept hidden), so nobody has
// to notice or confirm anything.
const meterConfigStatus = document.createElement('div');
meterConfigStatus.className = 'notice meter-config-status';
meterConfigStatus.setAttribute('role', 'status');
meterConfigStatus.hidden = true;
$('meter-table').closest('.table-scroll').before(meterConfigStatus);
let adoptingMeterConfig = false;
function meterConfigPending() {
  return versionAware() && !meterConfig.isReady();
}
function renderMeterConfigStatus() {
  const loading = meterConfigPending();
  document.body.classList.toggle('meter-config-loading', loading);
  const names = loading ? [] : archivedReadings();
  meterConfigStatus.hidden = !loading && !names.length;
  meterConfigStatus.classList.toggle('meter-config-status', loading);
  meterConfigStatus.textContent = loading
    ? t('meterConfigCatalogLoading')
    : t('meterConfigArchived', { names: names.join(', ') });
}
// Equipment whose archived meters still hold readings of this period.
function archivedReadings() {
  const draft = current();
  return meterConfigOf(draft)
    .document.rows.filter((row, ri) =>
      row.meters.some(
        (meter, mi) =>
          (row.archived || meter.archived) &&
          ['start', 'end'].some((side) => {
            const value = draft.rows[ri][side][mi].trim();
            return value && !(value === '0' && row.rules.reportFrom);
          }),
      ),
    )
    .map((row) => row.name);
}
function pendingMeterConfig() {
  if (!versionAware() || !meterConfig.isReady()) return null;
  try {
    const review = prepareMeterDraftEdit(current(), meterConfig);
    return review.changed ? review : null;
  } catch {
    return null;
  }
}
// Remap one draft to the version in force for its own start, or return null.
function adoptedDraft(draft) {
  if (!draft?.plantKey || !versionAware() || !meterConfig.isReady()) return null;
  try {
    const review = prepareMeterDraftEdit(draft, meterConfig);
    return review.changed ? review.draft : null;
  } catch {
    return null;
  }
}
// Every daily, After production and Night draft of both plants and every queued period
// follows the version in force, so navigation, Next day, mode switches and Undo never
// send an older version that the server would reject.
function adoptAllMeterConfig() {
  let count = 0;
  for (const collection of [drafts, workingHours, nightShifts])
    for (const key of ['JRE', 'UNILAND']) {
      const next = adoptedDraft(collection?.[key]);
      if (next) {
        collection[key] = next;
        count++;
      }
    }
  count += autosave?.adoptPeriods?.(adoptedDraft) || 0;
  return count;
}
function adoptMeterConfig() {
  if (adoptingMeterConfig) return false;
  const visible = pendingMeterConfig();
  if (!adoptAllMeterConfig()) return false;
  adoptingMeterConfig = true;
  try {
    mountPlant();
    changed();
  } finally {
    adoptingMeterConfig = false;
  }
  if (visible) toast(t('meterConfigApplied', { version: visible.target.version }));
  return true;
}

function renderMeterConfigControl() {
  if (!meterConfigButton.getAttribute('aria-busy'))
    meterConfigButton.textContent = t('meterConfigOpen');
  // The server decides who may edit; the published catalog is awaited on click.
  meterConfigButton.hidden =
    accountUser?.canEditMeterConfig !== true || accountUser.mustChangePassword;
}

function reviewMeterEdit(draft = current()) {
  if (!versionAware()) return { draft, changed: false };
  if (!meterConfig.isReady()) {
    loadAccountMeterConfig(accountUser);
    toast(t('meterConfigLoading'));
    return false;
  }
  // Revalidate in the background; a stale writer still gets a server 409 and a reload.
  void meterConfig.refresh();
  try {
    return prepareMeterDraftEdit(draft, meterConfig);
  } catch {
    toast(t('error_METER_CONFIG_CHANGED'));
    return false;
  }
}

let catalogRetry = 0;
let catalogRetryTimer;
function loadAccountMeterConfig(user) {
  if (catalogStartup) return;
  clearTimeout(catalogRetryTimer);
  catalogStartup = meterConfig
    .refresh({ force: true })
    .then((ready) => {
      if (accountUser !== user) return;
      if (ready) {
        catalogRetry = 0;
        graphs?.reset(user);
        autosave?.reset(user);
      } else {
        // Cold servers can exceed a request timeout: retry 2, 5, 15, 30 s, then every 30 s.
        const delay = [2000, 5000, 15000][catalogRetry] ?? 30000;
        catalogRetry++;
        catalogRetryTimer = setTimeout(() => {
          if (accountUser === user) loadAccountMeterConfig(user);
        }, delay);
        if (catalogRetry === 3) toast(t('meterConfigLoading'));
      }
      renderMeterConfigControl();
      mountPlant();
    })
    .finally(() => {
      if (accountUser === user) catalogStartup = null;
    });
}
window.addEventListener('online', () => {
  if (!versionAware()) return;
  if (meterConfig.isReady()) void meterConfig.refresh({ force: true });
  else loadAccountMeterConfig(accountUser);
});
document.addEventListener('focusin', (event) => {
  if (
    versionAware() &&
    event.target.matches?.('.meter-input') &&
    meterConfig.needsEditRevalidation()
  )
    void meterConfig.refresh();
});
let firstIdentity = true;
const draftKey = () => (accountUser ? STORAGE_KEY + '_' + accountUser.id : STORAGE_KEY);
const draftStorage = () => (accountUser ? sessionStorage : localStorage);
function accountChanged(user) {
  iotReading.reset();
  // Preserve the previous owner's pending input before clearing its form or tab recovery.
  autosave?.reset(null);
  dateEntries.forEach((entry) => entry.reset());
  copyGeneration++;
  panelEffects.reset();
  guide.reset(user);
  graphs?.reset(user);
  backupControls.reset(user);
  rawExport.reset();
  rawTemplate.reset();
  meterEditor?.reset();
  try {
    if (accountUser) {
      sessionStorage.removeItem(draftKey());
      sessionStorage.removeItem(draftKey() + '_sync');
    }
  } catch {
    /* No persisted tab draft. */
  }
  accountUser = user;
  catalogStartup = null;
  meterConfig.reset();
  renderMeterConfigControl();
  drafts = { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') };
  workingHours = emptyWorkingHours();
  nightShifts = emptyNightShifts();
  mode = 'daily';
  reportFollowsMode = true;
  $('report-periods').value = 'daily';
  undo = null;
  periodOrigin = null;
  dirty = false;
  showValidation = false;
  saveStatus = 'unsaved';
  $('undo-change').hidden = true;
  importEditor.reset();
  $('import-dialog').close();
  $('toast').hidden = true;
  if ((user || firstIdentity) && !versionAware(user)) {
    try {
      const raw = draftStorage().getItem(draftKey());
      if (raw) {
        const restored = restoreWorkspace(raw, lookupMeterConfig);
        drafts = restored.drafts;
        workingHours = restored.workingHours || emptyWorkingHours();
        nightShifts = restored.nightShifts || emptyNightShifts();
        ensureNight();
        saveStatus = 'restored';
      }
    } catch {
      toast(t('restoreError'));
    }
  }
  firstIdentity = false;
  $('save-status').textContent = t(saveStatus);
  mountPlant();
  if (versionAware(user)) loadAccountMeterConfig(user);
  else autosave?.reset(user);
}
let navigation;
const welcome = createWelcome();
const accounts = createAccounts({
  opened: (view) => navigation?.opened(view),
  authActivity: (status) => welcome.authActivity(status),
  meterConfigLookup: lookupMeterConfig,
  rendered: () => {
    welcome.sync({ ready: accounts.isReady(), user: accounts.getUser() });
    navigation?.sync();
    panelEffects.sync();
    renderMeterConfigControl();
  },
  current,
  identityChanged: accountChanged,
  verifySave: () => autosave.verify(),
  beforeRead: () => autosave.flushAll(),
  beforeSignOut: () => autosave.flushAll(),
  toast,
  loadDraft(draft) {
    rememberUndo();
    plant = draft.plantKey;
    mode = periodKind(draft);
    reportFollowsMode = true;
    setCurrent(draft);
    autosave.authorizeRestore(draft);
    // A blank cell must not clear the same reading in another period.
    const edits = columnEdits(draft, undefined, undefined, lookupMeterConfig);
    changed(
      false,
      edits.filter((edit) => valueAt(draft, edit, edit.side).trim()),
    );
    mountPlant();
  },
});
autosave = createDraftAutosave({
  lookup: lookupMeterConfig,
  beforeWrite: () => {
    if (!versionAware()) return true;
    if (meterConfig.isReady()) {
      void meterConfig.refresh();
      return true;
    }
    return meterConfig.refresh();
  },
  canWrite: () => !versionAware() || meterConfig.isReady(),
  versioned: meterConfig.isEnabled,
  onMeterConflict: async () => {
    if (!(await meterConfig.refresh({ force: true }))) return null;
    adoptAllMeterConfig();
    mountPlant();
    return adoptedDraft;
  },
  request: (...args) => accounts.request(...args),
  read: () => ({
    version: 4,
    autosaveLayout: 1,
    drafts,
    workingHours,
    nightShifts,
    reportLinks: accounts.getLinks(),
  }),
  apply(workspace, { merged = false } = {}) {
    // A background merge of another device's edits must not move the operator's caret.
    const focus = merged ? focusedField() : null;
    const dates = () =>
      ['JRE', 'UNILAND']
        .flatMap(periodsFor)
        .map((d) => [d.startDate, d.endDate, d.startTime, d.endTime])
        .join();
    const shown = dates();
    drafts = workspace?.drafts || { JRE: createDraft('JRE'), UNILAND: createDraft('UNILAND') };
    workingHours = workspace?.workingHours || emptyWorkingHours();
    nightShifts = workspace?.nightShifts || emptyNightShifts();
    ensureNight();
    accounts.setLinks(workspace?.reportLinks);
    dirty = false;
    // Readings that a merge adds count as later changes, so Undo keeps them.
    if (!merged || shown !== dates()) undo = null;
    if (undo && undo.after === undo.before) undo.before = undo.after = workspaceCopy();
    periodOrigin = null;
    $('undo-change').hidden = !undo || !undoResult().changed;
    mountPlant();
    if (focus) restoreFocusedField(focus);
  },
  localSaved: () => {
    dirty = false;
  },
  synced: () => graphs?.saved(),
});
graphs = createGraphs({
  current,
  getConfig: (factory) => meterConfig.latest(factory),
  beforeLoad: async () => {
    if (versionAware() && !meterConfig.isReady()) await meterConfig.refresh({ force: true });
    return autosave.flushAll();
  },
  request: (...args) => accounts.request(...args),
  toast,
  opened: (view) => navigation?.opened(view),
});
initPageViews();
navigation = createNavigation({
  getState: () => ({ ready: accounts.isReady(), user: accounts.getUser() }),
  open(view) {
    if (view === 'iot') return iotReading.open();
    if (view === 'monitoring') graphs.open();
    else if (view === 'history') accounts.openHistory();
    else if (view === 'accounts') accounts.openUsers();
  },
});
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, 5500);
}
const workspaceCopy = () =>
  structuredClone({
    drafts,
    workingHours,
    nightShifts,
    reportLinks: accounts.getLinks(),
    pendingPeriods: autosave?.workspace().pendingPeriods || [],
  });
// Undo compares the workspace before and right after the action. An action changes it at
// once; only a move to another period installs its drafts later.
function rememberUndo() {
  const before = workspaceCopy();
  const action = { plant, mode, before, after: before, open: true };
  undo = action;
  queueMicrotask(() => {
    action.open = false;
  });
  $('undo-change').hidden = true;
}
function undoResult() {
  try {
    return undoWorkspace(undo.before, undo.after, workspaceCopy(), lookupMeterConfig);
  } catch {
    // Typing and saving never depend on Undo.
    return { changed: false };
  }
}
function changed(periodOnly = false, edits = [], utilityEdits = []) {
  if (utilityEdits.length)
    putPeriods(plant, shareUtilityEdits(periodsFor(plant), mode, utilityEdits));
  if (edits.length)
    putPeriods(plant, shareElectricityEdits(periodsFor(plant), mode, edits, lookupMeterConfig));
  seedSharedReadings();
  if (!periodOnly) periodOrigin = null;
  dirty = true;
  saveStatus = 'changed';
  $('save-status').textContent = t(saveStatus);
  renderResults();
  autosave?.changed({ periodOnly });
  if (!undo) return;
  if (undo.open || periodOnly) undo.after = workspaceCopy();
  undo.open = false;
  $('undo-change').hidden = !undoResult().changed;
}
let periodNavigation = Promise.resolve();
let navigationTicket = 0;
let pendingNavigation = null;
function lockPeriodEntries(locked) {
  document
    .querySelectorAll(
      '.entry-column, .result-column, #work-copy-morning, #save-report, #open-graphs, #open-history, #next-day',
    )
    .forEach((node) => {
      node.inert = locked;
    });
}
function navigatePeriods(targets, install, keep) {
  const owner = accounts.getUser()?.id,
    factory = plant,
    recording = mode;
  const ticket = ++navigationTicket;
  lockPeriodEntries(true);
  $('save-status').textContent = t('draftLoading');
  let settle;
  pendingNavigation = new Promise((resolve) => {
    settle = resolve;
  });
  setTimeout(() => {
    if (ticket !== navigationTicket) {
      settle();
      return;
    }
    periodNavigation = periodNavigation.then(async () => {
      if (ticket !== navigationTicket) return;
      if (!owner || owner !== accounts.getUser()?.id || factory !== plant || recording !== mode) {
        lockPeriodEntries(false);
        return;
      }
      const surface = $('report-workspace');
      surface.inert = true;
      try {
        const done = await autosave.navigate(
          targets,
          (loaded) => {
            if (owner !== accounts.getUser()?.id || factory !== plant || recording !== mode) return;
            install(loaded);
            mountPlant();
            changed(true);
          },
          keep,
        );
        if (!done && owner === accounts.getUser()?.id) {
          mountPlant();
          // A sync conflict blocks moving to another period; say so instead of silently
          // restoring the previous date, and offer the two copies.
          if (autosave.conflicted()) {
            toast(t('draftConflictNavigate'));
            $('sync-menu').open = true;
          } else toast(t('draftJoinedNavigate'));
        }
      } catch (error) {
        if (owner === accounts.getUser()?.id) mountPlant();
        toast(t(keep && error.message === 'DRAFT_CONFLICT' ? 'periodDiffers' : 'draftOffline'));
      } finally {
        surface.inert = false;
        lockPeriodEntries(false);
      }
    });
    void periodNavigation.finally(settle);
  }, 450);
  return pendingNavigation;
}
function changePeriod(start, end) {
  if (current().startDate === start && current().endDate === end) {
    navigationTicket++;
    lockPeriodEntries(false);
    return;
  }
  if (!periodOrigin) {
    rememberUndo();
    periodOrigin = structuredClone(current());
  }
  const next = changeDraftPeriod(current(), start, end, periodOrigin, lookupMeterConfig);
  const unstored = !periodKey(periodOrigin) && !periodKey(current());
  if (
    unstored &&
    hasEnteredData(current(), lookupMeterConfig) &&
    [
      ['startDate', start],
      ['endDate', end],
    ].some(([key, date]) => ![date, ''].includes(current()[key]))
  )
    toast(t('periodReadingsMoved'));
  if (!periodKey(next)) {
    navigationTicket++;
    lockPeriodEntries(false);
    setCurrent(next);
    mountPlant();
    changed(true);
    return;
  }
  void navigatePeriods([next], (loaded) => setCurrent(loaded[0]), unstored);
}
function changeWork(date, startTime, endTime) {
  // A cleared time field is an unfinished edit, not a period without a time.
  startTime ||= current().startTime;
  endTime ||= current().endTime;
  if (
    current().startDate === date &&
    current().startTime === startTime &&
    current().endTime === endTime
  )
    return;
  if (!periodOrigin) {
    rememberUndo();
    periodOrigin = structuredClone([workingHours[plant], nightShifts[plant]]);
  }
  const pair = changeShiftPair(
    workingHours[plant],
    nightShifts[plant],
    mode,
    date,
    startTime,
    endTime,
    periodOrigin,
    lookupMeterConfig,
  );
  if (date !== current().startDate && periodKey(pair.day) && periodKey(pair.night)) {
    void navigatePeriods(
      [pair.day, pair.night],
      (loaded) => putPair({ day: loaded[0], night: loaded[1] }),
      ![...periodOrigin, workingHours[plant], nightShifts[plant]].some(periodKey),
    );
    return;
  }
  navigationTicket++;
  lockPeriodEntries(false);
  putPair(pair);
  mountPlant();
  changed(true);
  toast(t('periodReadingsMoved'));
}
function focusedField() {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return null;
  const { row, meter, side } = field.dataset;
  const selector = field.id
    ? '#' + CSS.escape(field.id)
    : row !== undefined && meter !== undefined && side
      ? `input[data-row="${CSS.escape(row)}"][data-meter="${CSS.escape(meter)}"][data-side="${CSS.escape(side)}"]`
      : null;
  if (!selector) return null;
  let start = null,
    end = null;
  try {
    start = field.selectionStart;
    end = field.selectionEnd;
  } catch {
    /* Inputs without a text selection keep focus only. */
  }
  return { selector, start, end };
}

function restoreFocusedField({ selector, start, end }) {
  const field = document.querySelector(selector);
  if (!field || field.disabled) return;
  field.focus({ preventScroll: true });
  if (start === null) return;
  try {
    field.setSelectionRange(start, end);
  } catch {
    /* The restored field does not support a selection. */
  }
}

function mountPlant() {
  const keepDateEntry = hasPendingDate() && dateEntryContext === currentDateContext();
  if (!keepDateEntry) dateEntries.forEach((entry) => entry.reset());
  seedSharedReadings();
  if (reportFollowsMode) $('report-periods').value = selectionForMode(mode);
  periodPicker.sync();
  if (!keepDateEntry) {
    $('start-date').value = current().startDate;
    $('end-date').value = current().endDate;
  }
  $('table-plant').textContent = plant;
  document.querySelectorAll('[data-plant]').forEach((button) => {
    const selected = button.dataset.plant === plant;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  gasPanel.rebuild();
  waterPanel.rebuild();
  airPanel.rebuild();
  additionalPanel.rebuild();
  table.rebuild();
  workPicker.sync({ preserveDate: keepDateEntry });
  renderResults();
  renderMeterConfigStatus();
  if (!adoptingMeterConfig) adoptMeterConfig();
}
function renderResults() {
  reports = {
    JRE: calculateDraft(activeDrafts().JRE, meterConfigOf(activeDrafts().JRE)),
    UNILAND: calculateDraft(activeDrafts().UNILAND, meterConfigOf(activeDrafts().UNILAND)),
  };
  const report = reports[plant];
  for (const key of ['JRE', 'UNILAND'])
    $('count-' + key.toLowerCase()).textContent =
      `${reports[key].completeRows}/${reports[key].calculatedRows.length}`;
  const periodDay = (date, includeYear = false) =>
    validDate(date)
      ? new Intl.DateTimeFormat(getLanguage() === 'en' ? 'en-GB' : getLanguage(), {
          timeZone: 'UTC',
          day: 'numeric',
          month: 'short',
          ...(includeYear && { year: 'numeric' }),
        }).format(new Date(date + 'T00:00:00Z'))
      : '–';
  $('report-date-label').textContent = current().startDate
    ? periodDay(current().startDate, true)
    : t('selectPeriod');
  const dateIssue = report.issues.find((i) => i.code.startsWith('DATE_') && i.level !== 'NOTICE');
  const periodNote = $('period-note');
  const shifted = isWorkingHours(current());
  const periodCard = $(shifted ? 'work-period' : 'daily-period');
  if (periodNote.parentElement !== periodCard) periodCard.append(periodNote);
  const days = dayDiff(current().startDate, current().endDate);
  const start = shifted ? current().startTime : '08:00';
  const end = shifted ? current().endTime : '08:00';
  periodNote.textContent = dateIssue
    ? dateIssue.message
    : t(!shifted && days > 1 ? 'combinedNotice' : 'periodNote', {
        days,
        start: periodDay(current().startDate) + ' ' + start,
        end: periodDay(current().endDate) + ' ' + end,
      });
  periodNote.classList.toggle('warning', !!dateIssue && !!current().startDate);
  $('example-note').hidden = !current().isExample;
  $('completion-progress').max = report.calculatedRows.length;
  $('completion-progress').value = report.completeRows;
  $('progress-label').textContent = t('progress', {
    done: report.completeRows,
    total: report.calculatedRows.length,
  });
  const metricScope = currentDateContext();
  panelEffects.setText(
    $('main-total'),
    formatRowValue(
      plant,
      report.calculatedRows.find((row) => row.isTotal),
    ),
    metricScope,
  );
  $('main-unit').textContent = report.totalDirectUnit;
  if (plant === 'JRE') {
    $('derived-one-label').textContent = current().meterConfigVersion
      ? t('meterConfigSubMeterTotal')
      : 'Sub-meter 2-' + reports.JRE.calculatedRows.length;
    $('derived-two-label').textContent = t('gapLabel');
    panelEffects.setText(
      $('derived-one'),
      report.subAreasSumKWh === null ? '-' : `${report.subAreasSumKWh.toFixed(2)} kWh`,
      metricScope,
    );
    panelEffects.setText(
      $('derived-two'),
      report.gapKWh === null ? '-' : `${formatSignedNumber(report.gapKWh)} kWh`,
      metricScope,
    );
    $('metric-note').textContent =
      report.gapKWh === null
        ? t('gapPending')
        : t('gap', {
            value:
              report.gapPercent === null
                ? t('undefinedGap')
                : formatSignedNumber(report.gapPercent) + '%',
          });
  } else {
    $('derived-one-label').textContent = 'Indoor Area';
    $('derived-two-label').textContent = 'Outdoor Area';
    panelEffects.setText(
      $('derived-one'),
      report.worksheet.derived.indoorArea === null
        ? '-'
        : `${formatNumber(report.worksheet.derived.indoorArea)} kWh`,
      metricScope,
    );
    panelEffects.setText(
      $('derived-two'),
      report.worksheet.derived.outdoorArea === null
        ? '-'
        : `${formatNumber(report.worksheet.derived.outdoorArea)} kWh`,
      metricScope,
    );
    $('metric-note').textContent = t('areaHint');
  }
  table.update(report);
  const incomplete = report.issues.filter((i) => i.code === 'EMPTY_READING').length;
  const otherIssues = report.issues.filter((i) => i.code !== 'EMPTY_READING');
  $('issue-count').textContent = incomplete
    ? t('emptyCount', { count: incomplete })
    : t('noteCount', { count: otherIssues.length });
  $('validation-panel').hidden = !showValidation;
  if (showValidation) {
    $('validation-summary').textContent = report.issues.filter((i) => i.level !== 'NOTICE').length
      ? t('validation', { count: report.issues.length })
      : t('valid');
    renderReadingChecks(
      $('validation-list'),
      report.issues,
      plant,
      (i) => {
        $('search-meter').value = '';
        $('only-incomplete').checked = false;
        filterTable();
        if (i.target?.kind === 'gas') gasPanel.focusIssue(i.target);
        else if (i.target?.kind === 'water') waterPanel.focusIssue();
        else if (i.target?.kind === 'airCompressor') airPanel.focusIssue();
        else if (i.target?.kind === 'utility') {
          const input = document.querySelector('[data-utility="' + i.target.index + '"]');
          input?.scrollIntoView({ block: 'center' });
          input?.focus();
        } else table.focusIssue(i);
      },
      meterConfigOf(current()),
    );
  } else $('validation-list').replaceChildren();
  const choice = $('report-periods').value;
  finalReports = Object.fromEntries(
    ['JRE', 'UNILAND'].map((key) => [
      key,
      selectReport(periodsFor(key), choice, { [mode]: reports[key] }, lookupMeterConfig),
    ]),
  );
  const selected = finalReports[plant];
  let combined = '',
    combinedError = '';
  try {
    combined = combineReportSelections(finalReports.JRE, finalReports.UNILAND);
  } catch (error) {
    combinedError = t(error.message);
  }
  const conflicts = [
    ...electricityConflicts(periodsFor(plant), undefined, lookupMeterConfig),
    ...utilityConflicts(periodsFor(plant)),
  ];
  $('shared-reading-note').hidden = !conflicts.length;
  $('shared-reading-note').textContent = conflicts.length
    ? t('sharedReadingConflict', { count: conflicts.length })
    : '';
  const excel = buildExcelRow(current(), report, meterConfigOf(current()));
  const periodLabel = t(
    mode === 'workingHours' ? 'excelDay' : mode === 'nightShift' ? 'excelNight' : 'excelDaily',
  );
  const manualColumns = excel.notes
    .filter((n) => n.code === 'unmapped')
    .map((n) => n.column)
    .join(', ');
  const unitColumns = excel.notes
    .filter((n) => n.code === 'unit')
    .map((n) => n.column)
    .join(', ');
  const stockColumns = excel.notes
    .filter((n) => n.code === 'stockIncrease')
    .map((n) => n.column)
    .join(', ');
  const unmappedNames = excel.notes
    .filter((n) => n.code === 'unmappedRow')
    .map((n) => n.name)
    .join(', ');
  const excelGuide = [
    t('excelPaste', {
      start: excel.start,
      end: excel.end,
      count: excel.values.length,
      separator: excel.separator,
      period: periodLabel,
    }),
    manualColumns ? t('excelManual', { columns: manualColumns }) : '',
    unmappedNames ? t('excelUnmapped', { names: unmappedNames }) : '',
    unitColumns ? t('excelUnits', { columns: unitColumns }) : '',
    stockColumns ? t('excelStock', { columns: stockColumns }) : '',
    t('excelTarget'),
  ]
    .filter(Boolean)
    .join(' ');
  $('excel-row-note').textContent = t('excelRange', {
    start: excel.start,
    end: excel.end,
    period: periodLabel,
  });
  const view = $('report-view').value;
  const hasData = current().rows.some((row) => [...row.start, ...row.end].some((v) => v.trim()));
  $('report-preview').value =
    view === 'combined'
      ? combined || combinedError
      : view === 'worksheet'
        ? hasData
          ? excelRowPreview(excel)
          : ''
        : selected.success
          ? selected.text
          : selected.parts.length === 1 &&
              selected.parts[0].draft.rows.some((row) =>
                [...row.start, ...row.end].some((v) => v.trim()),
              )
            ? selected.parts[0].report.reportSectionText
            : hasData
              ? t(selected.error)
              : '';
  $('copy-report').disabled =
    view === 'worksheet' ? !report.success : view === 'combined' ? !combined : !selected.success;
  $('copy-report-label').textContent = view === 'worksheet' ? t('copyWorksheet') : t('copyReport');
  panelEffects.sync();
  $('copy-combined').disabled = !combined;
  $('copy-combined').title = combinedError;
  $('copy-worksheet').disabled = !report.success;
  $('copy-worksheet').hidden = view === 'worksheet';
  const ready =
    view === 'worksheet' ? report.success : view === 'combined' ? !!combined : selected.success;
  const visibleParts =
    view === 'worksheet'
      ? [{ report }]
      : view === 'combined'
        ? [...finalReports.JRE.parts, ...finalReports.UNILAND.parts]
        : selected.parts;
  const hasChecks = visibleParts.some((p) => p.report.issues.some((i) => i.level !== 'NOTICE'));
  $('result-state').textContent = !ready
    ? t('incomplete')
    : hasChecks
      ? t('needsCheck')
      : t('ready');
  $('result-state').classList.toggle('ready', ready && !hasChecks);
  const tone = !ready ? 'pending' : hasChecks ? 'attention' : 'ready';
  $('result-status').dataset.tone = tone;
  setPanelIcon(
    $('result-status').querySelector('[data-panel-icon]'),
    tone === 'ready' ? 'circle-check' : tone === 'attention' ? 'triangle-alert' : 'clock',
  );
  $('copy-note').textContent = !ready
    ? view === 'worksheet'
      ? t('copyIncomplete')
      : view === 'combined'
        ? combinedError
        : t(selected.error)
    : hasChecks
      ? t('copyWarnings')
      : t('copyPeriod');
  if (view === 'worksheet' && report.success) $('copy-note').textContent = excelGuide;
  filterTable();
  rawExport.render();
  gasPanel.update();
  waterPanel.update();
  airPanel.update();
  additionalPanel.update();
  autosave?.render();
}
async function copyText(text) {
  const generation = ++copyGeneration,
    preview = $('report-preview').value,
    factory = plant,
    period = mode,
    endpoints = JSON.stringify([
      current().startDate,
      current().endDate,
      current().startTime,
      current().endTime,
    ]);
  const stillCurrent = () =>
    generation === copyGeneration &&
    factory === plant &&
    period === mode &&
    endpoints ===
      JSON.stringify([
        current().startDate,
        current().endDate,
        current().startTime,
        current().endTime,
      ]) &&
    preview === $('report-preview').value;
  try {
    await navigator.clipboard.writeText(text);
    if (stillCurrent()) toast(t('copied'));
  } catch {
    if (!stillCurrent()) return;
    $('report-preview').value = text;
    $('report-preview').focus();
    $('report-preview').select();
    toast(t('clipboard'));
  }
}
async function syncTime() {
  if (clock.pending) return;
  lastSyncAttempt = performance.now();
  $('clock-status').textContent = t('syncing');
  $('sync-clock').disabled = true;
  const ok = await clock.sync();
  $('sync-clock').disabled = false;
  if (ok && !clockDefaultsApplied) {
    clockDefaultsApplied = true;
    // Login autofocus is not an edit. The date guard tracks real uncommitted input.
    const editingDate =
      hasPendingDate() || ['combined-start', 'combined-last'].includes(document.activeElement?.id);
    const end = wibDate(clock.now());
    for (const key of ['JRE', 'UNILAND']) {
      if (key === plant && editingDate) continue;
      const draft = drafts[key];
      if (!draft.startDate && !draft.endDate && !hasEnteredData(draft, lookupMeterConfig)) {
        draft.startDate = shiftDate(end, -1);
        draft.endDate = end;
      }
    }
    if (!editingDate) {
      $('start-date').value = current().startDate;
      $('end-date').value = current().endDate;
      periodPicker.sync();
      if (
        isWorkingHours(current()) &&
        !current().startDate &&
        !hasEnteredData(current(), lookupMeterConfig)
      )
        putPair(
          changeShiftPair(
            workingHours[plant],
            nightShifts[plant],
            mode,
            end,
            current().startTime,
            current().endTime,
            [],
            lookupMeterConfig,
          ),
        );
      ensureNight();
      workPicker.sync();
    }
    renderResults();
  }
  renderClock();
}
function renderClock() {
  panelEffects.setText(
    $('clock-time'),
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(clock.now())),
    'clock',
  );
  $('clock-dot').classList.toggle('synced', clock.synchronized);
  if (!clock.pending) {
    $('clock-status').textContent = clock.synchronized
      ? t('synced')
      : clock.anchor
        ? t('syncStale')
        : t('clockOffline');
    $('sync-clock').title = clock.synchronized
      ? t('syncDetails', { source: clock.anchor.source, ms: Math.ceil(clock.anchor.uncertaintyMs) })
      : t('syncRetry');
  }
}

try {
  setLanguage(localStorage.getItem(LANGUAGE_KEY));
} catch {
  setLanguage('en');
}
mountPanelIcons();
translatePage();
$('language-select').value = getLanguage();
$('save-status').textContent = t(saveStatus);
$('language-select').addEventListener('change', () => {
  setLanguage($('language-select').value);
  try {
    localStorage.setItem(LANGUAGE_KEY, getLanguage());
  } catch {
    /* Language still works for this visit. */
  }
  translatePage();
  $('save-status').textContent = t(saveStatus);
  $('toast').hidden = true;
  mountPlant();
  renderClock();
  accounts.render();
  guide.translate();
  importEditor.refreshLabels();
  graphs.render();
});
void showBuildInfo();
void accounts.start();
mountPlant();
renderClock();
void syncTime();
document.querySelectorAll('[data-plant]').forEach((button) =>
  button.addEventListener('click', () => {
    periodOrigin = null;
    plant = button.dataset.plant;
    $('search-meter').value = '';
    showValidation = false;
    mountPlant();
  }),
);
for (const [id, field] of [
  ['start-date', 'startDate'],
  ['end-date', 'endDate'],
]) {
  $(id).addEventListener('change', () => {
    changePeriod($('start-date').value, $('end-date').value);
  });
}
for (const [group, ids, apply, restore] of [
  [
    'daily',
    ['start-date', 'end-date'],
    () => changePeriod($('start-date').value, $('end-date').value),
    () => {
      $('start-date').value = current().startDate;
      $('end-date').value = current().endDate;
    },
  ],
  [
    'work',
    ['work-date'],
    () => changeWork($('work-date').value, $('work-start-time').value, $('work-end-time').value),
    () => {
      $('work-date').value = current().startDate;
    },
  ],
])
  dateEntries.push(
    createDateEntry({
      inputs: ids.map($),
      apply,
      restore,
      pending(value) {
        if (value) {
          if (!pendingDateGroups.size) dateEntryContext = currentDateContext();
          pendingDateGroups.add(group);
          navigationTicket++;
          lockPeriodEntries(true);
        } else {
          pendingDateGroups.delete(group);
          if (!pendingDateGroups.size) {
            dateEntryContext = null;
            lockPeriodEntries(false);
          }
        }
        $('date-entry-note').hidden = !pendingDateGroups.size;
      },
    }),
  );
$('use-today').addEventListener('click', async () => {
  if (!clock.synchronized) await syncTime();
  if (!clock.synchronized) {
    toast(t('manualDate'));
    return;
  }
  const end = wibDate(clock.now());
  changePeriod(shiftDate(end, -1), end);
});
$('sync-clock').addEventListener('click', syncTime);
setInterval(() => {
  if (document.hidden) return;
  renderClock();
  if (performance.now() - lastSyncAttempt > (clock.synchronized ? 300000 : 60000)) void syncTime();
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void syncTime();
});
window.addEventListener('online', () => {
  void syncTime();
});
window.addEventListener('offline', () => {
  clock.lastAttemptFailed = true;
  renderClock();
});
$('search-meter').addEventListener('input', filterTable);
$('only-incomplete').addEventListener('change', filterTable);
$('report-view').addEventListener('change', renderResults);
$('report-periods').addEventListener('change', () => {
  reportFollowsMode = false;
  renderResults();
});
$('check-data').addEventListener('click', () => {
  showValidation = !showValidation;
  renderResults();
});
$('copy-report').addEventListener('click', () => {
  if (!$('copy-report').disabled)
    void copyText(
      $('report-view').value === 'worksheet'
        ? excelRowToTSV(buildExcelRow(current(), reports[plant], meterConfigOf(current())))
        : $('report-preview').value,
    );
});
$('copy-combined').addEventListener('click', () => {
  try {
    void copyText(combineReportSelections(finalReports.JRE, finalReports.UNILAND));
  } catch (error) {
    toast(t(error.message));
  }
});
$('copy-worksheet').addEventListener('click', () => {
  if (reports[plant].success)
    void copyText(
      excelRowToTSV(buildExcelRow(current(), reports[plant], meterConfigOf(current()))),
    );
});
$('forget-draft').addEventListener('click', () => void autosave.forget());
$('next-day').addEventListener('click', () => {
  try {
    const next = isWorkingHours(current())
      ? nextShiftPair(workingHours[plant], nightShifts[plant], lookupMeterConfig)
      : nextDayDraft(current(), lookupMeterConfig);
    rememberUndo();
    void navigatePeriods(isWorkingHours(current()) ? [next.day, next.night] : [next], (loaded) => {
      if (isWorkingHours(current())) putPair({ day: loaded[0], night: loaded[1] });
      else setCurrent(loaded[0]);
    });
    toast(t('nextReady'));
  } catch (error) {
    toast(error.message);
  }
});
$('load-example').addEventListener('click', () => {
  rememberUndo();
  const example = exampleDraft(plant);
  if (mode !== 'daily') {
    putPair(
      changeShiftPair(
        workingHours[plant],
        nightShifts[plant],
        mode,
        example.startDate,
        current().startTime,
        current().endTime,
        [],
        lookupMeterConfig,
      ),
    );
    setCurrent({
      ...(isNightShift(current()) ? createNightShiftDraft : createWorkingHoursDraft)(
        plant,
        example.startDate,
        current().startTime,
        current().endTime,
      ),
      rows: example.rows,
    });
  } else setCurrent(example);
  current().isExample = true;
  changed(false, columnEdits(current(), undefined, undefined, lookupMeterConfig));
  mountPlant();
  toast(t('exampleLoaded'));
});
$('clear-plant').addEventListener('click', () => {
  const review = reviewMeterEdit();
  if (!review) return;
  const draft = review.draft;
  rememberUndo();
  const cleared = isWorkingHours(current())
    ? (isNightShift(current()) ? createNightShiftDraft : createWorkingHoursDraft)(
        plant,
        current().startDate,
        current().startTime,
        current().endTime,
        meterConfigOf(draft),
      )
    : createDraft(plant, current().startDate, current().endDate, meterConfigOf(draft));
  const { document } = meterConfigOf(draft);
  document.rows.forEach((row, ri) =>
    row.meters.forEach((meter, mi) => {
      if (!row.archived && !meter.archived) return;
      for (const side of ['start', 'end']) cleared.rows[ri][side][mi] = draft.rows[ri][side][mi];
    }),
  );
  setCurrent(cleared);
  // Clear shared gas, Water and flow observations the same way as electricity, so the
  // matching Daily, After-production or Night reading does not refill them.
  const utilityEdits = [];
  for (const side of ['start', 'end']) {
    utilityEdits.push({ kind: 'water', side });
    if (plant === 'JRE') utilityEdits.push({ kind: 'airCompressor', side });
    cleared.gas.entries.forEach((_, index) => {
      for (const field of ['reading', 'temperature'])
        utilityEdits.push({ kind: 'gas', index, side, field });
    });
  }
  changed(false, columnEdits(current(), undefined, undefined, lookupMeterConfig), utilityEdits);
  mountPlant();
  toast(t('cleared', { plant }));
});
$('undo-change').addEventListener('click', () => {
  if (!undo) return;
  const { workspace, baseline, changed: possible } = undoResult();
  if (!possible) return;
  // Move only to a draft that Undo changes.
  const collection = { workingHours: 'workingHours', nightShift: 'nightShifts' }[undo.mode];
  const slot = (copy) => copy[collection || 'drafts'][undo.plant];
  if (!sameWorkspace(slot(workspace), slot(workspaceCopy()))) ({ plant, mode } = undo);
  ({ drafts, workingHours, nightShifts } = workspace);
  accounts.setLinks(workspace.reportLinks);
  autosave.restorePeriods(workspace.pendingPeriods, baseline);
  rawExport.reset();
  importEditor.reset();
  $('import-dialog').close();
  undo = null;
  $('undo-change').hidden = true;
  mountPlant();
  changed();
});
document.addEventListener(
  'input',
  ({ target }) => {
    if (!target.closest?.('#report-workspace, #import-dialog')) return;
    const text = storableText(target.value ?? '');
    if (text !== (target.value ?? '')) target.value = text;
  },
  true,
);
window.addEventListener('beforeunload', (event) => {
  if (dirty || autosave?.pending() || hasPendingDate()) {
    event.preventDefault();
    event.returnValue = '';
  }
});
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 's') {
    event.preventDefault();
    if (!dateEntries.every((entry) => entry.commit())) return;
    void (async () => {
      const owner = accounts.getUser()?.id;
      let observed;
      do {
        observed = pendingNavigation;
        await observed;
      } while (observed !== pendingNavigation);
      if (owner === accounts.getUser()?.id) await autosave.flush();
    })();
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    if (hasPendingDate()) return;
    showValidation = true;
    renderResults();
    $('check-data').scrollIntoView({ block: 'center' });
  }
});
