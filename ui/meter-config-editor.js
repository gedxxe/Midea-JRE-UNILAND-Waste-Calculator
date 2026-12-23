import { meterConfigText } from '../i18n/meter-config.js';
import {
  assignColumnLetter,
  columnLetter,
  columnNumber,
  normalizeColumnInput,
  setStartColumn,
  canonicalMeterConfig,
  validateMeterConfig,
} from '../meter-config.js';
import { normalizeName } from '../numbers.js';
import { node, panelIcon } from './dom.js';
import { cancelMeterConfigConfirmation, showStepUpError } from './step-up-confirm.js';

const factories = ['JRE', 'UNILAND'];
const firstEffective = '2026-12-05T00:00+07:00';
const equal = (a, b) =>
  a === b ||
  (a &&
    b &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    canonicalMeterConfig(a) === canonicalMeterConfig(b));
const active = (items) => items.filter((item) => !item.archived);
const nameKey = (value) => normalizeName(value).replace(/\s/g, '');
const validName = (value) =>
  [...value].length <= 120 &&
  !/[\p{Cc}\p{Cs}:]/u.test(value) &&
  /[\p{L}\p{N}]/u.test(value) &&
  !/^(?:dd\/mm\/yyyy|hh:mm wib)$/i.test(value);
const validNotes = (value) =>
  [...value].length <= 500 && !/[\p{Cc}\p{Cs}]/u.test(value.replace(/\n/g, ''));
function refersTo(value, ids) {
  if (typeof value === 'string') return ids.includes(value);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, entry]) => ids.includes(key) || refersTo(entry, ids));
}
const formatDate = (value) => {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  const format = new Intl.DateTimeFormat(document.documentElement.lang || 'en', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return `${format.format(timestamp)} WIB`;
};

function normalizedRatio(raw) {
  const value = raw.trim().replace(',', '.');
  if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(value)) return { kind: 'multiply', value };
  const [integer, decimal = ''] = value.split('.');
  const fraction = decimal.replace(/0+$/, '');
  const canonical = String(Number(integer)) + (fraction ? `.${fraction}` : '');
  return canonical === '1' ? { kind: 'direct' } : { kind: 'multiply', value: canonical };
}

const nowWIB = () => `${new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 16)}+07:00`;

// Keep independent server edits on reload. An overlapping edit leaves the original draft intact.
function mergeDraft(base, draft, latest) {
  if (equal(base, draft)) return structuredClone(latest);
  if (equal(base, latest) || equal(draft, latest)) return structuredClone(draft);
  if (
    [base, draft, latest].every((value) => Array.isArray(value) && value.every((item) => item?.id))
  ) {
    const ids = (items) => items.map(({ id }) => id);
    const order = mergeDraft(ids(base), ids(draft), ids(latest));
    return order.map((id) =>
      mergeDraft(...[base, draft, latest].map((items) => items.find((item) => item.id === id))),
    );
  }
  if (
    [base, draft, latest].every(
      (value) => value && typeof value === 'object' && !Array.isArray(value),
    )
  ) {
    return Object.fromEntries(
      [...new Set([...Object.keys(base), ...Object.keys(draft), ...Object.keys(latest)])]
        .map((key) => [key, mergeDraft(base[key], draft[key], latest[key])])
        .filter(([, value]) => value !== undefined),
    );
  }
  throw new Error('overlapping meter configuration change');
}

function changeCount(base, draft) {
  const changes = (before, after, fields) =>
    after.reduce((count, item, index) => {
      const previous = before.find((entry) => entry.id === item.id);
      if (!previous) return count + 1;
      const edited = fields.some((field) => !equal(previous[field], item[field]));
      const moved = before[index]?.id !== item.id;
      return (
        count +
        Number(edited || moved) +
        (item.meters ? changes(previous.meters, item.meters, ['label', 'factor', 'archived']) : 0)
      );
    }, 0);
  const columns = Math.max(base.excel.columns.length, draft.excel.columns.length);
  return (
    changes(base.rows, draft.rows, ['name', 'notes', 'archived']) +
    Array.from({ length: columns }, (_, index) =>
      Number(!equal(base.excel.columns[index], draft.excel.columns[index])),
    ).reduce((sum, value) => sum + value, 0)
  );
}

function motionOff() {
  return (
    document.hidden ||
    matchMedia('(prefers-reduced-motion: reduce)').matches ||
    Boolean(document.querySelector('[data-panel-motion="off"]'))
  );
}

/** The client returns an authenticated catalog with the version envelopes for both factories.
 *  Its validate method owns the wire-level base/version/reason details through its adapter.
 *  Call reset synchronously from the account lifecycle before changing users.
 */
