/**
 * A front and a back anatomical figure with every muscle drawn as its own
 * shape (often several heads per group), so any mix of groups can be lit up at
 * once or shaded as a heat map — the body on the share cards and the
 * Statistics screens.
 *
 * Plain SVG markup rather than DOM nodes: the share cards are one SVG string
 * that is shown inline and rasterised to a PNG, and this drops straight in.
 *
 * Both figures live in a 200 × 410 box. Paired muscles are drawn once, on the
 * figure's left (the viewer's left), and mirrored about x = 100. Each muscle
 * is painted twice: its colour, then a soft radial shade that gives it volume.
 * Thin fibre lines on top add the anatomical detail.
 */

export const BODY_W = 200;
export const BODY_H = 410;

/** The whole left half of the body, drawn first in skin colour so the gaps
 * between muscles read as body, not as holes. */
const SILHOUETTE =
  'M100 52 C94 56 88 60 78 64 C62 66 50 70 45 84 C42 96 43 110 43 124 C41 140 37 160 37 180 ' +
  'C36 194 36 204 39 210 C45 213 50 207 50 196 C50 188 54 176 58 160 C61 150 63 140 64 132 ' +
  'C64 150 64 164 64 176 C62 196 62 220 63 246 C64 266 68 282 69 300 C66 320 66 346 68 368 ' +
  'C68 384 68 394 68 401 C78 404 86 404 91 400 C88 392 84 386 82 378 C86 356 90 332 90 312 ' +
  'C90 304 89 296 89 288 C93 270 97 246 98 222 L100 200 Z';

const HEAD = [null, 'M100 6 C112 6 118 15 118 28 C118 40 112 49 100 52 C88 49 82 40 82 28 C82 15 88 6 100 6 Z'];
const HAND = [null, 'M39 189 C43 188 47 188 49 190 C51 198 49 206 45 210 C41 211 37 207 36 200 C36 195 37 191 39 189 Z'];

