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
