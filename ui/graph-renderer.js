import { node, svgNode } from './dom.js';
import { t, getLanguage } from '../i18n/index.js';
import { formatNumber } from '../numbers.js';
import {
  smoothPath,
  graphTitleField,
  metricLabel,
  graphPeriodLabel,
  graphSourceLabel,
  graphValueLabel,
} from '../graph-presentation.js';
import { graphMetrics, periodLabel, graphYAxis } from '../graph-schema.js';
import { graphSegments } from '../graph-data.js';

// PNG pHYs uses pixels per metre. The pixel dimensions remain unchanged.
export function pngResolution(bytes, dpi = 400) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((v, i) => bytes[i] === v) || !Number.isFinite(dpi) || dpi <= 0 || dpi > 1200)
    throw new Error('Invalid PNG resolution');
  const chunk = new Uint8Array(21),
    view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4);
  const pixelsPerMetre = Math.round(dpi / 0.0254);
  view.setUint32(8, pixelsPerMetre);
  view.setUint32(12, pixelsPerMetre);
  chunk[16] = 1;
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, 17)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  view.setUint32(17, (crc ^ 0xffffffff) >>> 0);
  const parts = [bytes.subarray(0, 8)];
  let offset = 8,
    inserted = false,
    ended = false;
  while (offset + 12 <= bytes.length) {
    const length = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
    if (offset + length + 12 > bytes.length) throw new Error('Invalid PNG chunk');
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (type === 'IDAT' && !inserted) {
      parts.push(chunk);
      inserted = true;
    }
    if (type !== 'pHYs') parts.push(bytes.subarray(offset, offset + length + 12));
    offset += length + 12;
    if (type === 'IEND') {
      ended = true;
      break;
    }
  }
  if (!inserted || !ended || offset !== bytes.length) throw new Error('Incomplete PNG');
  const output = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let position = 0;
  for (const part of parts) {
    output.set(part, position);
    position += part.length;
  }
  return output;
}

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