/** [group, path] — a `null` group is skin that never lights up. */
const FRONT_PAIRED = [
  ['traps', 'M89 56 C85 61 77 65 67 67 C75 69 84 68 90 65 Z'],
  // Deltoid: lateral and anterior heads.
  ['shoulders', 'M66 67 C55 67 47 76 45 89 C44 97 45 103 47 108 C50 101 54 96 59 93 C59 84 61 75 66 67 Z'],
  ['shoulders', 'M68 68 C63 76 61 85 61 93 C64 95 67 97 70 99 C71 90 73 81 77 72 C74 70 71 68 68 68 Z'],
  // Pectoralis: clavicular and sternal heads.
  ['chest', 'M79 70 C86 68 93 69 98 71 L98 85 C89 85 80 86 72 90 C72 82 75 75 79 70 Z'],
  ['chest', 'M71 92 C80 88 89 87 98 87 L98 101 C92 106 84 108 77 106 C72 104 69 100 70 96 Z'],
  // The lat peeking out under the arm, and the serratus fingers.
  ['lats', 'M64 100 C67 104 69 110 69 118 C67 124 65 128 63 131 C63 120 63 110 64 100 Z'],
  ['abdominals', 'M70 107 L77 109 L71 113 Z'],
  ['abdominals', 'M70 115 L78 117 L71 121 Z'],
  ['abdominals', 'M70 123 L78 125 L71 129 Z'],
  // External oblique, then the rectus abdominis blocks.
  ['abdominals', 'M79 110 C81 112 83 114 84 116 L84 160 C80 166 77 168 74 170 C72 158 72 146 72 134 C72 130 73 127 73 124 C75 120 77 115 79 110 Z'],
  ['abdominals', 'M86 106 C90 105 94 105 98 106 L98 120 L86 120 Z'],
  ['abdominals', 'M86 123 L98 123 L98 138 L86 138 Z'],
  ['abdominals', 'M86 141 L98 141 L98 156 L86 156 Z'],
  ['abdominals', 'M86 159 L98 159 L98 184 C93 181 88 175 86 167 Z'],
  // Biceps and brachialis.
  ['biceps', 'M48 111 C52 103 57 99 62 100 C65 107 65 117 63 126 C60 133 56 137 52 138 C47 136 45 129 45 121 C45 117 46 114 48 111 Z'],
  ['biceps', 'M44 125 C44 131 45 136 48 140 L44 141 C42 136 42 130 44 125 Z'],
  // Forearm: brachioradialis and flexors.
  ['forearms', 'M44 142 C50 140 55 141 58 144 C58 152 54 162 49 172 C46 178 43 184 41 186 C38 176 38 162 40 152 C41 147 42 144 44 142 Z'],
  ['forearms', 'M59 147 C61 153 60 161 57 169 C54 176 50 182 47 186 L43 187 C47 178 52 168 55 158 C57 154 58 150 59 147 Z'],
  HAND,
  // Tensor fasciae latae on the hip.
  ['abductors', 'M70 168 C73 172 74 178 72 186 C70 194 67 200 65 206 C63 194 64 182 66 174 C67 171 68 169 70 168 Z'],
  // Quadriceps: vastus lateralis, rectus femoris, vastus medialis.
  ['quadriceps', 'M71 190 C75 200 76 214 75 230 C74 248 74 264 72 278 C68 274 65 262 64 246 C63 228 64 210 67 198 C68 194 69 192 71 190 Z'],
  ['quadriceps', 'M77 176 C83 182 86 196 87 214 C88 234 87 252 84 268 C81 273 78 273 76 269 C76 252 76 232 77 214 C77 200 76 186 77 176 Z'],
  ['quadriceps', 'M88 238 C92 247 93 258 91 269 C89 277 85 282 80 283 C79 279 81 276 84 272 C87 262 88 250 88 238 Z'],
  ['adductors', 'M90 186 C95 192 98 200 98 212 C98 226 95 240 91 250 C89 236 88 222 88 208 C88 200 89 192 90 186 Z'],
  [null, 'M71 282 C77 286 84 287 89 285 C90 292 88 299 84 302 C78 303 73 301 71 296 C70 291 70 286 71 282 Z'],
  // Lower leg: tibialis anterior and the inner calf.
  ['calves', 'M73 306 C76 312 77 324 76 338 C75 352 74 366 74 378 L71 378 C69 362 68 346 68 330 C68 320 70 311 73 306 Z'],
  ['calves', 'M80 306 C86 308 89 316 89 330 C89 344 86 356 82 366 C80 372 79 376 78 379 L76 379 C77 360 79 342 79 326 C79 316 79 310 80 306 Z'],
  [null, 'M71 381 L81 381 C84 388 88 394 90 399 C84 403 76 403 69 401 C69 394 70 387 71 381 Z'],
];

const FRONT_CENTER = [
  HEAD,
  ['neck', 'M90 44 C93 50 96 54 100 55 C104 54 107 50 110 44 L112 62 C107 65 93 65 88 62 Z'],
];

/** Fibre and separation lines, drawn faintly over the muscles (left half). */
const FRONT_LINES = [
  'M80 76 C86 80 92 84 98 86',
  'M74 97 C82 95 90 95 98 96',
  'M56 77 C54 86 53 94 52 100',
  'M65 74 C64 82 64 90 65 96',
  'M55 104 C57 114 57 124 54 134',
  'M50 148 C48 160 45 172 43 182',
  'M75 126 C78 130 81 135 83 141',
  'M74 144 C78 148 80 153 82 159',
  'M70 210 C70 230 70 250 71 266',
  'M82 196 C82 220 82 242 81 260',
  'M72 320 C72 336 72 352 72 366',
  'M84 318 C84 332 83 346 81 358',
  'M95 48 C96 54 97 58 99 62',
];

const FRONT_CENTER_LINES = ['M100 106 L100 184'];

