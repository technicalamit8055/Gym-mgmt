/**
 * Nutrition insights: the screen behind the Diet tab's "Nutrition insights"
 * link (opened with openScreen in renderPortalApp). The Diet tab's hero keeps
 * only what reads at a glance; this screen is where a member reads one day in
 * depth and the week behind it:
 *
 *   - energy balance: calories and the three macros as rings against their
 *     targets, and the goal − food + exercise = left sum
 *   - macro split: how the day's energy divides across macros, against the
 *     split the targets imply
 *   - calories by meal, each meal opening to the foods in it
 *   - fibre, sugar (a limit to stay under) and water
 *   - the foods the calories came from
 *   - the last seven days for calories or any macro
 *
 * Every card animates in the first time it scrolls into view (CSS keyframes
 * paused until the card gets `.is-in`, numbers rolled from zero), and nothing
 * moves when the phone asks for reduced motion. Colours are the Diet tab's
 * macro palette, validated for colour-blind separation on both surfaces (see
 * the nutrition insights block in app.css); text never wears them.
 */
import { api } from '../api.js';
import { h, renderIcon, svg } from '../ui.js';

const MACROS = [
  { key: 'protein', label: 'Protein', grams: 'protein_g', target: 'target_protein_g', kcalPerGram: 4 },
  { key: 'carbs', label: 'Carbs', grams: 'carbs_g', target: 'target_carbs_g', kcalPerGram: 4 },
  { key: 'fats', label: 'Fat', grams: 'fats_g', target: 'target_fats_g', kcalPerGram: 9 },
];

/** "On target" is the same ±15% band the trainer's adherence view uses. */
const ON_TARGET_BAND = 0.15;

const kcal = (n) => Math.round(n).toLocaleString();
const grams = (n) => `${Math.round(n).toLocaleString()} g`;
const oneDecimal = (n) => (Math.round(n * 10) / 10).toLocaleString();
const liters = (ml) => (Math.round(ml / 10) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
const share = (value, target) => (target > 0 ? Math.min(Math.max(value, 0) / target, 1) : 0);
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const weekday = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' });
const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** Gradient ids must be unique in the document; one per build. */
let gradientSeq = 0;

/* ── Reveal on scroll ─────────────────────────────────────────────────── */

/**
 * Plays each card's entrance the first time it scrolls into view rather than
 * all at once behind the fold. Cards register with watch(); work that has to
 * wait for the reveal (rolling a number) goes through onReveal(). start() runs
 * once the screen is in the document. With reduced motion, or no
 * IntersectionObserver, every card is revealed at once and nothing rolls.
 */
function createRevealer() {
  const cards = [];
  const waiting = new Map();
  const animate = !calm() && typeof IntersectionObserver === 'function';

  function reveal(card) {
    card.classList.add('is-in');
    for (const fn of waiting.get(card) ?? []) fn();
    waiting.delete(card);
  }

  return {
    animate,
    watch(card) {
      cards.push(card);
      return card;
    },
    onReveal(card, fn) {
      if (!animate) return;
      if (!waiting.has(card)) waiting.set(card, []);
      waiting.get(card).push(fn);
    },
    start() {
      if (!animate) {
        cards.forEach(reveal);
        return;
      }
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            io.unobserve(entry.target);
            reveal(entry.target);
          }
        },
        { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
      );
      cards.forEach((card) => io.observe(card));
    },
  };
}

/** Runs `fn` once `node` is in the document (openScreen appends the screen
 * only after the build resolves). Gives up after ~1.5 s of frames. */
function whenMounted(node, fn, tries = 90) {
  requestAnimationFrame(() => {
    if (node.isConnected) fn();
    else if (tries > 0) whenMounted(node, fn, tries - 1);
  });
}

/**
 * A number that rolls up from zero when its card is revealed. It starts at
 * zero only when it will roll, so a member with reduced motion (or a card
 * that never animates) reads the real value straight away.
 */
function rollingNumber(reveal, card, to, { fmt = kcal, delay = 0, cls = '' } = {}) {
  const node = h('span', { class: `ins-num ${cls}`.trim() }, fmt(to));
  if (!reveal.animate || !to) return node;
  node.textContent = fmt(0);
  reveal.onReveal(card, () => {
    const start = performance.now() + delay;
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / 950));
      node.textContent = fmt(to * (1 - (1 - t) ** 3));
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return node;
}

/* ── Shared marks ─────────────────────────────────────────────────────── */

