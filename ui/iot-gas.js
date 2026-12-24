import { node, svgNode } from './dom.js';
import { getLanguage, t } from '../i18n/index.js';
import { graphYAxis } from '../graph-schema.js';
import { formatNumber } from '../numbers.js';
import {
  IOT_GAS_HOUR_MS,
  IOT_GAS_LIVE_SECONDS,
  IOT_GAS_METRICS,
  IOT_GAS_RENEW_SECONDS,
  IOT_GAS_SILENT_CONTACT_SECONDS,
  formatIotReading,
} from '../iot-contract.js';
import { gaugeFraction, nextGaugeScale, retainGasSample } from '../iot-gauge.js';
import { addChartGradient, chartStats } from './graph-renderer.js';

const alarmLabels = {
  pressure_low: 'iotGasPressureLow',
  pressure_high: 'iotGasPressureHigh',
  flow_high: 'iotGasFlowHigh',
  link_lost: 'iotGasLinkLost',
};
const requestPath = '/api/iot-watch';
const watchRetrySeconds = (cadence, previous, error) =>
  Math.min(60, Math.max(cadence * 2, previous * 2, error.message === 'RATE_LIMITED' ? 15 : 0));

// Display text for one exact decimal string, at most three decimals.
function gasValue(value) {
  const negative = value.startsWith('-');
  const rounded = formatIotReading(negative ? value.slice(1) : value);
  return rounded === '-' ? value : negative && rounded !== '0' ? '-' + rounded : rounded;
}

export function iotGasMetric(readings, key) {
  const value = readings?.[key];
  if (typeof value !== 'string') return t('iotNotSent');
  return gasValue(value) + ' ' + IOT_GAS_METRICS[key][1];
}

let gaugeIds = 0;
let historyIds = 0;
const gaugeCalm = () =>
  document.hidden ||
  matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.getElementById('application-surface')?.dataset.panelMotion === 'off';
