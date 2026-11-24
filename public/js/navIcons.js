/**
 * The navigation bar's icons (navBar.js), apart from the app-wide set in ui.js
 * because each one is drawn twice and moves.
 *
 * Geometry, on a 24x24 grid:
 *   line    the idle outline
 *   body    the open state's solid, gradient-filled shapes
 *   stroke  gradient strokes over the fill
 *   cut     white detail on top of it (the bag's smile)
 *   thick   heavier strokes, for an icon that is nothing but lines
 *
 * A shape is a path's `d`, or { tag, ...attributes } for anything else. One
 * that takes part in the motion is named with `part`; shapes may share a name
 * and then move together.
 *
 * `motion` is the short sequence played once as the tab opens: a list of steps
 * built with the helpers below, each a set of Web Animations keyframes for one
 * part (or, with no part, the whole solid drawing). A step ends where the
 * geometry rests, so its last frame and the still icon are the same picture,
 * and the whole sequence stays under MAX_MOTION_MS: it answers a tap, it
 * doesn't hold it up.
 *
 * Nothing here touches the DOM, so tests/navIcons.test.js can check it.
 */

export const MAX_MOTION_MS = 700;

const SPRING = 'cubic-bezier(0.34, 1.56, 0.64, 1)';
const OUT = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

/** Any keyframes at all. `origin` is in the icon's own 24x24 units. */
const move = (part, frames, { origin = [12, 12], delay = 0, duration = 420, easing = OUT } = {}) => ({
  part, frames, origin, delay, duration, easing,
});

/** Slides in from an offset and settles with a little overshoot. */
const slide = (part, x, y, { delay = 0, duration = 380 } = {}) =>
  move(
    part,
    [{ transform: `translate(${x}px, ${y}px)`, opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }],
    { delay, duration, easing: SPRING },
  );

/** Grows out of a point. */
const pop = (part, origin, { delay = 0, duration = 340, from = 0 } = {}) =>
  move(
    part,
    [{ transform: `scale(${from})`, opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: 'none', opacity: 1 }],
    { origin, delay, duration, easing: SPRING },
  );

/** Rocks from side to side and comes to rest. */
const swing = (part, origin, degrees, { delay = 0, duration = 560 } = {}) =>
  move(
    part,
    [0, -degrees, degrees * 0.7, -degrees * 0.35, 0].map((deg) => ({ transform: `rotate(${deg}deg)` })),
    { origin, delay, duration, easing: 'ease-in-out' },
  );

/** Draws a stroke from its start to its end. The dash is in units of the
 * path's own length (navBar.js sets pathLength="1" on every named part), and
 * the gap is longer than the path so its round cap doesn't show as a dot
 * before it starts. */
const draw = (part, { delay = 0, duration = 300 } = {}) =>
  move(
    part,
    [
      { strokeDasharray: '1 1.2', strokeDashoffset: '1.1' },
      { strokeDasharray: '1 1.2', strokeDashoffset: '0' },
    ],
    { delay, duration },
  );

