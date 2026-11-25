import { api } from './api.js';
import { h, renderIcon, svg, toast } from './ui.js';

/**
 * The cards under the coach's answers: a chart, food to log, a workout to
 * start, a plan to open, a class to book. The coach only proposes; a card that
 * changes the member's data does it on their tap, through the same endpoints
 * the rest of the app uses. A card already used says so, also when its
 * conversation is opened again (`card.done`, kept by the server).
 */

const round1 = (n) => Math.round(n * 10) / 10;
const grams = (n) => `${Math.round(n)}g`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const localToday = () => new Date().toLocaleDateString('en-CA');

export const MEAL_LABELS = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
  pre_workout: 'Pre-workout',
  post_workout: 'Post-workout',
};

/**
 * @param {object} card as the server sends it, with `done` once used
 * @param {object} ctx
 * @param {() => void} ctx.markDone keeps that it was used (the server, and this chat)
 * @param {() => object} ctx.sheet the open sheet's handlers, read when tapped:
 *   onApply, onSwap, onStartWorkout, onOpenPlan, onChanged, close
 * @param {(kg: number) => string} ctx.weightLabel
 * @param {(plan: object) => Node} ctx.mealPlan draws a meal plan card
 * @returns {Node|null}
 */
export function coachCard(card, ctx) {
  const draw = CARDS[card?.type];
  return draw ? draw(card, ctx) : null;
}

/* ── Parts ────────────────────────────────────────────────────────────── */

function shell(icon, title, sub, ...children) {
  return h(
    'section',
    { class: 'ccard', 'aria-label': title },
    h(
      'div',
      { class: 'ccard-head' },
      h('span', { class: 'ccard-ico' }, renderIcon(icon, { size: 18, stroke: 2.2 })),
      h('div', { class: 'ccard-title' }, h('strong', {}, title), sub ? h('small', {}, sub) : null),
    ),
    ...children,
  );
}

const doneNote = (label) => h('div', { class: 'ccard-done' }, renderIcon('checkCircle', { size: 16, stroke: 2.2 }), h('span', {}, label));

/**
 * The button a card is for. `run` does it; what it returns is the note the
 * button becomes, or false when it did not happen and may be tapped again.
 */
function actionButton({ card, ctx, icon, label, doneLabel, run, className = '' }) {
  if (card.done) return doneNote(doneLabel);
  const slot = h('div', { class: 'ccard-actions' });
  const button = h(
    'button',
    {
      class: `ccard-btn is-primary ${className}`,
      type: 'button',
      onclick: async () => {
        button.disabled = true;
        try {
          if ((await run()) === false) {
            button.disabled = false;
            return;
          }
          card.done = true;
          ctx.markDone();
          slot.replaceWith(doneNote(doneLabel));
          ctx.sheet()?.onChanged?.(card.type);
        } catch (err) {
          button.disabled = false;
          toast(err.message || 'That did not work — try again', 'error');
        }
      },
    },
    renderIcon(icon, { size: 16, stroke: 2.4 }),
    h('span', {}, label),
  );
  slot.append(button);
  return slot;
}

/** A card from an earlier day logs to the day it was made for, and says so. */
const dayNote = (card) => (card.log_date && card.log_date !== localToday() ? ` for ${shortDate(card.log_date)}` : '');

/* ── Charts ───────────────────────────────────────────────────────────── */

const BAR_METRICS = new Set(['calories', 'protein', 'workouts_per_week']);

