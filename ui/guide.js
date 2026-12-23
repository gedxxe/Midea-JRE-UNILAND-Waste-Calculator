import { node } from './dom.js';
import { getLanguage, LANGUAGES, t } from '../i18n/index.js';
import { guideMessages } from '../i18n/guide.js';
import { APP_ROUTES } from '../routes.js';

// A spotlight tour over the real workspace. Each step points at existing controls; the
// guide never clicks, types or changes them, and it has no access to readings, storage or
// APIs. tests/browser/guide.spec.js checks every target, so a layout change breaks a test
// instead of leaving the guide pointing at something that moved.
export const GUIDE_STEPS = [
  { id: 'Plant', targets: ['.recording-controls'] },
  { id: 'Dates', targets: ['#daily-period', '#work-period', '#combined-period'] },
  {
    id: 'Table',
    targets: [
      '#report-workspace .table-toolbar',
      '#meter-table thead',
      '#meter-table tbody:nth-of-type(-n+2)',
    ],
  },
  { id: 'Import', targets: ['#open-import'] },
  { id: 'Raw', targets: ['.raw-export-actions'] },
  {
    id: 'Utilities',
    targets: ['#gas-section .utility-section-heading', '#gas-fields > :first-child'],
  },
  { id: 'NextDay', targets: ['.bottom-actions'] },
  { id: 'Check', targets: ['#check-data', '.report-options'] },
  { id: 'Report', targets: ['#copy-report', '.copy-extra'] },
  { id: 'Save', targets: ['#sync-menu > summary', '#save-report'] },
  { id: 'Pages', targets: ['#cloud-actions'] },
];

const READING_PATH = APP_ROUTES.find((route) => route.view === 'reading').path;
const PAD = 6;
const GAP = 14;
const EDGE = 12;

const message = (key, values = {}) =>
  guideMessages[key][LANGUAGES.indexOf(getLanguage())].replace(/\{(\w+)\}/g, (_, k) => values[k]);

const visible = (el) => el.getClientRects().length > 0 && el.offsetWidth + el.offsetHeight > 0;

// Visible elements of a step, in document order. Hidden alternatives (Daily versus shift
// dates, the UNILAND page without Air Compressor) simply drop out.
export function guideTargets(step) {
  return step.targets
    .flatMap((selector) => [...document.querySelectorAll(selector)])
    .filter(visible);
}

function bounds(elements) {
  if (!elements.length) return null;
  let top = Infinity,
    left = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const el of elements) {
    const r = el.getBoundingClientRect();
    top = Math.min(top, r.top);
    left = Math.min(left, r.left);
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom);
  }
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}

const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));

