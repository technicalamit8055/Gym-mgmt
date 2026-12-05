/** Small DOM + formatting toolkit shared by every view. */

import { serverOrigin, serverUrl } from './api.js';

/** A transparent 1×1 GIF: an "empty" poster, so the box's own background shows. */
const BLANK_POSTER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  // With no poster, Android WebView paints its own big gray play button over
  // a <video> until the first frame arrives — a camera view or a demo clip.
  if (tag === 'video' && !props?.poster) el.setAttribute('poster', BLANK_POSTER);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else if (key === 'checked' || key === 'disabled' || key === 'selected') el[key] = Boolean(value);
    else if (key === 'src' || key === 'href' || key === 'poster') el.setAttribute(key, serverUrl(value));
    else el.setAttribute(key, value);
  }
  append(el, children);
  return el;
}

export function append(parent, children) {
  for (const child of children.flat(4)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export const svg = (tag, props = {}, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (key === 'class') el.setAttribute('class', value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value);
  }
  for (const child of children.flat(3)) {
    if (child) el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
};

export function clear(node) {
  node.replaceChildren();
  return node;
}

/* ------------------------------------------------------------------- icons */

/**
 * The app's icon set — stroke-drawn vectors on a 24x24 grid, in the Lucide
 * idiom: no fills, round caps, and `currentColor` throughout so an icon takes
 * the colour of whatever it sits in (a nav link, a badge, a stat card's tinted
 * tile) without a per-context override.
 *
 * Kept as geometry rather than markup so renderIcon() can build real nodes
 * with svg() instead of parsing an HTML string on every call. A bare string is
 * a <path d="…">; an object is any other shape — { tag, ...attributes }.
 */
const ICONS = {
  /* --- navigation and domain objects --- */
  dashboard: [
    { tag: 'rect', x: 3, y: 3, width: 7, height: 9, rx: 1 },
    { tag: 'rect', x: 14, y: 3, width: 7, height: 5, rx: 1 },
    { tag: 'rect', x: 14, y: 12, width: 7, height: 9, rx: 1 },
    { tag: 'rect', x: 3, y: 16, width: 7, height: 5, rx: 1 },
  ],
  checkin: [
    'M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z',
    'M13 5v2',
    'M13 11v2',
    'M13 17v2',
  ],
  members: [
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2',
    { tag: 'circle', cx: 9, cy: 7, r: 4 },
    'M22 21v-2a4 4 0 0 0-3-3.87',
    'M16 3.13a4 4 0 0 1 0 7.75',
  ],
  member: ['M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2', { tag: 'circle', cx: 12, cy: 7, r: 4 }],
  billing: [{ tag: 'rect', x: 2, y: 5, width: 20, height: 14, rx: 2 }, 'M2 10h20', 'M6 15h4'],
  plans: [
    'M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z',
    { tag: 'circle', cx: 7.5, cy: 7.5, r: 1.25, fill: 'currentColor', stroke: 'none' },
  ],
  reports: ['M3 3v18h18', 'M18 17V9', 'M13 17V5', 'M8 17v-3'],
  whatsapp: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  classes: [
    { tag: 'rect', x: 3, y: 4, width: 18, height: 18, rx: 2 },
    'M16 2v4',
    'M8 2v4',
    'M3 10h18',
    'M8 14h.01',
    'M12 14h.01',
    'M16 14h.01',
  ],
  equipment: ['m6.5 6.5 11 11', 'm21 21-1-1', 'm3 3 1 1', 'm18 22 4-4', 'm2 6 4-4', 'm3 10 7-7', 'm14 21 7-7'],
  devices: [
    'M2 12C2 6.5 6.5 2 12 2a10 10 0 0 1 8 4',
    'M5 19.5C5.5 18 6 15 6 12c0-.7.12-1.37.34-2',
    'M9 6.8a6 6 0 0 1 9 5.2c0 .47 0 1.17-.02 2',
    'M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4',
    'M14 13.12c0 2.38 0 6.38-1 8.88',
    'M17.29 21.02c.12-.6.43-2.3.5-3.02',
    'M8.65 22c.21-.66.45-1.32.57-2',
  ],
  sessions: [{ tag: 'circle', cx: 12, cy: 12, r: 9 }, 'M12 7v5l3.5 2'],
  staff: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', { tag: 'circle', cx: 9, cy: 7, r: 4 }, 'm16 11 2 2 4-4'],
  settings: [
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    { tag: 'circle', cx: 12, cy: 12, r: 3 },
  ],
  seats: [
    'M19 9V6a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3',
    'M3 11v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2z',
    'M5 18v3',
    'M19 18v3',
  ],
  lockers: [{ tag: 'rect', x: 3, y: 11, width: 18, height: 11, rx: 2 }, 'M7 11V7a5 5 0 0 1 10 0v4'],
  expenses: [
    'M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1z',
    'M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8',
    'M12 17.5v-11',
  ],
  book: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'],
  // CoachBook's mark: a graduation cap.
  graduation: [
    'M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z',
    'M22 10v6',
    'M6 12.5V16a6 3 0 0 0 12 0v-3.5',
  ],
  // The CoachBook store's shelves: stationery, calculators, study desk, bags.
  pencil: [
    'M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z',
    'm15 5 4 4',
  ],
  calculator: [
    { tag: 'rect', x: 4, y: 2, width: 16, height: 20, rx: 2 },
    'M8 6h8',
    'M16 14v4',
    'M16 10h.01', 'M12 10h.01', 'M8 10h.01',
    'M12 14h.01', 'M8 14h.01',
    'M12 18h.01', 'M8 18h.01',
  ],
  lamp: [
    'm14 5-3 3 2 7 8-8-7-2z',
    'm14 5-3 3-3-3 3-3z',
    'M9.5 6.5 4 12l3 6',
    'M3 22v-2a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2z',
  ],
  backpack: [
    'M4 10a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z',
    'M8 10h8',
    'M8 18h8',
    'M8 22v-6a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v6',
    'M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2',
  ],
  // A streak freeze (src/consistency.js). Lucide's snowflake.
  snowflake: [
    'm10 20-1.25-2.5L6 18',
    'M10 4 8.75 6.5 6 6',
    'm14 20 1.25-2.5L18 18',
    'm14 4 1.25 2.5L18 6',
    'm17 21-3-6h-4',
    'm17 3-3 6 1.5 3',
    'M2 12h6.5L10 9',
    'm20 10-1.5 2 1.5 2',
    'M22 12h-6.5L14 15',
    'm4 10 1.5 2L4 14',
    'm7 21 3-6-1.5-3',
    'm7 3 3 6h4',
  ],
  shield: [
    'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
  ],
  database: [
    { tag: 'ellipse', cx: 12, cy: 5, rx: 9, ry: 3 },
    'M3 5v14a9 3 0 0 0 18 0V5',
    'M3 12a9 3 0 0 0 18 0',
  ],
  idCard: [
    { tag: 'rect', x: 2, y: 4, width: 20, height: 16, rx: 2 },
    { tag: 'circle', cx: 9, cy: 10, r: 2.5 },
    'M5.5 16.5c.8-1.4 2-2.1 3.5-2.1s2.7.7 3.5 2.1',
    'M15.5 9.5H19',
    'M15.5 13.5H18',
  ],
  qrCode: [
    { tag: 'rect', x: 3, y: 3, width: 7, height: 7, rx: 1 },
    { tag: 'rect', x: 14, y: 3, width: 7, height: 7, rx: 1 },
    { tag: 'rect', x: 3, y: 14, width: 7, height: 7, rx: 1 },
    'M21 14h-3a2 2 0 0 0-2 2v3',
    'M21 21v.01',
    'M14 21v-2',
    'M17 17h.01',
    'M21 17h.01',
  ],

  /* --- money and metrics --- */
  revenue: [
    { tag: 'rect', x: 2, y: 6, width: 20, height: 12, rx: 2 },
    { tag: 'circle', cx: 12, cy: 12, r: 2.5 },
    'M6 12h.01',
    'M18 12h.01',
  ],
  wallet: [
    'M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5',
    'M16 12h3',
  ],
  incoming: ['M12 3v14', 'm6 11 6 6 6-6', 'M5 21h14'],
  outgoing: ['M12 21V7', 'm6 13 6-6 6 6', 'M5 3h14'],
  trendUp: ['m22 7-8.5 8.5-5-5L2 17', 'M16 7h6v6'],
  trendDown: ['m22 17-8.5-8.5-5 5L2 7', 'M16 17h6v-6'],
  hourglass: [
    'M5 2h14',
    'M5 22h14',
    'M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2',
    'M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22',
  ],
  activity: ['M22 12h-4l-3 9L9 3l-3 9H2'],

  /* --- payment methods --- */
  smartphone: [{ tag: 'rect', x: 6, y: 2, width: 12, height: 20, rx: 2 }, 'M11 18h2'],
  phone: [
    'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z',
  ],
  mail: [{ tag: 'rect', x: 2, y: 4, width: 20, height: 16, rx: 2 }, 'm22 7-10 6L2 7'],
  eye: ['M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0', { tag: 'circle', cx: 12, cy: 12, r: 3 }],
  eyeOff: [
    'M10.73 5.08a10.74 10.74 0 0 1 11.2 6.57 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.44 2.49',
    'M14.08 14.16a3 3 0 0 1-4.24-4.24',
    'M17.48 17.5a10.75 10.75 0 0 1-15.42-5.15 1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14',
    'm2 2 20 20',
  ],
  mapPin: ['M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z', { tag: 'circle', cx: 12, cy: 10, r: 3 }],
  heartPulse: [
    'M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z',
    'M3.2 12h4.3l1.5-3 2 6 1.5-3h8.3',
  ],
  heart: ['M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z'],
  thumbUp: ['M7 10v12', 'M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z'],
  thumbDown: ['M17 14V2', 'M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z'],
  history: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
  bank: ['M3 21h18', 'M6 21V11', 'M10 21V11', 'M14 21V11', 'M18 21V11', 'm2 11 10-6 10 6z'],
  globe: [
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    'M3 12h18',
    'M12 3a15 15 0 0 1 4 9 15 15 0 0 1-4 9 15 15 0 0 1-4-9 15 15 0 0 1 4-9z',
  ],

  /* --- controls --- */
  sun: [
    { tag: 'circle', cx: 12, cy: 12, r: 4 },
    'M12 2v2',
    'M12 20v2',
    'm4.93 4.93 1.41 1.41',
    'm17.66 17.66 1.41 1.41',
    'M2 12h2',
    'M20 12h2',
    'm6.34 17.66-1.41 1.41',
    'm19.07 4.93-1.41 1.41',
  ],
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z'],
  maximize: [
    'M8 3H5a2 2 0 0 0-2 2v3',
    'M21 8V5a2 2 0 0 0-2-2h-3',
    'M3 16v3a2 2 0 0 0 2 2h3',
    'M16 21h3a2 2 0 0 0 2-2v-3',
  ],
  minimize: [
    'M8 3v3a2 2 0 0 1-2 2H3',
    'M21 8h-3a2 2 0 0 1-2-2V3',
    'M3 16h3a2 2 0 0 1 2 2v3',
    'M16 21v-3a2 2 0 0 1 2-2h3',
  ],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
  key: [
    'M2.59 17.41A2 2 0 0 0 2 18.83V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.17a2 2 0 0 0 1.42-.59l.81-.81a6.5 6.5 0 1 0-4-4z',
    { tag: 'circle', cx: 16.5, cy: 7.5, r: 1.25, fill: 'currentColor', stroke: 'none' },
  ],
  plus: ['M5 12h14', 'M12 5v14'],
  minus: ['M5 12h14'],
  verified: [
    'M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z',
    'm9 12 2 2 4-4',
  ],
  search: [{ tag: 'circle', cx: 11, cy: 11, r: 8 }, 'm21 21-4.3-4.3'],
  refresh: ['M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8', 'M21 3v5h-5'],
  // Two arrows chasing each other — "reps" on the workout summary.
  cloudOff: [
    'm2 2 20 20',
    'M5.782 5.782A7 7 0 0 0 9 19h8.5a4.5 4.5 0 0 0 1.307-.193',
    'M21.532 16.5A4.5 4.5 0 0 0 17.5 10h-1.79A7.008 7.008 0 0 0 10 5.07',
  ],
  refreshCw: [
    'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
    'M21 3v5h-5',
    'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
    'M8 16H3v5',
  ],
  layers: [
    'M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z',
    'm22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65',
    'm22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65',
  ],
  check: ['M20 6 9 17l-5-5'],
  close: ['M18 6 6 18', 'm6 6 12 12'],
  mic: ['M12 19v3', 'M19 10v2a7 7 0 0 1-14 0v-2', { tag: 'rect', x: 9, y: 2, width: 6, height: 13, rx: 3 }],
  print: [
    'M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2',
    'M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6',
    { tag: 'rect', x: 6, y: 14, width: 12, height: 8, rx: 1 },
  ],
  cake: [
    'M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8',
    'M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1',
    'M2 21h20',
    'M7 8v3',
    'M12 8v3',
    'M17 8v3',
    'M7 4h.01',
    'M12 4h.01',
    'M17 4h.01',
  ],
  gift: [
    'M20 12v10H4V12',
    { tag: 'rect', x: 2, y: 7, width: 20, height: 5, rx: 1 },
    'M12 22V7',
    'M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z',
    'M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z',
  ],

  /* --- diet and workout tracking --- */
  // A dumbbell proper, not the crossed-wrenches drawing `equipment` aliases:
  // the Workout tab and the fitness nav item are about lifting, and reusing
  // the maintenance icon for it read as a spanner in a gym.
  weight: [
    'M6.5 6.5v11',
    'M17.5 6.5v11',
    'M3.5 9v6',
    'M20.5 9v6',
    'M6.5 12h11',
  ],
  apple: [
    'M12 8c0-3.5 2.5-5.5 6-5.5 0 3-1.8 5.2-4.5 5.5',
    'M12 8c-4.4 0-7 3-7 6.8C5 18.7 8.2 22 12 22s7-3.3 7-7.2C19 11 16.4 8 12 8z',
  ],
  flame: [
    'M12 22c4 0 6.5-2.6 6.5-6 0-4.3-3.7-6.6-4.6-10.7-.2-.9-1.3-1.2-1.9-.5C10 7.2 9 9.4 9 11c-1.2-.6-1.6-2-1.6-2C6.2 10.5 5.5 12.4 5.5 16c0 3.4 2.5 6 6.5 6z',
    'M12 22c1.9 0 3-1.3 3-3 0-2-1.7-3-2.2-4.9-.4.9-1.3 1.8-1.9 2.6-.5.7-.9 1.4-.9 2.3 0 1.7 1.1 3 2 3z',
  ],
  droplet: ['M12 2.7 6.9 8a7.2 7.2 0 1 0 10.2 0z'],
  // Fork and knife — the Lunch tile on the Diet tab.
  utensils: ['M7 3v7', 'M4 3v4.5A3 3 0 0 0 7 10.5a3 3 0 0 0 3-3V3', 'M7 10.5V21', 'M17 21V3c-2.6 1.6-4 4.6-4 8.5h4'],
  // Sports bottle — the quick-add button on the Diet tab's water card.
  bottle: ['M10 2h4', 'M10 2v3', 'M14 2v3', 'M9 5h6l1.2 3.2V20a2 2 0 0 1-2 2H9.8a2 2 0 0 1-2-2V8.2z', 'M7.8 12.5h8.4'],
  trophy: [
    'M8 21h8',
    'M12 17v4',
    'M7 4h10v5a5 5 0 0 1-10 0z',
    'M7 5H5a2 2 0 0 0 0 4h2',
    'M17 5h2a2 2 0 0 1 0 4h-2',
  ],
  timer: [
    'M10 2h4',
    'M12 6v0',
    { tag: 'circle', cx: 12, cy: 14, r: 8 },
    'M12 10v4l2.5 2',
    'M12 6V4',
  ],
  play: ['M6 4.5 19 12 6 19.5z'],
  // A play button in a rounded screen — the exercise sheet's YouTube link.
  youtube: [
    'M2.5 12c0-3 .3-5 1.3-5.8C5 5.3 8 5 12 5s7 .3 8.2 1.2c1 .8 1.3 2.8 1.3 5.8s-.3 5-1.3 5.8C19 18.7 16 19 12 19s-7-.3-8.2-1.2C2.8 17 2.5 15 2.5 12z',
    'M10 9.2v5.6l4.8-2.8z',
  ],
  // Body parts — the Add Exercise filter chips.
  muscleBack: [
    { tag: 'circle', cx: 12, cy: 4, r: 2 },
    'M5 9.5 8 7.5h8l3 2',
    'M8 7.5 7 14l2.5 1.5V21',
    'M16 7.5 17 14l-2.5 1.5V21',
    'M12 8v13',
    'M9.5 11h5',
  ],
  muscleLeg: ['M9 2.5v7.5l-1.5 5 1 6.5h3.5l-.5-5.5 1.5-4.5 4.5 2.5 1-2-5-4.5V2.5'],
  muscleShoulders: [
    { tag: 'circle', cx: 12, cy: 5, r: 2.5 },
    'M3.5 21v-5.5A4.5 4.5 0 0 1 8 11h8a4.5 4.5 0 0 1 4.5 4.5V21',
    'M8 11v10',
    'M16 11v10',
    'M10 15h4',
  ],
  muscleArm: [
    'M5 21v-5.5c0-2.6 1.2-4.6 2.6-6.6l1.7-4a1.6 1.6 0 0 1 2.7-.4l1.5 1.9-2.5 2.1 1 2.5c2.6-1.6 6.1-1 7.6 1.4 1.3 2.2.3 5-2.1 6.4C15.8 20.3 12.8 21 10 21z',
  ],
  muscleCore: [
    { tag: 'rect', x: 5, y: 3, width: 14, height: 18, rx: 4 },
    'M12 3v18',
    'M5 9h14',
    'M5 15h14',
  ],
  // Two toggles — the "sets" counter on the workout logger.
  sets: [
    { tag: 'rect', x: 2.5, y: 4, width: 19, height: 7, rx: 3.5 },
    { tag: 'circle', cx: 7.5, cy: 7.5, r: 1.6 },
    { tag: 'rect', x: 2.5, y: 13, width: 19, height: 7, rx: 3.5 },
    { tag: 'circle', cx: 16.5, cy: 16.5, r: 1.6 },
  ],
  crown: ['m2.5 7.5 4.5 4.5L12 4l5 8 4.5-4.5L19.5 19h-15z', 'M5 22h14'],
  barChart: [
    { tag: 'rect', x: 3.5, y: 12, width: 4.5, height: 8.5, rx: 1 },
    { tag: 'rect', x: 9.75, y: 7, width: 4.5, height: 13.5, rx: 1 },
    { tag: 'rect', x: 16, y: 3, width: 4.5, height: 17.5, rx: 1 },
  ],
  // Two hands on an overhead bar — the pull-day tile on the Workout tab.
  pullBar: ['M3 4h18', 'M8 4v5', 'M16 4v5', 'M8 9a4 4 0 0 0 8 0', 'M12 13v3', 'M8 21l4-5 4 5'],
  target: [
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    { tag: 'circle', cx: 12, cy: 12, r: 5 },
    { tag: 'circle', cx: 12, cy: 12, r: 1.25, fill: 'currentColor', stroke: 'none' },
  ],
  trash: [
    'M3 6h18',
    'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2',
    'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
    'M10 11v6',
    'M14 11v6',
  ],
  chevronLeft: ['m15 18-6-6 6-6'],
  chevronRight: ['m9 18 6-6-6-6'],
  chevronDown: ['m6 9 6 6 6-6'],
  chevronUp: ['m18 15-6-6-6 6'],
  sparkle: [
    'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
    'M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  ],
  send: ['M21.5 2.5 10.6 13.4', 'M21.5 2.5 14.6 21.3l-4-7.9-7.9-4z'],
  leaf: ['M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10Z', 'M2 21c0-3 1.9-5.4 5.1-6C9.5 14.5 12 13 13 12'],
  wheat: [
    'M2 22 16 8',
    'M3.5 12.5 5 11l1.5 1.5a3.5 3.5 0 0 1 0 5L5 19l-1.5-1.5a3.5 3.5 0 0 1 0-5Z',
    'M7.5 8.5 9 7l1.5 1.5a3.5 3.5 0 0 1 0 5L9 15l-1.5-1.5a3.5 3.5 0 0 1 0-5Z',
    'M11.5 4.5 13 3l1.5 1.5a3.5 3.5 0 0 1 0 5L13 11l-1.5-1.5a3.5 3.5 0 0 1 0-5Z',
    'M20 2h2v2a4 4 0 0 1-4 4h-2V6a4 4 0 0 1 4-4Z',
    'M11.5 17.5 13 19l-1.5 1.5a3.5 3.5 0 0 1-5 0L5 19l1.5-1.5a3.5 3.5 0 0 1 5 0Z',
    'M15.5 13.5 17 15l-1.5 1.5a3.5 3.5 0 0 1-5 0L9 15l1.5-1.5a3.5 3.5 0 0 1 5 0Z',
    'M19.5 9.5 21 11l-1.5 1.5a3.5 3.5 0 0 1-5 0L13 11l1.5-1.5a3.5 3.5 0 0 1 5 0Z',
  ],

  /* --- status, media and actions (replacing emoji glyphs in buttons) --- */
  inbox: [
    'M22 12h-6l-2 3h-4l-2-3H2',
    'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z',
  ],
  camera: [
    'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z',
    { tag: 'circle', cx: 12, cy: 13, r: 3 },
  ],
  upload: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  image: [
    { tag: 'rect', x: 3, y: 3, width: 18, height: 18, rx: 2 },
    { tag: 'circle', cx: 9, cy: 9, r: 2 },
    'm21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21',
  ],
  scan: ['M3 7V5a2 2 0 0 1 2-2h2', 'M17 3h2a2 2 0 0 1 2 2v2', 'M21 17v2a2 2 0 0 1-2 2h-2', 'M7 21H5a2 2 0 0 1-2-2v-2', 'M7 12h10'],
  alert: [
    'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3',
    'M12 9v4',
    'M12 17h.01',
  ],
  info: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'M12 16v-4', 'M12 8h.01'],
  checkCircle: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'm9 11 3 3L22 4'],
  fileText: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M16 13H8', 'M16 17H8', 'M10 9H8'],
  xCircle: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'm15 9-6 6', 'm9 9 6 6'],
  // A blank page with its bottom-right corner folded: the session note.
  notePage: ['M7 3h10a3 3 0 0 1 3 3v9l-6 6H7a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z', 'M20 15h-4a2 2 0 0 0-2 2v4'],
  ban: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'm4.9 4.9 14.2 14.2'],
  pause: [
    { tag: 'rect', x: 6, y: 4, width: 4, height: 16, rx: 1 },
    { tag: 'rect', x: 14, y: 4, width: 4, height: 16, rx: 1 },
  ],
  arrowLeft: ['m12 19-7-7 7-7', 'M19 12H5'],
  arrowRight: ['M5 12h14', 'm12 5 7 7-7 7'],
  arrowUp: ['m5 12 7-7 7 7', 'M12 19V5'],
  arrowDown: ['M12 5v14', 'm19 12-7 7-7-7'],
  bag: ['M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z', 'M3 6h18', 'M16 10a4 4 0 0 1-8 0'],
  truck: [
    'M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2',
    'M15 18H9',
    'M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14',
    { tag: 'circle', cx: 17, cy: 18, r: 2 },
    { tag: 'circle', cx: 7, cy: 18, r: 2 },
  ],
  package: [
    'M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z',
    'M12 22V12',
    'm3.3 7 8.7 5 8.7-5',
    'm7.5 4.27 9 5.15',
  ],
  store: [
    'm2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7',
    'M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8',
    'M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4',
    'M2 7h20',
    'M22 7v3a2 2 0 0 1-2 2 2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.59-.63.7.7 0 0 0-.82 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7',
  ],
  edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z'],
  home: ['m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M9 22V12h6v10'],
  unlock: [{ tag: 'rect', x: 3, y: 11, width: 18, height: 11, rx: 2 }, 'M7 11V7a5 5 0 0 1 9.9-1'],
  zap: ['M13 2 3 14h9l-1 8 10-12h-9z'],
  shirt: [
    'M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z',
  ],
  wrench: [
    'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z',
  ],
  more: [
    { tag: 'circle', cx: 5, cy: 12, r: 1, fill: 'currentColor' },
    { tag: 'circle', cx: 12, cy: 12, r: 1, fill: 'currentColor' },
    { tag: 'circle', cx: 19, cy: 12, r: 1, fill: 'currentColor' },
  ],
  layoutGrid: [
    { tag: 'rect', x: 3, y: 3, width: 7, height: 7, rx: 1.5 },
    { tag: 'rect', x: 14, y: 3, width: 7, height: 7, rx: 1.5 },
    { tag: 'rect', x: 14, y: 14, width: 7, height: 7, rx: 1.5 },
    { tag: 'rect', x: 3, y: 14, width: 7, height: 7, rx: 1.5 },
  ],

  /* --- sound & haptics --- */
  volume: ['M11 5 6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07', 'M19.07 4.93a10 10 0 0 1 0 14.14'],
  volumeX: ['M11 5 6 9H2v6h4l5 4V5z', 'm22 9-6 6', 'm16 9 6 6'],
  bell: [
    'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9',
    'M10.3 21a1.94 1.94 0 0 0 3.4 0',
  ],

  /* --- settings --- */
  monitor: [
    { tag: 'rect', x: 2, y: 3, width: 20, height: 14, rx: 2 },
    'M8 21h8',
    'M12 17v4',
  ],
  palette: [
    'M12 22a10 10 0 1 1 10-10c0 2.76-2.24 4-5 4h-1.5a1.5 1.5 0 0 0-1.06 2.56A1.5 1.5 0 0 1 12 22z',
    { tag: 'circle', cx: 7.5, cy: 10.5, r: 1 },
    { tag: 'circle', cx: 10.5, cy: 6.5, r: 1 },
    { tag: 'circle', cx: 15.5, cy: 7.5, r: 1 },
  ],
  save: [
    'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z',
    'M17 21v-8H7v8',
    'M7 3v5h8',
  ],
  copy: [
    { tag: 'rect', x: 9, y: 9, width: 13, height: 13, rx: 2 },
    'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1',
  ],
  link: [
    'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  ],
  building: [
    { tag: 'rect', x: 4, y: 2, width: 16, height: 20, rx: 2 },
    'M9 22v-4h6v4',
    'M8 6h.01', 'M16 6h.01', 'M12 6h.01',
    'M12 10h.01', 'M12 14h.01', 'M16 10h.01',
    'M16 14h.01', 'M8 10h.01', 'M8 14h.01',
  ],

  /* --- check-in desk --- */
  keyboard: [
    { tag: 'rect', x: 2, y: 5, width: 20, height: 14, rx: 2 },
    'M6 9h.01', 'M10 9h.01', 'M14 9h.01', 'M18 9h.01',
    'M6 12h.01', 'M10 12h.01', 'M14 12h.01', 'M18 12h.01',
    'M7 16h10',
  ],
  arrowCircle: [
    { tag: 'circle', cx: 12, cy: 12, r: 10 },
    'm12 16 4-4-4-4',
    'M8 12h8',
  ],

  /* --- plans --- */
  // Level, unlike `dumbbell` (equipment), which is drawn on the diagonal.
  barbell: [
    { tag: 'rect', x: 3, y: 9, width: 2.5, height: 6, rx: 1 },
    { tag: 'rect', x: 6, y: 6, width: 3, height: 12, rx: 1 },
    'M9 12h6',
    { tag: 'rect', x: 15, y: 6, width: 3, height: 12, rx: 1 },
    { tag: 'rect', x: 18.5, y: 9, width: 2.5, height: 6, rx: 1 },
  ],
  list: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3 6h.01', 'M3 12h.01', 'M3 18h.01'],
  sort: ['m7 15 5 5 5-5', 'm7 9 5-5 5 5'],

  /* --- class types (member Schedule tab) --- */
  yoga: [
    { tag: 'circle', cx: 12, cy: 4.5, r: 2 },
    'M12 7.5v6',
    'M6.5 13.5 9 9.5h6l2.5 4',
    'M4 18c2.5-2.6 5.2-3.5 8-3.5s5.5.9 8 3.5',
    'M3 21h18',
  ],
  userPlus: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', { tag: 'circle', cx: 9, cy: 7, r: 4 }, 'M19 8v6', 'M22 11h-6'],
  music: ['M9 18V5l12-2v13', { tag: 'circle', cx: 6, cy: 18, r: 3 }, { tag: 'circle', cx: 18, cy: 16, r: 3 }],
  bicep: [
    'M12.4 13A5 5 0 0 1 22 15c0 3.9-4 7-9 7-4.1 0-8.2-.8-10.4-2.5-.4-.3-.6-.8-.6-1.4C2.1 12.7 2.6 2 10 2a3 3 0 0 1 3 3 2 2 0 0 1-2 2c-1.1 0-1.6-.4-2-1',
    'M15 14a5 5 0 0 0-7.6 2',
    'M10 6.8C8 8 9.5 13 8 15',
  ],
  cart: [
    { tag: 'circle', cx: 8, cy: 21, r: 1 },
    { tag: 'circle', cx: 19, cy: 21, r: 1 },
    'M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12',
  ],
};

