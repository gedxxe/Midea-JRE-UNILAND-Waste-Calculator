import { node, svgNode } from './dom.js';
import { getLanguage, t } from '../i18n/index.js';
import { graphYAxis } from '../graph-axis.js';
import { formatNumber } from '../numbers.js';
import {
  IOT_GAS_HOUR_MS,
  IOT_GAS_LIVE_SECONDS,
  IOT_GAS_METRICS,
  IOT_GAS_RENEW_SECONDS,
  IOT_GAS_SILENT_CONTACT_SECONDS,
  formatIotReading,
} from '../iot-contract.js';
import { gaugeFraction, nextGaugeScale } from '../iot-gauge.js';

const alarmLabels = {
  pressure_low: 'iotGasPressureLow',
  pressure_high: 'iotGasPressureHigh',
  flow_high: 'iotGasFlowHigh',
  link_lost: 'iotGasLinkLost',
};
const wibDay = (value) => new Date(value + 7 * IOT_GAS_HOUR_MS).toISOString().slice(0, 10);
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
const gaugeCalm = () =>
  document.hidden ||
  matchMedia('(prefers-reduced-motion: reduce)').matches ||
  document.getElementById('application-surface')?.dataset.panelMotion === 'off';
const decimals = (text) => (/^-?\d+(?:\.(\d+))?$/.exec(text)?.[1] || '').length;
// Standard-flow dial, modelled on the firmware OLED gauge: 0 to full scale, the needle stops
// at the ends and clears when the reading is stale. Full scale follows iot-gauge.js.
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
  function count(text) {
    cancelAnimationFrame(frame);
    const target = Number(text);
    const from = shownNumber;
    shownNumber = Number.isFinite(target) ? target : NaN;
    if (gaugeCalm() || !Number.isFinite(from) || !Number.isFinite(target) || from === target) {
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
    count(text);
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
    idle(noteKey = 'iotGaugeIdle') {
      draw(0, currentMax(), 'idle', '--', t(noteKey));
    },
    // state is live, stale, silent or unknown from the live panel. A reading that is not
    // live clears the number and needle like the firmware; the full scale is kept.
    show(sample, state, gapMs) {
      const raw = sample?.readings?.standard_flow_nm3h;
      const number = typeof raw === 'string' ? Number(raw) : NaN;
      if (state !== 'live' || !Number.isFinite(number)) {
        const waiting = state === 'unknown' || !sample || !Number.isFinite(number);
        draw(
          0,
          currentMax(),
          waiting ? 'unknown' : state,
          '--',
          t(
            waiting ? 'iotGasWaiting' : state === 'silent' ? 'iotGasSilentChip' : 'iotGasStaleChip',
          ),
        );
        return;
      }
      const first = !scale.get();
      const next = nextGaugeScale(
        scale.get(),
        { value: number, at: Date.parse(sample.captured_at) },
        { gapMs },
      );
      scale.set(next);
      const max = next?.max ?? currentMax();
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
      if (first && !element.classList.contains('sweeping')) sweep(settle);
      else if (!element.classList.contains('sweeping')) settle();
    },
  };
}