const decimals = (text) => (/^-?\d+(?:\.(\d+))?$/.exec(text)?.[1] || '').length;
// Standard-flow dial, modelled on the firmware OLED gauge: 0 to full scale, the needle stops
// at the ends and holds the last reading when stale. Full scale follows iot-gauge.js.
function flowGauge(scale) {
  const id = 'iot-gauge-' + ++gaugeIds;
  const element = node('div', undefined, 'iot-gauge');
  const arc = 'M 20 100 A 80 80 0 0 1 180 100';
  const dial = svgNode('svg', { viewBox: '0 0 200 118', class: 'iot-gauge-dial' });
  dial.setAttribute('aria-hidden', 'true');
  const gradient = svgNode('linearGradient', { id, x1: 0, x2: 1, y1: 0, y2: 0 });
  gradient.append(
    svgNode('stop', { offset: 0, 'stop-color': '#3c82e0' }),
    svgNode('stop', { offset: 1, 'stop-color': '#1f4fb0' }),
  );
  const defs = svgNode('defs');
  defs.append(gradient);
  dial.append(defs, svgNode('path', { d: arc, pathLength: 100, class: 'iot-gauge-track' }));
  const glow = svgNode('path', { d: arc, pathLength: 100, class: 'iot-gauge-glow' });
  const fill = svgNode('path', { d: arc, pathLength: 100, class: 'iot-gauge-fill' });
  fill.setAttribute('stroke', 'url(#' + id + ')');
  glow.setAttribute('stroke', 'url(#' + id + ')');
  dial.append(glow, fill);
  for (let i = 0; i <= 10; i++) {
    const angle = Math.PI * (1 + i / 10);
    const inner = i % 5 === 0 ? 58 : 62;
    dial.append(
      svgNode('line', {
        x1: (100 + 67 * Math.cos(angle)).toFixed(2),
        y1: (100 + 67 * Math.sin(angle)).toFixed(2),
        x2: (100 + inner * Math.cos(angle)).toFixed(2),
        y2: (100 + inner * Math.sin(angle)).toFixed(2),
        class: i % 5 === 0 ? 'iot-gauge-tick major' : 'iot-gauge-tick',
      }),
    );
  }
  // The tip dot rides the arc by rotating around the dial centre, in step with the fill.
  const tip = svgNode('g', { class: 'iot-gauge-tip' });
  tip.append(
    svgNode('circle', { cx: 100, cy: 20, r: 9, class: 'iot-gauge-halo' }),
    svgNode('circle', { cx: 100, cy: 20, r: 4.5, class: 'iot-gauge-dot' }),
  );
  dial.append(tip);
  const needle = svgNode('g', { class: 'iot-gauge-needle' });
  needle.append(
    svgNode('line', { x1: 100, y1: 100, x2: 100, y2: 40 }),
    svgNode('circle', { cx: 100, cy: 100, r: 6 }),
  );
  const low = svgNode('text', { x: 20, y: 115, 'text-anchor': 'middle' }, '0');
  const high = svgNode('text', { x: 180, y: 115, 'text-anchor': 'middle' });
  dial.append(needle, low, high);
  const reading = node('div', undefined, 'iot-gauge-reading');
  const value = node('strong', '--', 'iot-gauge-value');
  const range = node('p', undefined, 'iot-meta iot-gauge-range');
  const note = node('p', undefined, 'iot-meta iot-gauge-note');
  const unit = node('span', 'Nm³/h', 'iot-gauge-unit');
  const figure = node('p', undefined, 'iot-gauge-figure');
  figure.append(value, unit);
  reading.append(node('p', t('iotGasStandard'), 'iot-meta'), figure, range, note);
  element.append(dial, reading);
  let shownMax = NaN,
    shownNumber = NaN,
    frame = 0,
    sweepTimer = 0;
  function pose(fraction) {
    const turn = 'rotate(' + ((fraction - 0.5) * 180).toFixed(2) + 'deg)';
    needle.style.transform = turn;
    tip.style.transform = turn;
    fill.style.strokeDashoffset = String(100 - fraction * 100);
    glow.style.strokeDashoffset = fill.style.strokeDashoffset;
  }
  // Count the displayed number towards the exact reading; the last frame is the exact text.
  function count(text, animate) {
    cancelAnimationFrame(frame);
    const target = Number(text);
    const from = shownNumber;
    shownNumber = Number.isFinite(target) ? target : NaN;
    if (
      !animate ||
      gaugeCalm() ||
      !Number.isFinite(from) ||
      !Number.isFinite(target) ||
      from === target
    ) {
      if (value.textContent !== text) value.textContent = text;
      return;
    }
    const places = decimals(text);
    const started = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - started) / 650);
      if (k >= 1 || gaugeCalm()) {
        value.textContent = text;
        return;
      }
      const eased = 1 - (1 - k) ** 3;
      value.textContent = (from + (target - from) * eased).toFixed(places);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }
  function draw(fraction, max, state, text, noteText) {
    clearTimeout(sweepTimer);
    element.classList.remove('sweeping');
    element.dataset.state = state;
    pose(fraction);
    count(text, state === 'live' || state === 'range');
    if (note.textContent !== noteText) note.textContent = noteText;
    if (max !== shownMax) {
      // Replay the label animation only when the full scale actually changes.
      if (Number.isFinite(shownMax)) {
        element.classList.remove('rescaled');
        void element.offsetWidth;
        element.classList.add('rescaled');
      }
      shownMax = max;
      high.textContent = formatNumber(max);
      range.textContent = t('iotGaugeScale', { max: formatNumber(max) });
    }
  }
  const currentMax = () => scale.get()?.max ?? 50;
  // First live reading for a device in this view: sweep to full scale, then settle, like a
  // dashboard self-test. Purely visual; the exact value is drawn when the sweep ends.
  function sweep(then) {
    if (gaugeCalm()) return then();
    element.classList.add('sweeping');
    element.dataset.state = 'live';
    note.textContent = '';
    pose(1);
    sweepTimer = setTimeout(then, 620);
  }
  return {
    element,
    idle(noteKey) {
      draw(0, currentMax(), 'idle', '--', t(noteKey));
    },
    show(sample, state, gapMs) {
      const raw = sample?.readings?.standard_flow_nm3h;
      const number = typeof raw === 'string' ? Number(raw) : NaN;
      if (!Number.isFinite(number)) {
        draw(0, currentMax(), 'unknown', '--', t('iotGasWaiting'));
        return;
      }
      const first = !scale.get();
      if (first || state === 'live')
        scale.set(
          nextGaugeScale(
            scale.get(),
            { value: number, at: Date.parse(sample.received_at ?? sample.captured_at) },
            { gapMs },
          ),
        );
      const max = currentMax();
      if (state !== 'live') {
        draw(
          gaugeFraction(number, max),
          max,
          state,
          gasValue(raw),
          t(state === 'silent' ? 'iotGasSilentChip' : 'iotGasStaleChip'),
        );
        return;
      }
      const over = number > max;
      const settle = () => {
        if (first && !Number.isFinite(shownNumber)) shownNumber = 0;
        draw(
          gaugeFraction(number, max),
          max,
          over || number < 0 ? 'range' : 'live',
          gasValue(raw),
          over ? t('iotGaugeOver') : number < 0 ? t('iotGaugeUnder') : '',
        );
      };
      if (first) sweep(settle);
      else if (gaugeCalm() || !element.classList.contains('sweeping')) settle();
    },
  };
}