/** Same drawing under a second name, where a view reads better naming the
 * thing than the picture (a clock vs. a shift, a card vs. billing). */
Object.assign(ICONS, {
  clock: ICONS.sessions,
  user: ICONS.member,
  users: ICONS.members,
  card: ICONS.billing,
  cash: ICONS.revenue,
  dumbbell: ICONS.equipment,
  lock: ICONS.lockers,
  receipt: ICONS.expenses,
  ticket: ICONS.checkin,
  calendar: ICONS.classes,
  fingerprint: ICONS.devices,
  // `dumbbell` above still aliases `equipment`, which every existing screen
  // uses — the new fitness views ask for `weight` instead, so adding a real
  // dumbbell drawing does not silently restyle the portal's brand mark.
  nutrition: ICONS.apple,
  calories: ICONS.flame,
  water: ICONS.droplet,
  pr: ICONS.trophy,
  rest: ICONS.timer,
  macros: ICONS.target,
  delete: ICONS.trash,
});
ICONS.calendarCheck = [...ICONS.classes.slice(0, 4), 'm9 16 2 2 4-4'];
// The workout keypad: an empty RPE box's gauge and the keypad's backspace.
ICONS.gauge = ['M4 17a8 8 0 0 1 16 0', 'M12 17l3.5-5', 'M6.3 11.3l1.1 1.1', 'M12 9v1.5', 'M17.7 11.3l-1.1 1.1', { tag: 'circle', cx: 12, cy: 17, r: 1.2 }];
ICONS.backspace = ['M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z', 'm18 9-6 6', 'm12 9 6 6'];

