export const $ = (id) => document.getElementById(id);
export const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export function svgNode(tag, attributes = {}, text) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

// Lucide geometry pinned to be09619c1c1124ad09c19fc3e87ee3b939409bbd; full ISC/MIT notices: asset/licenses/lucide.txt.
const geometry = {
  // Original compressor illustration: receiver, motor, gauge, wheels and air outlet.
  compressor: [
    ['rect', { x: '3', y: '10', width: '17', height: '9', rx: '4' }],
    ['rect', { x: '5', y: '5', width: '6', height: '5', rx: '1' }],
    ['path', { d: 'M7 5V3h3M15 10V7h4m1 7h3M6 19v2m11-2v2' }],
    ['circle', { cx: '15', cy: '7', r: '3' }],
    ['path', { d: 'm15 7 1-1' }],
  ],
  cylinder: [
    ['ellipse', { cx: '12', cy: '5', rx: '9', ry: '3' }],
    ['path', { d: 'M3 5v14a9 3 0 0 0 18 0V5' }],
  ],
  gauge: [
    ['path', { d: 'm12 14 4-4' }],
    ['path', { d: 'M3.34 19a10 10 0 1 1 17.32 0' }],
  ],
  zap: [['path', { d: 'M13 2 3 14h9l-1 8L21 10h-9z' }]],
  plus: [['path', { d: 'M5 12h14M12 5v14' }]],
  pencil: [
    [
      'path',
      {
        d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4',
      },
    ],
  ],
  archive: [
    ['rect', { width: '20', height: '5', x: '2', y: '3', rx: '1' }],
    ['path', { d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8m-8 4h4' }],
  ],
  chart: [['path', { d: 'M3 3v18h18M19 9l-5 5-4-4-3 3' }]],
  history: [['path', { d: 'M3 12a9 9 0 1 1 2.7 6.4M3 3v9h9M12 7v5l4 2' }]],
  help: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3m.1 4h.01' }],
  ],
  user: [
    ['circle', { cx: '12', cy: '8', r: '4' }],
    ['path', { d: 'M4 21v-2a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v2' }],
  ],
  flame: [
    [
      'path',
      {
        d: 'M12 3q1 4 4 6.5t3 5.5a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.5-3-1.5-5q0-2 2.5-4',
      },
    ],
  ],
  droplets: [
    [
      'path',
      {
        d: 'M7 16.3c2.2 0 4-1.83 4-4.05 0-1.16-.57-2.26-1.71-3.19S7.29 6.75 7 5.3c-.29 1.45-1.14 2.84-2.29 3.76S3 11.1 3 12.25c0 2.22 1.8 4.05 4 4.05z',
      },
    ],
    [
      'path',
      {
        d: 'M12.56 6.6A10.97 10.97 0 0 0 14 3.02c.5 2.5 2 4.9 4 6.5s3 3.5 3 5.5a6.98 6.98 0 0 1-11.91 4.97',
      },
    ],
  ],
  'clipboard-check': [
    ['rect', { width: '8', height: '4', x: '8', y: '2', rx: '1', ry: '1' }],
    ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' }],
    ['path', { d: 'm9 14 2 2 4-4' }],
  ],
  copy: [
    ['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' }],
    ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
  ],
  'file-input': [
    [
      'path',
      {
        d: 'M4 11V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1',
      },
    ],
    ['path', { d: 'M14 2v5a1 1 0 0 0 1 1h5' }],
    ['path', { d: 'M2 15h10' }],
    ['path', { d: 'm9 18 3-3-3-3' }],
  ],
  'file-text': [
    [
      'path',
      {
        d: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
      },
    ],
    ['path', { d: 'M14 2v5a1 1 0 0 0 1 1h5' }],
    ['path', { d: 'M10 9H8' }],
    ['path', { d: 'M16 13H8' }],
    ['path', { d: 'M16 17H8' }],
  ],
  calculator: [
    ['rect', { width: '16', height: '20', x: '4', y: '2', rx: '2' }],
    ['line', { x1: '8', x2: '16', y1: '6', y2: '6' }],
    ['line', { x1: '16', x2: '16', y1: '14', y2: '18' }],
    ['path', { d: 'M16 10h.01' }],
    ['path', { d: 'M12 10h.01' }],
    ['path', { d: 'M8 10h.01' }],
    ['path', { d: 'M12 14h.01' }],
    ['path', { d: 'M8 14h.01' }],
    ['path', { d: 'M12 18h.01' }],
    ['path', { d: 'M8 18h.01' }],
  ],
  'triangle-alert': [
    ['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }],
    ['path', { d: 'M12 9v4' }],
    ['path', { d: 'M12 17h.01' }],
  ],
  'arrow-up-right': [
    ['path', { d: 'M7 7h10v10' }],
    ['path', { d: 'M7 17 17 7' }],
  ],
  'circle-check': [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'm16 9-5.5 5.5L8 12' }],
  ],
  clock: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['path', { d: 'M12 6v6l4 2' }],
  ],
  save: [
    [
      'path',
      {
        d: 'M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
      },
    ],
    ['path', { d: 'M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7' }],
    ['path', { d: 'M7 3v4a1 1 0 0 0 1 1h7' }],
  ],
  'calendar-days': [
    ['path', { d: 'M8 2v3' }],
    ['path', { d: 'M16 2v3' }],
    ['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }],
    ['path', { d: 'M3 9h18' }],
    ['path', { d: 'M8 13h.01' }],
    ['path', { d: 'M12 13h.01' }],
    ['path', { d: 'M16 13h.01' }],
    ['path', { d: 'M8 17h.01' }],
    ['path', { d: 'M12 17h.01' }],
    ['path', { d: 'M16 17h.01' }],
  ],
};
export function panelIcon(name) {
  const nodes = geometry[name];
  if (!nodes) throw new RangeError('Unknown panel icon');
  const svg = svgNode('svg', {
    viewBox: '0 0 24 24',
    width: '20',
    height: '20',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.75',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
    class: 'panel-svg',
  });
  for (const [tag, attributes] of nodes) svg.append(svgNode(tag, attributes));
  return svg;
}
export function setPanelIcon(element, name) {
  if (element.dataset.currentIcon === name) return;
  element.replaceChildren(panelIcon(name));
  element.dataset.currentIcon = name;
}
export function mountPanelIcons(root = document) {
  for (const element of root.querySelectorAll('[data-panel-icon]'))
    setPanelIcon(element, element.dataset.panelIcon);
}
// Original formula marks. They supplement the full gas names rather than replace their labels.
export function gasMark(id) {
  if (id === 'LPG') return panelIcon('flame');
  const names = { N2: 'N₂', O2: 'O₂', R32: 'R32' };
  if (!names[id]) throw new RangeError('Unknown gas mark');
  const svg = svgNode('svg', {
    viewBox: '0 0 40 40',
    width: '36',
    height: '36',
    class: 'panel-svg gas-mark',
    'data-gas-mark': id,
    'aria-hidden': 'true',
    focusable: 'false',
  });
  const bounds =
    id === 'O2'
      ? { cx: 20, cy: 20, r: 18.5 }
      : id === 'N2'
        ? { points: '20,1.5 36.5,11 36.5,29 20,38.5 3.5,29 3.5,11' }
        : { x: 1.5, y: 1.5, width: 37, height: 37, rx: 9 };
  const frame = svgNode(id === 'O2' ? 'circle' : id === 'N2' ? 'polygon' : 'rect', {
    ...bounds,
    fill: 'currentColor',
    'fill-opacity': '.08',
    stroke: 'currentColor',
    'stroke-opacity': '.4',
    'stroke-width': '1.4',
  });
  const text = svgNode(
    'text',
    {
      x: 20,
      y: id === 'R32' ? 25 : 26,
      'text-anchor': 'middle',
      'font-family': 'Arial, sans-serif',
      'font-size': id === 'R32' ? 14 : 20,
      'font-weight': 700,
      fill: 'currentColor',
    },
    names[id],
  );
  svg.append(frame, text);
  return svg;
}