export function mountMeterConfigEditor({
  getIdentity,
  client,
  confirmPublish,
  translate,
  onPublished,
}) {
  const t = (key, values) => translate?.(key, values) ?? meterConfigText(key, values);
  const text = (tag, key, values, className) => node(tag, t(key, values), className);
  const button = (key, action, options = {}) => {
    const element = text('button', key, options.values, options.className);
    element.type = 'button';
    if (options.iconOnly) {
      element.textContent = '';
      element.classList.add('mc-icon-button');
      element.title = options.label ?? t(key, options.values);
      element.setAttribute('aria-label', element.title);
    }
    if (options.icon) element.prepend(panelIcon(options.icon));
    if (options.label) element.setAttribute('aria-label', options.label);
    if (options.focus) element.dataset.mcFocus = options.focus;
    element.addEventListener('click', action);
    return element;
  };
  let dialog, heading, version, body, feedback, footer, announcer, opener;
  let watch, user, factory, request, movement, loadFailed;
  const drafts = new Map();
  const expandedNotes = new Set();
  const reorderGroups = new WeakMap();
  const activeDraft = () => drafts.get(factory);
  const identityKey = (identity) =>
    identity?.id ?? identity?.userId ?? identity?.username ?? identity;
  const stillAuthorized = () => {
    const identity = getIdentity();
    if (identity?.canEditMeterConfig === true && identityKey(identity) === user) return true;
    reset();
    return false;
  };
  const isCurrent = (token) => dialog && request === token && stillAuthorized();
  const focus = (key, scroll = false) =>
    dialog
      ?.querySelector(`[data-mc-focus="${CSS.escape(key)}"]`)
      ?.focus({ preventScroll: !scroll });

  function close() {
    clearInterval(watch);
    cancelMeterConfigConfirmation();
    finishMove(false, false);
    request = null;
    if (!dialog) return;
    const previous = dialog;
    dialog = null;
    previous.close();
    previous.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  }

  function reset() {
    close();
    drafts.clear();
    expandedNotes.clear();
    user = null;
  }

  async function open(preferred) {
    const identity = getIdentity();
    if (identity?.canEditMeterConfig !== true) return reset();
    const key = identityKey(identity);
    if (key !== user) reset();
    user = key;
    if (dialog && request) return;
    factory = factories.includes(preferred) ? preferred : 'JRE';
    if (dialog) {
      if (!request) {
        finishMove(false, false);
        render();
      }
      return;
    }
    if (!document.getElementById('meter-config-editor-style')) {
      const stylesheet = node('link');
      stylesheet.id = 'meter-config-editor-style';
      stylesheet.rel = 'stylesheet';
      stylesheet.href = new URL('../meter-config-editor.css', import.meta.url).href;
      document.head.append(stylesheet);
    }
    opener = document.activeElement;
    dialog = node('dialog', undefined, 'mc-editor');
    dialog.setAttribute('aria-labelledby', 'mc-editor-heading');
    heading = text('h2', 'title');
    heading.id = 'mc-editor-heading';
    heading.tabIndex = -1;
    const header = node('header', undefined, 'mc-header');
    header.append(heading, button('close', close, { className: 'mc-close' }));
    version = node('div', undefined, 'mc-version');
    body = node('div', undefined, 'mc-body');
    feedback = node('div', undefined, 'mc-feedback');
    feedback.setAttribute('aria-live', 'polite');
    footer = node('div', undefined, 'mc-footer');
    announcer = node('p', '', 'mc-sr');
    announcer.setAttribute('role', 'status');
    announcer.setAttribute('aria-atomic', 'true');
    dialog.append(header, version, body, feedback, footer, announcer);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      if (movement) finishMove(false);
      else close();
    });
    for (const type of ['click', 'input', 'change', 'keydown']) {
      dialog.addEventListener(
        type,
        (event) => {
          if (stillAuthorized()) return;
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        { capture: true },
      );
    }
    document.body.append(dialog);
    dialog.showModal();
    heading.focus({ preventScroll: true });
    watch = setInterval(stillAuthorized, 150);
    if (drafts.size) render();
    else await loadCatalog();
  }

  function status(key, isError = false, values) {
    const message = text('p', key, values);
    feedback.replaceChildren(message);
    feedback.dataset.kind = isError ? 'error' : 'success';
    return message;
  }

  async function loadCatalog(reload = false) {
    const token = Symbol();
    request = token;
    loadFailed = false;
    render();
    try {
      const catalog = await client.getCatalog();
      if (!isCurrent(token)) return;
      const versions = catalog.versions ?? catalog.configs ?? catalog;
      const entries = factories.map((key) => {
        const source = Array.isArray(versions)
          ? versions.filter((item) => item.factory === key)
          : versions[key];
        const items = source?.versions ?? source;
        const ordered = (Array.isArray(items) ? [...items] : [items]).sort(
          (a, b) => a.version - b.version,
        );
        const head = ordered.at(-1);
        if (!head?.document || catalog.enabled === false) throw new Error('catalog unavailable');
        const current =
          ordered.findLast(
            (item) => !item.effectiveFrom || Date.parse(item.effectiveFrom) <= Date.now(),
          ) ?? head;
        return { key, head, current, history: ordered.slice(0, -1).reverse() };
      });
      for (const { key, head, current, history } of entries) {
        const old = drafts.get(key);
        if (!old || !old.count) {
          drafts.set(key, {
            head,
            current,
            history,
            candidate: structuredClone(head.document),
            count: 0,
            date: '',
            time: '',
            reason: '',
            tab: 'equipment',
          });
        } else {
          old.current = current;
          if (reload && key === factory) {
            try {
              old.candidate = mergeDraft(old.head.document, old.candidate, head.document);
              old.head = head;
              old.history = history;
              old.count = changeCount(head.document, old.candidate);
              old.conflict = false;
              status('rebased');
            } catch {
              old.conflict = true;
              old.latest = head;
              showConflict('overlap');
            }
          }
        }
      }
    } catch {
      if (!isCurrent(token)) return;
      loadFailed = drafts.size === 0;
      status('unavailable', true);
      feedback.append(button('retry', () => loadCatalog(reload), { focus: 'retry' }));
    } finally {
      if (isCurrent(token)) {
        request = null;
        render();
        if (loadFailed) focus('retry');
        else if (reload) focus(activeDraft()?.conflict ? 'reload' : 'review');
      }
    }
  }

  function render() {
    const state = activeDraft();
    version.replaceChildren();
    body.replaceChildren();
    footer.replaceChildren();
    if (!state) {
      if (!loadFailed) body.append(text('p', 'loading'));
      return;
    }
    const factoryLabel = text('label', 'factory', {}, 'mc-factory');
    const picker = node('select');
    for (const key of factories) picker.append(new Option(key, key));
    picker.value = factory;
    picker.disabled = Boolean(request);
    picker.addEventListener('change', () => {
      finishMove(false, false);
      factory = picker.value;
      feedback.replaceChildren();
      render();
      version.querySelector('select').focus();
      if (activeDraft()?.conflict) showConflict(activeDraft().latest ? 'overlap' : 'conflict');
    });
    factoryLabel.append(picker);
    const metadata = node('div', undefined, 'mc-metadata');
    const current = state.current;
    metadata.append(
      current.version === 0
        ? text('strong', 'builtIn')
        : text('strong', 'current', { version: current.version }),
      text('span', 'next', { version: state.head.version + 1 }),
    );
    const details = node('dl');
    for (const [key, value] of [
      ['effective', current.effectiveFrom ? formatDate(current.effectiveFrom) : null],
      [
        'author',
        current.author?.displayName ??
          current.author?.username ??
          (typeof current.author === 'string' ? current.author : current.authorUsername),
      ],
      ['reason', current.reason],
    ]) {
      if (value) details.append(text('dt', key), node('dd', value));
    }
    if (details.childElementCount) metadata.append(details);
    version.append(factoryLabel, metadata);
    const navigation = node('nav', undefined, 'mc-tabs');
    for (const tab of ['equipment', 'excel']) {
      const control = button(
        tab,
        () => {
          finishMove(false, false);
          state.tab = tab;
          render();
          focus(tab);
        },
        { focus: tab, icon: tab === 'equipment' ? 'zap' : 'calculator' },
      );
      control.setAttribute('aria-pressed', String(state.tab === tab));
      control.disabled = Boolean(request);
      navigation.append(control);
    }
    body.append(navigation, state.tab === 'equipment' ? equipmentPanel(state) : excelPanel(state));
    body.inert = Boolean(request);
    renderFooter(state);
  }

  function changed(state, focusKey) {
    state.count = changeCount(state.head.document, state.candidate);
    if (!state.conflict) feedback.replaceChildren();
    const top = body.scrollTop;
    render();
    body.scrollTop = top;
    if (focusKey) focus(focusKey, true);
  }

  function field(container, key, input) {
    const label = text('label', key);
    label.append(input);
    container.append(label);
    return label;
  }

  function renderFooter(state) {
    footer.replaceChildren();
    footer.hidden = state.count === 0;
    if (footer.hidden) return;
    const form = node('form', undefined, 'mc-publish');
    const count = text('strong', 'changeCount', { count: state.count });
    const date = node('input');
    date.type = 'date';
    date.required = true;
    date.min = (
      state.head.effectiveFrom
        ? new Date(
            Math.max(Date.parse(firstEffective), Date.parse(state.head.effectiveFrom)) +
              7 * 3600000,
          ).toISOString()
        : firstEffective
    ).slice(0, 10);
    date.max = `${Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Jakarta' }).format(Date.now())) + 5}-12-31`;
    date.value = state.date;
    const time = node('input');
    time.type = 'time';
    time.required = true;
    time.value = state.time;
    const reason = node('input');
    reason.required = true;
    reason.maxLength = 1000;
    reason.value = state.reason;
    form.append(count);
    field(form, 'effectiveDate', date);
    field(form, 'effectiveTime', time);
    field(form, 'reason', reason);
    const review = text('button', 'review', {}, 'mc-primary');
    review.type = 'submit';
    review.dataset.mcFocus = 'review';
    review.disabled = Boolean(request || state.conflict);
    const floor = state.head.effectiveFrom
      ? t('after', { date: formatDate(state.head.effectiveFrom) })
      : t('floor');
    const hint = node('p', floor, 'mc-floor');
    hint.id = 'mc-effective-floor';
    date.setAttribute('aria-describedby', hint.id);
    time.setAttribute('aria-describedby', hint.id);
    form.append(review, hint);
    for (const [input, key] of [
      [date, 'date'],
      [time, 'time'],
      [reason, 'reason'],
    ]) {
      input.disabled = Boolean(request);
      input.addEventListener('input', () => {
        input.setCustomValidity('');
        time.setCustomValidity('');
        state[key] = input.value;
      });
    }
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const effectiveFrom = `${date.value}T${time.value}+07:00`;
      if (
        !Number.isFinite(Date.parse(effectiveFrom)) ||
        Date.parse(effectiveFrom) < Date.parse(firstEffective) ||
        (state.head.effectiveFrom &&
          Date.parse(effectiveFrom) <= Date.parse(state.head.effectiveFrom))
      ) {
        time.setCustomValidity(t('invalidDate'));
        time.reportValidity();
      } else if (!reason.value.trim() || !validNotes(reason.value.trim())) {
        reason.setCustomValidity(t('notesInvalid'));
        reason.reportValidity();
      } else {
        void publish(state, effectiveFrom, reason.value.trim());
      }
    });
    footer.append(form);
  }

  function closeOnEscape(form, close) {
    form.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
  }

  function editInline(container, { value, key, save, multiline = false }) {
    const previous = document.activeElement;
    const form = node('form', undefined, 'mc-inline');
    const input = node(multiline ? 'textarea' : 'input');
    input.value = value;
    input.required = !multiline;
    input.maxLength = multiline ? 1000 : 240;
    field(form, key, input);
    const error = node('span', '', 'mc-error');
    error.setAttribute('role', 'alert');
    const restore = () => {
      form.remove();
      if (previous?.isConnected) previous.focus();
    };
    const submit = text('button', 'save');
    form.append(submit, button('cancel', restore), error);
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
      error.textContent = '';
    });
    closeOnEscape(form, restore);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!stillAuthorized()) return;
      const problem = save(multiline ? input.value : input.value.trim());
      if (problem) {
        error.textContent = t(problem);
        input.setAttribute('aria-invalid', 'true');
      } else if (form.isConnected) restore();
    });
    container.querySelector(':scope > .mc-inline')?.remove();
    container.append(form);
    input.focus();
    if (!multiline) input.select();
  }

  function factorControl(container, initial, inspect) {
    const fieldset = node('fieldset', undefined, 'mc-factor');
    fieldset.append(text('legend', 'ratio'));
    const choices = node('div', undefined, 'mc-segment');
    const group = `mc-ratio-${crypto.randomUUID()}`;
    const radio = (key) => {
      const input = node('input');
      input.type = 'radio';
      input.name = group;
      input.value = key;
      const label = node('label');
      label.append(input, text('span', key));
      choices.append(label);
      return input;
    };
    const direct = radio('direct');
    const custom = radio('custom');
    custom.checked = initial.kind === 'multiply';
    direct.checked = !custom.checked;
    const input = node('input');
    input.inputMode = 'decimal';
    input.maxLength = 32;
    input.value = initial.value ?? '';
    input.setAttribute('aria-label', t('multiplier'));
    const prefix = node('span', 'x');
    prefix.setAttribute('aria-hidden', 'true');
    const customField = node('div', undefined, 'mc-multiplier');
    const error = node('p', '', 'mc-error');
    error.id = `${group}-error`;
    error.setAttribute('aria-live', 'polite');
    const warning = node('p', '', 'mc-ratio-warning');
    warning.id = `${group}-warning`;
    warning.setAttribute('aria-live', 'polite');
    input.setAttribute('aria-describedby', `${error.id} ${warning.id}`);
    customField.append(prefix, input);
    fieldset.append(choices, customField, error, warning);
    function sync(showMissing = false) {
      customField.hidden = !custom.checked;
      input.disabled = !custom.checked;
      const result = custom.checked ? normalizedRatio(input.value) : { kind: 'direct' };
      const { issue, notice } = inspect(result);
      const showError = Boolean(issue && (input.value || showMissing));
      error.textContent = showError ? messageFor(issue) : '';
      warning.textContent = notice ? messageFor(notice) : '';
      input.setAttribute('aria-invalid', String(showError));
      return issue ? null : result;
    }
    sync();
    container.append(fieldset);
    fieldset.addEventListener('change', () => sync());
    input.addEventListener('input', () => sync());
    return () => {
      const result = sync(true);
      if (!result) input.focus();
      return result;
    };
  }

  function meterForm(container, state, row, meter, proposed) {
    const prior = document.activeElement;
    const form = node('form', undefined, 'mc-inline mc-meter-form');
    const label = node('input');
    label.required = true;
    label.maxLength = 240;
    let number = row.meters.length + 1;
    const existing = new Set(row.meters.map((item) => nameKey(item.label)));
    while (existing.has(nameKey(t('meterName', { number })))) number++;
    label.value = meter?.label ?? t('meterName', { number });
    if (!meter || proposed) field(form, 'meterLabel', label);
    const meterId = meter?.id ?? `meter:${crypto.randomUUID()}`;
    const factor = factorControl(form, meter?.factor ?? { kind: 'direct' }, (nextFactor) => {
      const rows = [...state.candidate.rows];
      const rowIndex = proposed ? rows.length : rows.indexOf(row);
      const meterIndex = meter ? row.meters.indexOf(meter) : row.meters.length;
      const meters = [...row.meters];
      meters[meterIndex] = {
        ...(meter ?? { id: meterId, label: label.value, archived: false }),
        factor: nextFactor,
      };
      rows[rowIndex] = { ...row, meters };
      const path = `document.rows.${rowIndex}.meters.${meterIndex}.factor`;
      const { issues, warnings } = validateMeterConfig(
        {
          factory,
          baseVersion: state.head.version,
          effectiveFrom: state.date && state.time ? `${state.date}T${state.time}+07:00` : null,
          reason: state.reason.trim(),
          document: { ...state.candidate, rows },
        },
        { head: state.head, history: state.history, nowWIB: nowWIB() },
      );
      return {
        issue: issues.find((item) => item.path === path),
        notice: warnings.find((item) => item.path === path),
      };
    });
    const restore = () => {
      form.remove();
      if (prior?.isConnected) prior.focus();
    };
    const error = node('p', '', 'mc-error');
    error.setAttribute('role', 'alert');
    form.append(text('button', 'save'), button('cancel', restore), error);
    closeOnEscape(form, restore);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!stillAuthorized()) return;
      const nextFactor = factor();
      if (!nextFactor) return;
      const value = label.value.trim();
      if (!meter && (!validName(value) || existing.has(nameKey(value)))) {
        error.textContent = t('nameInvalid');
        label.focus();
        return;
      }
      if (proposed) {
        const issue = proposed();
        if (issue) {
          error.textContent = t(issue);
          return;
        }
        state.candidate.rows.push(row);
      }
      if (meter) meter.factor = nextFactor;
      else
        row.meters.push({
          id: meterId,
          label: value,
          factor: nextFactor,
          archived: false,
        });
      state.expandedMeters.add(row.id);
      if (proposed) state.equipmentFilter = '';
      changed(state, meter ? `ratio-${meter.id}` : `actions-${row.id}`);
    });
    container.querySelector(':scope > .mc-meter-form')?.remove();
    container.append(form);
    if (!proposed) (meter ? form.querySelector('input:checked') : label).focus();
  }

  function addEquipment(container, state) {
    const section = node('section', undefined, 'mc-add');
    const input = node('input');
    input.type = 'search';
    input.autocomplete = 'off';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', 'mc-equipment-options');
    const list = node('div', undefined, 'mc-options');
    list.id = 'mc-equipment-options';
    list.setAttribute('role', 'listbox');
    const selection = node('div');
    field(section, 'equipmentSearch', input);
    section.append(list, selection);
    container.append(section);
    let index = -1;
    let options = [];
    function mark() {
      [...list.children].forEach((option, i) =>
        option.setAttribute('aria-selected', String(index === i)),
      );
      if (index >= 0) {
        input.setAttribute('aria-activedescendant', list.children[index].id);
        list.children[index].scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    function dismiss() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      index = -1;
      mark();
    }
    function choose(option) {
      if (!option) return;
      dismiss();
      selection.replaceChildren();
      if (option.row) {
        input.value = option.row.name;
        selection.append(node('strong', option.row.name));
        if (!canAddMeter(state, option.row)) selection.append(text('p', 'limit'));
        else meterForm(selection, state, option.row);
        return;
      }
      const row = {
        id: `row:${crypto.randomUUID()}`,
        name: option.name,
        notes: '',
        unit: 'kWh',
        archived: false,
        aliases: [],
        meters: [],
        rules: {},
      };
      input.value = option.name;
      if (state.candidate.rows.length >= 80 || !canAddMeter(state, row)) {
        selection.append(text('p', 'limit'));
        return;
      }
      const notes = node('textarea');
      notes.maxLength = 1000;
      field(selection, 'notesOptional', notes);
      meterForm(selection, state, row, null, () => {
        if (!validNotes(notes.value)) return 'notesInvalid';
        row.notes = notes.value;
        return null;
      });
      notes.focus();
    }
    function search() {
      const name = input.value.trim();
      const query = nameKey(name);
      const all = state.candidate.rows;
      options = active(all)
        .filter((row) => nameKey(row.name).includes(query))
        .slice(0, 12)
        .map((row) => ({ row, label: row.name }));
      if (
        validName(name) &&
        !all.some((row) =>
          [row.name, ...(row.aliases ?? [])].some((alias) => nameKey(alias) === query),
        )
      ) {
        options.push({ name, label: t('createEquipment', { name }) });
      }
      list.replaceChildren(
        ...options.map((option, i) => {
          const element = node('div', option.label);
          element.id = `mc-equipment-option-${i}`;
          element.setAttribute('role', 'option');
          element.addEventListener('pointerdown', (event) => event.preventDefault());
          element.addEventListener('click', () => choose(option));
          return element;
        }),
      );
      index = -1;
      list.hidden = options.length === 0;
      input.setAttribute('aria-expanded', String(!list.hidden));
      mark();
    }
    input.addEventListener('focus', search);
    input.addEventListener('input', search);
    input.addEventListener('blur', dismiss);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (list.hidden) section.remove();
        else dismiss();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (list.hidden) search();
        if (!options.length) return;
        index =
          index === -1
            ? event.key === 'ArrowDown'
              ? 0
              : options.length - 1
            : Math.max(
                0,
                Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)),
              );
        mark();
      } else if (event.key === 'Enter' && !list.hidden && index >= 0) {
        event.preventDefault();
        choose(options[index]);
      }
    });
    input.focus();
  }

  function canAddMeter(state, row) {
    return (
      row.meters.length < 24 &&
      state.candidate.rows.reduce((total, item) => total + item.meters.length, 0) < 240
    );
  }

  function legacyLocks(row) {
    const rules = row.rules ?? {};
    if (rules.isTotal) return 'lockedTotal';
    if (rules.deductMeters?.length || rules.netMeter || rules.floorNetAtZero)
      return 'lockedDeduction';
    if (
      rules.reportFrom ||
      rules.meterReportFrom ||
      rules.zeroWhenUnavailable ||
      rules.allowInactive
    )
      return 'lockedActivation';
    return Object.values(rules).some((value) =>
      Array.isArray(value)
        ? value.length
        : typeof value === 'object' && value
          ? Object.keys(value).length
          : Boolean(value),
    )
      ? 'legacyRule'
      : null;
  }

  function lock(container, key, values) {
    const message = text('span', key, values, 'mc-lock');
    const icon = node('span', '🔒︎');
    icon.setAttribute('aria-hidden', 'true');
    message.prepend(icon);
    container.append(message);
  }

  function ratioLabel(factor) {
    return factor.kind === 'direct' ? t('direct') : `x${factor.value}`;
  }

  function lifecycle(state, row, meter) {
    const item = meter ?? row;
    if (!item.archived) {
      if (
        !meter &&
        state.candidate.excel.columns.some(
          (column) => column.kind === 'equipment' && column.ref === row.id,
        )
      ) {
        status('archiveMapping', true);
        return;
      }
      if (meter && !row.archived && active(row.meters).length === 1) {
        status('lastMeter', true);
        return;
      }
      const ids = meter ? [meter.id] : [row.id, ...row.meters.map(({ id }) => id)];
      const referenced = state.candidate.rows.some((candidate) => refersTo(candidate.rules, ids));
      const derived =
        !meter &&
        (state.candidate.report?.compressorEquipment?.includes(row.id) ||
          state.candidate.worksheet?.columns?.some(
            ({ kind, operands }) => kind === 'sum' && operands.includes(row.id),
          ));
      if (referenced || derived || (!meter && legacyLocks(row))) {
        status('archiveLocked', true);
        return;
      }
    } else if (!meter && !active(row.meters).length) {
      status('lastMeter', true);
      return;
    }
    item.archived = !item.archived;
    const focusKey = item.archived
      ? meter
        ? `archived-${row.id}`
        : 'archived-rows'
      : meter
        ? `lifecycle-${item.id}`
        : `actions-${row.id}`;
    changed(state, focusKey);
  }

  function equipmentPanel(state) {
    const section = node('section', undefined, 'mc-panel');
    section.setAttribute('aria-label', t('equipment'));
    const bar = node('div', undefined, 'mc-section-head mc-equipment-toolbar');
    const workspace = node('div', undefined, 'mc-add-workspace');
    const search = node('input', undefined, 'mc-equipment-search');
    search.type = 'search';
    search.placeholder = t('equipmentFilter');
    search.setAttribute('aria-label', t('equipmentFilter'));
    search.value = state.equipmentFilter ?? '';
    const toggles = new Map();
    const setAll = (expanded) => {
      for (const [card, setExpanded] of toggles) {
        if (!card.hidden && !card.closest('details:not([open])')) setExpanded(expanded);
      }
    };
    const expand = button('expandAll', () => setAll(true));
    const collapse = button('collapseAll', () => setAll(false));
    bar.append(
      search,
      expand,
      collapse,
      button(
        'addEquipment',
        () => {
          if (workspace.firstElementChild) {
            workspace.replaceChildren();
            focus('add-equipment');
          } else addEquipment(workspace, state);
        },
        { icon: 'plus', focus: 'add-equipment' },
      ),
    );
    state.archivedMeters ??= new Set();
    state.expandedMeters ??= new Set();
    section.append(bar, workspace);
    const group = node('div', undefined, 'mc-list mc-equipment-list');
    const rows = active(state.candidate.rows);
    for (const [index, row] of rows.entries())
      group.append(equipmentRow(state, row, toggles, index + 1));
    installReorder(group, (items) => {
      const ordered = [...items].map((item) => rows.find((row) => row.id === item.dataset.mcItem));
      state.candidate.rows = state.candidate.rows.map((row) =>
        row.archived ? row : ordered.shift(),
      );
      updateOrder(state, group, (item, index) => {
        item.querySelector('.mc-number').textContent = index + 1;
      });
    });
    section.append(group);
    const archived = state.candidate.rows.filter((row) => row.archived);
    let archivedSection;
    if (archived.length) {
      const details = node('details', undefined, 'mc-archived');
      archivedSection = details;
      details.open = Boolean(state.showArchived);
      details.addEventListener('toggle', () => {
        state.showArchived = details.open;
      });
      const summary = text('summary', 'archived', { count: archived.length });
      summary.dataset.mcFocus = 'archived-rows';
      details.append(summary, ...archived.map((row) => equipmentRow(state, row, toggles)));
      section.append(details);
    }
    const empty = text('p', 'noEquipment', {}, 'mc-filter-message');
    const reorderHint = text('p', 'filterReorder', {}, 'mc-filter-message');
    empty.setAttribute('role', 'status');
    reorderHint.setAttribute('role', 'status');
    bar.after(empty, reorderHint);
    function filter() {
      state.equipmentFilter = search.value;
      const term = nameKey(search.value);
      for (const card of toggles.keys()) {
        card.hidden = !nameKey(card.querySelector('h4').textContent).includes(term);
      }
      const filtered = [...group.children].some((card) => card.hidden);
      for (const card of group.children)
        card.querySelector('.mc-card-head > .mc-handle').disabled = filtered;
      if (archivedSection)
        archivedSection.hidden = ![...archivedSection.querySelectorAll('.mc-card')].some(
          (card) => !card.hidden,
        );
      empty.hidden = [...toggles.keys()].some((card) => !card.hidden);
      reorderHint.hidden = !filtered || !empty.hidden;
      expand.disabled = collapse.disabled =
        ![...group.children].some((card) => !card.hidden) &&
        (!archivedSection || archivedSection.hidden);
    }
    search.addEventListener('input', filter);
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !search.value) return;
      event.preventDefault();
      event.stopPropagation();
      search.value = '';
      filter();
    });
    filter();
    return section;
  }

  function equipmentRow(state, row, toggles, number) {
    const card = node('article', undefined, 'mc-card');
    card.dataset.mcItem = row.id;
    const top = node('div', undefined, 'mc-card-head');
    if (number) top.append(handle(row.name), node('span', String(number), 'mc-number'));
    const title = node('h4', row.name, 'mc-card-title');
    title.title = row.name;
    const controls = node('div', undefined, 'mc-card-controls');
    controls.append(node('span', row.unit, 'mc-unit'));
    top.append(title, controls);
    const locked = legacyLocks(row);
    const info = node('div', undefined, 'mc-card-info');
    if (row.notes) info.append(node('p', row.notes, 'mc-notes'));
    if (locked) lock(info, locked);
    const preview = node('span', row.notes ?? '', 'mc-notes-preview');
    controls.append(preview);
    let rulesAction;
    if (row.notes || locked) {
      info.id = `${row.id}-info`;
      const notesInHeader = Boolean(row.notes || row.archived);
      const expand = button(
        row.notes ? 'expandNotes' : 'rowDetails',
        () => {
          if (expandedNotes.has(row.id)) expandedNotes.delete(row.id);
          else expandedNotes.add(row.id);
          syncNotes();
        },
        { icon: 'help', iconOnly: notesInHeader },
      );
      expand.setAttribute('aria-controls', info.id);
      function syncNotes() {
        const expanded = expandedNotes.has(row.id);
        expand.title = row.notes
          ? t(expanded ? 'collapseNotes' : 'expandNotes')
          : t(expanded ? 'hideRowDetails' : 'rowDetails');
        expand.setAttribute('aria-label', expand.title);
        expand.setAttribute('aria-expanded', String(expanded));
        if (!notesInHeader) expand.lastChild.textContent = expand.title;
        info.hidden = !expanded;
      }
      syncNotes();
      if (notesInHeader) controls.append(expand);
      else rulesAction = expand;
    } else {
      info.hidden = true;
    }
    const meterPanel = node('div', undefined, 'mc-meter-panel');
    meterPanel.id = `${row.id}-meters`;
    const meterSummary = node('button', undefined, 'mc-meter-summary');
    meterSummary.type = 'button';
    meterSummary.setAttribute('aria-controls', meterPanel.id);
    const summaryText = node('span', undefined, 'mc-summary-full');
    const chevron = node('span', undefined, 'mc-chevron');
    chevron.setAttribute('aria-hidden', 'true');
    meterSummary.append(summaryText, chevron);
    function updateSummary() {
      const meters = active(row.meters);
      const count = t(meters.length === 1 ? 'oneMeter' : 'meterCount', { count: meters.length });
      const ratios = meters.map(({ factor }) => ratioLabel(factor)).join(', ');
      summaryText.textContent = meters.length ? t('meterSummary', { count, ratios }) : count;
      meterSummary.title = summaryText.textContent;
      meterSummary.setAttribute('aria-label', summaryText.textContent);
    }
    function setMeters(expanded) {
      if (expanded) state.expandedMeters.add(row.id);
      else state.expandedMeters.delete(row.id);
      meterPanel.hidden = !expanded;
      meterSummary.setAttribute('aria-expanded', String(expanded));
    }
    meterSummary.addEventListener('click', () => setMeters(meterPanel.hidden));
    toggles.set(card, setMeters);
    setMeters(state.expandedMeters.has(row.id));
    updateSummary();
    controls.append(meterSummary);
    const actions = node('div', undefined, 'mc-actions');
    if (!row.archived) {
      actions.append(
        button(
          'rename',
          () =>
            editInline(card, {
              value: row.name,
              key: 'rename',
              save(value) {
                if (
                  !validName(value) ||
                  state.candidate.rows.some(
                    (other) =>
                      other !== row &&
                      [other.name, ...(other.aliases ?? [])].some(
                        (alias) => nameKey(alias) === nameKey(value),
                      ),
                  )
                )
                  return 'nameInvalid';
                if (value !== row.name) {
                  row.name = value;
                  if (Object.hasOwn(row, 'displayName')) row.displayName = value;
                  if (
                    state.equipmentFilter &&
                    !nameKey(value).includes(nameKey(state.equipmentFilter))
                  )
                    state.equipmentFilter = '';
                  changed(state, `actions-${row.id}`);
                }
                return null;
              },
            }),
          { label: t('renameNamed', { name: row.name }), icon: 'pencil' },
        ),
        button(
          'editNotes',
          () =>
            editInline(card, {
              value: row.notes ?? '',
              key: 'notesOptional',
              multiline: true,
              save(value) {
                if (!validNotes(value)) return 'notesInvalid';
                row.notes = value;
                changed(state, `actions-${row.id}`);
                return null;
              },
            }),
          { icon: 'file-text' },
        ),
      );
      const add = button('addMeter', () => meterForm(card, state, row), {
        icon: 'plus',
      });
      add.disabled = !canAddMeter(state, row);
      actions.append(add);
    }
    if (rulesAction) actions.append(rulesAction);
    actions.append(
      button(row.archived ? 'restore' : 'archive', () => lifecycle(state, row), {
        icon: row.archived ? 'history' : 'archive',
        iconOnly: row.archived,
      }),
    );
    controls.append(row.archived ? actions : equipmentActions(row, actions));
    const meters = node('div', undefined, 'mc-list mc-meters');
    const shown = active(row.meters);
    for (const meter of shown) meters.append(meterRow(state, row, meter));
    if (!row.archived)
      installReorder(meters, (items) => {
        const ordered = [...items].map((item) =>
          shown.find((meter) => meter.id === item.dataset.mcItem),
        );
        row.meters = row.meters.map((meter) => (meter.archived ? meter : ordered.shift()));
        updateSummary();
        updateOrder(state, meters);
      });
    card.append(top, info, meterPanel);
    meterPanel.append(meters);
    const archived = row.meters.filter((meter) => meter.archived);
    if (archived.length) {
      const details = node('details', undefined, 'mc-archived mc-archived-meters');
      details.open = state.archivedMeters.has(row.id);
      details.addEventListener('toggle', () =>
        details.open ? state.archivedMeters.add(row.id) : state.archivedMeters.delete(row.id),
      );
      const summary = text('summary', 'archived', { count: archived.length });
      summary.dataset.mcFocus = `archived-${row.id}`;
      details.append(summary, ...archived.map((meter) => meterRow(state, row, meter)));
      meterPanel.append(details);
    }
    return card;
  }

  function equipmentActions(row, actions) {
    const menu = node('div', undefined, 'mc-action-menu');
    const opener = button('equipmentActions', () => setOpen(actions.hidden), {
      focus: `actions-${row.id}`,
      values: { name: row.name },
      iconOnly: true,
    });
    const glyph = node('span', '⋯');
    glyph.setAttribute('aria-hidden', 'true');
    opener.append(glyph);
    actions.id = `${row.id}-actions`;
    opener.setAttribute('aria-controls', actions.id);
    menu.append(opener, actions);
    function setOpen(open) {
      actions.hidden = !open;
      opener.setAttribute('aria-expanded', String(open));
    }
    setOpen(false);
    menu.addEventListener('focusout', (event) => {
      if (!menu.contains(event.relatedTarget)) setOpen(false);
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || actions.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      opener.focus();
      setOpen(false);
    });
    actions.addEventListener(
      'click',
      (event) => {
        if (!event.target.closest('button')) return;
        opener.focus({ preventScroll: true });
        setOpen(false);
      },
      { capture: true },
    );
    return menu;
  }

  function meterRow(state, row, meter) {
    const item = node('div', undefined, 'mc-meter');
    item.dataset.mcItem = meter.id;
    const line = node('div', undefined, 'mc-meter-line');
    if (!meter.archived && !row.archived) line.append(handle(meter.label));
    line.append(
      node('span', meter.label, 'mc-meter-name'),
      node('span', ratioLabel(meter.factor), 'mc-chip'),
    );
    const actions = node('div', undefined, 'mc-actions');
    if (!meter.archived && !row.archived) {
      actions.append(
        button(
          'rename',
          () =>
            editInline(item, {
              value: meter.label,
              key: 'meterLabel',
              save(value) {
                if (
                  !validName(value) ||
                  row.meters.some(
                    (other) => other !== meter && nameKey(other.label) === nameKey(value),
                  )
                )
                  return 'nameInvalid';
                meter.label = value;
                changed(state, `rename-${meter.id}`);
                return null;
              },
            }),
          {
            label: t('renameNamed', { name: meter.label }),
            focus: `rename-${meter.id}`,
            icon: 'pencil',
            iconOnly: true,
          },
        ),
        button('editRatio', () => meterForm(item, state, row, meter), {
          focus: `ratio-${meter.id}`,
          icon: 'calculator',
          iconOnly: true,
        }),
      );
    }
    if (!row.archived || meter.archived)
      actions.append(
        button(meter.archived ? 'restore' : 'archive', () => lifecycle(state, row, meter), {
          focus: `lifecycle-${meter.id}`,
          icon: meter.archived ? 'history' : 'archive',
          iconOnly: true,
        }),
      );
    line.append(actions);
    item.append(line);
    return item;
  }

  function columnSource(column, document) {
    if (!column) return t('empty');
    if (column.kind === 'equipment')
      return document.rows.find(({ id }) => id === column.ref)?.name ?? t('equipment');
    if (column.kind === 'blank') return column.name || t('blank');
    if (column.kind === 'separator') return t('separator');
    const original = document.excel.columns.find(({ ref }) => ref && ref === column.ref);
    return (
      column.name ??
      column.label ??
      original?.name ??
      original?.label ??
      String(column.ref ?? t('utility'))
    );
  }

  function columnInput(value, focusKey, save) {
    const input = node('input', undefined, 'mc-column-letter');
    const error = node('p', '', 'mc-error mc-column-error');
    error.id = `mc-${focusKey}-error`;
    error.setAttribute('aria-live', 'polite');
    input.dataset.mcFocus = focusKey;
    input.autocomplete = 'off';
    input.autocapitalize = 'characters';
    input.spellcheck = false;
    input.setAttribute('aria-describedby', error.id);
    input.defaultValue = value;
    const restore = () => {
      input.value = input.defaultValue;
      input.removeAttribute('aria-invalid');
      error.textContent = '';
    };
    const commit = (redraw = true) => {
      if (!input.isConnected || !stillAuthorized()) return;
      if (input.value === input.defaultValue) {
        restore();
        return;
      }
      const result = save(input.value, redraw);
      if (!result.ok) {
        input.setAttribute('aria-invalid', 'true');
        error.textContent = t(
          result.code === 'EXCEL_TOO_MANY_COLUMNS' ? 'columnLimit' : 'columnInvalid',
        );
      } else if (input.isConnected) restore();
      return result;
    };
    input.addEventListener('blur', () => commit());
    input.addEventListener('keydown', (event) => {
      if (event.isComposing || !['Escape', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') restore();
      else commit();
    });
    return { input, error, restore, commit };
  }

  function excelPanel(state) {
    const section = node('section', undefined, 'mc-panel');
    section.setAttribute('aria-label', t('excel'));
    const top = node('div', undefined, 'mc-section-head');
    const { excel } = state.candidate;
    const columns = excel.columns;
    const start = columnNumber(excel.startColumn);
    const address = (index) => columnLetter(start + index);
    const editors = new Map();
    function commitPending() {
      const edit = editors.get(document.activeElement)?.(false);
      return edit?.focusKey ? edit : null;
    }
    function redraw(edit, focusKey = edit?.focusKey) {
      changed(state, focusKey);
      if (edit && !state.conflict) status(edit.statusKey, false, edit.values);
    }
    function applyLetter(result, edit, immediate) {
      state.candidate.excel = result.excel;
      if (immediate) redraw(edit);
      return { ...result, ...edit };
    }
    section.addEventListener('pointerdown', (event) => {
      const input = document.activeElement;
      // Keep the letter field focused until the button's click can apply both edits.
      if (
        event.isPrimary &&
        event.button === 0 &&
        event.target.closest('button:not(.mc-handle)') &&
        editors.has(input) &&
        input.value !== input.defaultValue
      )
        event.preventDefault();
    });
    function setColumns(current, next) {
      const start = columnNumber(current.startColumn);
      current.columns = next.map((column, i) => ({ ...column, column: columnLetter(start + i) }));
    }
    function changeColumn(item, replacement) {
      const edit = commitPending();
      const originalIndex = Number(item.dataset.mcItem);
      const index = edit?.indexFor?.(originalIndex) ?? originalIndex;
      const current = state.candidate.excel;
      const next = [...current.columns];
      if (!next[index] || index < 0 || (!replacement && next.length === 1)) {
        if (edit) redraw(edit);
        return;
      }
      if (replacement) next.splice(index, 1, replacement);
      else next.splice(index, 1);
      setColumns(current, next);
      redraw(edit, `excel-${Math.min(index, next.length - 1)}`);
    }
    function insert(kind) {
      const edit = commitPending();
      const current = state.candidate.excel;
      const index = current.columns.length;
      if (index === 128 || current.columns.at(-1).column === 'XFD') {
        if (edit) redraw(edit);
        return;
      }
      const column = columnLetter(columnNumber(current.startColumn) + index);
      current.columns.push({ kind, column });
      redraw(edit, `excel-${index}`);
    }
    const appendBlank = button('insertBlank', () => insert('blank'), {
      icon: 'plus',
      focus: 'insert-blank',
    });
    const appendSeparator = button('insertSeparator', () => insert('separator'), {
      focus: 'insert-separator',
    });
    appendBlank.disabled = appendSeparator.disabled =
      columns.length >= 128 || columns.at(-1).column === 'XFD';
    top.append(appendBlank, appendSeparator);
    const preview = node('div', undefined, 'mc-preview');
    const previewHead = node('div', undefined, 'mc-section-head');
    previewHead.append(text('strong', 'preview'));
    const startField = columnInput(excel.startColumn, 'excel-start', (value, immediate) => {
      const result = setStartColumn(excel, value);
      if (!result.ok || result.change === 'none') return result;
      return applyLetter(
        result,
        {
          focusKey: 'excel-start',
          statusKey: 'columnStartChanged',
          values: { column: result.excel.startColumn },
        },
        immediate,
      );
    });
    editors.set(startField.input, startField.commit);
    field(previewHead, 'startColumn', startField.input).classList.add('mc-start-column');
    const letters = node('div', undefined, 'mc-letters');
    for (const { column } of columns) {
      const chip = button(
        'column',
        () => {
          const edit = commitPending();
          const focusKey = `excel-letter-${column}`;
          if (!edit) focus(focusKey, true);
          else
            redraw(
              edit,
              state.candidate.excel.columns.some((cell) => cell.column === column)
                ? focusKey
                : edit.focusKey,
            );
        },
        {
          label: t('column', { column }),
          values: { column },
        },
      );
      chip.textContent = column;
      letters.append(chip);
    }
    preview.append(previewHead, startField.error, letters);
    const items = node('div', undefined, 'mc-list mc-columns');
    const letterFields = new Map();
    const rowNames = active(state.candidate.rows);
    columns.forEach((column, index) => {
      const item = node('div', undefined, 'mc-column');
      item.dataset.mcItem = String(index);
      const letter = address(index);
      const drag = handle(t('column', { column: letter }));
      drag.dataset.mcFocus = `excel-${index}`;
      const name = columnSource(column, state.candidate);
      const letterField = columnInput(letter, `excel-letter-${letter}`, (value, immediate) => {
        const index = Number(item.dataset.mcItem);
        const result = assignColumnLetter(excel, index, value);
        if (!result.ok || result.change === 'none') return result;
        const target = normalizeColumnInput(value);
        const targetIndex = columnNumber(target) - start;
        const previousTarget = excel.columns[targetIndex];
        const nextColumns = result.excel.columns;
        const removed = !nextColumns.some(({ column }) => column === target);
        const focused = removed
          ? nextColumns[Math.min(index, nextColumns.length - 1)].column
          : target;
        const shift = start - columnNumber(result.excel.startColumn);
        const swapped = result.change === 'swapped';
        return applyLetter(
          result,
          {
            focusKey: `excel-letter-${focused}`,
            statusKey: removed ? 'columnEdgeRemoved' : swapped ? 'columnSwapped' : 'columnMoved',
            values: {
              name,
              column: target,
              other: swapped ? columnSource(previousTarget, state.candidate) : '',
            },
            indexFor: (oldIndex) => {
              if (oldIndex === index) return targetIndex + shift;
              if (oldIndex === targetIndex) return index + shift;
              return oldIndex + shift;
            },
          },
          immediate,
        );
      });
      editors.set(letterField.input, letterField.commit);
      const updateLetter = (letter) => {
        const key = `excel-letter-${letter}`;
        letterField.input.defaultValue = letter;
        letterField.input.dataset.mcFocus = key;
        letterField.input.setAttribute(
          'aria-label',
          t('columnLetterFor', { name, column: letter }),
        );
        letterField.error.id = `mc-${key}-error`;
        letterField.input.setAttribute('aria-describedby', letterField.error.id);
        letterField.restore();
      };
      letterFields.set(item, updateLetter);
      updateLetter(letter);
      item.append(drag, letterField.input);
      if (column.kind === 'equipment' || column.kind === 'blank') {
        const select = node('select');
        const selected = state.candidate.rows.find(({ id }) => id === column.ref);
        const compatible = column.unit ?? selected?.unit;
        const unitKey = (unit) => unit?.toLowerCase();
        select.setAttribute('aria-label', t('source', { column: letter }));
        select.append(new Option(t('blank'), ''));
        for (const row of rowNames) {
          if (!compatible || unitKey(row.unit) === unitKey(compatible))
            select.append(new Option(row.name, row.id));
        }
        if (selected?.archived) {
          const option = new Option(selected.name, selected.id);
          option.disabled = true;
          select.append(option);
        }
        select.value = column.ref ?? '';
        select.addEventListener('change', () => {
          const nextRow = rowNames.find(({ id }) => id === select.value);
          const replacement = nextRow
            ? { kind: 'equipment', ref: nextRow.id, name: nextRow.name, unit: nextRow.unit }
            : { kind: 'blank' };
          changeColumn(item, replacement);
        });
        item.append(select);
      } else {
        const source = node('span', columnSource(column, state.candidate), 'mc-special-source');
        lock(source, 'fixedSource');
        item.append(
          source,
          button('makeBlank', () => changeColumn(item, { kind: 'blank' })),
        );
      }
      const remove = button('remove', () => changeColumn(item, null));
      remove.disabled = columns.length <= 1;
      item.append(remove, letterField.error);
      items.append(item);
    });
    installReorder(
      items,
      (ordered) => {
        setColumns(
          excel,
          [...ordered].map((item) => excel.columns[Number(item.dataset.mcItem)]),
        );
        [...ordered].forEach((item, index) => {
          const letter = address(index);
          item.dataset.mcItem = String(index);
          letterFields.get(item)(letter);
          const drag = item.querySelector('.mc-handle');
          drag.dataset.mcHandle = t('column', { column: letter });
          drag.dataset.mcFocus = `excel-${index}`;
          drag.setAttribute('aria-label', t('reorder', { name: drag.dataset.mcHandle }));
          item.querySelector('select')?.setAttribute('aria-label', t('source', { column: letter }));
        });
        updateOrder(state, items);
      },
      (control, event) => {
        const edit = commitPending();
        if (!edit) return control;
        event.preventDefault();
        const originalIndex = Number(control.closest('[data-mc-item]').dataset.mcItem);
        const index = edit.indexFor?.(originalIndex) ?? originalIndex;
        redraw(edit);
        return body.querySelector(`[data-mc-focus="excel-${index}"]`);
      },
    );
    section.append(top, preview, items);
    return section;
  }

  function handle(name) {
    const control = node('button', undefined, 'mc-handle');
    control.type = 'button';
    control.dataset.mcHandle = name;
    control.setAttribute('aria-label', t('reorder', { name }));
    const dots = node('span');
    dots.setAttribute('aria-hidden', 'true');
    control.append(dots);
    return control;
  }

  function updateOrder(state, group, update) {
    if (update) [...group.children].forEach(update);
    state.count = changeCount(state.head.document, state.candidate);
    if (!state.conflict) feedback.replaceChildren();
    renderFooter(state);
  }

  function installReorder(group, commit, preparePointer) {
    reorderGroups.set(group, commit);
    const findHandle = (event) => {
      const control = event.target.closest('.mc-handle');
      return !control?.disabled && control?.closest('[data-mc-item]')?.parentElement === group
        ? control
        : null;
    };
    group.addEventListener('pointerdown', (event) => {
      const control = findHandle(event);
      if (
        !control ||
        movement ||
        !event.isPrimary ||
        event.button !== 0 ||
        group.children.length < 2
      )
        return;
      const target = preparePointer ? preparePointer(control, event) : control;
      if (!target) return;
      const targetGroup = target.closest('[data-mc-item]').parentElement;
      if (targetGroup.children.length < 2) return;
      target.focus({ preventScroll: true });
      beginMove(target, targetGroup, reorderGroups.get(targetGroup), event);
      targetGroup.setPointerCapture(event.pointerId);
    });
    group.addEventListener('pointermove', (event) => {
      if (movement?.group === group && movement.pointer === event.pointerId) {
        movement.y = event.clientY;
        scheduleMove();
      }
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      group.addEventListener(type, (event) => {
        if (movement?.group === group && movement.pointer === event.pointerId)
          finishMove(type === 'pointerup');
      });
    }
    group.addEventListener('focusout', (event) => {
      if (movement?.control === event.target) finishMove(false, false);
    });
    group.addEventListener('keydown', (event) => {
      const control = findHandle(event);
      if (!control || group.children.length < 2) return;
      const grabKey = [' ', 'Enter'].includes(event.key);
      if (!movement && grabKey) {
        event.preventDefault();
        if (!event.repeat) beginMove(control, group, commit);
        return;
      }
      if (movement?.control !== control) return;
      if (['ArrowUp', 'ArrowDown', 'Escape', ' ', 'Enter'].includes(event.key))
        event.preventDefault();
      if (event.key === 'Escape') {
        event.stopPropagation();
        finishMove(false);
      } else if (grabKey && !event.repeat) {
        finishMove(true);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const sibling =
          event.key === 'ArrowUp'
            ? movement.item.previousElementSibling
            : movement.item.nextElementSibling;
        if (sibling) {
          moveItem(movement, [sibling], event.key === 'ArrowDown');
          control.scrollIntoView({ block: 'nearest' });
        }
      }
    });
  }

  function announce(key, drag) {
    announcer.textContent = t(key, {
      name: drag.control.dataset.mcHandle,
      position: [...drag.group.children].indexOf(drag.item) + 1,
      total: drag.group.children.length,
    });
  }

  function beginMove(control, group, commit, event) {
    const item = control.closest('[data-mc-item]');
    const rect = item.getBoundingClientRect();
    movement = {
      item,
      control,
      group,
      commit,
      origin: [...group.children],
      pointer: event?.pointerId,
      y: event?.clientY,
      inset: event ? event.clientY - rect.top : 0,
      frame: 0,
      moved: false,
      animations: new Map(),
    };
    control.setAttribute('aria-pressed', 'true');
    item.classList.add('mc-lift');
    dialog.classList.add('mc-reordering');
    announce('pickedUp', movement);
  }

  function animatePositions(drag, change, skipDragged = true) {
    const items = [...drag.group.children];
    const before = motionOff()
      ? null
      : new Map(items.map((item) => [item, item.getBoundingClientRect()]));
    for (const animation of drag.animations.values()) animation.cancel();
    drag.animations.clear();
    change();
    if (!before) return;
    for (const item of items) {
      if (skipDragged && item === drag.item) continue;
      const from = before.get(item);
      const to = item.getBoundingClientRect();
      const delta = from.top - to.top;
      const scale = item === drag.item && to.width ? from.width / to.width : 1;
      if (Math.abs(delta) < 0.5 && Math.abs(scale - 1) < 0.001) continue;
      const animation = item.animate(
        [
          { transform: `translateY(${delta}px) scale(${scale})` },
          { transform: 'translateY(0) scale(1)' },
        ],
        { duration: 250, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
      drag.animations.set(item, animation);
    }
  }

  function moveItem(drag, siblings, after) {
    animatePositions(drag, () => {
      // Move the sibling around the grabbed node to preserve focus and pointer capture.
      for (const sibling of siblings) {
        drag.group.insertBefore(sibling, after ? drag.item : drag.item.nextElementSibling);
      }
    });
    drag.moved = true;
    announce('moved', drag);
  }

  function scheduleMove() {
    if (movement && !movement.frame) movement.frame = requestAnimationFrame(pointerFrame);
  }

  function pointerFrame() {
    const drag = movement;
    if (!drag) return;
    drag.frame = 0;
    const bounds = body.getBoundingClientRect();
    const edge = 54;
    const above = Math.max(0, bounds.top + edge - drag.y);
    const below = Math.max(0, drag.y - bounds.bottom + edge);
    const speed = Math.max(-16, Math.min(16, (below - above) / 3));
    const oldScroll = body.scrollTop;
    if (speed) body.scrollTop += speed;
    const aboveItems = [];
    const belowItems = [];
    const layoutTop = (item) => {
      let offset = 0;
      for (let current = item; current && current !== body; current = current.offsetParent)
        offset += current.offsetTop;
      return bounds.top + offset - body.scrollTop;
    };
    // Cross each sibling at the pointer. An expanded card's center can be far below its handle.
    for (
      let previous = drag.item.previousElementSibling;
      previous && drag.y < layoutTop(previous) + previous.offsetHeight / 2;
      previous = previous.previousElementSibling
    ) {
      aboveItems.push(previous);
    }
    if (aboveItems.length) moveItem(drag, aboveItems, false);
    else {
      for (
        let next = drag.item.nextElementSibling;
        next && drag.y > layoutTop(next) + next.offsetHeight / 2;
        next = next.nextElementSibling
      ) {
        belowItems.push(next);
      }
      if (belowItems.length) moveItem(drag, belowItems, true);
    }
    const top = layoutTop(drag.item);
    drag.item.style.transform = motionOff()
      ? ''
      : `translateY(${drag.y - drag.inset - top}px) scale(1.02)`;
    if (body.scrollTop !== oldScroll) scheduleMove();
  }

  function finishMove(drop, keepFocus = true) {
    const drag = movement;
    if (!drag) return;
    if (drop && drag.frame) pointerFrame();
    movement = null;
    cancelAnimationFrame(drag.frame);
    if (drag.pointer !== undefined && drag.group.hasPointerCapture(drag.pointer))
      drag.group.releasePointerCapture(drag.pointer);
    animatePositions(
      drag,
      () => {
        drag.item.style.transform = '';
        drag.item.classList.remove('mc-lift');
        if (!drop && drag.moved) {
          const position = drag.origin.indexOf(drag.item);
          for (const sibling of drag.origin.slice(0, position))
            drag.group.insertBefore(sibling, drag.item);
          for (const sibling of drag.origin.slice(position + 1).reverse())
            drag.group.insertBefore(sibling, drag.item.nextSibling);
        }
      },
      false,
    );
    dialog?.classList.remove('mc-reordering');
    drag.control.setAttribute('aria-pressed', 'false');
    if (keepFocus && drag.control.isConnected) drag.control.focus({ preventScroll: true });
    announce(drop ? 'dropped' : 'reorderCancelled', drag);
    if (drop && drag.moved) drag.commit(drag.group.children);
  }

  function showConflict(message = 'conflict') {
    status(message, true);
    feedback.append(button('reload', () => loadCatalog(true), { focus: 'reload' }));
  }

  function messageFor(issue, values) {
    const code = issue?.code ?? issue;
    const known = {
      FACTOR_AFFECTS_RULE: 'factorRuleWarning',
      EXCEL_TARGET_REPEATED: 'repeatedExcelSource',
      EXCEL_SPECIAL_REMOVED: 'removedExcelSource',
      EXCEL_TARGET_INVALID: 'invalidExcelSource',
      EXCEL_UNIT_MISMATCH: 'invalidExcelSource',
      ACTIVE_METER_REQUIRED: 'lastMeter',
      NOTES_FORMAT: 'notesInvalid',
      REASON_FORMAT: 'notesInvalid',
    };
    if (Object.hasOwn(known, code)) return t(known[code], values);
    if (/FACTOR|RATIO/.test(code)) return t('factorInvalid');
    if (/LOCKED|REFERENC|ARCHIVE/.test(code)) return t('archiveLocked');
    if (/EFFECTIVE|BOUNDARY/.test(code)) return t('invalidDate');
    if (/NAME|LABEL|ALIAS/.test(code)) return t('nameInvalid');
    if (/LIMIT|SIZE/.test(code)) return t('limit');
    return issue?.message ?? code ?? t('invalid');
  }

  function validationIssues(issues) {
    status('invalid', true);
    if (!issues?.length) return;
    const list = node('ul');
    for (const issue of issues)
      list.append(
        node(
          'li',
          issue.path
            ? t('issue', { message: messageFor(issue), path: issue.path })
            : messageFor(issue),
        ),
      );
    feedback.append(list);
  }

  function summary(state, candidate, validation, effectiveFrom) {
    const lines = [];
    const previous = state.head.document;
    const actions = {
      add: 'added',
      rename: 'renamed',
      reorder: 'reordered',
      edit: 'edited',
      archive: 'archivedLine',
      restore: 'restored',
    };
    const describe = (change, old, next, label, position) => {
      const name = old?.[label] ?? next?.[label] ?? change.id;
      if (
        old?.factor &&
        next?.factor &&
        !equal(old.factor, next.factor) &&
        change.change === 'edit'
      ) {
        return t('ratioLine', { name, old: ratioLabel(old.factor), next: ratioLabel(next.factor) });
      }
      return t(actions[change.change] ?? 'edited', { name, next: next?.[label], position });
    };
    for (const change of validation.diff?.rows ?? []) {
      const index = candidate.rows.findIndex(({ id }) => id === change.id);
      const old = previous.rows.find(({ id }) => id === change.id);
      const row = candidate.rows[index];
      if (change.change === 'add')
        lines.push(t('addedEquipment', { name: row?.name ?? change.id }));
      else if (change.change === 'edit' && change.fields?.includes('notes')) {
        lines.push(t('notesLine', { name: row?.name ?? old?.name ?? change.id }));
      } else lines.push(describe(change, old, row, 'name', index + 1));
    }
    for (const change of validation.diff?.meters ?? []) {
      const oldRow = previous.rows.find(({ id }) => id === change.rowId);
      const row = candidate.rows.find(({ id }) => id === change.rowId);
      const index = row?.meters.findIndex(({ id }) => id === change.id) ?? -1;
      const description = describe(
        change,
        oldRow?.meters.find(({ id }) => id === change.id),
        row?.meters[index],
        'label',
        index + 1,
      );
      lines.push(`${row?.name ?? oldRow?.name ?? change.rowId} · ${description}`);
    }
    const excelChanges = new Map(
      (validation.diff?.excel ?? []).map((change) => [change.column, change]),
    );
    const oldColumns = new Map(previous.excel.columns.map((column) => [column.column, column]));
    for (const next of candidate.excel.columns) {
      const { column } = next;
      const prior = oldColumns.get(column);
      // The server diff compares kind and reference. A named blank can change within the same kind.
      if (
        next.kind === 'blank' &&
        prior?.kind === 'blank' &&
        (next.name || '') !== (prior.name || '')
      )
        excelChanges.set(column, { column, from: prior, to: next });
    }
    const newColumns = new Map(candidate.excel.columns.map((column) => [column.column, column]));
    const orderedExcelChanges = [...excelChanges.values()].sort(
      (a, b) => columnNumber(a.column) - columnNumber(b.column),
    );
    for (const { column, from, to } of orderedExcelChanges) {
      lines.push(
        t('excelLine', {
          column,
          old: columnSource(oldColumns.get(column) ?? from, previous),
          next: columnSource(newColumns.get(column) ?? to, candidate),
        }),
      );
    }
    for (const warning of validation.warnings ?? []) {
      if (/BACKDAT/.test(warning.code ?? warning)) continue;
      const removed = previous.excel.columns.find(({ ref }) => ref && ref === warning.id);
      lines.push(messageFor(warning, { name: removed ? columnSource(removed, previous) : '' }));
    }
    if (validation.affected) {
      const total = (source) =>
        Object.values(validation.affected[source] ?? {}).reduce((sum, count) => sum + count, 0);
      lines.push(
        t('affected', {
          drafts: total('drafts'),
          autosaves: total('autosaves'),
          checkpoints: total('checkpoints'),
        }),
      );
    }
    lines.push(t('effectiveLine', { date: formatDate(effectiveFrom) }));
    return lines;
  }

  async function publish(state, effectiveFrom, reason) {
    if (request || state.conflict || !stillAuthorized()) return;
    finishMove(false);
    const token = Symbol();
    request = token;
    const selected = factory;
    const candidate = structuredClone(state.candidate);
    const baseVersion = state.head.version;
    feedback.replaceChildren();
    body.inert = true;
    version.querySelector('select').disabled = true;
    renderFooter(state);
    try {
      // validate's optional fourth argument gives the adapter the unchanged review metadata.
      const validation = await client.validate(selected, candidate, effectiveFrom, {
        baseVersion,
        reason,
      });
      if (!isCurrent(token)) return;
      if (
        (validation.baseVersion !== undefined && validation.baseVersion !== baseVersion) ||
        validation.issues?.some(({ code }) => code === 'BASE_VERSION_CHANGED')
      ) {
        state.conflict = true;
        showConflict();
        return;
      }
      if (validation.valid === false || validation.issues?.length) {
        validationIssues(validation.issues);
        return;
      }
      const backdated =
        Date.parse(effectiveFrom) < Date.now() ||
        validation.warnings?.some((warning) => /BACKDAT/.test(warning.code ?? warning));
      let confirmation = await confirmPublish({
        title: t('reviewTitle', { factory: selected }),
        summaryLines: summary(state, candidate, validation, effectiveFrom),
        warning: [t('warning'), backdated ? t('backdate') : ''].filter(Boolean).join(' '),
      });
      if (!isCurrent(token) || !confirmation?.password) return;
      const pending = client.publish({
        factory: selected,
        candidate,
        effectiveFrom,
        reason,
        baseVersion,
        password: confirmation.password,
      });
      confirmation = null;
      const result = await pending;
      if (!isCurrent(token)) return;
      const head = result.config ?? result;
      if (!head?.document) throw new Error('published version unavailable');
      state.head = { ...head, reason: head.reason ?? result.reason ?? reason };
      if (Date.parse(head.effectiveFrom) <= Date.now()) state.current = state.head;
      state.candidate = structuredClone(head.document);
      state.count = 0;
      state.date = state.time = state.reason = '';
      status('published', false, { version: head.version });
      onPublished?.(result);
    } catch (error) {
      if (!isCurrent(token)) return;
      const code = error.code ?? error.error ?? error.body?.error;
      const http = error.status ?? error.statusCode;
      if (http === 409 || /CONFLICT|STALE/.test(code)) {
        state.conflict = true;
        showConflict();
      } else if (error.issues?.length ?? error.body?.issues?.length) {
        validationIssues(error.issues ?? error.body.issues);
      } else {
        const fallback = {
          401: 'METER_CONFIG_STEP_UP_FAILED',
          403: 'METER_CONFIG_FORBIDDEN',
          429: 'METER_CONFIG_STEP_UP_LOCKED',
        }[http];
        const stepUp = showStepUpError(code) ?? showStepUpError(fallback);
        status(http === 403 ? 'forbidden' : http === 429 ? 'rateLimit' : 'failed', true);
        if (stepUp) feedback.firstElementChild.textContent = stepUp;
      }
    } finally {
      if (isCurrent(token)) {
        request = null;
        const scroll = body.scrollTop;
        render();
        body.scrollTop = scroll;
        if (state.conflict) focus('reload');
        else if (state.count) focus('review');
      }
    }
  }

  window.addEventListener('blur', () => finishMove(false, false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) finishMove(false, false);
  });
  return { open, close, reset };
}