/**
 * An <svg> node for `name`, or null if there is no such icon — so a caller
 * holding something that may not be an icon name can fall back to it (see
 * iconOrText).
 *
 * `title` turns the icon into a labelled image for assistive tech; without one
 * it is decoration and stays hidden, which is right wherever a visible label
 * sits beside it.
 */
export function renderIcon(name, { size = 18, class: className, stroke = 1.75, title } = {}) {
  const parts = ICONS[name];
  if (!parts) return null;
  return svg(
    'svg',
    {
      class: `svg-icon${className ? ` ${className}` : ''}`,
      viewBox: '0 0 24 24',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': stroke,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      role: title ? 'img' : null,
      'aria-hidden': title ? null : 'true',
      focusable: 'false',
    },
    title ? svg('title', {}, title) : null,
    ...parts.map((part) => {
      if (typeof part === 'string') return svg('path', { d: part });
      const { tag, ...attrs } = part;
      return svg(tag, attrs);
    }),
  );
}

/** The blue tick on a food whose numbers the platform operator has checked —
 * the same badge in the console, the staff library and the member app. */
export const verifiedTick = ({ size = 15 } = {}) =>
  h('span', { class: 'verified-tick', title: 'Verified nutrition info' }, renderIcon('verified', { size, stroke: 2, title: 'Verified' }));

/** An icon name, a ready-made node, or plain text — whichever it is, something
 * appendable comes back. Lets a builder like stat() take `icon: 'members'`
 * without every caller having to import renderIcon. */
export const iconOrText = (value, options) =>
  typeof value === 'string' ? renderIcon(value, options) ?? value : value;

/* ------------------------------------------------------------- formatting */

let currency = 'INR';
export const setCurrency = (code) => {
  currency = code || 'INR';
};

/** The gym's currency for labels: { code: 'INR', symbol: '₹', name: 'Indian rupees' }. */
export function currencyInfo() {
  const part = (options) => {
    try {
      return new Intl.NumberFormat('en', { style: 'currency', currency, ...options })
        .formatToParts(2)
        .find((p) => p.type === 'currency')?.value;
    } catch {
      return undefined;
    }
  };
  return {
    code: currency,
    symbol: part({ currencyDisplay: 'narrowSymbol' }) || currency,
    name: part({ currencyDisplay: 'name' }) || currency,
  };
}

export function money(amount, { compact = false } = {}) {
  const value = Number(amount || 0);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: value % 1 === 0 ? 0 : 2,
      notation: compact && Math.abs(value) >= 100_000 ? 'compact' : 'standard',
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(0)}`;
  }
}

export function date(value, { withTime = false } = {}) {
  if (!value) return '—';
  const iso = String(value).includes('T') ? value : String(value).replace(' ', 'T');
  const parsed = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return String(value);
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const year = parsed.getFullYear();
  const formatted = `${day}/${month}/${year}`;
  if (!withTime) return formatted;
  const time = parsed.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `${formatted}, ${time}`;
}

export function dayMonth(value) {
  if (!value) return '—';
  const iso = String(value).includes('T') ? value : String(value).replace(' ', 'T');
  const parsed = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return String(value);
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}`;
}

