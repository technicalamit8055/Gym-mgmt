/**
 * Draws the member app's 3D icons into public/images/icons3d/ (npm run
 * icons:gen:3d). Every icon is built from the same two primitives — a lit,
 * extruded shape and a rounded tube — so the whole set shares one light
 * source, one depth and one palette.
 *
 * public/js/artIcons.js maps icon names to these files; add a drawing here and
 * its name there.
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = path.join(import.meta.dirname, '..', 'public', 'images', 'icons3d');

/** [light, mid, deep, side] */
const C = {
  gold: ['#FFE98A', '#FFC21A', '#F59A00', '#B86500'],
  orange: ['#FFC078', '#FF8A2B', '#F2600C', '#A83A00'],
  red: ['#FF9C92', '#FF5247', '#E0262B', '#94101C'],
  pink: ['#FFB3D4', '#FF6AA8', '#E83B86', '#9C1857'],
  purple: ['#CDB4FF', '#9166FF', '#6A35E8', '#42189E'],
  blue: ['#9CCBFF', '#3F8CFF', '#1B62E6', '#0C3A99'],
  sky: ['#B8EEFF', '#45C7FB', '#1497DD', '#075E94'],
  teal: ['#9FF5E2', '#2AD3B5', '#0CA58D', '#046657'],
  green: ['#B0F5B5', '#43D46B', '#16A84A', '#08692B'],
  white: ['#FFFFFF', '#F3F6FB', '#D8E0EC', '#97A5BB'],
  silver: ['#F4F7FB', '#C3CDDA', '#8D9BAE', '#57647A'],
  steel: ['#B3BED0', '#76859E', '#4E5C75', '#2E394E'],
  ink: ['#8592AC', '#505E7A', '#374259', '#1F2739'],
  brown: ['#F2C391', '#D6924F', '#B06B2B', '#6F3F12'],
  skin: ['#FFD9B5', '#FBB57F', '#E48A51', '#A45524'],
};

/* Path builders */
const rr = (x, y, w, h, r) =>
  `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
const el = (cx, cy, rx, ry = rx) => `M${cx - rx} ${cy}A${rx} ${ry} 0 1 1 ${cx + rx} ${cy}A${rx} ${ry} 0 1 1 ${cx - rx} ${cy}Z`;
const num = (n) => Math.round(n * 100) / 100;
const star = (cx, cy, outer, inner, points = 5) =>
  'M' +
  Array.from({ length: points * 2 }, (_, i) => {
    const r = i % 2 ? inner : outer;
    const a = (Math.PI * i) / points - Math.PI / 2;
    return `${num(cx + r * Math.cos(a))} ${num(cy + r * Math.sin(a))}`;
  }).join('L') +
  'Z';

let defs;
let ids;
const uid = (p) => `${p}${(ids += 1)}`;

function ramp(color, userSpace) {
  const key = `${color}${userSpace ? 'u' : ''}`;
  if (!defs.has(key)) {
    const [a, b, c] = C[color];
    const box = userSpace ? 'gradientUnits="userSpaceOnUse" x1="14" y1="6" x2="50" y2="60"' : 'x1=".15" y1="0" x2=".8" y2="1"';
    defs.set(key, `<linearGradient id="${key}" ${box}><stop stop-color="${a}"/><stop offset=".42" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>`);
  }
  return `url(#${key})`;
}
function rim() {
  if (!defs.has('rim')) {
    defs.set('rim', '<linearGradient id="rim" x1="0" y1="0" x2=".35" y2="1"><stop stop-color="#fff" stop-opacity=".95"/><stop offset=".55" stop-color="#fff" stop-opacity="0"/></linearGradient>');
  }
  return 'url(#rim)';
}

/** An extruded shape. `soft` rounds its corners by that much. */
function solid(d, color, { depth = 3.5, soft = 0, rimWidth = 2 } = {}) {
  const side = C[color][3];
  const round = soft ? ` stroke-width="${soft}" stroke-linejoin="round"` : '';
  let out = '';
  for (let y = depth; y > 0; y -= 1) out += `<path d="${d}" transform="translate(0 ${num(y)})" fill="${side}"${soft ? ` stroke="${side}"${round}` : ''}/>`;
  const paint = ramp(color);
  out += `<path d="${d}" fill="${paint}"${soft ? ` stroke="${paint}"${round}` : ''}/>`;
  if (rimWidth) {
    const clip = uid('c');
    defs.set(clip, `<clipPath id="${clip}"><path d="${d}"/></clipPath>`);
    out += `<path d="${d}" fill="none" stroke="${rim()}" stroke-width="${rimWidth}" clip-path="url(#${clip})"/>`;
  }
  return out;
}

