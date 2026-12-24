import { t } from '../i18n/index.js';
import { sameWorkspace, restoreDrafts } from '../storage.js';
import { openPageView } from './navigation.js';
import { reportLinkKey, periodKind } from '../reading-period.js';
import { $, node } from './dom.js';
import { createDraft } from '../engine.js';
import { cancelMeterConfigConfirmation } from './step-up-confirm.js';

// React Bits FuseButton rim adapted to immediate, read-only save verification.
// David Haz, MIT + Commons Clause: asset/licenses/react-bits.txt.
function createSaveFuse(button, { context, commit }) {
  const face = document.createElement('span');
  face.className = 'fuse-face fuse-idle';
  face.append(...button.childNodes);
  const checking = document.createElement('span');
  checking.className = 'fuse-face fuse-checking';
  checking.dataset.i18n = 'saveVersionSending';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('fuse-rim');
  svg.setAttribute('aria-hidden', 'true');
  const rim = document.createElementNS(svg.namespaceURI, 'rect');
  for (const [key, value] of Object.entries({
    x: '1',
    y: '1',
    width: 'calc(100% - 2px)',
    height: 'calc(100% - 2px)',
    rx: '21',
    pathLength: '1',
  }))
    rim.setAttribute(key, value);
  svg.append(rim);
  button.classList.add('fuse-button');
  button.replaceChildren(face, checking, svg);
  const status = document.createElement('span');
  status.id = 'save-version-status';
  status.className = 'sr-only';
  status.setAttribute('role', 'status');
  button.setAttribute('aria-describedby', status.id);
  button.after(status);
  let phase = 'idle',
    captured,
    generation = 0,
    visible = true;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const matches = () => !!captured && sameWorkspace(captured, context());
  function render() {
    checking.textContent = t('saveVersionSending');
    button.dataset.fusePhase = phase;
    button.dataset.saveMotion =
      phase === 'saving' &&
      visible &&
      !document.hidden &&
      !reduced.matches &&
      document.getElementById('application-surface').dataset.panelMotion !== 'off'
        ? 'on'
        : 'off';
  }
  function reset() {
    generation++;
    captured = undefined;
    phase = 'idle';
    button.removeAttribute('aria-busy');
    status.textContent = '';
    render();
  }
  function sync() {
    if (phase === 'saving' && !matches()) {
      reset();
      return;
    }
    render();
  }
  button.addEventListener('click', async () => {
    if (phase === 'saving' || button.disabled) return;
    captured = structuredClone(context());
    if (!captured) return;
    const identity = ++generation;
    phase = 'saving';
    button.setAttribute('aria-busy', 'true');
    status.textContent = t('saveVersionSending');
    render();
    let verified = false;
    try {
      verified = !!(await commit(() => identity === generation && matches()));
    } catch {
      /* Account actions own localized errors. */
    }
    if (identity !== generation) return;
    if (!matches()) {
      reset();
      return;
    }
    phase = 'idle';
    button.removeAttribute('aria-busy');
    status.textContent = verified ? t('saveVersionConfirmed') : '';
    captured = undefined;
    render();
  });
  document.addEventListener('visibilitychange', render);
  document.addEventListener('input', () => {
    if (phase === 'saving' && !matches()) reset();
    else if (phase === 'idle') status.textContent = '';
  });
  document.addEventListener('change', () => {
    if (phase === 'saving' && !matches()) reset();
  });
  reduced.addEventListener('change', render);
  new MutationObserver(render).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['lang'],
  });
  new MutationObserver(render).observe(document.getElementById('application-surface'), {
    attributes: true,
    attributeFilter: ['data-panel-motion'],
  });
  if (typeof IntersectionObserver !== 'undefined')
    new IntersectionObserver((entries) => {
      visible = entries[0]?.isIntersecting === true;
      render();
    }).observe(button);
  render();
  return { sync, reset, cancel: reset };
}