export function time(value) {
  if (!value) return '—';
  const [hours, minutes] = String(value).slice(0, 5).split(':').map(Number);
  const suffix = hours < 12 ? 'AM' : 'PM';
  const display = hours % 12 === 0 ? 12 : hours % 12;
  return `${display}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

/* -------------------------------------------------------------- date field */

const isoToDisplay = (iso) => {
  if (!iso || iso.length < 10) return '';
  const [year, month, day] = iso.split('-');
  return `${day}/${month}/${year}`;
};

const displayToIso = (display) => {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(display.trim());
  if (!match) return '';
  const [, d, m, y] = match;
  const day = Number(d);
  const month = Number(m);
  const probe = new Date(`${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00`);
  if (Number.isNaN(probe.getTime()) || probe.getDate() !== day || probe.getMonth() + 1 !== month) return '';
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const YEARS_PER_PAGE = 12;

/**
 * A text field that always shows and accepts DD/MM/YYYY, backed by a real
 * ISO value so every existing caller — buildForm's `values[name] = input.value`,
 * direct `input.value = x` assignment, `onchange: (e) => e.target.value` — keeps
 * working exactly as it did with a native `<input type="date">`. The native
 * picker's on-screen format follows OS/browser locale and can't be forced to
 * DD/MM/YYYY from app code, so this replaces it outright rather than fighting it.
 *
 * The calendar works like a desktop date picker: the month and year in its
 * header are buttons into a month grid and a year grid, so a date decades away
 * (a date of birth) is three taps instead of hundreds of ‹ presses.
 *
 *   min / max     ISO bounds; dates outside them are shown but disabled
 *   startView     'days' (default) | 'months' | 'years' — where an empty
 *                 field's calendar opens; a filled one always opens on its day
 *   defaultDate   the ISO date an empty field's calendar opens around
 */
export function dateField({
  name,
  value = '',
  placeholder = 'DD/MM/YYYY',
  onchange,
  class: className,
  min,
  max,
  startView = 'days',
  defaultDate,
} = {}) {
  let isoValue = value || '';
  const listeners = new Set();
  if (typeof onchange === 'function') listeners.add(onchange);

  const text = h('input', { type: 'text', inputmode: 'numeric', placeholder, autocomplete: 'off' });
  const toggle = h('button', { type: 'button', class: 'date-toggle', 'aria-label': 'Open calendar' }, renderIcon('calendar', { size: 16 }));
  const panel = h('div', { class: 'date-panel', style: 'display:none', role: 'dialog', 'aria-label': 'Choose a date' });
  const wrap = h('div', { class: `date-field${className ? ` ${className}` : ''}` }, text, toggle, panel);

  const fireChange = () => {
    for (const fn of listeners) fn({ target: wrap });
  };

  const setIso = (iso, { silent = false } = {}) => {
    isoValue = iso || '';
    text.value = isoToDisplay(isoValue);
    if (!silent) fireChange();
  };

  const pad = (n) => String(n).padStart(2, '0');
  const isoOf = (year, month, day) => `${year}-${pad(month + 1)}-${pad(day)}`;
  const inRange = (iso) => (!min || iso >= min) && (!max || iso <= max);
  // A month or year is selectable when any day of it is.
  const monthInRange = (year, month) =>
    (!min || isoOf(year, month, new Date(year, month + 1, 0).getDate()) >= min) && (!max || isoOf(year, month, 1) <= max);
  const yearInRange = (year) => (!min || `${year}-12-31` >= min) && (!max || `${year}-01-01` <= max);

  let view = { year: 0, month: 0, mode: 'days' };

  const navButton = (label, ariaLabel, onClick, disabled = false) =>
    h('button', { type: 'button', class: 'icon-btn date-nav', 'aria-label': ariaLabel, disabled, onclick: onClick }, label);
  const headButton = (label, ariaLabel, onClick) =>
    h('button', { type: 'button', class: 'date-head-btn', 'aria-label': ariaLabel, onclick: onClick }, label, renderIcon('chevronDown', { size: 13 }));

  function daysView() {
    const { year, month } = view;
    const prev = month === 0 ? { year: year - 1, month: 11 } : { year, month: month - 1 };
    const next = month === 11 ? { year: year + 1, month: 0 } : { year, month: month + 1 };
    const header = h(
      'div',
      { class: 'date-panel-head' },
      navButton('‹', 'Previous month', () => go({ ...prev, mode: 'days' }), !monthInRange(prev.year, prev.month)),
      h(
        'div',
        { class: 'date-head-picks' },
        headButton(MONTH_NAMES[month], 'Choose month', () => go({ ...view, mode: 'months' })),
        headButton(String(year), 'Choose year', () => go({ ...view, mode: 'years' })),
      ),
      navButton('›', 'Next month', () => go({ ...next, mode: 'days' }), !monthInRange(next.year, next.month)),
    );

    const startOffset = (new Date(year, month, 1).getDay() + 6) % 7; // week starts Monday
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayIso = today();
    const cells = [];
    for (let i = 0; i < startOffset; i++) cells.push(h('span', { class: 'date-cell empty' }));
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = isoOf(year, month, day);
      const classes = ['date-cell'];
      if (iso === isoValue) classes.push('selected');
      if (iso === todayIso) classes.push('today');
      cells.push(
        h(
          'button',
          {
            type: 'button',
            class: classes.join(' '),
            disabled: !inRange(iso),
            'aria-pressed': iso === isoValue ? 'true' : 'false',
            onclick: () => {
              setIso(iso);
              closePanel();
            },
          },
          String(day),
        ),
      );
    }
    return [
      header,
      h('div', { class: 'date-grid date-weekdays' }, ...['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => h('span', {}, d))),
      h('div', { class: 'date-grid' }, ...cells),
    ];
  }

  function monthsView() {
    const { year } = view;
    const selected = isoValue ? { year: Number(isoValue.slice(0, 4)), month: Number(isoValue.slice(5, 7)) - 1 } : null;
    return [
      h(
        'div',
        { class: 'date-panel-head' },
        navButton('‹', 'Previous year', () => go({ ...view, year: year - 1 }), !yearInRange(year - 1)),
        h('div', { class: 'date-head-picks' }, headButton(String(year), 'Choose year', () => go({ ...view, mode: 'years' }))),
        navButton('›', 'Next year', () => go({ ...view, year: year + 1 }), !yearInRange(year + 1)),
      ),
      h(
        'div',
        { class: 'date-grid date-grid-wide' },
        ...MONTH_NAMES.map((label, month) =>
          h(
            'button',
            {
              type: 'button',
              class: `date-cell${selected?.year === year && selected.month === month ? ' selected' : ''}`,
              disabled: !monthInRange(year, month),
              onclick: () => go({ year, month, mode: 'days' }),
            },
            label.slice(0, 3),
          ),
        ),
      ),
    ];
  }

  function yearsView() {
    const first = view.year - (((view.year % YEARS_PER_PAGE) + YEARS_PER_PAGE) % YEARS_PER_PAGE);
    const last = first + YEARS_PER_PAGE - 1;
    const selectedYear = isoValue ? Number(isoValue.slice(0, 4)) : null;
    const thisYear = Number(today().slice(0, 4));
    return [
      h(
        'div',
        { class: 'date-panel-head' },
        navButton('‹', 'Earlier years', () => go({ ...view, year: view.year - YEARS_PER_PAGE }), !yearInRange(first - 1)),
        h('span', { class: 'date-head-range' }, `${first} – ${last}`),
        navButton('›', 'Later years', () => go({ ...view, year: view.year + YEARS_PER_PAGE }), !yearInRange(last + 1)),
      ),
      h(
        'div',
        { class: 'date-grid date-grid-wide' },
        ...Array.from({ length: YEARS_PER_PAGE }, (_, i) => first + i).map((year) =>
          h(
            'button',
            {
              type: 'button',
              class: `date-cell${year === selectedYear ? ' selected' : ''}${year === thisYear ? ' today' : ''}`,
              disabled: !yearInRange(year),
              onclick: () => go({ ...view, year, mode: 'months' }),
            },
            String(year),
          ),
        ),
      ),
    ];
  }

  function renderPanel() {
    const body = view.mode === 'years' ? yearsView() : view.mode === 'months' ? monthsView() : daysView();
    const todayIso = today();
    const foot = h(
      'div',
      { class: 'date-panel-foot' },
      h(
        'button',
        {
          type: 'button',
          class: 'date-foot-btn',
          onclick: () => {
            setIso('');
            closePanel();
          },
        },
        'Clear',
      ),
      inRange(todayIso)
        ? h(
            'button',
            {
              type: 'button',
              class: 'date-foot-btn primary',
              onclick: () => {
                setIso(todayIso);
                closePanel();
              },
            },
            'Today',
          )
        : null,
    );
    clear(panel).append(...body, foot);
  }

  function go(next) {
    view = next;
    renderPanel();
    placePanel();
  }

  // Fixed-position + JS placement (rather than absolute + CSS anchoring) so the
  // panel escapes any scroll-clipping ancestor (.table-wrap, .seatmap-tabs) and
  // stays on-screen when the field sits near the right edge of a narrow viewport.
  function placePanel() {
    const rect = wrap.getBoundingClientRect();
    const panelWidth = panel.offsetWidth || 260;
    const panelHeight = panel.offsetHeight || 300;
    const margin = 8;

    let left = rect.left;
    if (left + panelWidth > window.innerWidth - margin) left = window.innerWidth - panelWidth - margin;
    if (left < margin) left = margin;

    let top = rect.bottom + 6;
    if (top + panelHeight > window.innerHeight - margin && rect.top - panelHeight - 6 > margin) {
      top = rect.top - panelHeight - 6;
    }

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    // position: fixed is relative to the viewport only when no ancestor has a
    // transform, filter or backdrop-filter — and the modal backdrop blurs, so
    // inside a scrolled sheet the panel would land off-screen. Measure where
    // it actually went and correct by the difference.
    const actual = panel.getBoundingClientRect();
    const dx = actual.left - left;
    const dy = actual.top - top;
    if (dx || dy) {
      panel.style.left = `${left - dx}px`;
      panel.style.top = `${top - dy}px`;
    }
  }

  function onReposition() {
    if (panel.style.display !== 'none') placePanel();
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      // Close the calendar, not the modal the field may sit in.
      event.stopPropagation();
      closePanel();
      toggle.focus();
    }
  }

  function openPanel() {
    let base = isoValue || defaultDate || today();
    if (!isoValue && max && base > max) base = max;
    if (!isoValue && min && base < min) base = min;
    const d = new Date(`${base}T00:00:00`);
    view = { year: d.getFullYear(), month: d.getMonth(), mode: isoValue ? 'days' : startView };
    renderPanel();
    panel.style.display = 'block';
    placePanel();
    document.addEventListener('mousedown', onOutsideClick, true);
    document.addEventListener('touchstart', onOutsideClick, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onReposition, true);
    window.addEventListener('resize', onReposition);
  }

  function closePanel() {
    panel.style.display = 'none';
    document.removeEventListener('mousedown', onOutsideClick, true);
    document.removeEventListener('touchstart', onOutsideClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onReposition, true);
    window.removeEventListener('resize', onReposition);
  }

  function onOutsideClick(event) {
    if (!wrap.contains(event.target)) closePanel();
  }

  toggle.addEventListener('click', () => {
    if (panel.style.display === 'none') openPanel();
    else closePanel();
  });

  text.addEventListener('change', () => {
    if (text.value.trim() === '') {
      setIso('');
      return;
    }
    const iso = displayToIso(text.value);
    if (iso && inRange(iso)) setIso(iso);
    else text.value = isoToDisplay(isoValue); // invalid or out-of-range typed text: revert to last good value
  });

  setIso(isoValue, { silent: true });
  if (name) {
    wrap.dataset.name = name;
    wrap.setAttribute('name', name);
  }

  Object.defineProperty(wrap, 'value', {
    get: () => isoValue,
    set: (v) => setIso(v, { silent: true }),
  });
  Object.defineProperty(wrap, 'name', { value: name, writable: true });
  wrap.addEventListener = (type, fn) => { if (type === 'change') listeners.add(fn); };
  wrap.focus = () => text.focus();

  return wrap;
}

export function relativeDays(isoDate) {
  if (!isoDate) return null;
  const target = new Date(`${String(isoDate).slice(0, 10)}T00:00:00`);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return Math.round((target - start) / 86_400_000);
}

export function expiryLabel(endDate) {
  const days = relativeDays(endDate);
  if (days === null) return h('span', { class: 'badge grey' }, 'No membership');
  if (days < 0) return h('span', { class: 'badge red' }, `Expired ${Math.abs(days)}d ago`);
  if (days === 0) return h('span', { class: 'badge amber' }, 'Ends today');
  if (days <= 7) return h('span', { class: 'badge amber' }, `${days}d left`);
  return h('span', { class: 'badge green' }, `${days}d left`);
}

export const initials = (first = '', last = '') =>
  `${(first[0] || '').toUpperCase()}${(last[0] || '').toUpperCase()}` || '?';

export const fullName = (person) => `${person.first_name || ''} ${person.last_name || ''}`.trim();

export const today = () => new Date().toLocaleDateString('en-CA');

export const addDays = (isoDate, days) => {
  const d = new Date(`${isoDate}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
};

export const STATUS_TONE = {
  active: 'green',
  expired: 'red',
  cancelled: 'grey',
  frozen: 'blue',
  inactive: 'grey',
  operational: 'green',
  maintenance: 'amber',
  retired: 'grey',
  booked: 'blue',
  attended: 'green',
  no_show: 'red',
};

/** Badge colour per check-in channel, so the desk can see at a glance how
 * people are getting in. */
export const SOURCE_TONE = {
  biometric: 'violet',
  qr: 'blue',
  device: 'green',
  desk: 'grey',
};

export const sourceBadge = (source) =>
  h('span', { class: `badge ${SOURCE_TONE[source] || 'grey'}` }, source);

/** `dot` prefixes the pill with a filled status dot in the same tone — the
 * lifecycle badges are scanned down a column, and the dot is what makes a
 * change of state visible before the word is read. */
export const statusBadge = (status) =>
  h('span', { class: `badge dot ${STATUS_TONE[status] || 'grey'}` }, String(status || '').replace('_', ' '));

/**
 * A toolbar control with its caption attached — "From [date]".
 *
 * Pairing them in one flex box is what keeps the caption from being orphaned on
 * the line above its input when a toolbar wraps on a narrow screen.
 */
export const labelledControl = (text, control) =>
  h('label', { class: 'toolbar-pair' }, h('span', { class: 'muted' }, text), control);

export const personCell = (person) =>
  h(
    'div',
    { class: 'person' },
    person.photo_url
      ? h('img', { class: 'avatar', src: person.photo_url, alt: '' })
      : h('div', { class: 'avatar' }, initials(person.first_name, person.last_name)),
    h(
      'div',
      { class: 'meta' },
      h('div', { class: 'name' }, fullName(person)),
      h('div', { class: 'sub' }, person.code || person.email || ''),
    ),
  );

/* ------------------------------------------------------------------ toasts */

const TOAST_ICON = { success: 'checkCircle', error: 'xCircle', info: 'info' };

/* On a phone a toast is a native-style snackbar: one at a time (a new one
   replaces the last, as Android does), and tap or a sideways swipe dismisses it. */
const phoneToasts = () => window.matchMedia('(max-width: 560px)').matches;

function swipeToDismiss(node) {
  let startX = null;
  let dx = 0;
  node.addEventListener('pointerdown', (event) => {
    startX = event.clientX;
    dx = 0;
    node.style.transition = 'none';
  });
  node.addEventListener('pointermove', (event) => {
    if (startX === null) return;
    dx = event.clientX - startX;
    node.style.transform = `translateX(${dx}px)`;
    node.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 220));
  });
  const end = () => {
    if (startX === null) return;
    startX = null;
    node.style.transition = '';
    if (Math.abs(dx) > 80) {
      node.style.transform = `translateX(${dx > 0 ? 120 : -120}%)`;
      node.style.opacity = '0';
      setTimeout(() => node.remove(), 200);
    } else if (Math.abs(dx) < 6) {
      removeAnimated(node, 'leaving', 300);
    } else {
      node.style.transform = '';
      node.style.opacity = '';
    }
  };
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
}

