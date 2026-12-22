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

export function chartStats(series) {
  const stats = node('div', undefined, 'chart-stats');
  const display = (value) => (typeof value === 'string' ? value : formatNumber(value, 8));
  for (const { label, color, values, prefix = '' } of series) {
    if (!values.length) continue;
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
    const row = node('div', undefined, 'chart-stat-row');
    row.style.setProperty('--series-color', color);
    if (label) row.append(node('p', label, 'chart-stat-label'));
    const figures = node('dl');
    for (const [key, value] of [
      ['graphStatLast', values.at(-1)],
      ['graphStatMin', min],
      ['graphStatMax', max],
      ['graphStatAvg', averageText],
    ]) {
      const item = node('div');
      item.append(node('dt', t(key)), node('dd', prefix + display(value)));
      figures.append(item);
    }
    row.append(figures);
    stats.append(row);
  }
  return stats;
}