export function createAccounts({
  current,
  loadDraft,
  identityChanged,
  toast,
  verifySave = async () => false,
  beforeRead = async () => true,
  beforeSignOut = async () => true,
  opened = () => {},
  rendered = () => {},
  authActivity = () => {},
  meterConfigLookup,
}) {
  let user = null;
  let available = false;
  let ready = false;
  let generation = 0;
  let refreshSequence = 0;
  let page = 0;
  let hasMore = false;
  let selected = null;
  let links = {};
  let busy = false;
  let lastError = null;
  let pendingFocus = null;
  const eventKey = 'midea_account_changed';
  let saveFuse;

  function applyIdentity(next) {
    refreshSequence++;
    const changed =
      !ready ||
      user?.id !== next?.id ||
      user?.mustChangePassword !== next?.mustChangePassword ||
      user?.canEditMeterConfig !== next?.canEditMeterConfig;
    lastError = null;
    user = next;
    ready = true;
    if (changed) {
      cancelMeterConfigConfirmation();
      saveFuse?.reset();
      generation++;
      links = {};
      selected = null;
      $('history-list').replaceChildren();
      $('users-list').replaceChildren();
      $('history-snapshot').value = '';
      $('temporary-password').value = '';
      $('history-dialog').close();
      $('users-dialog').close();
      identityChanged(user);
    }
    render();
  }
  function signalChange() {
    try {
      localStorage.setItem(eventKey, crypto.randomUUID());
    } catch {
      /* Same-tab auth still works. */
    }
  }
  async function request(path, { body, personal = true, signal, keepalive = false } = {}) {
    const epoch = generation;
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (personal && user) headers['X-Meter-User'] = user.id;
    const response = await fetch(path, {
      method: body ? 'POST' : 'GET',
      credentials: 'same-origin',
      keepalive,
      cache: 'no-store',
      signal,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await response.json();
    if (epoch !== generation) throw new Error('ACCOUNT_CHANGED');
    if (!response.ok) {
      if (value.error === 'LOGIN_REQUIRED' || value.error === 'ACCOUNT_CHANGED') {
        applyIdentity(null);
        void refresh();
      }
      if (value.error === 'PASSWORD_CHANGE_REQUIRED') void refresh();
      throw Object.assign(new Error(value.error || 'SERVICE_UNAVAILABLE'), {
        refused: [400, 413, 422].includes(response.status),
      });
    }
    return value;
  }
  function errorMessage(error) {
    const known = [
      'INVALID_CREDENTIALS',
      'INVALID_USERNAME',
      'INVALID_PASSWORD',
      'PASSWORD_UNCHANGED',
      'RATE_LIMITED',
      'LOGIN_REQUIRED',
      'PASSWORD_CHANGE_REQUIRED',
      'REVISION_CONFLICT',
      'DRAFT_CONFLICT',
      'AUTOSAVE_FORMAT_CHANGED',
      'PERIOD_REQUIRED',
      'ALREADY_EXISTS',
      'INCOMPLETE_REPORT',
      'ACCOUNT_CHANGED',
      'NOT_FOUND',
      'FORBIDDEN',
      'NOT_CONFIGURED',
      'PERIOD_CHANGED',
      'METER_LAYOUT_CHANGED',
      'METER_CONFIG_CHANGED',
    ];
    return t('error_' + (known.includes(error.message) ? error.message : 'SERVICE_UNAVAILABLE'));
  }
  async function action(run) {
    if (busy) return;
    lastError = null;
    busy = true;
    render();
    try {
      return await run();
    } catch (error) {
      toast(errorMessage(error));
      lastError = error;
    } finally {
      busy = false;
      render();
    }
  }
  async function refresh() {
    if (!ready) render();
    const sequence = ++refreshSequence;
    const epoch = generation;
    try {
      const response = await fetch('/api/auth', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('SERVICE_UNAVAILABLE');
      const data = await response.json();
      if (sequence !== refreshSequence || epoch !== generation) return;
      available = data.available;
      applyIdentity(data.user);
    } catch {
      if (sequence !== refreshSequence || epoch !== generation) return;
      available = false;
      if (!ready) applyIdentity(null);
      else render();
    }
  }
  function render() {
    const canEnter = ready && !!user && !user.mustChangePassword;
    const wasHidden = $('report-workspace').hidden;
    for (const id of ['report-workspace', 'draft-controls', 'skip-table']) $(id).hidden = !canEnter;
    document.body.classList.toggle('login-page', !canEnter);
    $('login-raw-template').hidden = canEnter;
    for (const element of document.querySelectorAll(
      '#login-form input, #password-form input, #create-user-form input, #create-user-form button, #users-list button, #history-list button, #open-history, #open-users, #load-revision, #load-autosave, #use-history, #history-plant, #history-kind, #reading-mode, #change-password',
    ))
      element.disabled = busy;
    $('history-previous').disabled = busy || page === 0;
    $('history-next').disabled = busy || !hasMore;
    $('account-status').textContent = lastError
      ? errorMessage(lastError)
      : !ready
        ? t('accountChecking')
        : available
          ? ''
          : t('accountUnavailable');
    $('login-form').hidden = !!user;
    $('retry-account').hidden = !ready || available;
    $('retry-account').disabled = busy;
    $('account-session').hidden = !user;
    if (!user) {
      $('account-session').open = false;
      $('sync-menu').open = false;
    }
    $('account-name').textContent = user?.username || '';
    $('password-form').hidden =
      !user || (!user.mustChangePassword && !$('password-form').dataset.open);
    $('password-required').hidden = !user?.mustChangePassword;
    document.querySelector('.account-card').hidden =
      canEnter && $('password-form').hidden && !lastError;
    $('cloud-actions').hidden = !user || user.mustChangePassword;
    $('open-users').hidden = !canEnter || user?.role !== 'admin';
    $('change-password').hidden = !!user?.mustChangePassword;
    if (selected?.checkpointRevision === 0) $('load-revision').disabled = true;
    $('save-report').disabled = busy || !available || !user || user.mustChangePassword;
    saveFuse?.sync();
    $('login-submit').disabled = busy || !ready || !available;
    $('password-submit').disabled = busy;
    $('logout').disabled = busy;
    $('account-label').textContent = t(user ? 'accountSignedIn' : 'accountTitle');
    $('account-hint').textContent = t(user ? 'accountPrivate' : 'accountHint');
    if (wasHidden !== !canEnter)
      pendingFocus = canEnter ? 'start-date' : user ? 'current-password' : 'login-username';
    if (pendingFocus && !busy) {
      $(pendingFocus).focus({ preventScroll: true });
      pendingFocus = null;
    }
    rendered();
  }
  $('retry-account').addEventListener('click', () => void action(refresh));
  for (const menu of [$('sync-menu'), $('account-session')]) {
    menu.addEventListener('toggle', () => {
      menu.querySelector('.header-popover').scrollTop = 0;
    });
    document.addEventListener('click', (event) => {
      if (menu.open && !menu.contains(event.target)) menu.open = false;
    });
    // Moving focus to anything outside (typing in the table, tabbing on) closes the menu, so
    // an open menu never stays over the page. A null target (file picker, window switch) keeps it.
    menu.addEventListener('focusout', (event) => {
      if (menu.open && event.relatedTarget && !menu.contains(event.relatedTarget))
        menu.open = false;
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !menu.open) return;
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    });
  }
  $('login-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void action(async () => {
      authActivity('working');
      try {
        const data = await request('/api/auth', {
          personal: false,
          body: {
            action: 'login',
            username: $('login-username').value,
            password: $('login-password').value,
          },
        });
        $('login-password').value = '';
        $('account-status').textContent = '';
        authActivity(data.user ? 'done' : 'error');
        applyIdentity(data.user);
        signalChange();
        if (data.user.mustChangePassword) pendingFocus = 'current-password';
      } catch (error) {
        authActivity('error');
        throw error;
      }
    });
  });
  $('logout').addEventListener(
    'click',
    () =>
      void action(async () => {
        const synced = await beforeSignOut();
        if (!confirm(t(synced ? 'logoutConfirm' : 'logoutUnsyncedConfirm'))) return;
        await request('/api/auth', { body: { action: 'logout' } });
        applyIdentity(null);
        $('password-form').dataset.open = '';
        $('password-form').reset();
        signalChange();
        toast(t('loggedOut'));
      }),
  );
  $('change-password').addEventListener('click', () => {
    $('account-session').open = false;
    $('password-form').dataset.open = '1';
    render();
    $('current-password').focus();
  });
  $('password-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void action(async () => {
      if ($('new-password').value !== $('confirm-password').value)
        throw new Error('INVALID_PASSWORD');
      const data = await request('/api/auth', {
        body: {
          action: 'changePassword',
          currentPassword: $('current-password').value,
          password: $('new-password').value,
        },
      });
      $('password-form').reset();
      $('password-form').dataset.open = '';
      applyIdentity(data.user);
      signalChange();
      toast(t('passwordChanged'));
    });
  });
  saveFuse = createSaveFuse($('save-report'), {
    context: () =>
      !user || !available || user.mustChangePassword
        ? null
        : { generation, owner: user.id, draft: current() },
    commit: (isCurrent) =>
      action(async () => {
        if (!isCurrent()) return false;
        const verified = await verifySave();
        if (!isCurrent()) return false;
        if (!verified) {
          toast(t('draftPending'));
          return false;
        }
        toast(t('saveVerified'));
        return true;
      }),
  });
  async function history() {
    if (!(await beforeRead())) toast(t('monitoringUnsynced'));
    const filter = $('history-plant').value;
    const data = await request(
      '/api/reports?page=' +
        page +
        '&plant=' +
        encodeURIComponent(filter) +
        '&kind=' +
        $('history-kind').value,
    );
    $('history-list').replaceChildren();
    for (const item of data.reports) {
      const row = node('li', '', 'history-row');
      const text = node(
        'span',
        item.plant +
          ' · ' +
          item.start_date +
          ' → ' +
          item.end_date +
          ' · ' +
          t('revision') +
          ' ' +
          item.revision +
          (item.autosaved
            ? ' · ' + t(item.complete ? 'historyAutosave' : 'historyIncomplete')
            : ''),
      );
      const button = node('button', t('openReport'), 'button secondary');
      button.addEventListener('click', () => void action(() => openReport(item.id)));
      row.append(text, button);
      $('history-list').append(row);
    }
    $('history-empty').hidden = data.reports.length > 0;
    $('history-previous').disabled = page === 0;
    hasMore = data.hasMore;
    $('history-next').disabled = !data.hasMore;
    $('history-page').textContent = String(page + 1);
  }
  async function openReport(id, revision) {
    const data = await request(
      '/api/reports?id=' +
        encodeURIComponent(id) +
        '&kind=' +
        $('history-kind').value +
        (revision ? '&revision=' + revision : ''),
    );
    selected = data;
    $('history-detail').hidden = false;
    $('history-revision').value = data.revision;
    $('history-revision').max = data.latestRevision;
    $('load-revision').disabled = data.checkpointRevision === 0;
    $('history-revision').disabled = data.checkpointRevision === 0;
    $('load-autosave').hidden = !data.hasAutosave;
    $('history-version').textContent = t('storedVersion', {
      version: data.snapshot.engineVersion,
      latest: data.latestRevision,
    });
    if (data.autosaved)
      $('history-version').textContent +=
        ' · ' + t(data.snapshot.complete ? 'historyAutosave' : 'historyIncomplete');
    $('history-snapshot').value = data.snapshot.output.reportText;
  }
  function openHistory() {
    if (busy || !user || user.mustChangePassword) return false;
    void action(async () => {
      page = 0;
      selected = null;
      $('history-detail').hidden = true;
      $('history-kind').value = periodKind(current());
      openPageView($('history-dialog'));
      opened('history');
      await history();
    });
    return true;
  }
  $('open-history').addEventListener('click', openHistory);
  $('history-kind').addEventListener(
    'change',
    () =>
      void action(async () => {
        page = 0;
        selected = null;
        $('history-detail').hidden = true;
        await history();
      }),
  );
  $('history-plant').addEventListener(
    'change',
    () =>
      void action(async () => {
        page = 0;
        await history();
      }),
  );
  $('history-previous').addEventListener(
    'click',
    () =>
      void action(async () => {
        page = Math.max(0, page - 1);
        await history();
      }),
  );
  $('history-next').addEventListener(
    'click',
    () =>
      void action(async () => {
        page++;
        await history();
      }),
  );
  $('load-revision').addEventListener(
    'click',
    () =>
      void action(async () => {
        if (selected) await openReport(selected.id, $('history-revision').value);
      }),
  );
  $('load-autosave').addEventListener(
    'click',
    () =>
      void action(async () => {
        if (selected) await openReport(selected.id);
      }),
  );
  $('use-history').addEventListener(
    'click',
    () =>
      void action(async () => {
        if (!selected || !confirm(t('loadReportConfirm'))) return;
        const source = selected.snapshot.draft;
        const draft = restoreDrafts(
          JSON.stringify({
            version: 4,
            drafts: {
              JRE: createDraft('JRE'),
              UNILAND: createDraft('UNILAND'),
              [source.plantKey]: source,
            },
          }),
          meterConfigLookup,
        )[source.plantKey];
        links[reportLinkKey(draft)] = {
          id: selected.id,
          revision: selected.latestRevision,
          startDate: draft.startDate,
          endDate: draft.endDate,
        };
        loadDraft(structuredClone(draft));
        $('history-dialog').close();
        toast(t('reportLoaded'));
      }),
  );
  async function users() {
    const data = await request('/api/users');
    $('users-list').replaceChildren();
    for (const item of data.users) {
      const row = node('li', '', 'history-row');
      row.append(
        node(
          'span',
          item.username +
            ' · ' +
            item.role +
            ' · ' +
            t(item.active ? 'userActive' : 'userDisabled'),
        ),
      );
      if (item.role !== 'admin') {
        const controls = node('div', '', 'account-buttons');
        const reset = node('button', t('resetPassword'), 'button secondary');
        reset.addEventListener(
          'click',
          () =>
            void action(async () => {
              if (!confirm(t('resetConfirm', { username: item.username }))) return;
              const result = await request('/api/users', {
                body: { action: 'resetPassword', id: item.id },
              });
              showTemporary(item.username, result.temporaryPassword);
              await users();
            }),
        );
        const toggle = node(
          'button',
          t(item.active ? 'disableUser' : 'enableUser'),
          'button secondary',
        );
        toggle.addEventListener(
          'click',
          () =>
            void action(async () => {
              if (!confirm(t('statusConfirm', { username: item.username }))) return;
              await request('/api/users', {
                body: { action: 'setActive', id: item.id, active: !item.active },
              });
              await users();
            }),
        );
        controls.append(reset, toggle);
        row.append(controls);
      }
      $('users-list').append(row);
    }
  }
  function showTemporary(name, password) {
    $('temporary-result').hidden = false;
    $('temporary-name').textContent = name;
    $('temporary-password').value = password;
  }
  function openUsers() {
    if (busy || !user || user.mustChangePassword || user.role !== 'admin') return false;
    void action(async () => {
      $('temporary-result').hidden = true;
      $('temporary-password').value = '';
      $('users-dialog').showModal();
      opened('accounts');
      await users();
    });
    return true;
  }
  $('open-users').addEventListener('click', openUsers);
  $('users-dialog').addEventListener('close', () => {
    $('temporary-password').value = '';
    $('temporary-result').hidden = true;
    // The menu item that opened it is hidden again, so the browser cannot return the focus.
    const focused = document.activeElement;
    if (focused === document.body || $('users-dialog').contains(focused))
      $('account-session').querySelector('summary').focus({ preventScroll: true });
  });
  $('create-user-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void action(async () => {
      const name = $('new-username').value;
      const result = await request('/api/users', { body: { action: 'create', username: name } });
      showTemporary(name, result.temporaryPassword);
      $('create-user-form').reset();
      await users();
    });
  });
  for (const button of document.querySelectorAll(
    '[data-close-dialog]:not([data-close-dialog="raw-template-dialog"])',
  ))
    button.addEventListener('click', () => $(button.dataset.closeDialog).close());
  window.addEventListener('storage', (event) => {
    if (event.key === eventKey) {
      applyIdentity(null);
      void refresh();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refresh();
  });
  return {
    start: refresh,
    openHistory,
    openUsers,
    isReady: () => ready,
    render,
    request,
    getUser: () => user,
    getLinks: () => structuredClone(links),
    setLinks: (value) => {
      links = value || {};
    },
  };
}