export function toast(message, kind = 'success') {
  const node = h(
    'div',
    { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast-icon' }, renderIcon(TOAST_ICON[kind] || 'info', { size: 14, stroke: 2.4 })),
    h('span', { class: 'toast-text' }, message),
  );
  const stack = document.getElementById('toasts');
  if (phoneToasts()) {
    stack.querySelectorAll('.toast:not(.toast-update)').forEach((old) => old.remove());
    swipeToDismiss(node);
  }
  stack.append(node);
  setTimeout(() => removeAnimated(node, 'leaving', 300), kind === 'error' ? 6000 : 3200);
}

/* -------------------------------------------------------------- back stack */

/**
 * What the phone's back button (or gesture) closes, innermost first: a sheet,
 * a pushed screen, a store page, a tab other than Home. Without an entry of
 * ours in history, a back press in the installed app has nothing to undo and
 * closes the whole app.
 *
 * However many layers are open, they share a single history entry (the
 * "trap"): a back press pops it, the top layer's onBack runs, and the trap is
 * re-armed while anything is left. A layer closed in code (an X, a Save) just
 * leaves the stack — history never has to be rewound by a count that a
 * navigation in the meantime could have made wrong.
 */
const backLayers = [];
/** The trap entry's URL while history sits on it, otherwise null. */
let trapUrl = null;
let ignoreNextPop = false;
let listening = false;

function armTrap() {
  // Hooked up on first use rather than at import, so ui.js still loads
  // where there is no real window (the unit tests).
  if (!listening) {
    window.addEventListener('popstate', onPopState);
    listening = true;
  }
  if (trapUrl === window.location.href) return;
  history.pushState({ backTrap: true }, '', window.location.href);
  trapUrl = window.location.href;
}

/** Drops the trap once nothing is left to close, so the next back press
 * leaves the app the way it would on its home screen. Deferred a tick: a
 * close is often followed straight away by a new sheet (which keeps the
 * trap) or a route change (which leaves it behind, harmlessly). */
function releaseTrap() {
  setTimeout(() => {
    if (backLayers.length || trapUrl === null) return;
    const onTrap = window.location.href === trapUrl;
    trapUrl = null;
    if (!onTrap) return;
    ignoreNextPop = true;
    history.back();
  });
}

function onPopState() {
  if (ignoreNextPop) {
    ignoreNextPop = false;
    return;
  }
  if (trapUrl === null) return; // Not ours: the hash router's own history.
  const sameUrl = window.location.href === trapUrl;
  trapUrl = null;
  if (!sameUrl) {
    // A route change, not a back press: the layers belonged to the old view.
    backLayers.length = 0;
    return;
  }
  closeTopLayer();
  if (backLayers.length) armTrap();
}

/** An onBack returns false when what it would close is already gone (its view
 * was replaced), so the press falls through to the layer under it instead of
 * doing nothing. */
function closeTopLayer() {
  let layer;
  while ((layer = backLayers.pop()) && layer.onBack() === false);
}

/** Registers something the back button should close; `onBack` closes it. */
export function pushBackLayer(onBack) {
  const layer = { onBack };
  backLayers.push(layer);
  armTrap();
  return layer;
}

/** For a layer closed some other way (its X, a Save): back no longer has it to close. */
export function removeBackLayer(layer) {
  const index = backLayers.indexOf(layer);
  if (index === -1) return;
  backLayers.splice(index, 1);
  if (!backLayers.length) releaseTrap();
}

/** An on-screen back arrow: closes the top layer exactly as the phone's back would. */
export function goBack() {
  if (!backLayers.length) return;
  closeTopLayer();
  if (!backLayers.length) releaseTrap();
}

/** The Android app's back button (MainActivity.java): false when nothing is
 * left to close, and the app should leave to the home screen. */
export function handleBackButton() {
  if (!backLayers.length) return false;
  goBack();
  return true;
}

/* ------------------------------------------------------------------- modal */

let modalCount = 0;

/* ------------------------------------------------------------------ motion */

const REVEAL_EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';
const lastReveal = new WeakMap();

/** Fades (and, where it is safe, lifts) an element in. */
export function revealElement(el, { duration = 240, distance = 8 } = {}) {
  if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
  if (!el.isConnected || !el.getClientRects().length) return; // Still hidden by an ancestor.
  // Something toggled on and off in quick succession (a ticking timer row)
  // shouldn't flicker every time it comes back.
  const now = performance.now();
  if (now - (lastReveal.get(el) ?? -1e9) < 600) return;
  lastReveal.set(el, now);
  const style = getComputedStyle(el);
  // A transform of our own would fight one the element already has (a
  // translate(-50%) centring) and briefly trap fixed-position children.
  const lift = distance && style.transform === 'none' && style.position !== 'fixed' && style.display !== 'inline';
  el.animate(
    lift
      ? [{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'none' }]
      : [{ opacity: 0 }, { opacity: 1 }],
    { duration, easing: REVEAL_EASE },
  );
}

let motionInstalled = false;

/**
 * App-wide "nothing snaps open": anything that goes from hidden to shown —
 * a pane un-hidden with the `.hidden` class or the `hidden` attribute, a
 * <details> expanding — eases in, without every view having to ask for it.
 * Dialogs, sheets, toasts, tabs and pushed screens have their own CSS motion.
 */
export function installMotion() {
  if (motionInstalled || typeof MutationObserver !== 'function' || !document.body) return;
  motionInstalled = true;
  const wasHidden = (record) => {
    const el = record.target;
    if (record.attributeName === 'hidden') return record.oldValue !== null && !el.hidden;
    return /(^|\s)hidden(\s|$)/.test(record.oldValue || '') && !el.classList.contains('hidden');
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.target.nodeType === 1 && wasHidden(record)) revealElement(record.target);
    }
  }).observe(document.body, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['class', 'hidden'] });

  document.addEventListener(
    'toggle',
    (event) => {
      const el = event.target;
      if (el.tagName !== 'DETAILS' || !el.open) return;
      for (const child of el.children) if (child.tagName !== 'SUMMARY') revealElement(child, { distance: 6 });
    },
    true,
  );
}

/** True when the user (or the phone's "remove animations") asked for less motion. */
export function prefersReducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Plays an element's exit animation (the `.closing` / `.leaving` class CSS
 * gives it) and removes it afterwards. The timeout is the safety net for an
 * animation that never fires its end event (display:none, a hidden tab).
 */
export function removeAnimated(node, className = 'closing', fallbackMs = 320) {
  if (!node || !node.isConnected) return;
  if (prefersReducedMotion()) {
    node.remove();
    return;
  }
  node.classList.add(className);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    node.remove();
  };
  node.addEventListener('animationend', (event) => event.target === node && finish());
  setTimeout(finish, fallbackMs);
}

function dismissModal(backdrop) {
  if (backdrop.classList.contains('closing')) return;
  removeBackLayer(backdrop.backLayer);
  if (backdrop.onCloseCallback) backdrop.onCloseCallback();
  modalCount--;
  removeAnimated(backdrop, 'closing', 340);
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  // A dialog still playing its close animation is already gone as far as
  // callers are concerned, so "close the top one" skips past it.
  const open = [...root.children].filter((el) => !el.classList.contains('closing'));
  const last = open[open.length - 1];
  if (last) dismissModal(last);
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && modalCount > 0) {
    closeModal();
  }
});

/**
 * On a phone a dialog is a bottom sheet with a grab handle (app.css, max-width
 * 560px); pulling it down closes it, like a native sheet. The pull only takes
 * over when everything scrollable under the finger is already at its top, so
 * scrolling a chat or a long form back up still scrolls. Fields, sliders and
 * sideways strips (chips, carousels) keep their own gestures.
 */