function chart(card, ctx) {
  const inKg = card.unit === 'kg';
  const format = (v) => (inKg && card.metric !== 'workout_volume' ? ctx.weightLabel(v) : `${round1(v).toLocaleString()} ${card.unit}`);
  const W = 340;
  const H = 168;
  const left = 38;
  const right = 10;
  const top = 12;
  const bottom = H - 24;
  const { points } = card;
  const bars = BAR_METRICS.has(card.metric);
  const values = points.map((p) => p.value).concat(card.target ? [card.target] : []);
  let lo = bars ? 0 : Math.min(...values);
  let hi = Math.max(...values);
  const pad = (hi - lo) * 0.12 || Math.max(1, hi * 0.1);
  if (!bars) lo = Math.max(0, lo - pad);
  hi += pad;
  const slot = (W - left - right) / points.length;
  // A line is spread by date, so a fortnight off shows as one.
  const times = points.map((p) => Date.parse(p.date));
  const span = times.at(-1) - times[0] || 1;
  const x = (i) => (bars ? left + slot * (i + 0.5) : left + ((times[i] - times[0]) / span) * (W - left - right));
  const y = (v) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);
  const axis = (v) => (v >= 10000 ? `${round1(v / 1000)}k` : hi - lo < 8 ? round1(v) : Math.round(v)).toString();

  const readValue = h('strong', {});
  const readDate = h('span', {});
  const marker = svg('circle', { class: 'ccard-marker', r: 5 });
  const barWidth = Math.max(2, Math.min(22, slot - 2));
  const marks = bars
    ? points.map((p, i) => {
        const height = Math.max(0, bottom - y(p.value));
        const r = Math.min(4, barWidth / 2, height);
        const x0 = x(i) - barWidth / 2;
        return svg('path', {
          class: 'ccard-bar',
          d: `M${x0},${bottom} V${bottom - height + r} Q${x0},${bottom - height} ${x0 + r},${bottom - height} H${x0 + barWidth - r} Q${x0 + barWidth},${bottom - height} ${x0 + barWidth},${bottom - height + r} V${bottom} Z`,
        });
      })
    : [svg('path', { class: 'ccard-line', d: `M${points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' L')}` })];

  const select = (i) => {
    const p = points[i];
    readValue.textContent = format(p.value);
    readDate.textContent = `${card.metric === 'workouts_per_week' ? 'Week of ' : ''}${shortDate(p.date)}`;
    if (bars) marks.forEach((bar, n) => bar.classList.toggle('is-on', n === i));
    else {
      marker.setAttribute('cx', x(i));
      marker.setAttribute('cy', y(p.value));
    }
  };

  const picture = svg(
    'svg',
    { class: 'ccard-chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${card.title}, from ${format(points[0].value)} to ${format(points.at(-1).value)}` },
    ...[hi, (hi + lo) / 2, lo].map((v) =>
      svg(
        'g',
        {},
        svg('line', { class: 'ccard-grid', x1: left, x2: W - right, y1: y(v), y2: y(v) }),
        svg('text', { class: 'ccard-axis', x: left - 6, y: y(v) + 3.5, 'text-anchor': 'end' }, axis(v)),
      ),
    ),
    ...marks,
    card.target ? svg('line', { class: 'ccard-target', x1: left, x2: W - right, y1: y(card.target), y2: y(card.target) }) : null,
    bars ? null : marker,
    svg('text', { class: 'ccard-axis', x: left, y: H - 6 }, shortDate(points[0].date)),
    svg('text', { class: 'ccard-axis', x: W - right, y: H - 6, 'text-anchor': 'end' }, shortDate(points.at(-1).date)),
  );
  const pick = (event) => {
    const rect = picture.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * W;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    select(best);
  };
  picture.addEventListener('pointerdown', pick);
  picture.addEventListener('pointermove', pick);
  select(points.length - 1);

  // The same figures as text, for a screen reader or a closer look.
  const table = h(
    'details',
    { class: 'ccard-table' },
    h('summary', {}, 'Show the numbers'),
    h(
      'div',
      { class: 'ccard-table-rows' },
      ...[...points].reverse().map((p) => h('div', {}, h('span', {}, shortDate(p.date)), h('strong', {}, format(p.value)))),
    ),
  );
  return shell(
    'trendUp',
    card.title,
    card.target ? `Dashed line: your target, ${format(card.target)}` : null,
    h('div', { class: 'ccard-read', 'aria-live': 'off' }, readValue, readDate),
    picture,
    table,
  );
}

/* ── Food ─────────────────────────────────────────────────────────────── */

