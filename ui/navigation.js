import { APP_ROUTES, routeForPath } from '../routes.js';
import { t } from '../i18n/index.js';
import { $ } from './dom.js';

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
      if ($(route.dialog).open || location.pathname !== route.path) return;
      const state = getState();
      if (!canEnter(state)) return sync();
      const parent = routeForPath(history.state?.parent);
      // Closing a page always returns to the report. Step back only when the report is the
      // entry right behind it; after switching pages, replace this entry with the report.
      if (
        history.state?.meterNavigation === token &&
        parent?.view === 'reading' &&
        allowed(parent, state.user)
      )
        history.back();
      else {
        write('replace', reading);
        sync();
      }
    });
  window.addEventListener('popstate', sync);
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