const SHEET_QUERY = '(max-width: 560px)';
function dragToClose(backdrop, sheet) {
  if (!sheet || typeof window.matchMedia !== 'function') return;
  let startX = 0;
  let startY = 0;
  let startT = 0;
  let state = 'idle'; // idle | pending | dragging | off
  let dy = 0;

  const atTop = (target) => {
    for (let el = target; el && el !== backdrop.parentNode; el = el.parentElement) {
      if (el.scrollTop > 0) return false;
      if (el === backdrop) break;
    }
    return true;
  };
  const settle = (to, done) => {
    sheet.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.25, 1)';
    sheet.style.transform = to ? `translate3d(0, ${to}, 0)` : '';
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      sheet.style.transition = '';
      done?.();
    };
    sheet.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, 260);
  };

  sheet.addEventListener(
    'touchstart',
    (event) => {
      state = 'off';
      if (event.touches.length !== 1 || !window.matchMedia(SHEET_QUERY).matches) return;
      if (backdrop.classList.contains('closing')) return;
      if (event.target.closest('input, textarea, select, [contenteditable="true"], .coach-panel, [data-no-sheet-drag]')) return;
      if (!atTop(event.target)) return;
      const t = event.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      startT = event.timeStamp;
      dy = 0;
      state = 'pending';
    },
    { passive: true },
  );

  sheet.addEventListener(
    'touchmove',
    (event) => {
      if (state === 'off' || state === 'idle') return;
      const t = event.touches[0];
      const moveX = t.clientX - startX;
      const moveY = t.clientY - startY;
      if (state === 'pending') {
        if (Math.abs(moveX) < 8 && Math.abs(moveY) < 8) return;
        // Up, or more sideways than down: a scroll or a swipe, not a pull.
        if (moveY <= 0 || Math.abs(moveX) > moveY) {
          state = 'off';
          return;
        }
        state = 'dragging';
        startY = t.clientY;
        sheet.style.transition = 'none';
        document.activeElement?.blur?.();
      }
      event.preventDefault();
      dy = Math.max(0, t.clientY - startY);
      sheet.style.transform = `translate3d(0, ${dy}px, 0)`;
    },
    { passive: false },
  );

  const end = (event) => {
    const was = state;
    state = 'idle';
    if (was !== 'dragging') return;
    const elapsed = Math.max(1, event.timeStamp - startT);
    const fast = dy / elapsed > 0.6 && dy > 40;
    if (dy > Math.min(140, sheet.offsetHeight * 0.25) || fast) {
      // Carries on from where the finger let go; .is-dragged-out turns off
      // the closing slide-down (app.css), which would restart from the top.
      sheet.classList.add('is-dragged-out');
      settle('100%');
      if (backdrop.isConnected) dismissModal(backdrop);
    } else {
      settle(null);
    }
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}

/**
 * `icon` (a renderIcon name) and `subtitle` give the head a brand tile and a
 * one-line explanation under the title; `className` lets a dialog restyle
 * itself without a global override.
 *
 * `page` opens it as a full screen instead of a sheet: a back arrow on the
 * left, no grab handle or pull-to-close, for a task the member stays in for a
 * while (Track food). The arrow works like the phone's back, so a view the
 * page pushed with pushBackLayer closes before the page does. `action` is a node at the right end of the head.
 */
export function openModal({ title, subtitle, icon, className, body, footer, wide = false, page = false, action = null, onClose, autofocus = true }) {
  const root = document.getElementById('modal-root');
  const backdrop = h(
    'div',
    {
      class: `modal-backdrop${page ? ' is-page' : ''}`,
      onclick: (event) => {
        if (event.target === backdrop) closeModal();
      },
    },
    h(
      'div',
      { class: `modal ${wide ? 'wide' : ''} ${page ? 'is-page' : ''} ${className || ''}` },
      h(
        'div',
        { class: `modal-head${icon ? ' has-icon' : ''}` },
        page ? h('button', { class: 'modal-back', type: 'button', onclick: goBack, 'aria-label': 'Back' }, renderIcon('arrowLeft', { size: 20 })) : null,
        icon ? h('span', { class: 'modal-head-icon' }, renderIcon(icon, { size: 30, stroke: 2 })) : null,
        subtitle ? h('div', { class: 'modal-head-text' }, h('h2', {}, title), h('p', {}, subtitle)) : h('h2', {}, title),
        h('div', { class: 'spacer' }),
        action,
        page ? null : h('button', { class: 'icon-btn', onclick: closeModal, title: 'Close', 'aria-label': 'Close' }, renderIcon('close', { size: 18 })),
      ),
      h('div', { class: 'modal-body' }, body),
      footer ? h('div', { class: 'modal-foot' }, footer) : null,
    ),
  );
  backdrop.onCloseCallback = onClose;
  backdrop.backLayer = pushBackLayer(() => {
    if (!backdrop.isConnected) return false;
    dismissModal(backdrop);
  });
  root.append(backdrop);
  modalCount++;
  if (!page) dragToClose(backdrop, backdrop.firstElementChild);

  // autofocus:false for a sheet whose field shouldn't pop the phone's
  // keyboard before it has even slid in (Ask Coach).
  const firstInput = autofocus ? backdrop.querySelector('input, select, textarea') : null;
  if (firstInput) firstInput.focus();
  return backdrop;
}

/** Runs `load` once `el` comes within a screen of view; at once without IntersectionObserver. */
const nearViewportLoads = new WeakMap();
const nearViewport =
  typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            nearViewport.unobserve(entry.target);
            nearViewportLoads.get(entry.target)?.();
            nearViewportLoads.delete(entry.target);
          }
        },
        // scrollMargin stretches the scrolling list's own clip too, so rows
        // just under a sheet's fold load before they slide in.
        { rootMargin: '400px 0px', scrollMargin: '400px 0px' },
      )
    : null;
function whenNearViewport(el, load) {
  if (!nearViewport) return load();
  nearViewportLoads.set(el, load);
  nearViewport.observe(el);
}

/**
 * First frames already drawn, by media URL. The live logger rebuilds a whole
 * card every time a set is ticked; with this the new card's thumbnail is
 * painted straight away instead of fetching and decoding the clip again.
 * Each entry is `{ canvas, full }` — `full` when the source was no bigger than
 * asked for, so no later, larger request needs a sharper copy.
 */
const stills = new Map();
const stillWaiters = new Map();

function copyStill(canvas, still) {
  canvas.width = still.width;
  canvas.height = still.height;
  canvas.getContext('2d')?.drawImage(still, 0, 0);
}

/** Paints the demo's first frame onto `canvas`: at once from the cache, else when it nears the viewport. */
function showStill(canvas, url, type) {
  const cached = stills.get(url);
  if (cached) copyStill(canvas, cached.canvas);
  whenNearViewport(canvas, () => {
    // Sized to the box it is shown in, not the source: a full-HD frame per
    // row would hold megabytes for a 56px disc.
    const box = canvas.getBoundingClientRect();
    const wanted = Math.max(box.width, box.height) * (window.devicePixelRatio || 1) || 360;
    const have = stills.get(url);
    if (have && (have.full || Math.min(have.canvas.width, have.canvas.height) >= wanted * 0.9)) {
      if (have !== cached) copyStill(canvas, have.canvas);
      return;
    }
    requestStill(url, type, wanted, (still) => copyStill(canvas, still.canvas));
  });
}

/** An exercise demo's still (a video's first good frame) as a canvas at least
 * `wanted` px on its short side, for drawing elsewhere — the Android app's
 * workout notification. Null when it can't be fetched in time. */
export function loadStill(url, type, wanted) {
  const have = stills.get(url);
  if (have && (have.full || Math.min(have.canvas.width, have.canvas.height) >= wanted * 0.9)) {
    return Promise.resolve(have.canvas);
  }
  return new Promise((resolve) => {
    // A failed load tells no one (see fail below), so give up after a while.
    const timer = setTimeout(() => resolve(null), 10_000);
    requestStill(url, type, wanted, (still) => {
      clearTimeout(timer);
      resolve(still.canvas);
    });
  });
}

