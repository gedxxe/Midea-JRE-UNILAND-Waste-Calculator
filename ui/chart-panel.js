import { node, svgNode } from './dom.js';
import { t } from '../i18n/index.js';
import { formatNumber } from '../numbers.js';

export function addChartGradient(defs, id, color, top, bottom) {
  const gradient = svgNode('linearGradient', {
    id,
    gradientUnits: 'userSpaceOnUse',
    x1: 0,
    x2: 0,
    y1: top,
    y2: bottom,
  });
  gradient.append(
    svgNode('stop', { offset: 0, 'stop-color': color, 'stop-opacity': 0.25 }),
    svgNode('stop', { offset: 1, 'stop-color': color, 'stop-opacity': 0 }),
  );
  defs.append(gradient);
  return 'url(#' + id + ')';
}

// One compact row per series, like a dashboard legend table: Last, Min, Max and Avg of the
// recorded points. Gaps are not points, so they never pull a minimum or average to zero.
export function chartStats(series) {
  const rows = series.filter(({ values }) => values.length);
  const stats = node('div', undefined, 'chart-stats');
  if (!rows.length) return stats;
  const labelled = rows.some(({ label }) => label);
  const display = (value) => (typeof value === 'string' ? value : formatNumber(value, 8));
  const keys = ['graphStatLast', 'graphStatMin', 'graphStatMax', 'graphStatAvg'];
  const table = node('table', undefined, labelled ? undefined : 'chart-stats-single');
  const head = node('tr');
  if (labelled) head.append(node('td'));
  for (const key of keys) {
    const cell = node('th', t(key));
    cell.scope = 'col';
    head.append(cell);
  }
  const thead = node('thead'),
    tbody = node('tbody');
  thead.append(head);
  for (const { label, color, values, prefix = '' } of rows) {
    let min = values[0],
      max = values[0],
      total = 0;
    for (const value of values) {
      if (Number(value) < Number(min)) min = value;
      if (Number(value) > Number(max)) max = value;
      total += Number(value);
    }
    const average = total / values.length;
    const averageText =
      average !== 0 && Math.abs(average) < 0.001
        ? average.toExponential(2)
        : formatNumber(average, 3);
    const row = node('tr', undefined, 'chart-stat-row');
    row.style.setProperty('--series-color', color);
    if (labelled) {
      const name = node('th', undefined, 'chart-stat-label');
      name.scope = 'row';
      name.append(node('span', undefined, 'chart-stat-swatch'), node('span', label || ''));
      row.append(name);
    }
    for (const value of [values.at(-1), min, max, averageText])
      row.append(node('td', prefix + display(value)));
    tbody.append(row);
  }
  table.append(thead, tbody);
  stats.append(table);
  return stats;
}