const BACK_PAIRED = [
  // Rear deltoid.
  ['shoulders', 'M66 68 C55 68 47 77 45 90 C44 97 45 103 47 108 C51 101 56 97 62 95 C66 88 70 80 74 74 C72 70 69 68 66 68 Z'],
  // Latissimus dorsi, then teres major and infraspinatus over it.
  ['lats', 'M66 104 C70 114 76 120 86 116 C92 120 96 126 98 132 L98 150 C92 154 86 158 80 164 C76 168 73 170 72 172 C69 160 68 146 67 132 C66 122 66 112 66 104 Z'],
  ['upper_back', 'M66 102 C72 106 78 110 83 112 C80 117 76 119 71 118 C68 114 66 108 66 102 Z'],
  ['upper_back', 'M75 76 C82 78 88 84 90 92 C90 100 88 106 84 110 C78 108 72 104 66 100 C67 92 70 83 75 76 Z'],
  // Triceps: lateral and long heads.
  ['triceps', 'M47 110 C51 103 56 100 61 100 C61 110 59 120 56 128 C53 133 50 136 47 137 C45 130 44 122 45 116 C45 114 46 112 47 110 Z'],
  ['triceps', 'M62 101 C65 108 66 117 64 126 C62 132 58 137 54 140 C52 136 54 132 56 128 C59 120 61 110 62 101 Z'],
  ['forearms', 'M44 142 C50 140 56 141 59 145 C59 154 55 164 50 174 C47 180 44 185 42 187 C38 176 38 162 40 152 C41 147 42 144 44 142 Z'],
  HAND,
  // Erector spinae.
  ['lower_back', 'M90 128 C94 132 97 136 98 140 L98 172 C94 174 90 176 86 178 C86 162 87 146 90 128 Z'],
  // Gluteus medius, then maximus.
  ['abductors', 'M70 166 C78 164 88 166 97 172 C90 176 82 178 76 180 C72 178 69 174 70 166 Z'],
  ['glutes', 'M70 180 C80 178 90 178 99 182 L99 210 C92 218 82 220 74 216 C68 210 66 200 67 190 C67 186 68 182 70 180 Z'],
  // Hamstrings: biceps femoris and semitendinosus, with adductor magnus inside.
  ['hamstrings', 'M68 220 C74 224 78 226 82 226 C82 244 80 262 77 278 C75 284 72 286 70 284 C66 268 65 250 65 236 C65 230 66 224 68 220 Z'],
  ['hamstrings', 'M84 226 C89 226 93 224 95 222 C95 240 93 258 90 272 C88 280 85 284 80 286 C80 270 82 252 83 238 C83 234 84 230 84 226 Z'],
  ['adductors', 'M96 214 C98 218 99 224 98 232 C97 238 96 242 95 246 C95 236 95 224 96 214 Z'],
  [null, 'M70 288 C77 291 84 291 89 288 C90 294 88 299 85 301 C78 302 73 300 70 297 C69 294 69 291 70 288 Z'],
  // Gastrocnemius (two heads) and soleus.
  ['calves', 'M70 302 C75 300 79 302 81 306 C81 320 79 334 76 346 C74 350 72 352 70 350 C67 340 66 326 67 314 C67 308 68 304 70 302 Z'],
  ['calves', 'M83 304 C87 304 90 308 91 314 C91 328 88 340 84 350 C82 353 80 352 79 348 C79 334 80 320 83 304 Z'],
  ['calves', 'M70 353 C74 357 80 357 85 353 C84 362 82 372 81 380 L73 380 C72 372 71 362 70 353 Z'],
  [null, 'M72 382 L82 382 C84 390 85 396 85 399 C79 402 73 401 71 399 C71 393 71 387 72 382 Z'],
];

const BACK_CENTER = [
  HEAD,
  ['traps', 'M100 48 C96 54 90 58 82 61 C74 64 68 66 66 68 C76 72 84 78 89 86 C94 98 97 112 100 124 C103 112 106 98 111 86 C116 78 124 72 134 68 C132 66 126 64 118 61 C110 58 104 54 100 48 Z'],
];

