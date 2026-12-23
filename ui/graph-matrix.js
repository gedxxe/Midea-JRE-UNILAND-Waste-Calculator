import { node } from './dom.js';
import { getLanguage, t } from '../i18n/index.js';
import { graphMetrics, graphDepartmentIds, periodLabel } from '../graph-schema.js';
import { monthlyPeriods } from '../graph-data.js';
import {
  metricLabel,
  departmentLabel,
  graphPeriodLabel,
  graphSourceLabel,
  graphRecordStatus,
  graphValueLabel,
} from '../graph-presentation.js';
import { shiftDate } from '../numbers.js';

export function renderMonthlyTable({
  plant,
  kind = 'daily',
  month,
  records,
  sourceView = 'working',
  department = 'all',
  search = '',
  config,
  metricCatalog = graphMetrics(plant, config),
}) {
  const model = monthlyPeriods(month, records);
  const root = node('section', undefined, 'graph-matrix');
  if (!model) {
    root.append(node('p', t('graphRange')));
    return root;
  }
  const language = getLanguage();
  const dateFormat = (options) =>
    new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, {
      timeZone: 'UTC',
      ...options,
    });
  const monthFormat = dateFormat({ month: 'long', year: 'numeric' }),
    fullDateFormat = dateFormat({ dateStyle: 'full' }),
    weekdayFormat = dateFormat({ weekday: 'short' }),
    dayFormat = dateFormat({ day: '2-digit', month: 'short' });
  const date = (value) => new Date(value + 'T00:00:00Z');
  const heading = node('div', undefined, 'graph-matrix-heading');
  const title = plant + ' · ' + monthFormat.format(date(model.start));
  const titleGroup = node('div', undefined, 'graph-matrix-title');
  titleGroup.append(
    node('h3', title),
    node(
      'span',
      t(
        kind === 'workingHours'
          ? 'graphAfter'
          : kind === 'nightShift'
            ? 'graphNight'
            : 'graphDaily',
      ),
      'graph-matrix-kind',
    ),
  );
  heading.append(titleGroup, node('span', t('graphReady', { count: model.count }), 'graph-count'));
  root.append(
    heading,
    node(
      'p',
      (sourceView === 'checkpoint' ? t('graphCheckpointSource') + ' · ' : '') +
        t('graphMatrixHint'),
      'graph-help',
    ),
  );
  const metrics = metricCatalog.filter(
    (metric) =>
      (department === 'all' || metric.department === department) &&
      (metricLabel(metric, language) + ' ' + metric.label)
        .toLocaleLowerCase()
        .includes(search.toLocaleLowerCase().trim()),
  );
  const scroller = node('div', undefined, 'graph-matrix-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', title);
  const table = node('table'),
    caption = node('caption', title + ' · ' + t('graphConsumption'));
  caption.className = 'sr-only';
  table.append(caption);
  const head = node('thead'),
    header = node('tr');
  const corner = node('th', t('graphEquipment'));
  corner.scope = 'col';
  header.append(corner);
  for (let i = 0; i < model.days; i++) {
    const value = shiftDate(model.start, i),
      th = node('th');
    th.scope = 'col';
    th.dataset.date = value;
    const day = date(value);
    th.setAttribute('aria-label', fullDateFormat.format(day));
    th.append(
      node('span', weekdayFormat.format(day), 'matrix-weekday'),
      node('strong', dayFormat.format(day)),
    );
    header.append(th);
  }
  head.append(header);
  table.append(head);
  const body = node('tbody');
  const groups = ['total', ...graphDepartmentIds(plant, config)];
  let previousCells = [],
    previousHeader;
  const clear = () => {
    previousCells.forEach((cell) => cell.classList.remove('matrix-column-active'));
    previousHeader?.classList.remove('matrix-column-active');
    previousCells = [];
    previousHeader = null;
  };
  const byDate = new Map();
  for (const group of groups) {
    const chosen = metrics.filter((m) =>
      group === 'total' ? m.key === 'r0' : m.key !== 'r0' && m.department === group,
    );
    if (!chosen.length) continue;
    if (group !== 'total') {
      const row = node('tr', undefined, 'matrix-group'),
        label = node('th', departmentLabel(group, language));
      label.colSpan = model.days + 1;
      row.append(label);
      body.append(row);
    }
    for (const metric of chosen) {
      const row = node('tr');
      row.dataset.metric = metric.key;
      const name = node('th');
      name.scope = 'row';
      name.append(node('span', metricLabel(metric, language)), node('small', metric.unit));
      row.append(name);
      for (const slot of model.cells) {
        const cell = node('td');
        cell.colSpan = slot.span;
        cell.dataset.date = slot.date;
        const value = slot.record?.values[metric.key];
        cell.append(
          node(
            'span',
            graphValueLabel(slot.record, metric.key),
            Number.isFinite(value) ? 'matrix-value' : 'matrix-empty',
          ),
        );
        if (slot.record?.days > 1 || slot.span > 1) {
          cell.classList.add('matrix-combined');
          cell.append(node('small', periodLabel(slot.record.startDate, slot.record.endDate)));
        }
        cell.title =
          metricLabel(metric, language) +
          ' · ' +
          (slot.record ? graphPeriodLabel(slot.record, language) : slot.date) +
          ' · ' +
          (Number.isFinite(value)
            ? graphValueLabel(slot.record, metric.key) + ' ' + metric.unit
            : t('graphMissing')) +
          (slot.record ? ' · ' + graphSourceLabel(slot.record, t) : '') +
          (slot.record?.gasProjected?.includes(metric.key)
            ? ' · ' + t('graphGasShiftSource')
            : '') +
          (slot.record?.stockIncrease?.includes(metric.key)
            ? ' · ' + t('graphGasStockIncrease')
            : '');
        for (let offset = 0; offset < slot.span; offset++) {
          const key = shiftDate(slot.date, offset);
          if (!byDate.has(key)) byDate.set(key, []);
          byDate.get(key).push(cell);
        }
        row.append(cell);
      }
      body.append(row);
    }
  }
  if (!metrics.length) root.append(node('p', t('graphNoRows'), 'graph-empty-state'));
  table.append(body);
  scroller.append(table);
  root.append(scroller);
  table.addEventListener('pointerover', (event) => {
    const cell = event.target.closest('td[data-date], thead th[data-date]');
    if (!cell || previousHeader?.dataset.date === cell.dataset.date) return;
    clear();
    previousCells = byDate.get(cell.dataset.date) || [];
    previousHeader = header.querySelector('[data-date="' + cell.dataset.date + '"]');
    previousCells.forEach((item) => item.classList.add('matrix-column-active'));
    previousHeader?.classList.add('matrix-column-active');
  });
  scroller.addEventListener('pointerleave', clear);
  if (model.excluded.length) {
    const details = node('details', undefined, 'graph-matrix-excluded');
    details.append(node('summary', t('graphExcludedCount', { count: model.excluded.length })));
    for (const record of model.excluded)
      details.append(
        node(
          'p',
          graphPeriodLabel(record, language) +
            ' · ' +
            (graphRecordStatus(record, t) || t('graphExcluded')),
        ),
      );
    root.append(details);
  }
  return root;
}