function foodLog(card, ctx) {
  const base = card.items.map((item) => ({ ...item, each: { ...item }, left: true, logged: false }));
  const estimates = base.filter((item) => item.estimate).length;
  const total = h('span', {});
  const list = h('div', { class: 'ccard-foods' });
  const meal = h(
    'select',
    { class: 'ccard-meal', 'aria-label': 'Meal', disabled: Boolean(card.done) },
    ...Object.entries(MEAL_LABELS).map(([value, label]) => h('option', { value, selected: value === card.meal_type }, label)),
  );
  const scale = (item, quantity) => {
    const k = quantity / item.each.quantity;
    item.quantity = quantity;
    for (const field of ['calories', 'protein_g', 'carbs_g', 'fats_g']) {
      item[field] = field === 'calories' ? Math.round(item.each[field] * k) : round1(item.each[field] * k);
    }
  };
  const step = (item, by) => {
    scale(item, Math.max(0.25, Math.round((item.quantity + by) * 4) / 4));
    paint();
  };
  const stepButton = (label, icon, onclick) =>
    h('button', { class: 'ccard-step', type: 'button', 'aria-label': label, onclick }, renderIcon(icon, { size: 13, stroke: 2.6 }));
  function paint() {
    const kept = base.filter((item) => item.left);
    total.textContent = `${kept.reduce((n, i) => n + i.calories, 0).toLocaleString()} kcal · ${grams(kept.reduce((n, i) => n + i.protein_g, 0))} protein`;
    list.replaceChildren(
      ...kept.map((item) =>
        h(
          'div',
          { class: 'ccard-food' },
          h(
            'span',
            { class: 'ccard-food-text' },
            h('strong', {}, item.food_name),
            h('small', {}, `${item.quantity === 1 ? '' : `${item.quantity} × `}${item.portion} · ${item.calories} kcal, ${grams(item.protein_g)} protein${item.estimate ? ' · estimate' : ''}`),
          ),
          card.done || item.logged
            ? null
            : h(
                'span',
                { class: 'ccard-steps' },
                item.quantity > 0.25
                  ? stepButton(`Less ${item.food_name}`, 'minus', () => step(item, -0.25))
                  : stepButton(`Remove ${item.food_name}`, 'trash', () => {
                      item.left = false;
                      paint();
                    }),
                stepButton(`More ${item.food_name}`, 'plus', () => step(item, 0.25)),
              ),
        ),
      ),
    );
  }
  paint();
  return shell(
    'utensils',
    'Log this meal',
    estimates ? `${estimates === base.length ? 'These are' : `${plural(estimates, 'food')} ${estimates === 1 ? 'is' : 'are'}`} estimates, adjust any that look off` : 'From your food library',
    list,
    h('div', { class: 'ccard-foot' }, meal, total),
    actionButton({
      card,
      ctx,
      icon: 'check',
      label: `Log it${dayNote(card)}`,
      doneLabel: 'Logged',
      run: async () => {
        const kept = base.filter((item) => item.left);
        if (!kept.length) {
          toast('There is nothing left to log', 'error');
          return false;
        }
        for (const item of kept) {
          // One that went in before another failed is not sent again.
          if (item.logged) continue;
          await api.portal.addFoodEntry({
            meal_type: meal.value,
            log_date: card.log_date,
            ...(item.food_id
              ? { food_id: item.food_id, quantity: item.quantity }
              : {
                  food_name: item.food_name,
                  serving_unit: item.quantity === 1 ? item.portion : `${item.quantity} × ${item.portion}`,
                  calories: item.calories,
                  protein_g: item.protein_g,
                  carbs_g: item.carbs_g,
                  fats_g: item.fats_g,
                }),
          });
          item.logged = true;
          paint();
        }
        meal.disabled = true;
        toast(`${MEAL_LABELS[meal.value]} logged`);
      },
    }),
  );
}

/* ── Training ─────────────────────────────────────────────────────────── */

const exerciseRows = (exercises) =>
  h(
    'ol',
    { class: 'ccard-exercises' },
    ...exercises.map((e) =>
      h(
        'li',
        {},
        h('span', {}, h('strong', {}, e.exercise_name), e.notes ? h('small', {}, e.notes) : null),
        h('em', {}, `${e.target_sets} × ${e.target_reps}`),
      ),
    ),
  );

function workout(card, ctx) {
  return shell(
    'dumbbell',
    card.name,
    card.notes || plural(card.exercises.length, 'exercise'),
    exerciseRows(card.exercises),
    actionButton({
      card,
      ctx,
      icon: 'play',
      label: 'Start this workout',
      doneLabel: 'Started',
      run: () => {
        const start = ctx.sheet()?.onStartWorkout;
        if (start) return start(card);
        toast('Open the coach from Home to start this one', 'error');
        return false;
      },
    }),
  );
}

function plan(card, ctx) {
  return shell(
    'calendar',
    card.plan.name,
    `${plural(card.plan.days.length, 'day')} · opens in the plan builder, nothing is saved until you tap Save`,
    h(
      'div',
      { class: 'ccard-days' },
      ...card.plan.days.map((day, i) =>
        h(
          'details',
          { class: 'ccard-day', open: i === 0 },
          h('summary', {}, h('strong', {}, day.day_name), h('span', {}, plural(day.exercises.length, 'exercise'))),
          exerciseRows(day.exercises),
        ),
      ),
    ),
    actionButton({
      card,
      ctx,
      icon: 'edit',
      label: 'Open in plan builder',
      doneLabel: 'Opened in the plan builder',
      run: () => {
        const open = ctx.sheet()?.onOpenPlan;
        if (open) return open(card.plan);
        toast('Open the coach from Home to use this plan', 'error');
        return false;
      },
    }),
  );
}