export const NAV_ICONS = {
  // The house lands on the ground and its door swings open.
  home: {
    line: ['M4 10.2 12 3.6l8 6.6V19a2 2 0 0 1-2 2h-3.5v-4.5a2.5 2.5 0 0 0-5 0V21H6a2 2 0 0 1-2-2z'],
    body: [
      'M4 10.2 12 3.6l8 6.6V19a2 2 0 0 1-2 2h-3.5v-4.5a2.5 2.5 0 0 0-5 0V21H6a2 2 0 0 1-2-2z',
      // Only seen while it swings: at rest the doorway is open.
      { tag: 'path', d: 'M9.5 21v-4.5a2.5 2.5 0 0 1 5 0V21z', part: 'door', opacity: 0 },
    ],
    motion: [
      move(null, [{ transform: 'scale(0.9, 0.55)' }, { transform: 'scale(0.96, 1.1)', offset: 0.5 }, { transform: 'none' }], {
        origin: [12, 21],
        duration: 400,
      }),
      move('door', [{ transform: 'none', opacity: 1 }, { transform: 'none', opacity: 1, offset: 0.3 }, { transform: 'scaleX(0)', opacity: 1 }], {
        origin: [9.5, 18],
        delay: 120,
        duration: 520,
        easing: 'ease-in-out',
      }),
    ],
  },
  // Plates slide onto the bar from either end, then the weight is tipped.
  dumbbell: {
    thick: true,
    line: ['M2.8 9.8v4.4', 'M7.2 6.2v11.6', { tag: 'path', d: 'M7.2 12h9.6', 'stroke-width': 2.2 }, 'M16.8 6.2v11.6', 'M21.2 9.8v4.4'],
    stroke: [
      { tag: 'path', d: 'M2.8 9.8v4.4', part: 'outerLeft' },
      { tag: 'path', d: 'M7.2 6.2v11.6', part: 'innerLeft' },
      { tag: 'path', d: 'M7.2 12h9.6', 'stroke-width': 2.2 },
      { tag: 'path', d: 'M16.8 6.2v11.6', part: 'innerRight' },
      { tag: 'path', d: 'M21.2 9.8v4.4', part: 'outerRight' },
    ],
    motion: [
      slide('innerLeft', -5, 0, { duration: 300 }),
      slide('innerRight', 5, 0, { duration: 300 }),
      slide('outerLeft', -5, 0, { delay: 90, duration: 300 }),
      slide('outerRight', 5, 0, { delay: 90, duration: 300 }),
      swing(null, [12, 12], 13, { delay: 170, duration: 500 }),
    ],
  },
  // The sprout grows: stem, the large leaf, the small one, then the vein.
  leaf: {
    line: [
      'M12.2 18.4C11.2 12 14.6 6.3 21 5.3c.4 7.1-3.5 12.3-8.8 13.1z',
      'M10.2 17.6C6.3 17.3 3.6 14.3 3.1 10.6c3.4-.2 6.3 1.9 7.4 5.2',
      'M11.4 21.4c.1-4.8 2.3-9.2 5.8-12.2',
    ],
    body: [
      { tag: 'path', d: 'M12.2 18.4C11.2 12 14.6 6.3 21 5.3c.4 7.1-3.5 12.3-8.8 13.1z', part: 'leafLarge' },
      { tag: 'path', d: 'M10.2 17.6C6.3 17.3 3.6 14.3 3.1 10.6c3.4-.2 6.3 1.9 7.4 5.2z', part: 'leafSmall' },
    ],
    stroke: [{ tag: 'path', d: 'M11.4 21.4c.1-2 .5-3.9 1.2-5.6', part: 'stem' }],
    cut: [{ tag: 'path', d: 'M12.9 15.4c1-2.4 2.4-4.4 4.3-6.2', part: 'vein' }],
    motion: [
      draw('stem', { duration: 180 }),
      pop('leafLarge', [12.2, 18.4], { delay: 70, duration: 400 }),
      pop('leafSmall', [10.5, 17.2], { delay: 150, duration: 400 }),
      draw('vein', { delay: 330, duration: 280 }),
    ],
  },
  // The bag swings from its handle and smiles.
  bag: {
    line: [
      'M5.6 8h12.8a1.5 1.5 0 0 1 1.5 1.4l.8 9.9a2.5 2.5 0 0 1-2.5 2.7H5.8a2.5 2.5 0 0 1-2.5-2.7l.8-9.9A1.5 1.5 0 0 1 5.6 8z',
      'M8.5 8V6.8a3.5 3.5 0 0 1 7 0V8',
      'M9 12.5a3 3 0 0 0 6 0',
    ],
    body: ['M5.6 8h12.8a1.5 1.5 0 0 1 1.5 1.4l.8 9.9a2.5 2.5 0 0 1-2.5 2.7H5.8a2.5 2.5 0 0 1-2.5-2.7l.8-9.9A1.5 1.5 0 0 1 5.6 8z'],
    stroke: [{ tag: 'path', d: 'M8.5 8V6.8a3.5 3.5 0 0 1 7 0V8', part: 'handle' }],
    cut: [{ tag: 'path', d: 'M9 12.5a3 3 0 0 0 6 0', part: 'smile' }],
    motion: [
      draw('handle', { duration: 240 }),
      swing(null, [12, 3.3], 11, { duration: 600 }),
      draw('smile', { delay: 260, duration: 320 }),
    ],
  },
  // Shoulders rise, then the head drops onto them.
  person: {
    line: [{ tag: 'circle', cx: 12, cy: 7.5, r: 4 }, 'M4.5 20.5a7.5 7.5 0 0 1 15 0'],
    body: [
      { tag: 'circle', cx: 12, cy: 7.5, r: 4, part: 'head' },
      { tag: 'path', d: 'M4.5 20.5a7.5 7.5 0 0 1 15 0z', part: 'shoulders' },
    ],
    motion: [
      pop('shoulders', [12, 21], { duration: 380, from: 0.4 }),
      slide('head', 0, -5, { delay: 110, duration: 440 }),
    ],
  },
  // The card turns over, then its photo and lines are filled in.
  idCard: {
    line: [
      { tag: 'rect', x: 3, y: 4.5, width: 18, height: 15, rx: 3 },
      { tag: 'circle', cx: 9, cy: 10.6, r: 2.1 },
      'M5.9 16.2a3.3 3.3 0 0 1 6.2 0',
      'M14.5 10h3.5',
      'M14.5 13.5h2.5',
    ],
    body: [{ tag: 'rect', x: 3, y: 4.5, width: 18, height: 15, rx: 3 }],
    cut: [
      { tag: 'circle', cx: 9, cy: 10.6, r: 2.1, part: 'photo' },
      { tag: 'path', d: 'M5.9 16.2a3.3 3.3 0 0 1 6.2 0', part: 'shoulders' },
      { tag: 'path', d: 'M14.5 10h3.5', part: 'lineOne' },
      { tag: 'path', d: 'M14.5 13.5h2.5', part: 'lineTwo' },
    ],
    motion: [
      move(null, [{ transform: 'scaleX(0.2)' }, { transform: 'scaleX(1.06)', offset: 0.6 }, { transform: 'none' }], { duration: 360 }),
      pop('photo', [9, 10.6], { delay: 180, duration: 300 }),
      draw('shoulders', { delay: 250, duration: 260 }),
      draw('lineOne', { delay: 320, duration: 220 }),
      draw('lineTwo', { delay: 400, duration: 220 }),
    ],
  },
  // The cushion drops into place and the back rises behind it.
  seat: {
    line: [
      'M18.5 9V6a2 2 0 0 0-2-2h-9a2 2 0 0 0-2 2v3',
      'M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z',
      'M5.5 18v2.5',
      'M18.5 18v2.5',
    ],
    body: [
      { tag: 'path', d: 'M18.5 9V6a2 2 0 0 0-2-2h-9a2 2 0 0 0-2 2v3z', part: 'back' },
      {
        tag: 'path',
        d: 'M3 16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5a2 2 0 0 0-4 0v1.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V11a2 2 0 0 0-4 0z',
        part: 'cushion',
      },
    ],
    stroke: [
      { tag: 'path', d: 'M5.5 18v2.5', part: 'legs' },
      { tag: 'path', d: 'M18.5 18v2.5', part: 'legs' },
    ],
    motion: [
      slide('cushion', 0, -4, { duration: 380 }),
      draw('legs', { delay: 120, duration: 200 }),
      move('back', [{ transform: 'scaleY(0)' }, { transform: 'none' }], { origin: [12, 9], delay: 160, duration: 400, easing: SPRING }),
    ],
  },
  // CoachBook's Batches, Timetable, Tests and Fees tabs.
  // A lesson slides off the stack and its play button pops.
  batchesTab: {
    line: ['M7 3.5h10', { tag: 'rect', x: 3, y: 6.5, width: 18, height: 14, rx: 3 }, 'M10.5 10.6v5.8l4.8-2.9z'],
    body: [{ tag: 'rect', x: 3, y: 6.5, width: 18, height: 14, rx: 3, part: 'card' }],
    stroke: [{ tag: 'path', d: 'M7 3.5h10', part: 'stack' }],
    cut: [{ tag: 'path', d: 'M10.5 10.6v5.8l4.8-2.9z', part: 'play' }],
    motion: [
      slide('card', 0, -3.5, { duration: 380 }),
      draw('stack', { delay: 140, duration: 260 }),
      pop('play', [12.1, 13.5], { delay: 220, duration: 360 }),
    ],
  },
  // The rings clip on, then the days are marked one by one.
  calendarTab: {
    line: [{ tag: 'rect', x: 3, y: 5, width: 18, height: 16, rx: 3 }, 'M8 3v4', 'M16 3v4', 'M3 10h18', 'M7.5 14h2', 'M14.5 14h2', 'M7.5 17.5h2'],
    body: [{ tag: 'rect', x: 3, y: 5, width: 18, height: 16, rx: 3 }],
    stroke: [
      { tag: 'path', d: 'M8 3v4', part: 'rings' },
      { tag: 'path', d: 'M16 3v4', part: 'rings' },
    ],
    cut: [
      { tag: 'path', d: 'M3 10h18', part: 'rule' },
      { tag: 'path', d: 'M7.5 14h2', part: 'dayOne' },
      { tag: 'path', d: 'M14.5 14h2', part: 'dayTwo' },
      { tag: 'path', d: 'M7.5 17.5h2', part: 'dayThree' },
    ],
    motion: [
      slide('rings', 0, -3, { duration: 320 }),
      draw('rule', { delay: 90, duration: 280 }),
      draw('dayOne', { delay: 260, duration: 160 }),
      draw('dayTwo', { delay: 340, duration: 160 }),
      draw('dayThree', { delay: 420, duration: 160 }),
    ],
  },
  // The cup is raised off its base and its handles are drawn in.
  trophyTab: {
    line: ['M7 4h10v5a5 5 0 0 1-10 0z', 'M17 5.5h2.5v1.5a3 3 0 0 1-3 3', 'M7 5.5H4.5V7a3 3 0 0 0 3 3', 'M12 14v4', 'M8 21h8'],
    body: [{ tag: 'path', d: 'M7 4h10v5a5 5 0 0 1-10 0z', part: 'cup' }],
    stroke: [
      { tag: 'path', d: 'M17 5.5h2.5v1.5a3 3 0 0 1-3 3', part: 'handles' },
      { tag: 'path', d: 'M7 5.5H4.5V7a3 3 0 0 0 3 3', part: 'handles' },
      { tag: 'path', d: 'M12 14v4', part: 'base' },
      { tag: 'path', d: 'M8 21h8', part: 'base' },
    ],
    motion: [
      draw('base', { duration: 220 }),
      pop('cup', [12, 14], { delay: 60, duration: 380, from: 0.3 }),
      draw('handles', { delay: 220, duration: 280 }),
      swing(null, [12, 21], 7, { delay: 160, duration: 500 }),
    ],
  },
  // A note tucks into the wallet and the clasp snaps shut.
  walletTab: {
    line: [
      'M6 6.5 15.4 4a1.6 1.6 0 0 1 2 1.5v1',
      { tag: 'rect', x: 3, y: 6.5, width: 18, height: 14, rx: 3 },
      { tag: 'circle', cx: 16.5, cy: 13.5, r: 1.3 },
    ],
    body: [{ tag: 'rect', x: 3, y: 6.5, width: 18, height: 14, rx: 3 }],
    stroke: [{ tag: 'path', d: 'M6 6.5 15.4 4a1.6 1.6 0 0 1 2 1.5v1', part: 'note' }],
    cut: [{ tag: 'circle', cx: 16.5, cy: 13.5, r: 1.3, part: 'clasp' }],
    motion: [
      move(null, [{ transform: 'scale(0.9)' }, { transform: 'scale(1.05, 0.96)', offset: 0.5 }, { transform: 'none' }], {
        origin: [12, 20],
        duration: 360,
      }),
      slide('note', 0, -4, { delay: 60, duration: 400 }),
      pop('clasp', [16.5, 13.5], { delay: 280, duration: 340 }),
    ],
  },
};