const historyRefreshMs = 60000;
const rangeLabel = (hours) =>
  hours < 48
    ? t('iotGasRangeHours', { count: hours })
    : t('iotGasRangeDays', { count: hours / 24 });

function wib(options) {
  return new Intl.DateTimeFormat(getLanguage(), {
    timeZone: 'Asia/Jakarta',
    hourCycle: 'h23',
    ...options,
  });
}

function exactVolume(value) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

function hourlyRecords(data) {
  const start = Date.parse(data.start);
  const checkpoints = new Map(
    data.checkpoints.map(({ hour, standard_volume_nm3 }) => [
      Date.parse(hour),
      standard_volume_nm3,
    ]),
  );
  const wrap = node('div', null, 'iot-scroll iot-gas-records');
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', t('iotGasRecords'));
  const table = node('table', null, 'iot-table');
  const head = table.createTHead().insertRow();
  for (const [key, unit] of [
    ['iotGasRange', ''],
    ['iotGasStart', ' Nm³'],
    ['iotGasEnd', ' Nm³'],
    ['iotGasUsage', ' Nm³'],
    ['iotGasStatus', ''],
  ]) {
    const th = node('th', t(key) + unit);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  const dates = wib({ day: 'numeric', month: 'short' });
  const times = wib({ hour: '2-digit', minute: '2-digit' });
  const spansDays = dates.format(start) !== dates.format(start + data.hours * IOT_GAS_HOUR_MS);
  for (let i = data.consumption_nm3.length - 1; i >= 0; i--) {
    const from = start + i * IOT_GAS_HOUR_MS;
    const to = from + IOT_GAS_HOUR_MS;
    const before = checkpoints.get(from);
    const after = checkpoints.get(to);
    const value = data.consumption_nm3[i];
    const status =
      value == null
        ? t('iotGasGap')
        : after != null && before != null && exactVolume(after) < exactVolume(before)
          ? t('iotGasRollover')
          : '';
    const row = body.insertRow();
    const period = row.insertCell();
    if (spansDays) period.append(node('span', dates.format(from) + ' · ', 'iot-meta'));
    period.append(times.format(from) + '–' + times.format(to));
    for (const text of [before, after, value]) row.insertCell().textContent = text ?? '–';
    row.insertCell().textContent = status;
  }
  wrap.append(table);
  return data.hours > 24
    ? [node('p', t('iotGasRecordCount', { count: data.hours }), 'iot-meta iot-gas-caption'), wrap]
    : [wrap];
}

function hourlyTotal(values) {
  let total = 0n;
  let count = 0;
  for (const value of values) {
    if (value === null) continue;
    total += exactVolume(value);
    count++;
  }
  if (!count) return t('iotGasNoHistory');
  const fraction = String(total % 1000000n)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return t('iotGasMeasuredTotal', {
    total: String(total / 1000000n) + (fraction ? '.' + fraction : ''),
  });
}

function historyChart(data, kind, hours, width) {
  const hourly = kind === 'hours';
  const trendStep = data.interval_seconds * 1000;
  const step = hourly ? IOT_GAS_HOUR_MS : trendStep;
  // Trend windows can start between scheduled five-minute ticks.
  const start = Math.ceil(Date.parse(data.start) / step) * step;
  const byTime = new Map(
    data.points?.map((point) => [Date.parse(point.at), point.standard_flow_nm3h]),
  );
  const values = hourly
    ? data.consumption_nm3
    : Array.from(
        { length: Math.ceil((Date.parse(data.end) - start) / step) },
        (_, index) => byTime.get(start + index * step) ?? null,
      );
  const unit = hourly ? 'Nm³' : 'Nm³/h';
  const recorded = values.filter((value) => value !== null);
  const max = hourly
    ? null
    : recorded.reduce(
        (peak, value) => (peak === null || Number(value) > Number(peak) ? value : peak),
        null,
      );
  const summary = hourly
    ? hourlyTotal(values)
    : max === null
      ? t('iotGasNoHistory')
      : t('iotGasPeak', { peak: max, count: recorded.length });
  const label =
    t(hourly ? 'iotGasHourly' : 'iotGasTrend') + ' · ' + rangeLabel(hours) + ' · WIB · ' + summary;
  const axis = graphYAxis(recorded.map(Number));
  const left = 49,
    right = width - 17,
    top = 29,
    bottom = 148;
  const spacing = (right - left) / Math.max(1, values.length);
  const x = (index) => left + (index + 0.5) * spacing;
  const y = (value) => bottom - ((bottom - top) * Number(value)) / axis.max;
  const chart = svgNode('svg', {
    viewBox: '0 0 ' + width + ' 178',
    role: 'img',
    'aria-label': label,
  });
  chart.append(svgNode('text', { x: right, y: 16, 'text-anchor': 'end' }, unit + ' · WIB'));
  for (const tick of axis.ticks) {
    const py = y(tick);
    chart.append(
      svgNode('line', { x1: left, x2: right, y1: py, y2: py, class: 'iot-gas-grid' }),
      svgNode(
        'text',
        { x: left - 7, y: py + 4, 'text-anchor': 'end' },
        tick >= 1e5 || (tick > 0 && tick < 0.001) ? tick.toExponential(1) : formatNumber(tick),
      ),
    );
  }
  const clock = wib({ hour: '2-digit', minute: '2-digit' });
  const dates = wib({ day: 'numeric', month: 'short' });
  const exactTime = wib({ dateStyle: 'medium', timeStyle: 'short' });
  const labels = Math.max(3, Math.floor((right - left) / 75));
  const labelHours =
    (hours <= 24 ? [1, 2, 3, 4, 6, 8, 12] : [24, 48, 72, 96, 168]).find(
      (stride) => hours / stride <= labels,
    ) || hours;
  const labelMs = labelHours * IOT_GAS_HOUR_MS;
  const offset = 7 * IOT_GAS_HOUR_MS;
  for (
    let time = Math.ceil((start + offset) / labelMs) * labelMs - offset;
    time < start + values.length * step;
    time += labelMs
  ) {
    const position = x((time - start) / step);
    if (position > right - 16) break;
    chart.append(
      svgNode(
        'text',
        { x: position, y: 169, 'text-anchor': 'middle' },
        hours > 24 ? dates.format(time) : clock.format(time),
      ),
    );
  }
  let path = '';
  let areaPath = '';
  let segmentStart = 0;
  values.forEach((value, i) => {
    if (hourly) {
      const bar = svgNode('g', { 'data-nm3': value ?? 'gap' });
      if (value !== null) {
        const height = Math.max(1, bottom - y(value));
        bar.append(
          svgNode('rect', {
            x: x(i) - spacing * 0.37,
            y: bottom - height,
            width: spacing * 0.74,
            height,
            class: 'iot-gas-bar',
          }),
        );
      }
      chart.append(bar);
    } else if (value !== null) {
      const adjacent = i > 0 && values[i - 1] !== null;
      const point = (adjacent ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(value).toFixed(2);
      path += point;
      if (!adjacent) segmentStart = i;
      if (adjacent || values[i + 1] != null) areaPath += point;
      if (adjacent && values[i + 1] == null)
        areaPath += `L${x(i).toFixed(2)} ${bottom}H${x(segmentStart).toFixed(2)}Z`;
      if (!adjacent && values[i + 1] == null)
        chart.append(svgNode('circle', { cx: x(i), cy: y(value), r: 2.5, class: 'iot-gas-bar' }));
    }
  });
  if (areaPath) {
    const defs = svgNode('defs');
    const fill = addChartGradient(defs, 'iot-trend-' + ++historyIds, '#245abe', top, bottom);
    chart.append(defs, svgNode('path', { d: areaPath, fill, 'aria-hidden': 'true' }));
  }
  if (path) chart.append(svgNode('path', { d: path, class: 'iot-gas-trend-line' }));
  const cursor = svgNode('line', {
    y1: top,
    y2: bottom,
    class: 'iot-gas-cursor',
    visibility: 'hidden',
  });
  chart.append(cursor);
  const hit = svgNode('rect', {
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    fill: 'transparent',
  });
  chart.append(hit);
  const tip = node('p', summary, 'iot-gas-tooltip');
  tip.setAttribute('aria-live', 'polite');
  function show(index) {
    const value = values[index];
    const time = start + index * step;
    cursor.setAttribute('x1', x(index));
    cursor.setAttribute('x2', x(index));
    cursor.setAttribute('visibility', 'visible');
    tip.textContent =
      exactTime.format(time) +
      (hourly ? '–' + clock.format(time + step) : '') +
      ' WIB · ' +
      (value === null ? t('iotGasGap') : value + ' ' + unit);
  }
  if (values.length) {
    let index = values.findLastIndex((value) => value !== null);
    index = Math.max(0, index);
    chart.setAttribute('tabindex', '0');
    chart.dataset.iotFocus = 'gas-' + kind + '-chart';
    chart.addEventListener('focus', () => show(index));
    chart.addEventListener('keydown', (event) => {
      const change = {
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
        Home: 0,
        End: values.length - 1,
      }[event.key];
      if (change === undefined) return;
      event.preventDefault();
      index = Math.max(0, Math.min(values.length - 1, change));
      show(index);
    });
    function point(event) {
      const rect = hit.getBoundingClientRect();
      index = Math.max(
        0,
        Math.min(
          values.length - 1,
          Math.floor(((event.clientX - rect.left) / rect.width) * values.length),
        ),
      );
      show(index);
    }
    hit.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'mouse') point(event);
    });
    hit.addEventListener('click', point);
  }
  return [
    chart,
    tip,
    chartStats([{ color: hourly ? 'var(--teal)' : '#245abe', values: recorded }]),
  ];
}