function nextSet(card, ctx) {
  const label = card.weight_kg > 0 ? `${ctx.weightLabel(card.weight_kg)} × ${card.reps}` : `${card.reps} reps`;
  return shell(
    'barbell',
    `Next set: ${label}`,
    card.exercise,
    actionButton({
      card,
      ctx,
      icon: 'check',
      label: 'Use it',
      doneLabel: 'Filled in',
      run: () => {
        const sheet = ctx.sheet();
        if (!sheet?.onApply?.({ exercise: card.exercise, weight_kg: card.weight_kg, reps: card.reps })) {
          toast(sheet?.onApply ? `${card.exercise} isn't in this workout` : 'Open the coach from your workout to use this', 'error');
          return false;
        }
        sheet.close();
        toast(`Next set: ${label}`);
      },
    }),
  );
}

function swap(card, ctx) {
  return shell(
    'refresh',
    card.to,
    `Instead of ${card.from}`,
    actionButton({
      card,
      ctx,
      icon: 'refresh',
      label: 'Swap it',
      doneLabel: 'Swapped',
      run: async () => {
        const sheet = ctx.sheet();
        const done = sheet?.onSwap ? await sheet.onSwap({ from: card.from, to: card.to, muscle_group: card.muscle_group }) : false;
        if (!done) {
          toast(sheet?.onSwap ? `${card.from} isn't in this workout any more` : 'Open the coach from your workout to swap', 'error');
          return false;
        }
        sheet.close();
        toast(done);
      },
    }),
  );
}

/* ── Small ones ───────────────────────────────────────────────────────── */

const CARDS = {
  chart,
  food_log: foodLog,
  workout,
  plan,
  next_set: nextSet,
  swap,
  meal_plan: (card, ctx) => ctx.mealPlan(card.plan),
  water: (card, ctx) =>
    shell(
      'droplet',
      `${card.ml.toLocaleString()} ml of water`,
      null,
      actionButton({ card, ctx, icon: 'plus', label: 'Add to today', doneLabel: 'Added', run: () => api.portal.logWater({ add_ml: card.ml }) }),
    ),
  weight: (card, ctx) =>
    shell(
      'weight',
      ctx.weightLabel(card.weight_kg),
      `Weigh-in${dayNote(card)}`,
      actionButton({
        card,
        ctx,
        icon: 'check',
        label: 'Save weigh-in',
        doneLabel: 'Saved',
        run: () => api.portal.logWeight({ weight_kg: card.weight_kg, log_date: card.log_date }),
      }),
    ),
  activity: (card, ctx) =>
    shell(
      'activity',
      card.label,
      `${card.minutes} min · about ${card.calories} kcal`,
      actionButton({
        card,
        ctx,
        icon: 'check',
        label: 'Log activity',
        doneLabel: 'Logged',
        run: () => api.portal.logActivity({ activity: card.activity, duration_minutes: card.minutes }),
      }),
    ),
  targets: (card, ctx) =>
    shell(
      'target',
      'New daily targets',
      card.reason,
      h(
        'div',
        { class: 'ccard-macros' },
        ...[
          [card.calories.toLocaleString(), 'kcal'],
          [grams(card.protein_g), 'protein'],
          [grams(card.carbs_g), 'carbs'],
          [grams(card.fats_g), 'fats'],
        ].map(([value, label]) => h('span', {}, h('strong', {}, value), label)),
      ),
      card.from_trainer ? h('p', { class: 'ccard-note' }, 'This replaces the targets your trainer set. Check with them first.') : null,
      actionButton({
        card,
        ctx,
        icon: 'check',
        label: 'Use these targets',
        doneLabel: 'Saved as your targets',
        run: () =>
          api.portal.saveNutrition({
            use_own_targets: true,
            target_calories: card.calories,
            target_protein_g: card.protein_g,
            target_carbs_g: card.carbs_g,
            target_fats_g: card.fats_g,
          }),
      }),
    ),
  class: (card, ctx) =>
    shell(
      'calendar',
      card.name,
      `${shortDate(card.class_date)} at ${card.start_time}${card.trainer ? ` with ${card.trainer}` : ''} · ${plural(card.places_left, 'place')} left`,
      actionButton({
        card,
        ctx,
        icon: 'check',
        label: 'Book my place',
        doneLabel: 'Booked',
        run: () => api.portal.bookClass(card.class_id, { class_date: card.class_date }),
      }),
    ),
  memory: (card, ctx) => {
    if (card.done) return null;
    const node = h(
      'div',
      { class: 'ccard-memory' },
      renderIcon('sparkle', { size: 14, stroke: 2.2 }),
      h('span', {}, `I’ll remember: ${card.fact}`),
      h(
        'button',
        {
          type: 'button',
          onclick: async (event) => {
            event.currentTarget.disabled = true;
            try {
              await api.portal.coachForget(card.id);
            } catch {
              // Already removed in settings: gone either way.
            }
            card.done = true;
            ctx.markDone();
            node.remove();
          },
        },
        'Undo',
      ),
    );
    return node;
  },
};