/** One fetch per URL however many thumbnails ask for it at once. */
function requestStill(url, type, wanted, onReady) {
  const waiting = stillWaiters.get(url);
  if (waiting) return waiting.push(onReady);
  stillWaiters.set(url, [onReady]);

  const finish = (source, width, height) => {
    const scale = Math.min(1, wanted / Math.min(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
    const still = { canvas, full: scale === 1 };
    stills.set(url, still);
    const waiters = stillWaiters.get(url) ?? [];
    stillWaiters.delete(url);
    for (const ready of waiters) ready(still);
  };
  // A failed load leaves the tile blank and lets the next render try again.
  const fail = () => stillWaiters.delete(url);

  if (type === 'video') return grabVideoFrame(url, finish, fail);
  const frame = new Image();
  frame.decoding = 'async';
  frame.onload = () => finish(frame, frame.naturalWidth, frame.naturalHeight);
  frame.onerror = fail;
  frame.crossOrigin = serverOrigin(url);
  frame.src = serverUrl(url);
}

/** True when a frame is near-black — a clip that fades in, or a frame the decoder hadn't filled yet. */
function isDarkFrame(source) {
  try {
    const probe = document.createElement('canvas');
    probe.width = probe.height = 8;
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, 8, 8);
    const px = ctx.getImageData(0, 0, 8, 8).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += px[i] + px[i + 1] + px[i + 2];
    return sum / (64 * 3) < 16;
  } catch {
    return false; // a cross-origin clip can't be read back; take its frame as it is
  }
}

/** Loads the clip off-screen, hands over its first real frame, then lets the clip go. */
function grabVideoFrame(url, onFrame, onFail) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  let done = false;
  let lookedLater = false;
  const release = () => {
    clearTimeout(nudge);
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
  const grab = () => {
    if (done || video.seeking || video.readyState < 2 || !video.videoWidth) return;
    // A black opening frame is either a fade-in or a frame not decoded yet;
    // either way a moment into the clip is the better picture.
    if (!lookedLater && isDarkFrame(video)) {
      lookedLater = true;
      video.pause();
      video.currentTime = Math.min(1, (video.duration || 4) / 4);
      return;
    }
    done = true;
    onFrame(video, video.videoWidth, video.videoHeight);
    release();
  };
  for (const type of ['loadeddata', 'seeked', 'timeupdate']) video.addEventListener(type, grab);
  video.addEventListener('error', () => {
    if (done) return;
    done = true;
    release();
    onFail();
  });
  // "#t=0.001" asks for the first real frame rather than a blank one.
  video.crossOrigin = serverOrigin(url);
  video.src = serverUrl(url.includes('#') ? url : `${url}#t=0.001`);
  // iOS won't buffer a detached clip on preload alone; a muted inline play()
  // is allowed and gets the first frame decoded.
  const nudge = setTimeout(() => {
    if (!done) video.play()?.catch(() => {});
  }, 1500);
}

/**
 * What a clip shows until its first frame decodes: its still when a
 * thumbnail already drew one, else nothing at all (see h()).
 */
function videoPoster(url) {
  const still = stills.get(url);
  if (still) {
    try {
      return still.canvas.toDataURL('image/jpeg', 0.85);
    } catch {
      // a tainted canvas can't be read back; fall through to the blank one
    }
  }
  return BLANK_POSTER;
}

/**
 * An exercise's demo — image, GIF or looping clip — or null when it has none,
 * so a caller can `?? fallback`. A clip plays muted and inline: browsers only
 * autoplay video that is both, and a demo must never grab the sound.
 *
 * `still` is for thumbnails in a list: a clip's or GIF's first frame is drawn
 * once onto a canvas, so a screen of rows isn't decoding a dozen animations
 * at once. The demo only moves once the member opens it. Stills also wait
 * until they scroll near the viewport before fetching anything, as
 * `loading="lazy"` does for an <img> — a list of 150 rows would otherwise pull
 * every GIF and clip header up front.
 *
 * A canvas rather than a paused <video> for clips: Android Chrome drops a
 * paused video's frame when the element leaves the document or is rebuilt, so
 * a searched-away row or a re-rendered logger card came back as a black tile.
 * Drawn frames are cached by URL (see `stills`), so a rebuild repaints at once.
 */
export function exerciseMedia(item, { className = '', still = false } = {}) {
  if (!item?.media_url) return null;
  if (still && (item.media_type === 'video' || item.media_type === 'gif')) {
    const canvas = h('canvas', { class: className, 'aria-hidden': 'true' });
    showStill(canvas, item.media_url, item.media_type);
    return canvas;
  }
  if (item.media_type === 'video') {
    const video = h('video', {
      class: className,
      src: item.media_url,
      poster: videoPoster(item.media_url),
      loop: '',
      playsinline: '',
      preload: 'metadata',
      'aria-hidden': 'true',
    });
    video.muted = true;
    video.autoplay = true;
    return video;
  }
  return h('img', { class: className, src: item.media_url, alt: '', loading: 'lazy', decoding: 'async' });
}

/* -------------------------------------------------------------------- forms */

/**
 * Builds a form from field descriptors and wires up server-side field errors.
 * fields: [{ name, label, type, options, value, required, full, placeholder, step, hint }]
 */
/** `cancel: false` drops the Cancel button, for a form on a page rather than in a modal. */
export function buildForm(fields, { onSubmit, submitLabel = 'Save', wide = false, cancel = true }) {
  const inputs = new Map();
  const grid = h('div', { class: 'form-grid' });

  for (const field of fields) {
    if (!field) continue;
    let input;
    if (field.type === 'select') {
      input = h(
        'select',
        { name: field.name },
        ...(field.options || []).map((option) =>
          h('option', { value: option.value, selected: String(option.value) === String(field.value ?? '') }, option.label),
        ),
      );
    } else if (field.type === 'textarea') {
      input = h('textarea', { name: field.name, placeholder: field.placeholder || '' }, field.value ?? '');
    } else if (field.type === 'date') {
      input = dateField({ name: field.name, value: field.value ?? '' });
    } else {
      input = h('input', {
        name: field.name,
        type: field.type || 'text',
        value: field.value ?? '',
        placeholder: field.placeholder || '',
        step: field.step,
        min: field.min,
        max: field.max,
        list: field.list,
      });
    }
    inputs.set(field.name, input);

    const errorNode = h('div', { class: 'field-error', style: 'display:none' });
    grid.append(
      h(
        'label',
        { class: `field ${field.full ? 'full' : ''}` },
        h('span', {}, field.label, field.required ? h('span', { class: 'req' }, ' *') : ''),
        input,
        field.hint ? h('div', { class: 'muted', style: 'font-size:12px;margin-top:4px' }, field.hint) : null,
        errorNode,
      ),
    );
    input.dataset.errorFor = field.name;
    input.errorNode = errorNode;
  }

  const submit = h('button', { class: 'btn primary', type: 'submit' }, submitLabel);
  const form = h(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        for (const input of inputs.values()) {
          input.errorNode.style.display = 'none';
        }
        const values = {};
        for (const [name, input] of inputs) values[name] = input.value;

        submit.disabled = true;
        try {
          await onSubmit(values);
        } catch (err) {
          if (err.details && Object.keys(err.details).length) {
            const unmapped = [];
            for (const [name, message] of Object.entries(err.details)) {
              const input = inputs.get(name);
              if (input) {
                input.errorNode.textContent = message;
                input.errorNode.style.display = 'block';
              } else {
                unmapped.push(`${name.replace('_', ' ')} ${message}`);
              }
            }
            if (unmapped.length) {
              toast(`${err.message || 'Could not save'}: ${unmapped.join(', ')}`, 'error');
            } else {
              toast(err.message || 'Could not save', 'error');
            }
          } else {
            toast(err.message || 'Could not save', 'error');
          }
        } finally {
          submit.disabled = false;
        }
      },
    },
    grid,
    h(
      'div',
      { class: 'modal-foot', style: 'padding:8px 0 0;border:none' },
      cancel ? h('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Cancel') : null,
      submit,
    ),
  );
  form.classList.toggle('wide', wide);
  return form;
}

export function confirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  danger = false,
  onConfirm,
  secondaryLabel,
  onSecondary,
}) {
  const confirm = h(
    'button',
    {
      class: `btn ${danger ? 'danger' : 'primary'}`,
      onclick: async () => {
        confirm.disabled = true;
        try {
          await onConfirm();
          closeModal();
        } catch (err) {
          toast(err.message || 'Action failed', 'error');
          confirm.disabled = false;
        }
      },
    },
    confirmLabel,
  );
  const footer = [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel')];
  if (secondaryLabel && onSecondary) {
    const secondary = h(
      'button',
      {
        class: 'btn ghost',
        onclick: async () => {
          secondary.disabled = true;
          try {
            await onSecondary();
          } catch (err) {
            toast(err.message || 'Action failed', 'error');
          } finally {
            secondary.disabled = false;
          }
        },
      },
      secondaryLabel,
    );
    footer.push(secondary);
  }
  footer.push(confirm);
  openModal({
    title,
    body: h('p', { class: 'muted', style: 'margin:0' }, message),
    footer,
  });
}

/* ------------------------------------------------------------------- tables */

/**
 * The "nothing here yet" state: an icon over the line, so an empty list reads as
 * a finished page rather than a failed load. `title` and `action` are optional —
 * a bare message is still the common case.
 */
export const emptyState = (message, { icon = 'inbox', title, action } = {}) =>
  h(
    'div',
    { class: 'empty' },
    renderIcon(icon, { size: 20 }),
    title ? h('div', { class: 'empty-title' }, title) : null,
    h('p', {}, message),
    action || null,
  );

/**
 * Placeholder blocks shown while a view's data is on its way, shaped like the
 * page that is coming: `cards` is a row of metric tiles over two tall panels
 * (dashboard, reports); `list` is a toolbar over a table of rows (everything
 * else). Cheaper to read than a spinner, and the page doesn't jump on arrival.
 */
export function skeletonPage(variant = 'cards') {
  if (variant === 'list') {
    return h(
      'div',
      { class: 'skeleton-page', 'aria-busy': 'true', 'aria-label': 'Loading' },
      h('div', { class: 'skeleton skeleton-bar' }),
      h(
        'div',
        { class: 'card skeleton-table' },
        ...Array.from({ length: 7 }, () =>
          h(
            'div',
            { class: 'skeleton-row' },
            h('div', { class: 'skeleton skeleton-avatar' }),
            h('div', { class: 'skeleton skeleton-line', style: 'flex:2' }),
            h('div', { class: 'skeleton skeleton-line', style: 'flex:1' }),
            h('div', { class: 'skeleton skeleton-line', style: 'flex:1' }),
          ),
        ),
      ),
    );
  }
  return h(
    'div',
    { class: 'skeleton-page', 'aria-busy': 'true', 'aria-label': 'Loading' },
    h('div', { class: 'grid cols-4' }, ...[0, 1, 2, 3].map(() => h('div', { class: 'skeleton skeleton-card' }))),
    h(
      'div',
      { class: 'grid cols-2' },
      h('div', { class: 'skeleton skeleton-card tall' }),
      h('div', { class: 'skeleton skeleton-card tall' }),
    ),
  );
}

export function table(columns, rows, { onRowClick, empty = 'Nothing here yet' } = {}) {
  if (!rows.length) return emptyState(empty);

  const body = h(
    'tbody',
    {},
    ...rows.map((row) => {
      const tr = h(
        'tr',
        { class: onRowClick ? 'clickable' : '' },
        ...columns.map((column) => h('td', { class: column.align === 'right' ? 'num' : '' }, column.render(row))),
      );
      if (onRowClick) tr.addEventListener('click', () => onRowClick(row));
      return tr;
    }),
  );

  return h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { class: c.align === 'right' ? 'num' : '' }, c.label)))),
      body,
    ),
  );
}

/**
 * `trend` — { positive: true|false|'warn'|null, text: string } — renders a
 * colour-coded pill instead of the plain hint line. null is a neutral grey chip:
 * red and green are for things that are actually bad or good, not for every
 * caption. `pulse` adds a small live indicator next to the icon, for "this
 * number is changing right now" cards (check-ins).
 *
 * `icon` takes an icon name ('members', 'revenue', …) and renders it in a
 * tinted tile; anything renderIcon() doesn't know is used as-is, so a node or a
 * bare glyph still works.
 */
export const stat = (label, value, hint, { accent = false, icon = null, trend = null, pulse = false, onClick = null } = {}) =>
  h(
    'div',
    {
      class: `card stat ${accent ? 'accent' : ''} ${onClick ? 'clickable' : ''}`,
      onclick: onClick,
      tabindex: onClick ? '0' : null,
    },
    h(
      'div',
      { class: 'stat-top' },
      h('div', { class: 'label' }, label),
      icon || pulse
        ? h(
            'div',
            { class: 'stat-aside' },
            pulse ? h('span', { class: 'live-pulse' }, h('span', { class: 'live-pulse-core' })) : null,
            icon ? h('div', { class: 'stat-icon' }, iconOrText(icon, { size: 17 })) : null,
          )
        : null,
    ),
    h('div', { class: 'value' }, value),
    trend
      ? h(
          'span',
          {
            class: `trend-pill ${
              trend.positive === true ? 'pos' : trend.positive === false ? 'neg' : trend.positive === 'warn' ? 'warn' : ''
            }`,
          },
          trend.text,
        )
      : hint
        ? h('div', { class: 'hint' }, hint)
        : null,
  );

/* ------------------------------------------------------------------- charts */

/**
 * Positions a chart's floating tooltip inside its wrapper, flipping to the
 * left of the cursor once it would otherwise overhang the right edge.
 */
function positionChartTooltip(tooltip, wrap, clientX, clientY) {
  const rect = wrap.getBoundingClientRect();
  const relX = clientX - rect.left;
  const relY = clientY - rect.top;
  const overhang = relX + 150 > rect.width;
  tooltip.style.transform = `translate(${overhang ? relX - 150 : relX + 14}px, ${Math.max(relY - 12, 0)}px)`;
}

/**
 * Axis captions: short, currency-free, and compact ("83.9K"), so the left gutter
 * stays narrow whatever the chart plots. The full value is in the tooltip.
 */
const axisNumber = (value) =>
  new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/**
 * Rounds the top corners of a bar only — a plain rx would also round the foot,
 * which sits on the axis and should stay square. `down` flips it for a negative
 * bar that hangs from the zero line.
 */
function barPath(x, y, w, h, r, down = false) {
  const rad = Math.min(r, w / 2, h);
  if (down) {
    return `M${x},${y} H${x + w} V${y + h - rad} Q${x + w},${y + h} ${x + w - rad},${y + h} H${x + rad} Q${x},${y + h} ${x},${y + h - rad} Z`;
  }
  return `M${x},${y + h} V${y + rad} Q${x},${y} ${x + rad},${y} H${x + w - rad} Q${x + w},${y} ${x + w},${y + rad} V${y + h} Z`;
}

let chartSeq = 0;

/**
 * Shared frame for both charts. `draw(width, ctx)` returns the SVG for a given
 * pixel width, and this re-calls it whenever the container is resized.
 *
 * Charts used to be drawn once in a fixed 640-unit space and scaled to fit with
 * a fixed height, which left a wide card with a small chart floating in the
 * middle of it and made text size depend on the card's width. Drawing at the real
 * pixel width keeps type at its true size and fills the card at any size.
 */