const BACK_LINES = [
  'M56 78 C54 86 53 94 52 100',
  'M76 84 C80 90 84 96 86 104',
  'M72 126 C76 134 80 142 84 150',
  'M54 108 C55 116 55 124 52 132',
  'M50 148 C48 160 45 172 43 182',
  'M76 190 C80 196 86 200 94 202',
  'M74 236 C75 250 75 262 74 274',
  'M88 236 C88 250 87 262 85 274',
  'M74 312 C74 324 73 336 72 344',
  'M86 314 C86 326 85 338 83 346',
];

const BACK_CENTER_LINES = ['M100 124 L100 182', 'M84 66 C90 72 95 80 98 90'];

const SHADE_ID = 'gbAnatomyShade';
const SHADE_DEFS =
  `<defs><radialGradient id="${SHADE_ID}" cx="0.38" cy="0.3" r="0.85">` +
  '<stop offset="0" stop-color="#fff" stop-opacity="0.34"/>' +
  '<stop offset="0.5" stop-color="#fff" stop-opacity="0"/>' +
  '<stop offset="1" stop-color="#000" stop-opacity="0.3"/>' +
  '</radialGradient></defs>';

/** Everything lights for a full-body move; cardio and "other" name no muscle. */
export function musclesWorked(groups) {
  const lit = new Set(groups);
  if (lit.has('full_body')) {
    for (const [group] of [...FRONT_PAIRED, ...BACK_PAIRED, ...FRONT_CENTER, ...BACK_CENTER]) if (group) lit.add(group);
  }
  return lit;
}

/**
 * One figure as an SVG <g>, its top-left at (x, y) and `height` tall.
 *
 *   side     'front' | 'back'
 *   lit      a Set of muscle groups to colour (see musclesWorked)
 *   colors   { skin, muscle, accent, line }
 *   fillFor  optional (group) → colour, or null for the plain muscle colour:
 *            a heat map shades each group by how much it was trained instead
 *            of on/off.
 *   attrsFor optional (group) → extra attributes for a shape's colour path
 *            (group is null for skin), so a page can style or hit-test muscles:
 *            the rank map tags each with data-muscle and its tier. Only the
 *            colour path takes taps; the shade and fibres above it don't.
 */
export function bodyFigure(side, lit, { x = 0, y = 0, height = BODY_H, colors, fillFor = null, attrsFor = null }) {
  const scale = height / BODY_H;
  const back = side === 'back';
  const [paired, center] = back ? [BACK_PAIRED, BACK_CENTER] : [FRONT_PAIRED, FRONT_CENTER];
  const [lines, centerLines] = back ? [BACK_LINES, BACK_CENTER_LINES] : [FRONT_LINES, FRONT_CENTER_LINES];

  const shape = ([group, d]) => {
    const fill = !group ? colors.skin : (fillFor?.(group) ?? (lit.has(group) ? colors.accent : colors.muscle));
    const extra = attrsFor ? ` ${attrsFor(group)}` : '';
    return `<path d="${d}" fill="${fill}"${extra}/><path d="${d}" fill="url(#${SHADE_ID})" stroke="none" pointer-events="none"/>`;
  };
  const strokes = (list) => list.map((d) => `<path d="${d}"/>`).join('');
  const mirror = (markup) => `${markup}<g transform="translate(${BODY_W} 0) scale(-1 1)">${markup}</g>`;

  const silhouette = mirror(`<path d="${SILHOUETTE}" fill="${colors.skin}"${attrsFor ? ` ${attrsFor(null)}` : ''}/>`);
  const muscles = mirror(paired.map(shape).join('')) + center.map(shape).join('');
  const fibres =
    `<g fill="none" stroke="${colors.line}" stroke-width="0.9" stroke-linecap="round" stroke-opacity="0.45" pointer-events="none">` +
    mirror(strokes(lines)) +
    strokes(centerLines) +
    '</g>';

  return (
    `${SHADE_DEFS}<g transform="translate(${x} ${y}) scale(${scale})" stroke="${colors.line}" stroke-width="1.4" stroke-linejoin="round">` +
    `${silhouette}${muscles}${fibres}</g>`
  );
}