function rangeSection(kind, values, selection, change) {
  const title = t(kind === 'hours' ? 'iotGasHourly' : 'iotGasTrend');
  const section = node('section', null, 'iot-gas-section');
  const heading = node('div', null, 'iot-live-heading');
  const controls = node('div', null, 'graph-view-switch iot-gas-ranges');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', title);
  const chart = node('div', null, 'iot-gas-chart');
  for (const hours of values) {
    const button = node('button', rangeLabel(hours));
    button.type = 'button';
    button.dataset.iotFocus = 'gas-' + kind + '-' + hours;
    button.setAttribute('aria-pressed', String(hours === selection[kind]));
    controls.append(button);
    button.addEventListener('click', () => {
      if (selection[kind] === hours || controls.getAttribute('aria-disabled') === 'true') return;
      controls.querySelector('[aria-pressed="true"]').setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      selection[kind] = hours;
      change();
    });
  }
  heading.append(node('h3', title), controls);
  section.append(heading, chart);
  return { section, chart, controls };
}

export function createIotGasView({ request, canRun, getUser }) {
  const panels = new Map();
  const scales = new Map();
  const selections = new Map();
  const cache = new Map();
  const renewAt = new Map();
  const observations = new Map();

  function stop() {
    for (const panel of panels.values()) {
      panel.session?.abort();
      panel.session = null;
      if (document.hidden) panel.paintAge?.();
      else panel.gauge.idle('iotGasWaiting');
    }
  }

  function clear({ endDialog = false, resetAccount = false } = {}) {
    stop();
    panels.clear();
    if (endDialog) {
      selections.clear();
      cache.clear();
    }
    if (resetAccount) {
      scales.clear();
      renewAt.clear();
      observations.clear();
    }
  }

  function mountHistory(panel, kind, signal, userId) {
    const { chart, controls } = panel[kind];
    let controller, timer, frame, data, width;
    const readWidth = () => Math.max(240, chart.clientWidth);
    function draw(next) {
      const nextWidth = readWidth();
      if (data === next && width === nextWidth) return;
      const empty = kind === 'hours' && next.consumption_nm3.every((value) => value === null);
      const unavailable = kind === 'trend' && next.ready === false;
      if (kind === 'trend') controls.setAttribute('aria-disabled', String(unavailable));
      if (kind === 'hours' && data !== next) {
        panel.records.hidden = empty;
        panel.rows.replaceChildren(...(empty ? [] : hourlyRecords(next)));
      }
      data = next;
      width = nextWidth;
      if (empty || unavailable) {
        const notice = empty ? 'iotGasNoHourlyRecords' : 'iotGasTrendNotReady';
        chart.replaceChildren(node('p', t(notice), 'iot-gas-notice'));
        return;
      }
      const focused = chart.matches(':focus-within');
      chart.replaceChildren(...historyChart(next, kind, panel.selection[kind], width));
      if (focused) chart.firstElementChild.focus({ preventScroll: true });
    }
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (data) draw(data);
      });
    });
    resize.observe(chart);
    const available = () => !signal.aborted && canRun() && getUser()?.id === userId;
    function schedule(delay) {
      timer = setTimeout(() => void load(true), delay);
    }
    async function load(force = false) {
      if (!available()) return;
      clearTimeout(timer);
      controller?.abort();
      const hours = panel.selection[kind];
      const key = panel.device.device_id + ':' + kind + ':' + hours;
      const saved = cache.get(key);
      if (saved) draw(saved.data);
      else {
        data = null;
        chart.replaceChildren(node('p', t('iotLoading'), 'iot-gas-notice'));
        if (kind === 'hours') panel.records.hidden = true;
      }
      const remaining = saved && historyRefreshMs - (performance.now() - saved.at);
      if (!force && remaining > 0) {
        schedule(remaining);
        return;
      }
      const attempt = (controller = new AbortController());
      const started = performance.now();
      const current = () => available() && !attempt.signal.aborted;
      try {
        const result = await request(panel.url + '&' + kind + '=' + hours, {
          signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(10000)]),
        });
        if (!current()) return;
        // Reuse unchanged history to preserve chart and table interaction.
        const snapshot = JSON.stringify(result);
        const next = snapshot === saved?.snapshot ? saved.data : result;
        cache.set(key, { data: next, snapshot, at: performance.now() });
        draw(next);
      } catch {
        if (current() && !saved)
          chart.replaceChildren(node('p', t('iotLoadFailed'), 'iot-gas-notice'));
      } finally {
        if (current()) schedule(historyRefreshMs - (performance.now() - started));
      }
    }
    signal.addEventListener(
      'abort',
      () => {
        controller?.abort();
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        resize.disconnect();
      },
      { once: true },
    );
    panel[kind].reload = () => void load(true);
    void load();
  }

  function mounted() {
    if (!canRun()) return;
    const userId = getUser()?.id;
    for (const panel of panels.values()) {
      if (panel.session || !panel.ready || panel.device.archived_at) continue;
      const controller = (panel.session = new AbortController());
      mountHistory(panel, 'hours', controller.signal, userId);
      mountHistory(panel, 'trend', controller.signal, userId);
      if (panel.device.active) mountLive(panel, controller.signal, userId);
    }
  }

  function mountLive(panel, panelSignal, userId) {
    const { device, live, url } = panel;
    const controller = new AbortController();
    const signal = AbortSignal.any([panelSignal, controller.signal]);
    const current = () => !signal.aborted && canRun() && getUser()?.id === userId;
    let renewTimer, pollTimer, ageTimer;
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(renewTimer);
        clearTimeout(pollTimer);
        clearInterval(ageTimer);
      },
      { once: true },
    );
    function unavailable(error) {
      if (!current() || error.message !== 'NOT_FOUND') return false;
      controller.abort();
      panel.paintAge = null;
      live.replaceChildren();
      panel.gauge.idle('iotGaugeInactive');
      return true;
    }
    const metrics = node('dl', undefined, 'iot-gas-metrics');
    const cells = ['actual_flow_m3h', 'pressure_kpa', 'temperature_c', 'standard_volume_nm3'].map(
      (key) => {
        const value = node('span', t('iotNotSent'));
        const unit = node('span', IOT_GAS_METRICS[key][1], 'iot-gas-unit');
        unit.hidden = true;
        const reading = node('dd');
        reading.append(value, ' ', unit);
        const metric = node('div');
        metric.append(node('dt', t(IOT_GAS_METRICS[key][0])), reading);
        metrics.append(metric);
        return [key, value, unit];
      },
    );
    const heading = node('div', undefined, 'iot-live-heading');
    const badge = node('span', t('iotGasWaitingChip'), 'iot-presence');
    const age = node('p', t('iotGasWaiting'), 'iot-meta');
    const alarms = node('div', undefined, 'iot-gas-alarms');
    heading.append(node('h3', t('iotGasLive')), badge);
    live.replaceChildren(heading, metrics, age, alarms);
    const observation = observations.get(device.device_id) || { interval: IOT_GAS_LIVE_SECONDS };
    let renewBackoff = 0;
    let pollBackoff = 0;
    function paintAge() {
      const { sample, serverTime, contact, clockStart, interval } = observation;
      // Age from the server receipt time: a device clock a few seconds off must not make a
      // fresh sample look stale. Fall back to the device time for older responses.
      const received = Date.parse(sample?.received_at ?? sample?.captured_at);
      const elapsed = Math.max(0, (serverTime + performance.now() - clockStart - received) / 1000);
      const stale = elapsed > 3 * interval + 5;
      const now = serverTime + performance.now() - clockStart;
      const silent = stale && now - contact < IOT_GAS_SILENT_CONTACT_SECONDS * 1000;
      const hasAge = Number.isFinite(elapsed);
      const state = !hasAge ? 'unknown' : silent ? 'silent' : stale ? 'stale' : 'live';
      if (badge.dataset.state !== state) {
        badge.dataset.state = state;
        badge.textContent = t(
          {
            unknown: 'iotGasWaitingChip',
            silent: 'iotGasSilentChip',
            stale: 'iotGasStaleChip',
            live: 'iotGasLiveChip',
          }[state],
        );
      }
      age.textContent = hasAge
        ? t(silent ? 'iotGasMeterSilent' : stale ? 'iotGasHeldAge' : 'iotGasAge', {
            age: Math.floor(elapsed),
          })
        : t('iotGasWaiting');
      age.dataset.stale = String(stale);
      live.toggleAttribute('data-held', stale);
      panel.gauge.show(sample, state, (3 * interval + 5) * 1000);
    }
    panel.paintAge = paintAge;
    function paint() {
      paintAge();
      const { sample } = observation;
      for (const [key, value, unit] of cells) {
        const raw = sample?.readings?.[key];
        unit.hidden = typeof raw !== 'string';
        value.textContent = unit.hidden ? t('iotNotSent') : gasValue(raw);
        value.title = value.textContent;
      }
      const labels = (sample?.alarms || []).filter((alarm) => Object.hasOwn(alarmLabels, alarm));
      alarms.replaceChildren(
        ...labels.map((alarm) => node('span', t(alarmLabels[alarm]), 'iot-presence iot-gas-alarm')),
      );
    }
    const renewMs = IOT_GAS_RENEW_SECONDS * 1000;
    const remaining = () => Math.max(0, (renewAt.get(device.device_id) ?? 0) - performance.now());
    async function renew() {
      if (!current()) return;
      const delay = remaining();
      if (delay > 0) {
        renewTimer = setTimeout(renew, delay);
        return;
      }
      renewAt.set(device.device_id, performance.now() + renewMs);
      try {
        await request(requestPath, {
          body: { device_id: device.device_id },
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        renewBackoff = 0;
      } catch (error) {
        if (!unavailable(error) && current()) {
          renewBackoff = watchRetrySeconds(IOT_GAS_RENEW_SECONDS, renewBackoff, error);
          renewAt.set(device.device_id, performance.now() + renewBackoff * 1000);
        }
      } finally {
        if (current()) renewTimer = setTimeout(renew, remaining());
      }
    }
    async function poll() {
      if (!current()) return;
      const started = performance.now();
      try {
        const result = await request(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
        if (!current()) return;
        observation.sample = retainGasSample(observation.sample, result.latest);
        observation.serverTime = Date.parse(result.server_time);
        observation.contact = Date.parse(result.contact_at);
        observation.clockStart = performance.now();
        if (observation.sample) observations.set(device.device_id, observation);
        if (
          Number.isInteger(result.live_interval_seconds) &&
          result.live_interval_seconds >= 1 &&
          result.live_interval_seconds <= 10
        )
          observation.interval = result.live_interval_seconds;
        pollBackoff = 0;
      } catch (error) {
        if (!unavailable(error))
          pollBackoff = watchRetrySeconds(IOT_GAS_LIVE_SECONDS, pollBackoff, error);
      } finally {
        if (current()) {
          paint();
          pollTimer = setTimeout(
            poll,
            pollBackoff
              ? pollBackoff * 1000
              : IOT_GAS_LIVE_SECONDS * 1000 - (performance.now() - started),
          );
        }
      }
    }
    paint();
    void renew();
    void poll();
    ageTimer = setInterval(() => {
      if (current()) paintAge();
    }, 1000);
  }

  function add(card, device, ready) {
    const id = device.device_id;
    const selection = selections.get(id) || { hours: 24, trend: 6 };
    selections.set(id, selection);
    const details = node('div', null, 'iot-gas-details');
    const live = node('div', null, 'iot-gas-live');
    const liveArea = node('div', null, 'iot-gas-live-area');
    const gauge = flowGauge({ get: () => scales.get(id), set: (state) => scales.set(id, state) });
    gauge.idle(device.active ? 'iotGasWaiting' : 'iotGaugeInactive');
    liveArea.append(gauge.element, live);
    details.append(liveArea);
    const hours = rangeSection('hours', [24, 168, 336], selection, () => hours.reload?.());
    const trend = rangeSection('trend', [6, 24, 168, 336], selection, () => trend.reload?.());
    const records = node('section', null, 'iot-gas-section');
    records.hidden = true;
    const rows = node('div');
    records.append(node('h3', t('iotGasRecords')), rows);
    if (ready && !device.archived_at) details.append(hours.section, trend.section, records);
    card.querySelector('.iot-card-heading').after(details);
    panels.set(id, {
      device,
      ready,
      selection,
      live,
      gauge,
      hours,
      trend,
      records,
      rows,
      url: requestPath + '?device_id=' + encodeURIComponent(id),
    });
  }
  return { add, clear, mounted, stop };
}