function responsiveChart(height, draw) {
  const wrap = h('div', { class: 'chart-wrap', style: `height:${height}px` });
  const tooltip = h('div', { class: 'chart-tooltip' });
  const ctx = { wrap, tooltip, id: `c${chartSeq++}` };
  let painted = 0;

  const paint = (width) => {
    painted = width;
    clear(wrap).append(draw(width, ctx), tooltip);
  };

  // Until the node is attached it has no width; paint a sane default so a chart
  // built off-screen (or in a browser without ResizeObserver) is still correct.
  paint(640);
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver((entries) => {
      const width = Math.round(entries[0].contentRect.width);
      if (width > 0 && Math.abs(width - painted) >= 2) paint(width);
    }).observe(wrap);
  }
  return wrap;
}

/** Gradient shared by a chart's bars or area — brand at the top fading toward the baseline. */
const brandGradient = (id, topOpacity, bottomOpacity, token = 'var(--brand)') =>
  svg(
    'linearGradient',
    { id, x1: 0, y1: 0, x2: 0, y2: 1 },
    svg('stop', { offset: '0%', style: `stop-color:${token};stop-opacity:${topOpacity}` }),
    svg('stop', { offset: '100%', style: `stop-color:${token};stop-opacity:${bottomOpacity}` }),
  );

/** The next "round" number at or above `value`: 1, 2, 2.5, 5 or 10 × 10ⁿ. */
function niceCeil(value) {
  if (value <= 0) return value;
  const exp = 10 ** Math.floor(Math.log10(value));
  const f = value / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

/**
 * Bars on a real axis: three gridlines with captions, rounded tops, and a zero
 * line that bars can hang below when a series goes negative (the P&L report does).
 */
export function barChart(
  data,
  { height = 210, format = (v) => v, label = (d) => d.label, color = 'var(--brand)', ghost = false, peakOnly = false } = {},
) {
  if (!data.length) return emptyState('No data for this period', { icon: 'reports' });

  const peakValue = Math.max(0, ...data.map((d) => d.value));
  // A peak-labelled chart reads its height off the axis, so the axis is rounded
  // up to a friendly figure (1,999 → 2K, halfway 1K) instead of the raw peak.
  const maxValue = peakOnly ? niceCeil(peakValue) : peakValue;
  const minValue = Math.min(0, ...data.map((d) => d.value));
  const span = maxValue - minValue || 1;

  return responsiveChart(height, (width, { wrap, tooltip, id }) => {
    const plotTop = 20;
    const plotBottom = height - 26;
    const plotHeight = plotBottom - plotTop;
    const yFor = (value) => plotTop + ((maxValue - value) / span) * plotHeight;
    const zeroY = yFor(0);

    const ticks = [maxValue, maxValue - span / 2, minValue].filter((v, i, all) => all.indexOf(v) === i);
    const gutter = Math.max(...ticks.map((v) => axisNumber(v).length)) * 6.4 + 12;
    const plotWidth = width - gutter;
    const slot = plotWidth / data.length;
    const barWidth = Math.min(slot * 0.56, 56);
    // With many bars there is no room for a caption on every one.
    const labelGap = Math.max(30, Math.max(...data.map((d) => String(d.label).length)) * 6.5 + 12);
    const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plotWidth / labelGap))));
    const showValues = data.length <= 12 && slot >= 54;
    const peakIndex = data.findIndex((d) => d.value === peakValue);

    const showTip = (event, d) => {
      clear(tooltip).append(
        h('div', { class: 'chart-tooltip-label' }, label(d)),
        h('div', { class: 'chart-tooltip-value' }, format(d.value)),
      );
      tooltip.classList.add('show');
      positionChartTooltip(tooltip, wrap, event.clientX, event.clientY);
    };
    const hideTip = () => tooltip.classList.remove('show');

    return svg(
      'svg',
      { class: 'chart', width, height, viewBox: `0 0 ${width} ${height}`, onmouseleave: hideTip },
      svg('defs', {}, brandGradient(`${id}-bar`, 0.95, 0.55, color), brandGradient(`${id}-neg`, 0.55, 0.95, 'var(--red)')),
      ...ticks.map((value) =>
        svg(
          'g',
          {},
          svg('line', { class: 'grid-line', x1: gutter, y1: yFor(value), x2: width, y2: yFor(value) }),
          svg('text', { x: gutter - 8, y: yFor(value) + 3.5, 'text-anchor': 'end' }, axisNumber(value)),
        ),
      ),
      svg('line', { class: 'axis', x1: gutter, y1: zeroY, x2: width, y2: zeroY }),
      ...data.flatMap((d, i) => {
        const center = gutter + i * slot + slot / 2;
        const negative = d.value < 0;
        const barHeight = Math.max(Math.abs(d.value / span) * plotHeight, d.value !== 0 ? 2 : 0);
        const y = negative ? zeroY : zeroY - barHeight;
        return [
          // Wide invisible hit area, so a thin or zero-height bar is still hoverable.
          svg('rect', {
            x: center - slot / 2,
            y: plotTop,
            width: slot,
            height: plotHeight,
            fill: 'transparent',
            onmousemove: (event) => showTip(event, d),
            onmouseleave: hideTip,
          }),
          // `ghost`: an empty slot keeps a faint stub, so a quiet month still
          // reads as a month on the axis rather than a gap.
          ghost && d.value === 0
            ? svg('path', { d: barPath(center - barWidth / 2, zeroY - 14, barWidth, 14, 5), fill: color, opacity: 0.12 })
            : null,
          svg('path', {
            class: 'bar',
            d: barPath(center - barWidth / 2, y, barWidth, barHeight, 5, negative),
            fill: `url(#${id}-${negative ? 'neg' : 'bar'})`,
            onmousemove: (event) => showTip(event, d),
            onmouseleave: hideTip,
          }),
          i % labelEvery === 0 ? svg('text', { x: center, y: height - 6, 'text-anchor': 'middle' }, d.label) : null,
          (peakOnly ? i === peakIndex && d.value > 0 : showValues && d.value !== 0)
            ? svg('text', { class: peakOnly ? 'peak-value' : null, x: center, y: negative ? y + barHeight + 13 : y - 6, 'text-anchor': 'middle' }, format(d.value))
            : null,
        ];
      }),
    );
  });
}

/**
 * A smooth Catmull-Rom curve through the points, converted to cubic Béziers.
 * Y is clamped to the plot so the spline can't overshoot below the baseline on
 * a sharp drop and read as a negative value.
 */
function smoothPath(points, minY, maxY) {
  if (points.length < 3) return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const clamp = (y) => Math.min(maxY, Math.max(minY, y));
  let d = `M${points[0][0].toFixed(1)},${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = clamp(p1[1] + (p2[1] - p0[1]) / 6);
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = clamp(p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

export function lineChart(data, { height = 210, format = (v) => v, color = 'var(--brand)' } = {}) {
  if (data.length < 2) return emptyState('Not enough data yet', { icon: 'activity' });

  const max = Math.max(...data.map((d) => d.value), 1);

  return responsiveChart(height, (width, { wrap, tooltip, id }) => {
    const top = 16;
    const bottom = height - 26;
    const plotHeight = bottom - top;
    const ticks = [max, max / 2, 0];
    const gutter = Math.max(...ticks.map((v) => axisNumber(Math.round(v)).length)) * 6.4 + 12;
    const left = gutter + 6;
    const right = 10;
    const step = (width - left - right) / (data.length - 1);
    const points = data.map((d, i) => [left + i * step, top + plotHeight - (d.value / max) * plotHeight]);
    const line = smoothPath(points, top, bottom);
    const area = `${line} L${points.at(-1)[0].toFixed(1)},${bottom} L${points[0][0].toFixed(1)},${bottom} Z`;
    const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor((width - left) / 48))));

    const crosshair = svg('line', { class: 'crosshair', x1: 0, y1: top, x2: 0, y2: bottom });
    const hoverDot = svg('circle', { class: 'dot hover-dot', r: 5 });

    const showAt = (index, clientX, clientY) => {
      const [x, y] = points[index];
      crosshair.setAttribute('x1', x);
      crosshair.setAttribute('x2', x);
      hoverDot.setAttribute('cx', x);
      hoverDot.setAttribute('cy', y);
      crosshair.classList.add('show');
      hoverDot.classList.add('show');
      clear(tooltip).append(
        h('div', { class: 'chart-tooltip-label' }, data[index].label),
        h('div', { class: 'chart-tooltip-value' }, format(data[index].value)),
      );
      tooltip.classList.add('show');
      positionChartTooltip(tooltip, wrap, clientX, clientY);
    };
    const hide = () => {
      crosshair.classList.remove('show');
      hoverDot.classList.remove('show');
      tooltip.classList.remove('show');
    };

    const overlay = svg('rect', {
      x: left,
      y: 0,
      width: width - left,
      height,
      fill: 'transparent',
      onmousemove: (event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const index = Math.max(0, Math.min(data.length - 1, Math.round((event.clientX - rect.left) / step)));
        showAt(index, event.clientX, event.clientY);
      },
      onmouseleave: hide,
    });

    return svg(
      'svg',
      { class: 'chart', width, height, viewBox: `0 0 ${width} ${height}` },
      svg('defs', {}, brandGradient(`${id}-area`, 0.32, 0, color)),
      ...ticks.map((value) =>
        svg(
          'g',
          {},
          svg('line', { class: 'grid-line', x1: gutter, y1: top + plotHeight - (value / max) * plotHeight, x2: width, y2: top + plotHeight - (value / max) * plotHeight }),
          svg('text', { x: gutter - 8, y: top + plotHeight - (value / max) * plotHeight + 3.5, 'text-anchor': 'end' }, axisNumber(Math.round(value))),
        ),
      ),
      svg('path', { class: 'area', d: area, fill: `url(#${id}-area)` }),
      svg('path', { class: 'line', d: line, style: `stroke:${color}` }),
      // The latest reading gets a standing marker; every other point appears on hover.
      svg('circle', { class: 'dot', cx: points.at(-1)[0], cy: points.at(-1)[1], r: 4, style: `stroke:${color}` }),
      ...data.map((d, i) =>
        i % labelEvery === 0
          ? svg('text', { x: left + i * step, y: height - 6, 'text-anchor': i === 0 ? 'start' : 'middle' }, d.label)
          : null,
      ),
      crosshair,
      hoverDot,
      overlay,
    );
  });
}

/* ------------------------------------------------------------- fullscreen */

export function isFullscreen() {
  return Boolean(
    document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement,
  );
}

export async function toggleFullscreen() {
  try {
    if (isFullscreen()) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
      else if (document.mozCancelFullScreen) await document.mozCancelFullScreen();
      else if (document.msExitFullscreen) await document.msExitFullscreen();
    } else {
      const docEl = document.documentElement;
      if (docEl.requestFullscreen) await docEl.requestFullscreen();
      else if (docEl.webkitRequestFullscreen) await docEl.webkitRequestFullscreen();
      else if (docEl.mozRequestFullScreen) await docEl.mozRequestFullScreen();
      else if (docEl.msRequestFullscreen) await docEl.msRequestFullscreen();
    }
  } catch (err) {
    console.warn('Fullscreen toggle failed:', err);
    toast('Fullscreen mode is not permitted by your browser settings', 'error');
  }
}

export function onFullscreenChange(callback) {
  const events = ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange', 'MSFullscreenChange'];
  const handler = () => callback(isFullscreen());
  events.forEach((evt) => document.addEventListener(evt, handler));
  return () => events.forEach((evt) => document.removeEventListener(evt, handler));
}