function hourlyChart(data) {
  const values = data.consumption_nm3;
  const start = Date.parse(data.start);
  const dayTime = new Intl.DateTimeFormat(getLanguage(), {
    timeZone: 'Asia/Jakarta',
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  });
  const hourTime = new Intl.DateTimeFormat(getLanguage(), {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const axis = graphYAxis(values);
  const left = 82,
    bottom = 147,
    step = 21;
  const chart = svgNode('svg', {
    viewBox: '0 0 600 180',
    width: 600,
    height: 180,
    role: 'img',
    'aria-label': t('iotGasHourly') + ' · WIB · Nm³',
  });
  const desc = svgNode('desc');
  chart.append(desc, svgNode('text', { x: 7, y: 13 }, 'Nm³'));
  const y = (value) => bottom - 125 * (value / axis.max);
  for (const tick of axis.ticks) {
    const py = y(tick);
    chart.append(
      svgNode('line', { x1: left, x2: left + 24 * step, y1: py, y2: py, class: 'iot-gas-grid' }),
      svgNode(
        'text',
        { x: left - 8, y: py + 4, 'text-anchor': 'end' },
        tick >= 1e6 || (tick > 0 && tick < 0.001) ? tick.toExponential(2) : formatNumber(tick),
      ),
    );
  }
  const descriptions = [];
  values.forEach((value, i) => {
    const time = start + i * IOT_GAS_HOUR_MS;
    const x = left + i * step;
    const label =
      dayTime.format(time) +
      ' WIB · ' +
      (value === null ? t('iotGasGap') : formatNumber(value) + ' Nm³');
    descriptions.push(label);
    const bar = svgNode('g', { 'data-nm3': value ?? 'gap' });
    bar.append(svgNode('title', {}, label));
    if (value !== null) {
      const height = Math.max(1, bottom - y(value));
      bar.append(
        svgNode('rect', { x: x + 3, y: bottom - height, width: 15, height, class: 'iot-gas-bar' }),
      );
    }
    // Transparent target keeps gaps and measured zero inspectable with a pointer.
    bar.append(
      svgNode('rect', { x, y: 17, width: step, height: bottom - 17, fill: 'transparent' }),
    );
    chart.append(bar);
    if (i % 3 === 0)
      chart.append(
        svgNode(
          'text',
          { x: x + step / 2, y: 166, 'text-anchor': 'middle' },
          hourTime.format(time),
        ),
      );
  });
  desc.textContent = descriptions.join('. ');
  return chart;
}

export function createIotGasView({ request, canRun, getUser }) {
  let openedId = null;
  let selection = null;
  let active;
  const panels = new Map();
  // Full-scale state per device survives card refreshes; cleared with the account view.
  const scales = new Map();
  function stop() {
    if (!active) return;
    active.controller.abort();
    clearTimeout(active.renewTimer);
    clearTimeout(active.pollTimer);
    clearInterval(active.ageTimer);
    active.chartController?.abort();
    active.panel.live.replaceChildren();
    active.panel.gauge.idle(active.panel.device.active ? 'iotGaugeIdle' : 'iotGaugeInactive');
    active = null;
  }
  function clear(resetSelection = false) {
    const panel = panels.get(openedId);
    if (panel) selection = { range: panel.range.value, day: panel.day.value };
    stop();
    panels.clear();
    if (resetSelection) {
      openedId = null;
      selection = null;
      scales.clear();
    }
  }
  function mounted() {
    const panel = panels.get(openedId);
    if (!panel) {
      openedId = null;
      selection = null;
      return;
    }
    panel.details.hidden = false;
    panel.button.setAttribute('aria-expanded', 'true');
    if (!canRun()) return;
    const session = { panel, controller: new AbortController(), userId: getUser()?.id };
    const { device, live, chart, day, range } = panel;
    active = session;
    const current = () => active === session && canRun() && getUser()?.id === session.userId;
    const url = requestPath + '?device_id=' + encodeURIComponent(device.device_id);
    async function loadChart() {
      if (!current()) return;
      session.chartController?.abort();
      const controller = new AbortController();
      session.chartController = controller;
      chart.replaceChildren(node('p', t('iotLoading')));
      const query =
        range.value === 'previous' ? '&previous=1' : '&day=' + encodeURIComponent(day.value);
      try {
        const data = await request(url + query, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (current() && !controller.signal.aborted) chart.replaceChildren(hourlyChart(data));
      } catch {
        if (current() && !controller.signal.aborted)
          chart.replaceChildren(node('p', t('iotLoadFailed')));
      }
    }
    session.loadChart = loadChart;
    void loadChart();
    if (!device.active) return;
    const metrics = node('dl', undefined, 'iot-gas-metrics');
    const cells = Object.keys(IOT_GAS_METRICS).map((key) => {
      const value = node('dd', t('iotNotSent'));
      const metric = node('div');
      metric.dataset.metric = key;
      metric.append(node('dt', t(IOT_GAS_METRICS[key][0])), value);
      metrics.append(metric);
      return [key, value];
    });
    const heading = node('div', undefined, 'iot-live-heading');
    const badge = node('span', t('iotGasWaitingChip'), 'iot-presence');
    const age = node('p', t('iotGasWaiting'), 'iot-meta');
    const alarms = node('div', undefined, 'iot-gas-alarms');
    heading.append(node('h3', t('iotGasLive')), badge);
    live.replaceChildren(heading, metrics, age, alarms);
    let sample = null;
    let serverTime = NaN,
      contact = NaN,
      clockStart = NaN,
      interval = IOT_GAS_LIVE_SECONDS;
    let renewBackoff = 0;
    let pollBackoff = 0;
    function paintAge() {
      const captured = Date.parse(sample?.captured_at);
      const elapsed = Math.max(0, (serverTime + performance.now() - clockStart - captured) / 1000);
      const stale = elapsed > 3 * interval + 5;
      // Authenticated contact keeps arriving while the meter itself is silent:
      // the node is online but has no fresh Modbus sample (its link_lost case).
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
        ? t(silent ? 'iotGasMeterSilent' : 'iotGasAge', {
            age: Math.floor(elapsed),
          })
        : t('iotGasWaiting');
      age.dataset.stale = String(stale);
      panel.gauge.show(sample, state, (3 * interval + 5) * 1000);
    }
    function paint() {
      paintAge();
      for (const [key, value] of cells) value.textContent = iotGasMetric(sample?.readings, key);
      const labels = (sample?.alarms || []).filter((alarm) => Object.hasOwn(alarmLabels, alarm));
      alarms.replaceChildren(
        ...labels.map((alarm) => node('span', t(alarmLabels[alarm]), 'iot-presence iot-gas-alarm')),
      );
    }
    async function renew() {
      if (!current()) return;
      const started = performance.now();
      try {
        await request(requestPath, {
          body: { device_id: device.device_id },
          signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(10000)]),
        });
        renewBackoff = 0;
      } catch (error) {
        renewBackoff = watchRetrySeconds(IOT_GAS_RENEW_SECONDS, renewBackoff, error);
      } finally {
        if (current()) {
          const delay = renewBackoff
            ? renewBackoff * 1000
            : IOT_GAS_RENEW_SECONDS * 1000 - (performance.now() - started);
          session.renewTimer = setTimeout(renew, delay);
        }
      }
    }
    async function poll() {
      if (!current()) return;
      try {
        const data = await request(url, {
          signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!current()) return;
        sample = data.latest;
        serverTime = Date.parse(data.server_time);
        contact = Date.parse(data.contact_at);
        clockStart = performance.now();
        if (
          Number.isInteger(data.live_interval_seconds) &&
          data.live_interval_seconds >= 1 &&
          data.live_interval_seconds <= 10
        )
          interval = data.live_interval_seconds;
        pollBackoff = 0;
      } catch (error) {
        // Keep the last displayed sample and mark it stale using the server clock.
        pollBackoff = watchRetrySeconds(interval, pollBackoff, error);
      } finally {
        if (current()) {
          paint();
          session.pollTimer = setTimeout(poll, (pollBackoff || interval) * 1000);
        }
      }
    }
    void renew();
    void poll();
    session.ageTimer = setInterval(() => {
      if (current()) paintAge();
    }, 1000);
  }
  function add(card, device, ready, timestamp) {
    if (!ready || device.archived_at) return;
    const button = node('button', t('iotGasDetails'), 'button secondary iot-gas-toggle');
    const details = node('section', undefined, 'iot-gas-details');
    const live = node('div', undefined, 'iot-gas-live');
    const chart = node('div', undefined, 'iot-scroll iot-gas-chart');
    const controls = node('div', undefined, 'iot-gas-controls');
    const period = node('label', t('iotGasRange'));
    const range = node('select');
    for (const [value, label] of [
      ['previous', 'iotGasPrevious'],
      ['day', 'iotGasDay'],
    ]) {
      const option = node('option', t(label));
      option.value = value;
      range.append(option);
    }
    const date = node('label', t('iotGasDay'));
    const day = node('input');
    day.type = 'date';
    day.value = day.max = wibDay(Date.parse(timestamp));
    if (device.device_id === openedId && selection) {
      range.value = selection.range;
      day.value = selection.day || day.max;
    }
    date.hidden = range.value !== 'day';
    date.append(day);
    period.append(range);
    controls.append(period, date);
    details.id = 'iot-gas-' + device.device_id;
    details.hidden = true;
    button.type = 'button';
    button.dataset.iotFocus = 'gas-toggle';
    range.dataset.iotFocus = 'gas-range';
    day.dataset.iotFocus = 'gas-day';
    chart.dataset.iotFocus = 'gas-chart';
    chart.tabIndex = 0;
    chart.setAttribute('role', 'region');
    chart.setAttribute('aria-label', t('iotGasHourly'));
    button.setAttribute('aria-controls', details.id);
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => {
      const previous = panels.get(openedId);
      stop();
      if (previous) {
        previous.details.hidden = true;
        previous.button.setAttribute('aria-expanded', 'false');
      }
      openedId = openedId === device.device_id ? null : device.device_id;
      mounted();
    });
    range.addEventListener('change', () => {
      date.hidden = range.value !== 'day';
      if (active?.panel.device === device) void active.loadChart();
    });
    day.addEventListener('change', () => {
      if (active?.panel.device === device && day.validity.valid && day.value)
        void active.loadChart();
    });
    details.append(live, node('h3', t('iotGasHourly')), controls, chart);
    const gauge = flowGauge({
      get: () => scales.get(device.device_id),
      set: (state) => scales.set(device.device_id, state),
    });
    gauge.idle(device.active ? 'iotGaugeIdle' : 'iotGaugeInactive');
    const slot = card.querySelector('.iot-card-reading');
    if (slot) slot.prepend(gauge.element);
    else card.append(gauge.element);
    card.append(button, details);
    panels.set(device.device_id, { button, details, live, chart, day, range, device, gauge });
  }
  return { add, clear, mounted, stop };
}