export function createGuide() {
  let index = 0;
  let opener = null;
  let origin = null;
  let frame = 0;
  let settleUntil = 0;
  let quiet = 0;
  let lastY = 0;
  let pending = null;
  let beforeShow = null;
  let returning = null;
  let shown = false;
  let corrections = 0;
  const dialog = node('dialog', undefined, 'guide-dialog');
  dialog.id = 'guide-dialog';
  dialog.setAttribute('aria-labelledby', 'guide-title');
  dialog.setAttribute('aria-describedby', 'guide-description');
  const spot = node('div', undefined, 'guide-spot');
  spot.setAttribute('aria-hidden', 'true');
  const card = node('div', undefined, 'guide-card');
  const top = node('div', undefined, 'guide-top');
  const label = node('span', undefined, 'guide-eyebrow');
  const progress = node('span', undefined, 'guide-progress');
  progress.setAttribute('role', 'status');
  const close = node('button', '×', 'guide-close');
  close.type = 'button';
  const heading = node('div', undefined, 'guide-heading');
  heading.append(label, progress);
  top.append(heading, close);
  const body = node('div', undefined, 'guide-body');
  const title = node('h2');
  title.id = 'guide-title';
  title.tabIndex = -1;
  const points = node('ul', undefined, 'guide-points');
  points.id = 'guide-description';
  const missing = node('p', undefined, 'guide-missing');
  body.append(title, points, missing);
  const nav = node('div', undefined, 'guide-nav');
  const dots = node('div', undefined, 'guide-dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < GUIDE_STEPS.length; i++) dots.append(node('span'));
  const back = node('button', undefined, 'button secondary');
  back.id = 'guide-back';
  back.type = 'button';
  const next = node('button', undefined, 'button primary');
  next.id = 'guide-next';
  next.type = 'button';
  const buttons = node('div', undefined, 'guide-buttons');
  buttons.append(back, next);
  nav.append(dots, buttons);
  card.append(top, body, nav);
  dialog.append(spot, card);
  document.body.append(dialog);

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const still = () =>
    reduced.matches ||
    document.hidden ||
    Boolean(document.querySelector('[data-panel-motion="off"]'));
  const sheet = () => innerWidth < 640 || innerHeight < 520;
  const shellBar = () => document.querySelector('.shell-tabs');

  // The visible band the target must sit in: below a sticky tab bar (unless the target is
  // part of it) and above the bottom sheet on small screens. The bar is measured where it
  // sticks, not where it sits at the top of the page, because the page scrolls under it.
  function band(elements) {
    const bar = shellBar();
    const inBar = bar && elements.some((el) => bar.contains(el));
    let upper = EDGE;
    const style = bar && getComputedStyle(bar);
    if (bar && !inBar && style.position === 'sticky')
      upper = Math.max(upper, (parseFloat(style.top) || 0) + bar.offsetHeight + EDGE);
    const lower = innerHeight - EDGE - (sheet() ? card.offsetHeight + 8 : 0);
    return { upper, lower };
  }

  function reveal() {
    const elements = guideTargets(GUIDE_STEPS[index]);
    const r = bounds(elements);
    if (!r) return false;
    const { upper, lower } = band(elements);
    const room = lower - upper;
    // Leave space for the card under the target on wide screens when everything fits.
    const need =
      !sheet() && r.height + PAD + GAP + card.offsetHeight <= room
        ? r.height + PAD + GAP + card.offsetHeight
        : r.height + PAD;
    let delta = 0;
    if (r.top - PAD < upper) delta = r.top - PAD - upper;
    else if (r.top + need > lower) delta = Math.min(r.top - PAD - upper, r.top + need - lower);
    if (Math.abs(delta) <= 1) return false;
    scrollBy({ top: delta, behavior: still() ? 'instant' : 'smooth' });
    return true;
  }

  function place() {
    frame = 0;
    if (!dialog.open) return;
    const vw = innerWidth;
    const vh = innerHeight;
    const docked = sheet();
    dialog.dataset.layout = docked ? 'sheet' : 'float';
    const elements = guideTargets(GUIDE_STEPS[index]);
    const r = bounds(elements);
    missing.hidden = Boolean(r);
    dialog.dataset.target = r ? 'shown' : 'none';
    if (r) {
      // Clip to the viewport so a tall target never pushes the ring off screen.
      const x = clamp(r.left - PAD, 2, vw - 2);
      const y = clamp(r.top - PAD, 2, vh - 2);
      const w = Math.max(0, clamp(r.right + PAD, 2, vw - 2) - x);
      const h = Math.max(0, clamp(r.bottom + PAD, 2, vh - 2) - y);
      spot.style.transform = `translate(${x}px, ${y}px)`;
      spot.style.width = w + 'px';
      spot.style.height = h + 'px';
    }
    if (docked) {
      card.style.transform = '';
      // Near the end of the page the control cannot scroll above the sheet; then the sheet
      // moves to the top of the screen instead of covering it.
      const ch = card.offsetHeight;
      const covered = r && r.bottom + PAD > vh - ch - 8;
      const roomAbove = r && r.top - PAD >= ch + 16;
      if (covered && roomAbove) dialog.dataset.dock = 'top';
      else delete dialog.dataset.dock;
      return;
    }
    delete dialog.dataset.dock;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    let x = (vw - cw) / 2;
    let y = (vh - ch) / 2;
    if (r) {
      const s = {
        top: r.top - PAD,
        bottom: r.bottom + PAD,
        left: r.left - PAD,
        right: r.right + PAD,
      };
      const alignX = clamp(s.left, EDGE, vw - cw - EDGE);
      const alignY = clamp(s.top, EDGE, vh - ch - EDGE);
      if (s.bottom + GAP + ch <= vh - EDGE) [x, y] = [alignX, s.bottom + GAP];
      else if (s.top - GAP - ch >= EDGE) [x, y] = [alignX, s.top - GAP - ch];
      else if (s.right + GAP + cw <= vw - EDGE) [x, y] = [s.right + GAP, alignY];
      else if (s.left - GAP - cw >= EDGE) [x, y] = [s.left - GAP - cw, alignY];
      else [x, y] = [vw - cw - EDGE, vh - ch - EDGE];
    }
    card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  // Follows smooth scrolling, the page slide and late layout for a short time after each
  // step, then stops. Scroll and resize listeners keep it aligned afterwards.
  function track() {
    place();
    frame = 0;
    if (!dialog.open) return;
    // Follow until the page has stopped scrolling for a few frames (or a hard limit).
    quiet = scrollY === lastY ? quiet + 1 : 0;
    lastY = scrollY;
    if (quiet < 8 && performance.now() < settleUntil) {
      frame = requestAnimationFrame(track);
      return;
    }
    // Content above the target can change height while the page scrolls (the sticky results
    // column, lazy sections), so the first scroll may stop short. Check again a few times.
    if (corrections < 3 && reveal()) {
      corrections++;
      quiet = 0;
      settleUntil = performance.now() + 2500;
      frame = requestAnimationFrame(track);
    }
  }
  // While the page scrolls the ring follows it directly; easing would make it lag behind.
  function schedule() {
    dialog.dataset.following = '';
    if (!frame && dialog.open) frame = requestAnimationFrame(place);
  }

  function render() {
    const step = GUIDE_STEPS[index];
    label.textContent = message('guideLabel');
    progress.textContent = message('guideStep', { step: index + 1, total: GUIDE_STEPS.length });
    close.setAttribute('aria-label', t('close'));
    title.textContent = message(`guide${step.id}Title`);
    points.replaceChildren(
      ...message(`guide${step.id}Points`)
        .split('\n')
        .map((line) => node('li', line)),
    );
    missing.textContent = message('guideMissing');
    back.textContent = message('guideBack');
    back.disabled = index === 0;
    next.textContent = message(index === GUIDE_STEPS.length - 1 ? 'guideFinish' : 'guideNext');
    [...dots.children].forEach((dot, i) => dot.classList.toggle('current', i === index));
    dialog.dataset.step = step.id;
    dialog.dataset.motion = still() ? 'off' : 'on';
  }

  function go(to, focus = true) {
    index = to;
    render();
    body.scrollTop = 0;
    // Ease between steps only when the page stays put; the first step appears in place.
    if (reveal() || !shown) dialog.dataset.following = '';
    else delete dialog.dataset.following;
    shown = true;
    corrections = 0;
    place();
    quiet = 0;
    lastY = scrollY;
    settleUntil = performance.now() + 2500;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(track);
    if (focus) title.focus({ preventScroll: true });
  }

  function start() {
    pending = null;
    // Another dialog won the wait (or the account changed): do not stack on top of it.
    if (!opener || document.querySelector('dialog[open]:not(.page-view)')) {
      opener = null;
      return;
    }
    beforeShow?.();
    beforeShow = null;
    returning = null;
    // Return to the same content afterwards: the element in the middle of the screen keeps
    // its place even if something above it changes height meanwhile. A sticky element always
    // sits at the same screen position, so it cannot serve; then the scroll offset is used.
    let anchor = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (let el = anchor; el && el !== document.body; el = el.parentElement)
      if (['sticky', 'fixed'].includes(getComputedStyle(el).position)) anchor = null;
    origin = { y: scrollY, anchor, top: anchor?.getBoundingClientRect().top };
    render();
    dialog.showModal();
    addEventListener('scroll', schedule, { capture: true, passive: true });
    addEventListener('resize', schedule);
    go(0);
  }

  // A smooth scroll toward the last step may still be running, and the browser keeps
  // animating it after an instant scroll. Wait until the page is still, then return.
  function returnTo({ y, anchor, top }) {
    const token = (returning = {});
    const deadline = performance.now() + 1500;
    let last = NaN;
    let calm = 0;
    const check = () => {
      if (returning !== token || dialog.open) return;
      calm = scrollY === last ? calm + 1 : 0;
      last = scrollY;
      if (calm < 3 && performance.now() < deadline) {
        requestAnimationFrame(check);
        return;
      }
      returning = null;
      if (anchor?.isConnected && anchor.getClientRects().length)
        scrollBy({ top: anchor.getBoundingClientRect().top - top, behavior: 'instant' });
      else scrollTo({ top: y, behavior: 'instant' });
    };
    requestAnimationFrame(check);
  }

  function finish(restoreFocus = true) {
    // Remove the return target before closing on an identity change.
    const target = restoreFocus ? opener : null;
    opener = null;
    pending = null;
    beforeShow = null;
    cancelAnimationFrame(frame);
    frame = 0;
    removeEventListener('scroll', schedule, true);
    removeEventListener('resize', schedule);
    if (dialog.open) dialog.close();
    if (origin && restoreFocus) returnTo(origin);
    origin = null;
    shown = false;
    if (target?.isConnected && !target.closest('[hidden]') && !target.disabled)
      target.focus({ preventScroll: true });
  }

  close.addEventListener('click', () => finish());
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish();
  });
  dialog.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && ['s', 'Enter'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (event.key === 'ArrowRight' && index < GUIDE_STEPS.length - 1) {
      event.preventDefault();
      go(index + 1);
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      go(index - 1);
    }
    if (event.key === 'Tab') {
      const controls = [...dialog.querySelectorAll('button:not(:disabled)')];
      const first = controls[0],
        last = controls.at(-1),
        active = document.activeElement;
      if (!controls.includes(active) || (event.shiftKey ? active === first : active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
  });
  back.addEventListener('click', () => {
    if (index > 0) go(index - 1);
  });
  next.addEventListener('click', () => {
    if (index === GUIDE_STEPS.length - 1) finish();
    else go(index + 1);
  });
  reduced.addEventListener('change', () => {
    if (dialog.open) dialog.dataset.motion = still() ? 'off' : 'on';
  });

  return {
    // onShow runs once, right before the tour appears (it may be later than open() when a
    // page view has to close first).
    open(trigger, onShow) {
      if (pending || document.querySelector('dialog[open]:not(.page-view)')) return false;
      opener = trigger;
      beforeShow = onShow;
      index = 0;
      const views = [...document.querySelectorAll('dialog.page-view[open]')];
      if (!views.length) {
        start();
        return true;
      }
      // The tour runs on the Daily report. Leave Smart Meter Reading, Graphs or Historian the
      // way Back to Daily report does and wait until the route is back on the report: a route
      // change closes every open dialog, and it must not close the guide.
      const token = (pending = {});
      const deadline = performance.now() + 1500;
      const wait = () => {
        if (pending !== token) return;
        const settled =
          !document.querySelector('dialog.page-view[open]') && location.pathname === READING_PATH;
        if (settled || performance.now() > deadline)
          requestAnimationFrame(() => pending === token && start());
        else requestAnimationFrame(wait);
      };
      for (const view of views) view.close();
      requestAnimationFrame(wait);
      return true;
    },
    close: finish,
    translate() {
      if (!dialog.open) return;
      render();
      schedule();
    },
  };
}