/** A progress ring: track plus a fill swept to `value` (0..1) on reveal. */
function ring({ size, stroke, value, cls = '', delay = 0, center = null }) {
  const cx = size / 2;
  const r = cx - stroke / 2;
  const c = 2 * Math.PI * r;
  return h(
    'div',
    { class: `ins-ring ${cls}`.trim(), style: `width:${size}px;height:${size}px` },
    svg(
      'svg',
      { viewBox: `0 0 ${size} ${size}`, 'aria-hidden': 'true' },
      svg('circle', { class: 'ins-ring-track', cx, cy: cx, r, 'stroke-width': stroke }),
      value > 0
        ? svg('circle', {
          class: 'ins-ring-fill',
          cx,
          cy: cx,
          r,
          'stroke-width': stroke,
          'stroke-linecap': 'round',
          transform: `rotate(-90 ${cx} ${cx})`,
          style: `--len:${c.toFixed(2)};stroke-dasharray:${c.toFixed(2)};stroke-dashoffset:${(c * (1 - value)).toFixed(2)};animation-delay:${delay}ms`,
        })
        : null,
    ),
    center ? h('span', { class: 'ins-ring-center' }, center) : null,
  );
}

/** A column with a 4 px rounded top and a square foot on the baseline. */
function roundedBar(x, y, width, height, radius = 4) {
  const r = Math.min(radius, width / 2, height);
  return `M${x},${y + height} V${y + r} Q${x},${y} ${x + r},${y} H${x + width - r} Q${x + width},${y} ${x + width},${y + r} V${y + height} Z`;
}

/** Each macro's share of the energy in `g` (grams by macro key), in %. */
function energySplit(g) {
  const energy = MACROS.map((m) => Math.max(g[m.key] || 0, 0) * m.kcalPerGram);
  const total = energy.reduce((a, b) => a + b, 0);
  return { energy, total, pct: energy.map((e) => (total ? Math.round((e / total) * 100) : 0)) };
}

/** Status chip: an icon and words, never colour alone. */
function statusChip(tone, icon, text) {
  return h('span', { class: `ins-chip ${tone}` }, icon ? renderIcon(icon, { size: 13, stroke: 2.4 }) : null, text);
}

/* ── The screen ───────────────────────────────────────────────────────── */

/**
 * Builds the insights screen for `logDate`. `day` and `targets` are what the
 * Diet tab already fetched; the week is fetched here. `mealSlots` and
 * `portionLabel` come from portal.js so meals read the same as on the tab.
 */