/** A rounded tube along a path. */
function tube(d, color, width, { depth = 2.5, cap = 'round', shine = true } = {}) {
  const base = `fill="none" stroke-linecap="${cap}" stroke-linejoin="round"`;
  let out = '';
  for (let y = depth; y > 0; y -= 1) out += `<path d="${d}" transform="translate(0 ${num(y)})" ${base} stroke="${C[color][3]}" stroke-width="${width}"/>`;
  out += `<path d="${d}" ${base} stroke="${ramp(color, true)}" stroke-width="${width}"/>`;
  if (shine) out += `<path d="${d}" transform="translate(${num(-width * 0.12)} ${num(-width * 0.2)})" ${base} stroke="#fff" stroke-opacity=".5" stroke-width="${num(width * 0.2)}"/>`;
  return out;
}

const flat = (d, fill, extra = '') => `<path d="${d}" fill="${fill}" ${extra}/>`;
const line = (d, stroke, width, extra = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
/** The soft glint on a glossy surface. */
const glint = (cx, cy, rx, ry, angle = -30, opacity = 0.55) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" transform="rotate(${angle} ${cx} ${cy})" fill="#fff" opacity="${opacity}"/>`;
const turn = (angle, body, cx = 32, cy = 32) => `<g transform="rotate(${angle} ${cx} ${cy})">${body}</g>`;

function gear(cx, cy, outer, inner, teeth) {
  const pts = [];
  for (let i = 0; i < teeth; i += 1) {
    const a = (i / teeth) * Math.PI * 2 - Math.PI / 2;
    const w = Math.PI / teeth;
    for (const [off, r] of [[-w * 0.95, inner], [-w * 0.5, outer], [w * 0.5, outer], [w * 0.95, inner]]) pts.push(`${num(cx + r * Math.cos(a + off))} ${num(cy + r * Math.sin(a + off))}`);
  }
  return `M${pts.join('L')}Z`;
}

const bust = (x, color, s = 1) =>
  `<g transform="translate(${x} 0) scale(${s})">${solid('M4 54C4 41 11 36 20 36S36 41 36 54Z', color, { soft: 2 })}${solid(el(20, 21, 11.5), 'skin', { depth: 2.5 })}${flat('M8.5 20C9 11 14 8.5 20 8.5S31 11 31.5 20C28 18 26 15 25 13.5C21 17 14 18.5 8.5 20Z', '#4A2C1A')}</g>`;

const ICONS = {
  zap: () => solid('M36 6 13 35H28L24 56 51 25H36L41 6Z', 'gold', { soft: 4, depth: 4 }) + flat('M34 10 21 28', 'none', 'stroke="#fff" stroke-opacity=".7" stroke-width="2.4" stroke-linecap="round"'),
  barChart: () => solid(rr(7, 33, 14, 21, 4), 'sky') + solid(rr(25, 20, 14, 34, 4), 'purple') + solid(rr(43, 7, 14, 47, 4), 'orange'),
  trophy: () =>
    tube('M18 13H10C9 24 13 29 21 30', 'gold', 4.5) + tube('M46 13H54C55 24 51 29 43 30', 'gold', 4.5) +
    solid(rr(28, 34, 8, 13, 2), 'orange', { rimWidth: 0 }) + solid(rr(17, 46, 30, 9, 3.5), 'ink') +
    solid('M16 7H48V20C48 32 41 39 32 39S16 32 16 20Z', 'gold', { soft: 2 }) + flat(star(32, 21, 8.5, 3.8), '#FFF6D0') + glint(22, 18, 2, 7, 4),
  dumbbell: () =>
    turn(-38, tube('M8 32H56', 'silver', 6) + solid(rr(5, 23, 7, 18, 3), 'ink') + solid(rr(52, 23, 7, 18, 3), 'ink') + solid(rr(12, 14, 10, 36, 4.5), 'orange') + solid(rr(42, 14, 10, 36, 4.5), 'orange') + glint(15, 22, 1.4, 6, 0) + glint(45, 22, 1.4, 6, 0)),
  barbell: () =>
    tube('M4 32H60', 'silver', 4.5) + solid(rr(8, 22, 6, 20, 2.5), 'ink') + solid(rr(50, 22, 6, 20, 2.5), 'ink') + solid(rr(14, 12, 9, 40, 4), 'blue') + solid(rr(41, 12, 9, 40, 4), 'blue'),
  idCard: () =>
    turn(-7, solid(rr(6, 14, 52, 36, 7), 'blue') + flat(rr(26, 8, 12, 10, 3), '#1F2738') + flat(rr(29, 11, 6, 4, 2), '#fff') + solid(el(19, 29, 6), 'skin', { depth: 1, rimWidth: 1 }) + flat('M10 44C10 38 14 36.5 19 36.5S28 38 28 44Z', '#fff') + line('M35 26H50M35 33H50M35 40H44', '#fff', 3.2, 'opacity=".92"')),
  calendar: () =>
    solid(rr(8, 11, 48, 44, 9), 'white') + flat('M8 25V20A9 9 0 0 1 17 11H47A9 9 0 0 1 56 20V25Z', ramp('red')) + tube('M20 7V15', 'silver', 4.5, { depth: 1.5 }) + tube('M44 7V15', 'silver', 4.5, { depth: 1.5 }) +
    [[15, 31], [25.5, 31], [36, 31], [46.5, 31], [15, 42], [25.5, 42], [46.5, 42]].map(([x, y]) => flat(rr(x - 1, y, 6.5, 6.5, 2), '#C5CFDE')).join('') + solid(rr(34, 40.5, 9.5, 9.5, 3), 'orange', { depth: 1.5, rimWidth: 1 }),
  invoice: () =>
    solid('M13 6H47V52L41.3 48.5 35.7 52 30 48.5 24.3 52 18.7 48.5 13 52Z', 'white', { soft: 3 }) + line('M21 16H39M21 24H39M21 32H30', '#A9B7CB', 3.2) + solid(el(45, 43, 12), 'green', { depth: 3 }) + line('M39.5 43.5 43.5 47.5 51 39.5', '#fff', 3.6),
  support: () =>
    tube('M12 36V31C12 17 21 9 32 9S52 17 52 31V36', 'ink', 5) + solid(rr(6, 32, 13, 20, 6), 'purple') + solid(rr(45, 32, 13, 20, 6), 'purple') + tube('M51 54C49 58 43 59 37 59', 'ink', 3.4, { depth: 1, shine: false }) + solid(el(34, 57.5, 4, 3.2), 'orange', { depth: 1, rimWidth: 0 }) + glint(10.5, 38, 1.5, 4, 0) + glint(49.5, 38, 1.5, 4, 0),
  flame: () =>
    solid('M34 5C36 16 50 22 50 38C50 49 42 57 32 57S14 49 14 38C14 30 18 25 21 21C22 26 24 28 27 29C26 19 29 11 34 5Z', 'orange', { soft: 2, depth: 3 }) + flat('M33 30C34 36 42 39 42 46C42 52 37.5 56 32 56S22 52 22 46C22 41 25 39 26 36C27 39 29 40 30 40C29.5 36 30.5 33 33 30Z', ramp('gold')) + glint(20, 37, 1.8, 6, 10, 0.5),
  trendUp: () =>
    solid(rr(8, 42, 10, 13, 3), 'sky', { depth: 2.5 }) + solid(rr(24, 34, 10, 21, 3), 'sky', { depth: 2.5 }) + solid(rr(40, 28, 10, 27, 3), 'sky', { depth: 2.5 }) + tube('M8 34 22 20 31 27 49 11', 'green', 5.5) + solid('M39 8H54V23Z', 'green', { soft: 3 }),
  qrCode: () =>
    solid(rr(7, 7, 50, 50, 10), 'white') + [[14, 14], [38, 14], [14, 38]].map(([x, y]) => flat(`${rr(x, y, 13, 13, 3.5)}`, ramp('ink')) + flat(rr(x + 3, y + 3, 7, 7, 1.8), '#fff') + flat(rr(x + 4.6, y + 4.6, 3.8, 3.8, 1), '#F2600C')).join('') +
    [[31, 16], [31, 24], [17, 31], [25, 31], [33, 33], [41, 31], [47, 36], [34, 41], [41, 41], [47, 46], [34, 48], [40, 48]].map(([x, y]) => flat(rr(x - 1.5, y - 1.5, 4.6, 4.6, 1.4), '#343E54')).join(''),
  wallet: () =>
    turn(-9, solid(rr(13, 8, 36, 24, 4), 'orange', { depth: 2 })) + turn(4, solid(rr(16, 11, 36, 22, 4), 'sky', { depth: 2 })) + solid(rr(6, 20, 52, 34, 8), 'brown') + line('M12 26H50', '#fff', 1.6, 'opacity=".4" stroke-dasharray="3 3.4"') + solid(rr(40, 30, 20, 14, 6), 'orange', { depth: 2 }) + solid(el(47, 37, 3.2), 'gold', { depth: 1, rimWidth: 0 }),
  fileText: () =>
    solid('M14 6H38L52 20V56H14Z', 'blue', { soft: 4 }) + flat('M38 5 53 20H42A4 4 0 0 1 38 16Z', '#D5E8FF') + line('M22 29H44M22 37H44M22 45H35', '#fff', 3.4, 'opacity=".95"'),
  target: () =>
    solid(el(30, 34, 24), 'red', { depth: 4 }) + flat(el(30, 34, 17.5), '#fff') + flat(el(30, 34, 11.5), ramp('red')) + flat(el(30, 34, 5), '#fff') + tube('M31 33 49 15', 'ink', 3.4, { depth: 1.5, shine: false }) + solid('M46 18 47 9 55 4 56 8 60 9 55 17Z', 'gold', { soft: 2, depth: 2 }),
  bicep: () => `<g transform="translate(-1 -3) scale(2.62)">${solid('M5 21v-5.5c0-2.6 1.2-4.6 2.6-6.6l1.7-4a1.6 1.6 0 0 1 2.7-.4l1.5 1.9-2.5 2.1 1 2.5c2.6-1.6 6.1-1 7.6 1.4 1.3 2.2.3 5-2.1 6.4C15.8 20.3 12.8 21 10 21z', 'skin', { depth: 1.4, rimWidth: 0.8, soft: 0.8 })}<path d="M9.6 14.2c1.5-1.9 3.4-2.6 5.3-2.2" fill="none" stroke="#A45524" stroke-width=".7" stroke-linecap="round" opacity=".6"/></g>`,
  bell: () =>
    solid(el(32, 53, 7, 5), 'orange', { depth: 2, rimWidth: 0 }) + solid(el(32, 9, 4.5), 'orange', { depth: 1, rimWidth: 0 }) + solid('M32 9C20 9 16 18 16 27C16 38 12 41 9 46H55C52 41 48 38 48 27C48 18 44 9 32 9Z', 'gold', { soft: 4 }) + glint(23, 24, 2.2, 8, 10) + solid(el(48, 14, 8), 'red', { depth: 1.5, rimWidth: 1.4 }),
  droplet: () => solid('M32 5C40 17 50 26 50 38C50 49 42 57 32 57S14 49 14 38C14 26 24 17 32 5Z', 'sky', { soft: 2, depth: 3 }) + glint(23, 38, 3, 8.5, 14, 0.65) + glint(27, 50, 2, 1.6, 0, 0.6),
  utensils: () =>
    solid(el(32, 33, 19), 'white', { depth: 3.5 }) + flat(el(32, 33, 13), '#E3E9F2') + solid(el(29, 35, 7), 'green', { depth: 1.5 }) + solid(el(37, 31, 5.5), 'red', { depth: 1.5 }) +
    tube('M7 34V56', 'silver', 4.4) + line('M3.5 10V22C3.5 26 5 27 7 27S10.5 26 10.5 22V10M7 10V27', '#8D9BAE', 2.4) + tube('M57 36V56', 'silver', 4.4) + solid('M55 10C61 14 62 26 60 35H55Z', 'silver', { depth: 2, soft: 1 }),
  timer: () =>
    solid(rr(26, 3, 12, 8, 3), 'ink', { depth: 1.5 }) + tube('M50 17 54 13', 'ink', 5, { depth: 1 }) + solid(el(32, 34, 23), 'orange', { depth: 4 }) + flat(el(32, 34, 17), '#fff') + flat('M32 34V17A17 17 0 0 1 46.7 42.5Z', '#FFD9B0') + line('M32 34V23', '#343E54', 3.6) + line('M32 34 39 38', '#F2600C', 3.2) + flat(el(32, 34, 3), '#343E54') + glint(15, 29, 1.6, 6, 18, 0.6),
  clock: () =>
    solid(el(32, 31, 25), 'blue', { depth: 4 }) + flat(el(32, 31, 18.5), '#fff') + line('M32 16V18M32 44V46M17 31H19M45 31H47', '#A9B7CB', 2.6) + line('M32 31V20.5', '#343E54', 3.6) + line('M32 31 40 35', '#F2600C', 3.4) + flat(el(32, 31, 2.8), '#343E54'),
  crown: () =>
    solid('M8 17 19 28 32 9 45 28 56 17 51 47H13Z', 'gold', { soft: 4 }) + solid(rr(12, 45, 40, 9, 3.5), 'orange', { depth: 2.5 }) + solid(el(32, 9, 4), 'red', { depth: 1, rimWidth: 1 }) + solid(el(8, 17, 3.4), 'sky', { depth: 1, rimWidth: 1 }) + solid(el(56, 17, 3.4), 'sky', { depth: 1, rimWidth: 1 }) + solid('M32 29 37 35 32 41 27 35Z', 'red', { depth: 1, rimWidth: 1 }),
  checkCircle: () => solid(el(32, 31, 25), 'green', { depth: 4, rimWidth: 3 }) + tube('M20 32 29 41 45 23', 'white', 6.5, { depth: 2 }),
  alert: () => solid('M32 8 57 51H7Z', 'gold', { soft: 8, depth: 3.5 }) + line('M32 23V36', '#5A3200', 5.5) + flat(el(32, 45, 3.2), '#5A3200'),
  info: () => solid(el(32, 31, 25), 'blue', { depth: 4, rimWidth: 3 }) + line('M32 30V43', '#fff', 6) + flat(el(32, 19.5, 3.7), '#fff'),
  volume: () =>
    solid(rr(5, 22, 18, 20, 5), 'steel') + solid('M16 22 35 9V55L16 42Z', 'purple', { soft: 4 }) + tube('M43 24C47 28 47 36 43 40', 'orange', 4.6) + tube('M50 16C59 25 59 39 50 48', 'orange', 4.6),
  smartphone: () =>
    solid(rr(17, 4, 30, 54, 8), 'ink') + flat(rr(20.5, 9, 23, 43, 5), ramp('sky')) + flat(rr(27, 9, 10, 3.6, 1.8), '#1F2738') + [[24, 19, '#fff'], [34, 19, '#FFC21A'], [24, 29, '#FF5247'], [34, 29, '#43D46B']].map(([x, y, c]) => flat(rr(x, y, 6.5, 6.5, 2), c)).join('') + line('M27 47H37', '#fff', 2.2),
  monitor: () => solid('M25 44H39L41 53H23Z', 'silver', { depth: 1, rimWidth: 0 }) + solid(rr(16, 51, 32, 5, 2.5), 'steel', { depth: 2 }) + solid(rr(5, 8, 54, 38, 7), 'ink') + flat(rr(9, 12, 46, 29, 4), ramp('sky')) + flat('M9 34 26 12H38L17 41H13A4 4 0 0 1 9 37Z', '#fff', 'opacity=".25"'),
  heartPulse: () => solid('M32 55C15 43 7 33 7 22C7 13 13 8 20 8C25 8 29 11 32 15C35 11 39 8 44 8C51 8 57 13 57 22C57 33 49 43 32 55Z', 'red', { soft: 2 }) + line('M11 31H22L27 22 34 41 39 31H53', '#fff', 4) + glint(17, 18, 2.6, 5, 35),
  settings: () => solid(gear(32, 31, 27, 20.5, 8), 'steel', { soft: 4, depth: 4 }) + flat(el(32, 31, 12.5), '#1C2434') + solid(el(32, 32, 9.5), 'sky', { depth: 1, rimWidth: 1.6 }),
  refreshCw: () => tube('M51 25A20 20 0 0 0 14 23', 'green', 6) + solid('M9 10 10 28 26 23Z', 'green', { soft: 3, depth: 2.5 }) + tube('M13 39A20 20 0 0 0 50 41', 'blue', 6) + solid('M55 54 54 36 38 41Z', 'blue', { soft: 3, depth: 2.5 }),
  package: () =>
    flat('M32 5 57 17 32 29 7 17Z', C.brown[0]) + flat('M7 17 32 29V60L7 47Z', C.brown[1]) + flat('M57 17 32 29V60L57 47Z', C.brown[2]) + flat('M16.5 12.5 41.5 24.5 47.5 21.6 22.5 9.6Z', '#FFE98A') + flat('M41.5 24.5 47.5 21.6V31L44.5 30 41.5 33.8Z', '#F5C33B') + line('M7 17 32 29 57 17', '#fff', 1.2, 'opacity=".55"') + line('M13 42 21 46', '#fff', 2.4, 'opacity=".75"'),
  phone: () => solid('M19 7C14 8 9 12 9 18C10 38 26 54 46 55C52 55 56 50 57 45L45 37 38 43C30 39 25 34 21 26L27 19Z', 'green', { soft: 4 }) + tube('M38 8C48 9 55 16 56 26', 'sky', 4, { depth: 1.5 }) + tube('M37 18C42 19 45 22 46 27', 'sky', 4, { depth: 1.5 }),
  mail: () => solid(rr(5, 13, 54, 38, 8), 'white') + flat('M7 46 25 31H39L57 46C56 49 54 51 51 51H13C10 51 8 49 7 46Z', '#DCE4F0') + solid('M8 16C9 14 11 13 13 13H51C53 13 55 14 56 16L34 35C33 36 31 36 30 35Z', 'purple', { depth: 1.5, soft: 1 }) + solid(el(52, 15, 7.5), 'red', { depth: 1, rimWidth: 1.4 }),
  download: () => solid('M8 38H18L22 45H42L46 38H56V50A6 6 0 0 1 50 56H14A6 6 0 0 1 8 50Z', 'steel', { soft: 3, depth: 2.5 }) + solid('M26 6H38V22H48L32 40 16 22H26Z', 'sky', { soft: 4 }),
  apple: () => tube('M33 17C33 12 35 8 38 6', 'brown', 3.6, { depth: 1, shine: false }) + solid('M32 18C27 14 12 14 12 32C12 45 20 57 27 57C29 57 30 56 32 56S35 57 37 57C44 57 52 45 52 32C52 14 37 14 32 18Z', 'red', { soft: 2, depth: 3 }) + solid('M36 13C38 6 46 4 52 6C51 13 43 17 36 13Z', 'green', { depth: 1.5 }) + glint(20, 29, 2.6, 6.5, 14),
  key: () => tube('M28 36 52 12M45 19 53 27M38 26 43 31', 'gold', 6) + solid(`${el(20, 43, 14)}${el(20, 43, 5.5)}`, 'gold', { depth: 3 }).replaceAll('<path ', '<path fill-rule="evenodd" '),
  moon: () => solid('M40 7C24 7 11 19 11 33S23 58 38 58C46 58 53 54 57 48C53 50 50 50.5 46 50.5C33 50.5 25 41 25 30C25 20 31 11 40 7Z', 'purple', { soft: 3, depth: 2.5 }) + solid(star(46, 22, 8, 3.4), 'gold', { soft: 1.5, depth: 1.5, rimWidth: 0 }) + solid(star(54, 37, 4.5, 2), 'gold', { soft: 1, depth: 1, rimWidth: 0 }),
  sun: () => Array.from({ length: 8 }, (_, i) => turn(i * 45, tube('M32 5V10', 'orange', 5.5, { depth: 0 }), 32, 31)).join('') + solid(el(32, 31, 15.5), 'gold', { depth: 3 }) + glint(26, 25, 3.6, 5.5, 35),
  building: () =>
    solid(rr(32, 22, 24, 34, 4), 'steel') + solid(rr(8, 6, 32, 50, 5), 'blue') + [[14, 13], [28, 13], [14, 23], [28, 23], [14, 33], [28, 33]].map(([x, y]) => flat(rr(x, y, 6.5, 6, 1.6), '#FFE98A')).join('') + [[45, 29], [45, 38]].map(([x, y]) => flat(rr(x, y, 6, 5, 1.4), '#FFE98A')).join('') + flat(rr(19.5, 44, 9, 12, 2), '#0C3A99'),
  activity: () =>
    solid('M6 24C10 27 14 25 17 20L30 30C36 35 44 35 52 37C57 38 59 41 59 45V47H6Z', 'orange', { soft: 3, depth: 1 }) + solid(rr(4, 45, 56, 9, 4.5), 'white', { depth: 3 }) + line('M22 25 28 21M27 29 33 25M33 33 38 28.5', '#fff', 3) + flat('M8 37C18 40 26 42 33 44H7Z', '#fff', 'opacity=".35"'),
  gift: () => solid(rr(9, 27, 46, 29, 5), 'pink') + solid(rr(5, 18, 54, 13, 5), 'pink', { depth: 2 }) + flat(rr(27, 18, 10, 38, 0.5), ramp('gold')) + tube('M32 17C26 17 19 15 19 10S29 5 32 17C35 5 45 5 45 10S38 17 32 17Z', 'gold', 4.6, { depth: 1.5 }),
  music: () => tube('M22 47V14L50 8V40', 'purple', 6) + solid(el(16, 47, 9, 7.5), 'pink', { depth: 3 }) + solid(el(44, 41, 9, 7.5), 'pink', { depth: 3 }),
  yoga: () =>
    solid('M6 30C16 28 25 34 30 50C18 52 8 44 6 30Z', 'pink', { depth: 2 }) + solid('M58 30C48 28 39 34 34 50C46 52 56 44 58 30Z', 'pink', { depth: 2 }) + solid('M14 17C24 20 30 30 31 50C20 46 12 34 14 17Z', 'purple', { depth: 2 }) + solid('M50 17C40 20 34 30 33 50C44 46 52 34 50 17Z', 'purple', { depth: 2 }) + solid('M32 8C40 18 42 36 32 52C22 36 24 18 32 8Z', 'pink', { depth: 2.5 }),
  layers: () => [['blue', 42], ['purple', 31], ['orange', 20]].map(([c, y]) => solid(`M32 ${y - 13}L57 ${y}L32 ${y + 13}L7 ${y}Z`, c, { soft: 4, depth: 4 })).join(''),
  mapPin: () => `<ellipse cx="32" cy="56" rx="13" ry="3.5" fill="#1B62E6" opacity=".35"/>` + solid('M32 4C20 4 11 13 11 24C11 38 25 46 32 56C39 46 53 38 53 24C53 13 44 4 32 4Z', 'red', { depth: 2.5 }) + solid(el(32, 24, 9), 'white', { depth: 1.5, rimWidth: 0 }) + glint(18, 20, 2, 6, 18),
  members: () => bust(27, 'orange', 0.9) + bust(1, 'blue', 1),
  member: () => bust(7.5, 'blue', 1.22).replace('translate(7.5 0)', 'translate(7.5 -8)'),
  lockers: () => solid(rr(8, 5, 48, 51, 6), 'steel') + flat(rr(12, 9, 18.5, 42, 3), ramp('blue')) + flat(rr(33.5, 9, 18.5, 42, 3), ramp('sky')) + line('M17 16H25M17 21H25M38.5 16H47M38.5 21H47', '#fff', 2.4, 'opacity=".8"') + flat(el(26, 32, 2.2), '#FFC21A') + flat(el(38, 32, 2.2), '#FFC21A'),
  seats: () => tube('M18 46V57M46 46V57', 'steel', 5) + solid(rr(15, 5, 34, 34, 9), 'teal') + solid(rr(9, 35, 46, 14, 6), 'teal') + glint(22, 18, 2, 8, 0),
  sparkle: () => solid('M27 10C29 24 33 28 47 31C33 34 29 38 27 53C25 38 21 34 7 31C21 28 25 24 27 10Z', 'purple', { soft: 3, depth: 3 }) + solid('M49 5C50 12 52 14 59 15C52 16 50 18 49 25C48 18 46 16 39 15C46 14 48 12 49 5Z', 'gold', { soft: 2, depth: 2, rimWidth: 1.2 }) + solid('M50 41C51 46 52 47 57 48C52 49 51 50 50 55C49 50 48 49 43 48C48 47 49 46 50 41Z', 'pink', { soft: 2, depth: 1.5, rimWidth: 1 }),
  cash: () => turn(-8, solid(rr(5, 15, 54, 32, 6), 'green') + flat(rr(9.5, 19.5, 45, 23, 3.5), '#fff', 'opacity=".2"') + flat(el(32, 31, 8.5), '#E9FFEF') + flat(el(15.5, 31, 2.5), '#fff') + flat(el(48.5, 31, 2.5), '#fff')) + solid(el(47, 45, 11.5), 'gold', { depth: 3 }) + flat(star(47, 45, 6, 2.7), '#FFF6D0'),
  bag: () => tube('M22 24V17C22 10 26 6 32 6S42 10 42 17V24', 'ink', 4.5) + solid('M12 19H52L56 52A4 4 0 0 1 52 56H12A4 4 0 0 1 8 52Z', 'orange', { soft: 3 }) + line('M23 34C24 42 40 42 41 34', '#fff', 4),
  medal: () => solid('M16 4H28L36 26H24Z', 'blue', { depth: 1, soft: 1 }) + solid('M48 4H36L28 26H40Z', 'red', { depth: 1, soft: 1 }) + solid(el(32, 40, 17), 'gold', { depth: 3 }) + flat(el(32, 40, 12), '#FFD65A') + flat(star(32, 40, 8.5, 3.8), '#FFF6D0'),
  protein: () => turn(8, tube('M40 40 52 52', 'white', 7) + solid(el(55, 49, 5), 'white', { depth: 1.5, rimWidth: 0 }) + solid(el(49, 55, 5), 'white', { depth: 1.5, rimWidth: 0 }) + solid('M25 7C38 5 48 15 47 28C46 38 42 42 37 43C28 46 12 42 9 29C7 18 14 9 25 7Z', 'brown', { soft: 2, depth: 4 }) + glint(19, 21, 3, 7.5, 38) + line('M32 33C37 32 40 28 40 23', '#6F3F12', 2, 'opacity=".4"')),
  carbs: () => solid('M14 27C5 24 6 10 19 9H45C58 10 59 24 50 27V51A4 4 0 0 1 46 55H18A4 4 0 0 1 14 51Z', 'brown', { soft: 2, depth: 3.5 }) + flat('M19 25C12 22 13 14 20 14H44C51 14 52 22 45 25V50H19Z', '#FFE6BC') + flat(el(26, 24, 2), '#F0C27F') + flat(el(37, 31, 2.4), '#F0C27F') + flat(el(27, 40, 2), '#F0C27F') + flat(el(39, 43, 1.6), '#F0C27F'),
  fats: () => turn(18, solid('M32 4C40 4 43 12 45 21C48 28 53 32 53 41C53 52 43 59 32 59S11 52 11 41C11 32 16 28 19 21C21 12 24 4 32 4Z', 'green', { depth: 3 }) + flat('M32 9C37 9 39 15 41 23C43 29 48 34 48 41C48 49 41 55 32 55S16 49 16 41C16 34 21 29 23 23C25 15 27 9 32 9Z', '#F1F6B0') + solid(el(32, 40, 10.5), 'brown', { depth: 2 }) + glint(28, 36, 2, 3.6, 30)),
  scale: () => solid(rr(7, 9, 50, 45, 11), 'purple', { depth: 4 }) + solid('M17 30C17 20 24 15 32 15S47 20 47 30Z', 'white', { soft: 2, depth: 1.5 }) + line('M23 25 25 26.5M41 25 39 26.5M32 19.5V21.5', '#97A5BB', 2) + line('M32 29 37 21.5', '#E0262B', 2.6) + flat(el(32, 29.5, 2.4), '#343E54') + line('M22 44H42', '#fff', 3, 'opacity=".55"'),
  clipboard: () => solid(rr(11, 9, 42, 48, 7), 'brown') + flat(rr(16, 15, 32, 37, 3), '#fff') + solid(rr(22, 4, 20, 11, 4), 'steel', { depth: 1.5 }) + line('M21 25 23.5 27.5 28 22.5M21 35 23.5 37.5 28 32.5', '#16A84A', 3) + line('M33 25H43M33 35H43M21 45H43', '#A9B7CB', 3),
};

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
for (const [name, draw] of Object.entries(ICONS)) {
  defs = new Map();
  ids = 0;
  const body = draw();
  fs.writeFileSync(
    path.join(OUT, `${name}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><defs>${[...defs.values()].join('')}</defs>${body}</svg>\n`,
  );
}
console.log(`${Object.keys(ICONS).length} icons written to ${path.relative(process.cwd(), OUT)}`);
