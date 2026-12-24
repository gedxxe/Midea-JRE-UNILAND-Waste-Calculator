import { $ } from './dom.js';
import { t } from '../i18n/index.js';
import { APP_ROUTES, routeForPath } from '../routes.js';

// Smart Meter Reading, Graphs and Historian are pages of the workspace, not floating windows.
// They stay <dialog> elements, so routes, close events and focus handling keep working, but
// open without a modal layer: the header and tabs stay usable and the page uses the full
// width. Switching slides in the direction of the tab order. Presentation only: no data,
// storage or API access.
const ORDER = { reading: 0, 'iot-dialog': 1, 'graphs-dialog': 2, 'history-dialog': 3 };
const DISTANCE = 56;

let ready = false;
let current = 'reading';
let readingScroll = 0;

const surface = () => document.getElementById('application-surface');
const views = () => [...document.querySelectorAll('dialog.page-view[open]')];

function moving() {
  return (
    !matchMedia('(prefers-reduced-motion: reduce)').matches &&
    surface()?.dataset.panelMotion !== 'off' &&
    !document.hidden
  );
}

function slide(element, from) {
  if (!moving() || typeof element.animate !== 'function') return;
  element.animate(
    [
      { opacity: 0, transform: `translateX(${from}px)` },
      { opacity: 1, transform: 'none' },
    ],
    { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
}

function show(view) {
  const root = surface();
  if (!root) return;
  const main = root.querySelector('main.workspace');
  if (view === 'reading') delete root.dataset.view;
  else root.dataset.view = view;
  if (main) main.inert = view !== 'reading';
}

function returnToReading() {
  if (views().length || current === 'reading') return;
  current = 'reading';
  show('reading');
  scrollTo({ top: readingScroll, behavior: 'instant' });
  slide(surface().querySelector('main.workspace'), -DISTANCE);
}

function measureTabs() {
  const tabs = document.querySelector('.shell-tabs');
  const root = surface();
  if (!tabs || !root) return;
  const update = () => root.style.setProperty('--shell-tabs-h', tabs.offsetHeight + 'px');
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(tabs);
  update();
}

// Escape leaves a page like it closed a window before: a cancelable 'cancel' event first,
// so a page can keep its own Escape step (Graphs leaves full window before closing).
function escape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
  const [view] = views();
  if (!view) return;
  if (
    [...document.querySelectorAll('dialog[open]')].some((d) => !d.classList.contains('page-view'))
  )
    return;
  if (document.querySelector('.header-menu[open]')) return;
  const cancel = new Event('cancel', { cancelable: true });
  view.dispatchEvent(cancel);
  if (!cancel.defaultPrevented && view.open) view.close();
}

export function initPageViews() {
  if (ready) return;
  ready = true;
  for (const dialog of document.querySelectorAll('dialog.page-view'))
    // A replacing page opens before this one closes; only an empty stack returns to the report.
    dialog.addEventListener('close', () => queueMicrotask(returnToReading));
  document.addEventListener('keydown', escape);
  measureTabs();
}

export function openPageView(dialog) {
  initPageViews();
  if (dialog.open) return;
  const from = (ORDER[dialog.id] ?? 1) >= (ORDER[current] ?? 0) ? DISTANCE : -DISTANCE;
  if (current === 'reading') readingScroll = scrollY;
  current = dialog.id;
  show(dialog.id);
  dialog.show();
  scrollTo({ top: 0, behavior: 'instant' });
  slide(dialog, from);
}

let started = false;
export async function showBuildInfo() {
  const packed = document.querySelector('meta[name="app-build"]')?.content;
  let loaded;
  try {
    loaded = packed ? JSON.parse(packed) : null;
  } catch {
    loaded = null;
  }
  function display(info) {
    if (info?.schemaVersion !== 1 || !/^\d+\.\d+\.\d+(?:-alpha)?$/.test(info.version))
      throw new Error('Invalid build metadata');
    const commit = /^[a-f\d]{40}$/i.test(info.commit || '') ? info.commit.slice(0, 7) : 'unknown';
    $('app-version').textContent =
      'v' + info.version + ' · ' + commit + (info.dirty ? ' + local changes' : '');
    $('build-info').textContent = JSON.stringify(info, null, 2);
  }
  try {
    if (loaded) display(loaded);
  } catch {
    loaded = null;
  }
  async function check() {
    try {
      const response = await fetch('/build-info.json', {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('Build metadata unavailable');
      const latest = await response.json();
      if (!loaded) display(latest);
      else if (
        latest.schemaVersion === 1 &&
        latest.sourceHash &&
        latest.sourceHash !== loaded.sourceHash
      ) {
        $('update-notice').textContent = t('updateAvailable');
        $('update-notice').hidden = false;
      }
    } catch {
      if (!loaded) $('build-info').textContent = t('buildUnavailable');
    }
  }
  await check();
  if (!started) {
    started = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void check();
    });
    setInterval(() => {
      if (!document.hidden) void check();
    }, 60000);
  }
}

// Route presentation only; session and ownership checks remain in the APIs.
export function createNavigation({ getState, open }) {
  const reading = APP_ROUTES.find((route) => route.view === 'reading');
  let pending = routeForPath(location.pathname);
  let account = null;
  let token = crypto.randomUUID();
  let applying = false;
  let scheduled = false;
  let shownPath = null;
  let shownIdentity;
  let shownAccess = false;
  let needsOpen = null;
  // Set until a step back has arrived; holds the page that was opened meanwhile.
  let returning = null;
  const allowed = (route, user) => route && (!route.admin || user?.role === 'admin');
  const canEnter = (state) => state.ready && state.user && !state.user.mustChangePassword;
  function title(route) {
    document.title = t(route.title) + ' | Midea';
    const current = {
      reading: 'open-daily',
      iot: 'open-iot',
      monitoring: 'open-graphs',
      history: 'open-history',
    }[route.view];
    for (const item of $('cloud-actions').children) {
      if (item.id === current) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    }
    placeIndicator();
  }
  // The active tab underline slides to the current page.
  function placeIndicator() {
    const bar = $('cloud-actions');
    const item = bar.querySelector(':scope > [aria-current="page"]');
    if (!item || !item.offsetWidth) return;
    bar.style.setProperty('--indicator-x', item.offsetLeft + 'px');
    bar.style.setProperty('--indicator-w', item.offsetWidth + 'px');
    bar.dataset.indicator = 'on';
    // On narrow screens the tab strip scrolls; keep the current tab fully visible.
    if (bar.scrollWidth > bar.clientWidth) {
      const left = item.offsetLeft - 8;
      const right = item.offsetLeft + item.offsetWidth + 8 - bar.clientWidth;
      if (bar.scrollLeft > left) bar.scrollLeft = left;
      else if (bar.scrollLeft < right) bar.scrollLeft = right;
    }
  }
  function write(method, route, parent = null) {
    history[method + 'State']({ meterNavigation: token, parent }, '', route.path);
  }
  function apply() {
    const state = getState();
    if (!state.ready) return;
    if (account && account !== state.user?.id) {
      pending = null;
      token = crypto.randomUUID();
    }
    account = state.user?.id || null;
    let route = routeForPath(location.pathname);
    if (!canEnter(state)) {
      route = APP_ROUTES[0];
      if (location.pathname !== '/') write('replace', route);
    } else {
      if (!route || route.view === 'welcome') {
        route = allowed(pending, state.user) && pending.view !== 'welcome' ? pending : reading;
        pending = null;
        write('replace', route);
      } else if (!allowed(route, state.user)) {
        route = reading;
        write('replace', route);
      } else if (location.pathname !== route.path) write('replace', route);
      pending = null;
    }
    title(route);
    const access = !!canEnter(state);
    const changed =
      shownPath !== route.path || shownIdentity !== state.user?.id || shownAccess !== access;
    shownPath = route.path;
    shownIdentity = state.user?.id;
    shownAccess = access;
    if (changed) needsOpen = access && route.dialog ? route.path : null;
    applying = true;
    try {
      if (changed)
        for (const dialog of document.querySelectorAll('dialog[open]'))
          if (dialog.id !== route.dialog) dialog.close();
      if (needsOpen === route.path && route.dialog) {
        if (!$(route.dialog).open) open(route.view);
        if ($(route.dialog).open) needsOpen = null;
      }
    } finally {
      applying = false;
    }
  }
  function sync() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      apply();
    });
  }
  function opened(view) {
    if (applying) return;
    const state = getState();
    const route = APP_ROUTES.find((item) => item.view === view);
    if (!canEnter(state) || !allowed(route, state.user)) return;
    if (returning) {
      returning = route;
      return;
    }
    let previous = routeForPath(location.pathname);
    if (!previous || previous.view === 'welcome') {
      previous = reading;
      write('replace', reading);
    }
    if (previous.path !== route.path) write('push', route, previous.path);
    title(route);
    sync();
  }
  for (const route of APP_ROUTES.filter((item) => item.dialog))
    $(route.dialog).addEventListener('close', () => {
      if (returning || $(route.dialog).open || location.pathname !== route.path) return;
      const state = getState();
      if (!canEnter(state)) return sync();
      const parent = routeForPath(history.state?.parent);
      // Closing a page always returns to the report. Step back only when the report is the
      // entry right behind it; after switching pages, replace this entry with the report.
      if (
        history.state?.meterNavigation === token &&
        parent?.view === 'reading' &&
        allowed(parent, state.user)
      ) {
        returning = reading;
        history.back();
      } else {
        write('replace', reading);
        sync();
      }
    });
  window.addEventListener('popstate', () => {
    const route = returning;
    returning = null;
    if (route?.dialog && $(route.dialog).open) opened(route.view);
    sync();
  });
  const goToReading = (event) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (!canEnter(getState())) return;
    event.preventDefault();
    if (location.pathname !== reading.path) write('push', reading);
    sync();
  };
  document.querySelector('.brand').addEventListener('click', goToReading);
  // Decorative hover highlight that glides between items for mouse pointers only.
  const nav = $('cloud-actions');
  const glide = document.createElement('span');
  glide.className = 'nav-glide';
  glide.setAttribute('aria-hidden', 'true');
  nav.prepend(glide);
  const indicator = document.createElement('span');
  indicator.className = 'nav-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  nav.append(indicator);
  // Labels change width with the language and the viewport; keep the underline aligned.
  if (typeof ResizeObserver === 'function') {
    const resize = new ResizeObserver(placeIndicator);
    resize.observe(nav);
    for (const item of nav.querySelectorAll(':scope > :is(a, button)')) resize.observe(item);
  }
  nav.addEventListener('pointerover', (event) => {
    const item = event.pointerType === 'mouse' && event.target.closest('#cloud-actions > *');
    if (!item || item === glide) return;
    glide.style.setProperty('--glide-x', item.offsetLeft + 'px');
    glide.style.setProperty('--glide-y', item.offsetTop + 'px');
    glide.style.setProperty('--glide-w', item.offsetWidth + 'px');
    glide.style.setProperty('--glide-h', item.offsetHeight + 'px');
    if (nav.dataset.glide) return;
    // Appear in place on entry; glide only between items.
    void glide.offsetWidth;
    nav.dataset.glide = 'on';
  });
  nav.addEventListener('pointerleave', () => delete nav.dataset.glide);
  $('open-daily').addEventListener('click', goToReading);
  return { opened, sync };
}