const NS = 'http://www.w3.org/2000/svg';
const COLORS = [
  '#165a9c',
  '#b33b35',
  '#28754e',
  '#7651a8',
  '#aa651a',
  '#167b83',
  '#963c72',
  '#555555',
];
const FONT = 'Inter, "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", sans-serif';
export function renderGraph(
  config,
  {
    plant,
    start,
    end,
    records,
    kind = 'daily',
    view = 'working',
    metricCatalog = graphMetrics(plant),
    width: frameWidth,
  },
) {
  const language = getLanguage();
  const title = config[graphTitleField(language)] ?? config.titleEn;
  const metrics = config.series
    .map((key) => metricCatalog.find((m) => m.key === key))
    .filter(Boolean)
    .map((metric) => ({ ...metric, label: metricLabel(metric, language) }));
  const periods = records.filter((r) => !r.overlap && !r.superseded && !r.noValues && r.days > 0);
  const segments = metrics
    .filter((metric) => !config.hiddenSeries?.includes(metric.key))
    .map((metric) => ({
      metric,
      parts: graphSegments(records, metric.key),
      gains: periods
        .filter((p) => p.stockIncrease?.includes(metric.key))
        .map((p) => ({ ...p, value: p.values[metric.key] })),
    }));
  const axis = graphYAxis(
    segments.flatMap((s) => [
      ...s.parts.flatMap((p) => p.map((v) => v.value)),
      ...s.gains.map((p) => p.value),
    ]),
    config.yAxis,
  );
  const minWidth = Math.max(252, periods.length * 28 + 90);
  const chartWidth = Math.max(minWidth, frameWidth);
  const positions = new Map(periods.map((r, i) => [r.startDate + '/' + r.endDate, i]));
  const canvas = document.createElement('canvas'),
    context = canvas.getContext('2d');
  function width(text, size = 14, bold = false) {
    context.font = (bold ? 'bold ' : '') + size + 'px ' + FONT;
    return context.measureText(text).width;
  }
  function wrap(text, max, size = 14, bold = false) {
    const lines = [];
    let line = '';
    for (const char of text) {
      if (line && width(line + char, size, bold) > max) {
        const space = line.lastIndexOf(' ');
        const breakAt = space > 0 ? space : line.length;
        lines.push(line.slice(0, breakAt).trim());
        line = line.slice(breakAt).trimStart();
      }
      line += char;
    }
    if (line) lines.push(line.trim());
    return lines.length ? lines : [''];
  }
  const titleLines = wrap(title, chartWidth - 74, 16, true);
  const multi = periods.some((r) => r.days > 1);
  const subtitle =
    t('graphDateRange', { start, end }) +
    ' · ' +
    t(
      kind === 'nightShift' ? 'graphNight' : kind === 'workingHours' ? 'graphAfter' : 'graphDaily',
    ) +
    (multi ? ' · ' + t('graphMultiNote') : '') +
    (view === 'checkpoint' ? ' · ' + t('graphCheckpointSource') : '');
  const subtitleLines = wrap(subtitle, chartWidth - 12, 11);
  const tickLabels = axis?.ticks.map((value) =>
    value >= 1e7 || (value > 0 && value < 0.0001) ? value.toExponential(2) : formatNumber(value, 8),
  );
  const boundsNote =
    axis && config.yAxis?.mode === 'manual'
      ? wrap(
          t('graphManualBounds', {
            min: formatNumber(axis.min, 8),
            max: formatNumber(axis.max, 8),
          }) + (axis.clipped ? ' · ' + t('graphOutside') : ''),
          chartWidth - 12,
          11,
        )
      : [];
  const labelDepth =
    Math.ceil(
      Math.max(
        40,
        ...periods.map((p) => width(periodLabel(p.startDate, p.endDate), 12) * Math.SQRT1_2),
      ),
    ) + 10;
  const top = 23 + titleLines.length * 20 + (subtitleLines.length + boundsNote.length) * 14,
    left = Math.ceil(Math.max(65, ...(tickLabels ?? []).map((label) => width(label, 12) + 12))),
    right = chartWidth - 27,
    plotHeight = 168,
    bottom = top + plotHeight;
  const legend = [];
  let lx = 9,
    ly = bottom + labelDepth + 39,
    legendRowLines = 1;
  metrics.forEach((metric) => {
    const lines = wrap(metric.label, Math.min(220, chartWidth - 61), 12),
      span = Math.max(...lines.map((line) => width(line, 12))) + 34;
    if (lx > 9 && lx + span > chartWidth - 6) {
      lx = 9;
      ly += legendRowLines * 15 + 12;
      legendRowLines = 1;
    }
    legend.push({ metric, x: lx, y: ly, lines });
    legendRowLines = Math.max(legendRowLines, lines.length);
    lx += span + 10;
  });
  const legendBottom = ly + legendRowLines * 15 + 12;
  const stockNotes = metrics.some(
    (metric) =>
      !config.hiddenSeries?.includes(metric.key) &&
      periods.some((p) => p.stockIncrease?.includes(metric.key)),
  )
    ? wrap(t('graphGasStockIncrease'), chartWidth - 18, 12)
    : [];
  const gapNotes = wrap(
    t('graphGapHint') + (records.some((r) => r.overlap) ? ' ' + t('graphOverlapNote') : ''),
    chartWidth - 18,
    11,
  );
  const height = legendBottom + stockNotes.length * 16 + gapNotes.length * 14;
  const svg = svgNode('svg', {
    xmlns: NS,
    viewBox: '0 0 ' + chartWidth + ' ' + height,
    width: chartWidth,
    height,
    role: 'img',
    'aria-label': title,
    lang: language,
    'font-family': FONT,
    'data-plot-bounds': [left, top, right, bottom].join(','),
  });
  svg.append(svgNode('title', {}, title), svgNode('desc', {}, t('graphPlotDesc')));
  svg.append(svgNode('rect', { width: chartWidth, height, fill: '#ffffff' }));
  function appendNote(lines, firstY, spacing, attributes) {
    if (!lines.length) return;
    const note = svgNode('text', attributes);
    lines.forEach((line, index) =>
      note.append(
        svgNode(
          'tspan',
          { x: 6, y: firstY + index * spacing },
          line + (index < lines.length - 1 ? ' ' : ''),
        ),
      ),
    );
    svg.append(note);
  }
  appendNote(stockNotes, legendBottom, 16, {
    'font-size': 12,
    fill: '#70420b',
    'data-stock-note': '',
  });
  titleLines.forEach((line, i) =>
    svg.append(
      svgNode(
        'text',
        {
          x: 6,
          y: 18 + i * 20,
          'font-size': 16,
          'font-weight': 700,
          fill: '#1d2e46',
        },
        line,
      ),
    ),
  );
  svg.style.minWidth = minWidth + 'px';
  svg.append(
    svgNode(
      'text',
      { x: chartWidth - 6, y: 18, 'text-anchor': 'end', 'font-size': 12, fill: '#536981' },
      config.unit,
    ),
  );
  subtitleLines.forEach((line, index) =>
    svg.append(
      svgNode(
        'text',
        { x: 6, y: 18 + titleLines.length * 20 + index * 14, 'font-size': 11, fill: '#536981' },
        line,
      ),
    ),
  );
  if (!axis) return { svg, stats: chartStats([]) };
  const x = (period) =>
    left +
    (right - left) *
      (periods.length > 1
        ? positions.get(period.startDate + '/' + period.endDate) / (periods.length - 1)
        : 0.5);
  const y = (value) => bottom - (plotHeight * (value - axis.min)) / (axis.max - axis.min);
  axis.ticks.forEach((value, index) => {
    const py = y(value);
    svg.append(
      svgNode('line', {
        x1: left,
        y1: py,
        x2: right,
        y2: py,
        stroke: '#c8d5e1',
        'stroke-width': 1,
        'stroke-dasharray': '2 3',
      }),
    );
    svg.append(
      svgNode(
        'text',
        { x: left - 8, y: py + 4, 'text-anchor': 'end', 'font-size': 12, fill: '#425b74' },
        tickLabels[index],
      ),
    );
  });
  for (const period of periods) {
    const px = x(period);
    svg.append(
      svgNode('line', {
        x1: px,
        x2: px,
        y1: bottom,
        y2: bottom + 5,
        stroke: '#222222',
        'stroke-width': 1,
      }),
    );
    svg.append(
      svgNode(
        'text',
        {
          x: px,
          y: bottom + 18,
          transform: 'rotate(-45 ' + px + ' ' + (bottom + 18) + ')',
          'text-anchor': 'end',
          'font-size': 12,
          fill: '#425b74',
          'data-period-label': '',
        },
        periodLabel(period.startDate, period.endDate),
      ),
    );
  }
  svg.append(
    svgNode('path', {
      d: 'M' + left + ' ' + top + ' V' + bottom + ' H' + right,
      fill: 'none',
      stroke: '#a5b7c9',
      'stroke-width': 1,
    }),
  );
  svg.append(
    svgNode(
      'text',
      {
        x: (left + right) / 2,
        y: bottom + labelDepth + 16,
        'text-anchor': 'middle',
        'font-size': 14,
        fill: '#111111',
      },
      t('graphPeriodAxis'),
    ),
  );
  const clipId = 'plot-' + crypto.randomUUID();
  const defs = svgNode('defs'),
    clip = svgNode('clipPath', { id: clipId });
  clip.append(svgNode('rect', { x: left, y: top, width: right - left, height: plotHeight }));
  defs.append(clip);
  const clipPath = 'url(#' + clipId + ')';
  const areas = svgNode('g', {
    'clip-path': clipPath,
    'data-chart-area': '',
    'aria-hidden': 'true',
  });
  const plot = svgNode('g', { 'clip-path': clipPath, 'data-plot': '' });
  svg.append(defs, areas, plot);
  appendNote(boundsNote, top - 5 - boundsNote.length * 14, 14, {
    'font-size': 11,
    fill: '#70420b',
    'data-axis-note': '',
  });
  const statSeries = segments.flatMap(({ metric, parts, gains }) => {
    const index = metrics.findIndex((m) => m.key === metric.key);
    const color = COLORS[index % COLORS.length],
      dash = ['none', '5 3', '2 3', '8 3 2 3', '10 4'][Math.floor(index / COLORS.length) % 5];
    const area = [];
    const values = parts.flat().map((p) => p.value);
    for (const part of parts) {
      const line = smoothPath(part.map((p) => [x(p), y(p.value)]));
      if (part.length > 1) area.push(`${line} L${x(part.at(-1))} ${bottom} H${x(part[0])} Z`);
      plot.append(
        svgNode('path', {
          d: line,
          fill: 'none',
          stroke: color,
          'stroke-width': 1.4,
          'stroke-dasharray': dash,
          'stroke-linejoin': 'round',
          'data-series': metric.key,
        }),
      );
    }
    if (area.length) {
      const fill = addChartGradient(defs, clipId + '-area-' + index, color, top, bottom);
      areas.append(svgNode('path', { d: area.join(' '), fill }));
    }
    for (const p of [...parts.flat(), ...gains]) {
      const gain = p.stockIncrease?.includes(metric.key);
      const mark = svgNode('circle', {
        cx: x(p),
        cy: y(p.value),
        r: gain ? 4 : 2.4,
        fill: gain ? '#ffffff' : color,
        stroke: color,
        ...(gain ? { 'data-stock-increase': '' } : {}),
        'data-series': metric.key,
        'data-period-index': positions.get(p.startDate + '/' + p.endDate),
      });
      mark.append(
        svgNode(
          'title',
          {},
          metric.label +
            ': ' +
            graphValueLabel(p, metric.key) +
            ' ' +
            config.unit +
            ' | ' +
            graphPeriodLabel(p, language) +
            ' | ' +
            graphSourceLabel(p, t) +
            (p.gasProjected?.includes(metric.key) ? ' | ' + t('graphGasShiftSource') : '') +
            (p.stockIncrease?.includes(metric.key) ? ' | ' + t('graphGasStockIncrease') : ''),
        ),
      );
      plot.append(mark);
      if (gain)
        plot.append(
          svgNode(
            'text',
            {
              x: x(p),
              y: Math.max(top + 13, y(p.value) - 8),
              'text-anchor': x(p) === left ? 'start' : x(p) === right ? 'end' : 'middle',
              'font-size': 12,
              fill: color,
            },
            graphValueLabel(p, metric.key),
          ),
        );
    }
    return [
      { label: metric.label, color, values },
      {
        label: metric.label + ' · ' + t('graphStatStockIncrease'),
        color,
        values: gains.map((p) => p.value),
        prefix: '+',
      },
    ];
  });
  metrics.forEach((metric, index) => {
    const item = legend[index],
      hidden = config.hiddenSeries?.includes(metric.key);
    const color = COLORS[index % COLORS.length],
      dash = ['none', '5 3', '2 3', '8 3 2 3', '10 4'][Math.floor(index / COLORS.length) % 5];
    const group = svgNode('g', {
      'data-graph-toggle': metric.key,
      role: 'button',
      tabindex: 0,
      'aria-pressed': !hidden,
      'aria-label': t('graphToggleSeries', { name: metric.label }),
      opacity: hidden ? 0.35 : 1,
    });
    group.append(
      svgNode('rect', {
        x: item.x - 6,
        y: item.y - 16,
        width: Math.max(...item.lines.map((line) => width(line, 12))) + 38,
        height: item.lines.length * 15 + 9,
        rx: 7,
        fill: '#ffffff',
      }),
      svgNode('line', {
        x1: item.x,
        y1: item.y - 4,
        x2: item.x + 18,
        y2: item.y - 4,
        stroke: color,
        'stroke-width': 1.4,
        'stroke-dasharray': dash,
      }),
    );
    item.lines.forEach((line, i) =>
      group.append(
        svgNode(
          'text',
          {
            x: item.x + 24,
            y: item.y + i * 15,
            'font-size': 12,
            fill: '#222222',
            'text-decoration': hidden ? 'line-through' : 'none',
          },
          line,
        ),
      ),
    );
    svg.append(group);
  });
  const count = segments.reduce(
    (n, s) => n + s.parts.reduce((a, p) => a + p.length, 0) + s.gains.length,
    0,
  );
  if (!count)
    svg.append(
      svgNode(
        'text',
        {
          x: (left + right) / 2,
          y: top + plotHeight / 2,
          'text-anchor': 'middle',
          'font-size': 16,
          fill: '#555555',
        },
        t('graphNoValues'),
      ),
    );
  appendNote(gapNotes, legendBottom + stockNotes.length * 16, 14, {
    'font-size': 11,
    fill: '#536981',
  });
  return { svg, stats: chartStats(statSeries) };
}
function svgBlob(svg) {
  const copy = svg.cloneNode(true);
  for (const decoration of copy.querySelectorAll('[data-chart-area], linearGradient'))
    decoration.remove();
  for (const active of copy.querySelectorAll('.graph-point-active'))
    active.classList.remove('graph-point-active');
  for (const legend of copy.querySelectorAll('[data-graph-toggle]'))
    for (const attribute of ['data-graph-toggle', 'role', 'tabindex', 'aria-pressed', 'aria-label'])
      legend.removeAttribute(attribute);
  return new Blob([new XMLSerializer().serializeToString(copy)], {
    type: 'image/svg+xml;charset=utf-8',
  });
}
export async function graphPng(svg) {
  const url = URL.createObjectURL(svgBlob(svg));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    const sourceWidth = Number(svg.getAttribute('width'));
    canvas.width = Math.min(16384, Math.max(4000, sourceWidth * 4));
    canvas.height = Math.round((Number(svg.getAttribute('height')) * canvas.width) / sourceWidth);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const png = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('Export failed');
    return new Blob([pngResolution(new Uint8Array(await png.arrayBuffer()), 400)], {
      type: 'image/png',
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
export async function copyGraph(svg, stillCurrent = () => true) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')
    throw new Error('Clipboard unavailable');
  // Supply the promise during the click so browsers retain the user activation.
  const png = graphPng(svg).then((blob) => {
    if (!stillCurrent()) throw new Error('Graph changed');
    return blob;
  });
  // A permission denial can reject write before PNG encoding finishes.
  void png.catch(() => {});
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}
export async function exportGraph(svg, format, filename, stillCurrent = () => true) {
  const output = format === 'png' ? await graphPng(svg) : svgBlob(svg);
  if (!stillCurrent()) return;
  const url = URL.createObjectURL(output),
    anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename + '.' + format;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