export async function buildNutritionInsights({ day, targets, logDate, mealSlots, portionLabel }) {
  const week = await api.portal.dietSummary({ end: logDate, days: 7 });
  const reveal = createRevealer();
  let cardIndex = 0;

  /** A card with a heading row; `aside` sits at the heading's right. */
  const card = (cls, title, aside, ...children) =>
    reveal.watch(
      h(
        'section',
        { class: `ins-card ${cls}`, style: `--i:${cardIndex++}` },
        h('header', { class: 'ins-card-head' }, h('h3', {}, title), aside ?? null),
        ...children,
      ),
    );

  const eaten = day.totals.calories;
  const logged = day.entries.length > 0;
  const { budget, exercise } = day;
  const budgetTotal = budget.goal + budget.exercise;

  /* ── Energy balance ── */

  const hero = reveal.watch(h('section', { class: 'ins-card ins-hero', style: `--i:${cardIndex++}` }));
  const over = budget.remaining < 0;
  const eatenPct = budgetTotal > 0 ? Math.round((eaten / budgetTotal) * 100) : 0;
  const heroStatus = !logged
    ? statusChip('', 'utensils', 'Nothing logged yet')
    : over
      ? statusChip('bad', 'alert', `${kcal(-budget.remaining)} kcal over`)
      : eaten >= budgetTotal * (1 - ON_TARGET_BAND)
        ? statusChip('good', 'checkCircle', 'On target')
        : statusChip('', 'flame', `${eatenPct}% of budget`);

  const rings = [
    { key: 'calories', label: 'Calories', eaten, target: budgetTotal, unit: 'kcal', fmt: kcal },
    ...MACROS.map((m) => ({ key: m.key, label: m.label, eaten: day.totals[m.grams], target: targets[m.target], unit: 'g', fmt: (n) => Math.round(n).toLocaleString() })),
  ];

  const gradId = `insGrad${++gradientSeq}`;
  const size = 148;
  const stroke = 11;
  const gap = 4;
  const ringGroups = rings.map((rg, i) => {
    const cx = size / 2;
    const r = cx - stroke / 2 - i * (stroke + gap);
    const c = 2 * Math.PI * r;
    const value = share(rg.eaten, rg.target);
    const isOver = rg.target > 0 && rg.eaten > rg.target;
    return svg(
      'g',
      { class: `ins-hring ${rg.key}${isOver ? ' over' : ''}` },
      svg('circle', { class: 'ins-ring-track', cx, cy: cx, r, 'stroke-width': stroke }),
      value > 0
        ? svg('circle', {
          class: 'ins-ring-fill',
          cx,
          cy: cx,
          r,
          'stroke-width': stroke,
          'stroke-linecap': 'round',
          transform: `rotate(-90 ${cx} ${cx})`,
          // Inline, because the stylesheet's stroke would beat an attribute.
          style: `${rg.key === 'calories' && !isOver ? `stroke:url(#${gradId});` : ''}--len:${c.toFixed(2)};stroke-dasharray:${c.toFixed(2)};stroke-dashoffset:${(c * (1 - value)).toFixed(2)};animation-delay:${120 + i * 120}ms`,
        })
        : null,
    );
  });
  const ringSvg = svg(
    'svg',
    {
      class: 'ins-hero-rings',
      viewBox: `0 0 ${size} ${size}`,
      role: 'img',
      'aria-label': rings.map((rg) => `${rg.label} ${rg.fmt(rg.eaten)} of ${rg.fmt(rg.target)} ${rg.unit}`).join(', '),
    },
    svg(
      'defs',
      {},
      svg(
        'linearGradient',
        { id: gradId, x1: '0', y1: '0', x2: '1', y2: '1' },
        svg('stop', { offset: '0', class: 'ins-grad-a' }),
        svg('stop', { offset: '1', class: 'ins-grad-b' }),
      ),
    ),
    ...ringGroups,
  );

  /* Tapping a legend row isolates its ring; tapping it again shows all four. */
  const legendRows = [];
  let focused = null;
  const focusRing = (key) => {
    focused = focused === key ? null : key;
    hero.classList.toggle('has-focus', Boolean(focused));
    rings.forEach((rg, i) => {
      ringGroups[i].classList.toggle('dim', Boolean(focused) && rg.key !== focused);
      legendRows[i].classList.toggle('dim', Boolean(focused) && rg.key !== focused);
      legendRows[i].setAttribute('aria-pressed', String(rg.key === focused));
    });
  };
  rings.forEach((rg, i) => {
    const pct = rg.target > 0 ? Math.round((rg.eaten / rg.target) * 100) : 0;
    legendRows.push(
      h(
        'button',
        { class: `ins-leg ${rg.key}`, type: 'button', 'aria-pressed': 'false', onclick: () => focusRing(rg.key) },
        h('i', { class: `ins-dot ${rg.key}`, 'aria-hidden': 'true' }),
        h('span', { class: 'ins-leg-name' }, rg.label),
        h(
          'span',
          { class: 'ins-leg-val' },
          rollingNumber(reveal, hero, rg.eaten, { fmt: rg.fmt, delay: 120 + i * 120 }),
          h('small', {}, ` / ${rg.fmt(rg.target)}${rg.unit === 'g' ? ' g' : ''}`),
        ),
        h('span', { class: `ins-leg-pct${pct > 100 ? ' over' : ''}` }, `${pct}%`),
      ),
    );
  });

  const eqCell = (value, label, tone = '', delay = 0) =>
    h(
      'div',
      { class: `ins-eq-cell ${tone}`.trim() },
      rollingNumber(reveal, hero, Math.abs(value), { delay }),
      h('span', {}, label),
    );
  const eqOp = (symbol) => h('span', { class: 'ins-eq-op', 'aria-hidden': 'true' }, symbol);
  const exerciseNote = !exercise.total_burned
    ? 'No exercise logged this day.'
    : exercise.addback_pct === 0
      ? `You burned ${kcal(exercise.total_burned)} kcal; exercise is not added to your budget.`
      : `You burned ${kcal(exercise.total_burned)} kcal; ${exercise.addback_pct}% of it is added to your budget.`;

  hero.append(
    h(
      'header',
      { class: 'ins-hero-top' },
      h('div', { class: 'ins-hero-eyebrow' }, h('span', { class: 'ins-hero-ico' }, renderIcon('flame', { size: 15, stroke: 2.2 })), 'Energy balance'),
      heroStatus,
    ),
    h(
      'div',
      { class: 'ins-hero-figure' },
      rollingNumber(reveal, hero, Math.abs(budget.remaining), { cls: `ins-hero-num${over ? ' over' : ''}` }),
      h('span', { class: 'ins-hero-unit' }, over ? 'kcal over' : 'kcal left'),
    ),
    h('p', { class: 'ins-hero-sub' }, `${kcal(eaten)} of ${kcal(budgetTotal)} kcal eaten`),
    h(
      'div',
      { class: 'ins-hero-body' },
      h('div', { class: 'ins-hero-ringwrap' }, ringSvg, h('span', { class: 'ins-hero-core', 'aria-hidden': 'true' }, renderIcon('flame', { size: 20, stroke: 2 }))),
      h('div', { class: 'ins-legend' }, ...legendRows),
    ),
    h(
      'div',
      {
        class: 'ins-eq',
        role: 'img',
        'aria-label': `Goal ${budget.goal} minus food ${budget.food} plus exercise ${budget.exercise} leaves ${budget.remaining} kcal`,
      },
      eqCell(budget.goal, 'Goal'),
      eqOp('−'),
      eqCell(budget.food, 'Food', '', 80),
      eqOp('+'),
      eqCell(budget.exercise, 'Exercise', budget.exercise > 0 ? 'exercise' : '', 160),
      eqOp('='),
      eqCell(budget.remaining, over ? 'Over' : 'Left', over ? 'over' : 'left', 240),
    ),
    h('p', { class: 'ins-note' }, renderIcon('activity', { size: 14 }), exerciseNote),
  );

  /* ── Macro split ── */

  const eatenGrams = { protein: day.totals.protein_g, carbs: day.totals.carbs_g, fats: day.totals.fats_g };
  const targetGrams = { protein: targets.target_protein_g, carbs: targets.target_carbs_g, fats: targets.target_fats_g };
  const eatenSplit = energySplit(eatenGrams);
  const targetSplit = energySplit(targetGrams);
  const segs = { eaten: [], target: [] };

  const splitBar = (split, caption, which) =>
    h(
      'div',
      { class: `ins-split-row ${which}` },
      h('span', { class: 'ins-split-cap' }, caption),
      split.total
        ? h(
          'div',
          {
            class: 'ins-split',
            role: 'img',
            'aria-label': `${caption}: ${MACROS.map((m, i) => `${m.label} ${split.pct[i]}%`).join(', ')}`,
          },
          ...MACROS.map((m, i) => {
            if (split.pct[i] <= 0) return null;
            const seg = h(
              'span',
              { class: `ins-seg ${m.key}`, style: `flex:${split.energy[i]} 1 0`, title: `${m.label}: ${split.pct[i]}% of energy` },
              split.pct[i] >= 12 ? `${split.pct[i]}%` : '',
            );
            seg.dataset.key = m.key;
            segs[which].push(seg);
            return seg;
          }),
        )
        : h('div', { class: 'ins-split empty' }, 'Log a meal to see your split'),
    );

  const macroRows = [];
  let macroFocus = null;
  const focusMacro = (key) => {
    macroFocus = macroFocus === key ? null : key;
    for (const seg of [...segs.eaten, ...segs.target]) seg.classList.toggle('dim', Boolean(macroFocus) && seg.dataset.key !== macroFocus);
    macroRows.forEach((row) => {
      row.classList.toggle('dim', Boolean(macroFocus) && row.dataset.key !== macroFocus);
      row.setAttribute('aria-pressed', String(row.dataset.key === macroFocus));
    });
  };
  MACROS.forEach((m, i) => {
    const diff = eatenSplit.pct[i] - targetSplit.pct[i];
    const delta = !eatenSplit.total
      ? null
      : Math.abs(diff) <= 3
        ? statusChip('good', 'check', 'On target')
        : h(
          'span',
          { class: 'ins-chip', 'aria-label': `${Math.abs(diff)} points ${diff > 0 ? 'above' : 'below'} target` },
          renderIcon(diff > 0 ? 'arrowUp' : 'arrowDown', { size: 12, stroke: 2.6 }),
          `${Math.abs(diff)}%`,
        );
    const row = h(
      'button',
      { class: 'ins-mrow', type: 'button', 'aria-pressed': 'false', onclick: () => focusMacro(m.key) },
      h('i', { class: `ins-dot ${m.key}`, 'aria-hidden': 'true' }),
      h('span', { class: 'ins-mrow-name' }, m.label),
      h(
        'span',
        { class: 'ins-mrow-val' },
        h('strong', {}, `${eatenSplit.pct[i]}%`),
        h('small', {}, `target ${targetSplit.pct[i]}%`),
      ),
      delta ?? h('span'),
    );
    row.dataset.key = m.key;
    macroRows.push(row);
  });

  const macroCard = card(
    'ins-macros',
    'Macro split',
    h('span', { class: 'ins-card-aside' }, 'Share of calories'),
    h('div', { class: 'ins-splits' }, splitBar(eatenSplit, 'Eaten', 'eaten'), splitBar(targetSplit, 'Target', 'target')),
    h('div', { class: 'ins-mrows' }, ...macroRows),
  );

  /* ── Calories by meal ── */

  const meals = mealSlots
    .map((slot) => {
      const entries = day.meals[slot.key] ?? [];
      return { ...slot, entries, kcal: entries.reduce((sum, e) => sum + e.calories, 0) };
    })
    .filter((m) => m.entries.length || ['breakfast', 'lunch', 'dinner', 'snack'].includes(m.key));
  const biggest = logged ? meals.reduce((a, b) => (b.kcal > a.kcal ? b : a)) : null;

  const mealCard = card(
    'ins-meals',
    'Calories by meal',
    biggest && biggest.kcal > 0
      ? h('span', { class: 'ins-card-aside' }, `Biggest: ${biggest.label}`)
      : null,
  );
  meals.forEach((m, i) => {
    const pct = eaten > 0 ? Math.round((m.kcal / eaten) * 100) : 0;
    const has = m.entries.length > 0;
    const body = h(
      'div',
      { class: 'ins-meal-body' },
      h(
        'ul',
        {},
        ...m.entries.map((e) =>
          h(
            'li',
            {},
            h('span', {}, h('strong', {}, e.food_name), h('small', {}, portionLabel(e))),
            h('span', { class: 'ins-meal-kcal' }, `${kcal(e.calories)} kcal`),
          ),
        ),
      ),
    );
    const row = h('div', { class: `ins-meal${has ? '' : ' empty'}`, style: `--j:${i}` });
    const head = h(
      has ? 'button' : 'div',
      has
        ? {
          class: 'ins-meal-head',
          type: 'button',
          'aria-expanded': 'false',
          onclick: () => {
            const open = !row.classList.contains('open');
            row.classList.toggle('open', open);
            head.setAttribute('aria-expanded', String(open));
          },
        }
        : { class: 'ins-meal-head' },
      h('span', { class: 'ins-meal-ico', 'aria-hidden': 'true' }, renderIcon(m.icon, { size: 17 })),
      h(
        'span',
        { class: 'ins-meal-text' },
        h('strong', {}, m.label),
        h('small', {}, has ? `${m.entries.length} ${m.entries.length === 1 ? 'item' : 'items'}` : 'Not logged'),
      ),
      h(
        'span',
        { class: 'ins-meal-val' },
        h('strong', {}, has ? `${kcal(m.kcal)} kcal` : '—'),
        has ? h('small', {}, `${pct}%`) : null,
      ),
      has ? h('span', { class: 'ins-meal-chev', 'aria-hidden': 'true' }, renderIcon('chevronDown', { size: 16 })) : null,
    );
    row.append(head);
    if (has) row.append(h('div', { class: 'ins-meal-track', 'aria-hidden': 'true' }, h('i', { style: `width:${pct}%` })), body);
    mealCard.append(row);
  });

  /* ── Nutrients ── */

  const nutrient = ({ label, icon, value, target, unit, tone, kind = 'goal', fmt = oneDecimal, delay = 0 }) => {
    const isOver = kind === 'limit' && value > target;
    const done = kind === 'goal' && target > 0 && value >= target;
    const left = Math.max(target - value, 0);
    const status = kind === 'limit'
      ? isOver
        ? statusChip('bad', 'alert', `${fmt(value - target)} ${unit} over`)
        : h('span', { class: 'ins-nut-status' }, `${fmt(left)} ${unit} under limit`)
      : done
        ? statusChip('good', 'checkCircle', 'Goal reached')
        : h('span', { class: 'ins-nut-status' }, `${fmt(left)} ${unit} to go`);
    return h(
      'div',
      { class: `ins-nut ${tone}${isOver ? ' over' : ''}${done ? ' done' : ''}` },
      ring({ size: 62, stroke: 6, value: share(value, target), delay, center: renderIcon(icon, { size: 18, stroke: 2 }) }),
      h('span', { class: 'ins-nut-name' }, label, kind === 'limit' ? h('small', {}, 'limit') : null),
      h('span', { class: 'ins-nut-val' }, h('strong', {}, fmt(value)), h('small', {}, ` / ${fmt(target)} ${unit}`)),
      status,
    );
  };
  const nutrientCard = card(
    'ins-nutrients',
    'Fibre, sugar & water',
    null,
    h(
      'div',
      { class: 'ins-nuts' },
      nutrient({ label: 'Fibre', icon: 'leaf', value: day.totals.fiber_g, target: targets.target_fiber_g, unit: 'g', tone: 'fiber' }),
      nutrient({ label: 'Sugar', icon: 'sparkle', value: day.totals.sugar_g, target: targets.target_sugar_g, unit: 'g', tone: 'sugar', kind: 'limit', delay: 100 }),
      nutrient({ label: 'Water', icon: 'droplet', value: day.water_ml, target: targets.target_water_ml, unit: 'L', tone: 'water', fmt: (ml) => liters(ml), delay: 200 }),
    ),
  );

  /* ── Top foods ── */

  const topFoods = [...day.entries].sort((a, b) => b.calories - a.calories).slice(0, 5);
  const mealLabel = Object.fromEntries(mealSlots.map((s) => [s.key, s.label]));
  const foodsCard = card(
    'ins-foods',
    'Top foods',
    topFoods.length ? h('span', { class: 'ins-card-aside' }, 'By calories') : null,
    topFoods.length
      ? h(
        'ol',
        { class: 'ins-food-list' },
        ...topFoods.map((e, i) => {
          const split = energySplit({ protein: e.protein_g, carbs: e.carbs_g, fats: e.fats_g });
          const pct = eaten > 0 ? Math.round((e.calories / eaten) * 100) : 0;
          return h(
            'li',
            { class: 'ins-food', style: `--j:${i}` },
            h('span', { class: `ins-rank${i === 0 ? ' first' : ''}` }, String(i + 1)),
            h(
              'div',
              { class: 'ins-food-main' },
              h('div', { class: 'ins-food-top' }, h('strong', {}, e.food_name), h('span', {}, `${kcal(e.calories)} kcal`)),
              h(
                'div',
                { class: 'ins-food-sub' },
                h('small', {}, [portionLabel(e), mealLabel[e.meal_type]].filter(Boolean).join(' · ')),
                h('small', {}, `${pct}% of day`),
              ),
              split.total
                ? h(
                  'div',
                  {
                    class: 'ins-food-macros',
                    role: 'img',
                    'aria-label': `Protein ${oneDecimal(e.protein_g)} g, carbs ${oneDecimal(e.carbs_g)} g, fat ${oneDecimal(e.fats_g)} g`,
                    title: `P ${oneDecimal(e.protein_g)} g · C ${oneDecimal(e.carbs_g)} g · F ${oneDecimal(e.fats_g)} g`,
                  },
                  ...MACROS.map((m, k) => (split.energy[k] > 0 ? h('i', { class: m.key, style: `flex:${split.energy[k]} 1 0` }) : null)),
                )
                : null,
            ),
          );
        }),
      )
      : h(
        'div',
        { class: 'ins-empty' },
        h('span', { class: 'ins-empty-ico', 'aria-hidden': 'true' }, renderIcon('utensils', { size: 20 })),
        h('p', {}, 'Log a meal to see which foods your calories come from.'),
      ),
  );

  /* ── The week ── */

  const weekCard = buildWeekCard({ card, week, targets, logDate });

  whenMounted(hero, () => reveal.start());
  return h('div', { class: 'portal-insights' }, hero, macroCard, mealCard, nutrientCard, foodsCard, weekCard);
}

/* ── Last 7 days ──────────────────────────────────────────────────────── */

/**
 * The week as columns for the chosen measure, each day with a tick at its
 * target — for calories the day's budget (the goal plus the exercise eaten
 * back, so it moves with the training), for a macro its gram target. A tap,
 * hover or arrow key picks a day; its value rides above the column and the
 * line under the chart reads it out. A visually hidden table carries every
 * value for screen readers.
 */
function buildWeekCard({ card, week, targets, logDate }) {
  const METRICS = [
    { key: 'calories', label: 'Calories', unit: 'kcal', value: (d) => d.calories, target: (d) => d.budget, fmt: kcal },
    { key: 'protein', label: 'Protein', unit: 'g', value: (d) => d.protein_g, target: () => targets.target_protein_g, fmt: grams },
    { key: 'carbs', label: 'Carbs', unit: 'g', value: (d) => d.carbs_g, target: () => targets.target_carbs_g, fmt: grams },
    { key: 'fats', label: 'Fat', unit: 'g', value: (d) => d.fats_g, target: () => targets.target_fats_g, fmt: grams },
  ];
  const days = week.days;
  let metric = METRICS[0];
  let selected = Math.max(0, days.findIndex((d) => d.log_date === logDate));

  const chartBox = h('div', { class: 'ins-week-chart' });
  const readout = h('div', { class: 'ins-readout', role: 'status' });

  const tabs = h('div', { class: 'ins-seg-ctl', role: 'tablist', 'aria-label': 'Measure' });
  const paintTabs = () => {
    tabs.replaceChildren(
      ...METRICS.map((m) =>
        h(
          'button',
          {
            class: `ins-seg-btn${m === metric ? ' on' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': String(m === metric),
            onclick: () => {
              if (m === metric) return;
              metric = m;
              paintTabs();
              paintChart();
            },
          },
          m.label,
        ),
      ),
    );
  };

  function paintChart() {
    const W = 340;
    const H = 178;
    const top = 30;
    const base = H - 24;
    const vals = days.map((d) => metric.value(d));
    const tgts = days.map((d) => metric.target(d));
    const max = Math.max(1, ...vals, ...tgts) * 1.06;
    const slot = W / days.length;
    const barW = Math.min(24, slot * 0.52);
    const y = (v) => base - (v / max) * (base - top);

    const cols = [];
    const dayLabels = [];
    const bubble = svg('g', { class: 'ins-bubble' });
    const bubbleRect = svg('rect', { rx: 8, ry: 8, height: 22 });
    const bubbleText = svg('text', { 'text-anchor': 'middle', y: 15 });
    bubble.append(bubbleRect, bubbleText);

    const select = (i) => {
      selected = i;
      const d = days[i];
      const v = vals[i];
      const t = tgts[i];
      cols.forEach((col, j) => col.classList.toggle('on', j === i));
      dayLabels.forEach((label, j) => label.classList.toggle('on', j === i));
      const cx = slot * i + slot / 2;
      const text = d.entry_count ? metric.fmt(v) : 'No log';
      const width = Math.max(44, text.length * 7 + 16);
      const bx = Math.min(Math.max(cx - width / 2, 1), W - width - 1);
      // Just above the column; above the target tick instead when the two
      // would overlap.
      const peak = d.entry_count ? y(v) : base;
      const tickY = t > 0 ? y(t) : Infinity;
      const clashes = tickY < peak && tickY > peak - 34;
      const by = Math.max(2, (clashes ? tickY : peak) - 30);
      bubbleRect.setAttribute('width', width);
      bubbleText.setAttribute('x', width / 2);
      bubbleText.textContent = text;
      // A CSS transform rather than the attribute, so it glides between days.
      bubble.style.transform = `translate(${bx.toFixed(1)}px, ${by.toFixed(1)}px)`;
      bubble.classList.toggle('muted', !d.entry_count);

      const label = `${weekday(d.log_date)} ${shortDate(d.log_date)}`;
      if (!d.entry_count) {
        readout.replaceChildren(h('strong', {}, label), h('span', {}, 'Nothing logged'));
        return;
      }
      const ratio = t > 0 ? v / t : 0;
      const chip = t <= 0
        ? null
        : Math.abs(ratio - 1) <= ON_TARGET_BAND
          ? statusChip('good', 'checkCircle', 'On target')
          : ratio > 1
            ? statusChip('warn', 'arrowUp', `${Math.round((ratio - 1) * 100)}% over`)
            : statusChip('', 'arrowDown', `${Math.round((1 - ratio) * 100)}% under`);
      readout.replaceChildren(
        h('strong', {}, label),
        h('span', {}, `${metric.fmt(v)} of ${metric.fmt(t)}${metric.unit === 'kcal' ? ' kcal' : ''}`),
        chip,
      );
    };

    const chart = svg(
      'svg',
      {
        class: `ins-week ${metric.key}`,
        viewBox: `0 0 ${W} ${H}`,
        role: 'img',
        tabindex: '0',
        'aria-label': `${metric.label} each day against its target. Use the arrow keys to read a day.`,
      },
      svg('line', { class: 'ins-axis', x1: 0, x2: W, y1: base, y2: base }),
      ...days.map((d, i) => {
        const cx = slot * i + slot / 2;
        const v = vals[i];
        const col = d.entry_count && v > 0
          ? svg('path', {
            class: 'ins-col',
            d: roundedBar(cx - barW / 2, y(v), barW, base - y(v)),
            style: `animation-delay:${i * 55}ms`,
          })
          : svg('circle', { class: 'ins-col none', cx, cy: base - 4, r: 2.5 });
        cols.push(col);
        const label = svg('text', { class: 'ins-day', x: cx, y: H - 6, 'text-anchor': 'middle' }, weekday(d.log_date).slice(0, 2));
        dayLabels.push(label);
        const hit = svg('rect', { class: 'ins-hit', x: slot * i, y: 0, width: slot, height: H });
        hit.addEventListener('pointerenter', () => select(i));
        hit.addEventListener('click', () => select(i));
        return svg(
          'g',
          {},
          col,
          tgts[i] > 0
            ? svg('line', { class: 'ins-target', x1: cx - barW / 2 - 5, x2: cx + barW / 2 + 5, y1: y(tgts[i]), y2: y(tgts[i]) })
            : null,
          label,
          hit,
        );
      }),
      bubble,
    );
    chart.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      select(Math.min(days.length - 1, Math.max(0, selected + (event.key === 'ArrowRight' ? 1 : -1))));
    });

    const table = h(
      'table',
      { class: 'ins-sr' },
      h('caption', {}, `${metric.label}, last 7 days`),
      h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, metric.label), h('th', {}, 'Target'))),
      h(
        'tbody',
        {},
        ...days.map((d, i) =>
          h('tr', {}, h('td', {}, `${weekday(d.log_date)} ${shortDate(d.log_date)}`), h('td', {}, d.entry_count ? metric.fmt(vals[i]) : 'Nothing logged'), h('td', {}, metric.fmt(tgts[i]))),
        ),
      ),
    );

    chartBox.replaceChildren(
      h(
        'div',
        { class: 'ins-week-legend' },
        h('span', {}, h('i', { class: `ins-key col ${metric.key}` }), metric.key === 'calories' ? 'Eaten' : `${metric.label} eaten`),
        h('span', {}, h('i', { class: 'ins-key tick' }), metric.key === 'calories' ? 'Budget' : 'Target'),
      ),
      chart,
      table,
    );
    select(selected);
    // Glide only between days, not in from the corner on the first paint.
    requestAnimationFrame(() => requestAnimationFrame(() => bubble.classList.add('glide')));
  }

  paintTabs();
  paintChart();

  /* The week at a glance: average, days on target (one dot per day), protein. */
  const loggedDays = days.filter((d) => d.entry_count > 0);
  const avg = (key) => (loggedDays.length ? loggedDays.reduce((sum, d) => sum + d[key], 0) / loggedDays.length : 0);
  const onTarget = (d) => d.entry_count > 0 && Math.abs(d.calories - d.budget) <= d.budget * ON_TARGET_BAND;
  const hits = days.filter(onTarget).length;
  const stats = loggedDays.length
    ? h(
      'div',
      { class: 'ins-stats' },
      h('div', { class: 'ins-stat' }, h('span', { class: 'ins-stat-label' }, 'Avg intake'), h('strong', {}, kcal(avg('calories'))), h('small', {}, 'kcal / day')),
      h(
        'div',
        { class: 'ins-stat' },
        h('span', { class: 'ins-stat-label' }, 'On target'),
        h('strong', {}, `${hits}`, h('small', {}, ` of ${loggedDays.length}`)),
        h(
          'span',
          { class: 'ins-dots', role: 'img', 'aria-label': `${hits} of ${loggedDays.length} logged days within 15% of budget` },
          ...days.map((d) => h('i', { class: onTarget(d) ? 'hit' : d.entry_count ? 'miss' : 'none', title: `${weekday(d.log_date)}: ${onTarget(d) ? 'on target' : d.entry_count ? 'off target' : 'not logged'}` })),
        ),
      ),
      h('div', { class: 'ins-stat' }, h('span', { class: 'ins-stat-label' }, 'Avg protein'), h('strong', {}, `${Math.round(avg('protein_g'))}`, h('small', {}, ' g')), h('small', {}, `of ${targets.target_protein_g} g`)),
    )
    : h('p', { class: 'ins-note' }, 'Nothing logged this week yet.');

  return card(
    'ins-weekcard',
    'Last 7 days',
    loggedDays.length ? h('span', { class: 'ins-card-aside' }, `${loggedDays.length} of 7 days logged`) : null,
    tabs,
    chartBox,
    readout,
    stats,
  );
}