// Crosshair, tooltip and legend of one chart.
export function attachGraphInteraction(frame, svg, config, records, onToggle) {
  const metrics = config.metricCatalog ?? graphMetrics(config.plant);
  const periods = records.filter((r) => !r.overlap && !r.superseded && !r.noValues && r.days > 0);
  const stage = node('div', undefined, 'graph-stage');
  stage.style.minWidth = svg.style.minWidth;
  const line = node('div', undefined, 'graph-crosshair');
  const tip = node('div', undefined, 'graph-hover');
  line.hidden = tip.hidden = true;
  tip.setAttribute('role', 'tooltip');
  stage.append(svg, line, tip);
  frame.append(stage);
  frame.setAttribute('aria-label', t('graphExplore'));
  let selected = -1;
  const bounds = svg.dataset.plotBounds.split(',').map(Number);
  const [left, top, right, bottom] = bounds;
  const svgWidth = Number(svg.getAttribute('width'));
  const clear = () => {
    selected = -1;
    line.hidden = tip.hidden = true;
    svg
      .querySelectorAll('.graph-point-active')
      .forEach((point) => point.classList.remove('graph-point-active'));
  };
  function show(index, keyboard = false) {
    if (!periods.length || index === selected) return;
    clear();
    selected = index;
    const record = periods[index],
      language = getLanguage();
    tip.replaceChildren(node('strong', graphPeriodLabel(record, language)));
    for (const key of config.series) {
      if (config.hiddenSeries?.includes(key)) continue;
      const metric = metrics.find((m) => m.key === key);
      if (!metric) continue;
      const row = node('div', undefined, 'graph-hover-row');
      const mark = svg.querySelector('[data-graph-toggle="' + key + '"] line');
      row.style.setProperty('--series-color', mark?.getAttribute('stroke') || '#165a9c');
      row.append(
        node('span', metricLabel(metric, language)),
        node(
          'b',
          Number.isFinite(record.values[key])
            ? graphValueLabel(record, key) + ' ' + config.unit
            : t('graphMissing'),
        ),
      );
      tip.append(row);
    }
    const source = graphSourceLabel(record, t);
    tip.append(node('small', source));
    tip.setAttribute('aria-live', keyboard ? 'polite' : 'off');
    const scale = svg.getBoundingClientRect().width / svgWidth;
    const x =
      (left + (right - left) * (periods.length > 1 ? index / (periods.length - 1) : 0.5)) * scale;
    line.style.left = x + 'px';
    line.style.top = top * scale + 'px';
    line.style.height = (bottom - top) * scale + 'px';
    line.hidden = tip.hidden = false;
    const visibleLeft = frame.scrollLeft + 8;
    tip.style.top = top * scale + 12 + 'px';
    tip.style.left =
      Math.max(
        visibleLeft,
        Math.min(x + 16, frame.scrollLeft + frame.clientWidth - tip.offsetWidth - 8),
      ) + 'px';
    svg
      .querySelectorAll('[data-period-index="' + index + '"]')
      .forEach((point) => point.classList.add('graph-point-active'));
    if (keyboard) {
      const target = x - frame.clientWidth / 2;
      frame.scrollLeft = Math.max(0, target);
      tip.style.left =
        Math.max(
          frame.scrollLeft + 8,
          Math.min(x + 16, frame.scrollLeft + frame.clientWidth - tip.offsetWidth - 8),
        ) + 'px';
    }
  }
  function point(event) {
    const rect = svg.getBoundingClientRect();
    const x = ((event.clientX - rect.left) * svgWidth) / rect.width;
    const y = ((event.clientY - rect.top) * svgWidth) / rect.width;
    if (x < left || x > right || y < top || y > bottom) {
      clear();
      return;
    }
    show(
      Math.max(
        0,
        Math.min(
          periods.length - 1,
          Math.round(((x - left) / (right - left)) * (periods.length - 1)),
        ),
      ),
    );
  }
  svg.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'touch') point(event);
  });
  svg.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') point(event);
  });
  frame.addEventListener('pointerleave', clear);
  frame.addEventListener('focusout', (event) => {
    if (!frame.contains(event.relatedTarget)) clear();
  });
  frame.addEventListener('keydown', (event) => {
    if (event.target.closest('[data-graph-toggle]')) return;
    if (event.key === 'Escape') {
      if (selected >= 0) {
        event.preventDefault();
        event.stopPropagation();
        clear();
      }
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    show(
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? periods.length - 1
          : Math.max(
              0,
              Math.min(
                periods.length - 1,
                selected < 0 ? 0 : selected + (event.key === 'ArrowRight' ? 1 : -1),
              ),
            ),
      true,
    );
  });
  for (const control of svg.querySelectorAll('[data-graph-toggle]')) {
    const toggle = () => onToggle(control.dataset.graphToggle);
    control.addEventListener('click', toggle);
    control.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        toggle();
      }
    });
  }
}
