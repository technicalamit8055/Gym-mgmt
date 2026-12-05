/**
 * The member's diet setup, two ways in:
 *
 *   openDietSetup          the guided flow — one question a screen, big
 *                          tappable cards, rulers and wheels instead of
 *                          form fields — shown over the first screen the first
 *                          time a member opens the app (`diet_setup_due` on
 *                          /portal/me), and from Diet settings to recalculate.
 *   openNutritionSettings  the settings sheet: today's targets up top, the
 *                          numbers to fine-tune, and "About you" rows that open
 *                          the same pickers the guided flow uses.
 *
 * Both read GET /portal/nutrition, suggest through POST /portal/nutrition/suggest
 * and save through PUT /portal/nutrition (src/routes/portal.js) — any save,
 * an empty one included, marks the guided setup as done.
 */

import { PERSONAL_SLUG, api, pathSlug } from '../api.js';
import { LB_PER_KG, cmToFeetInches, heightUnit, toDisplayWeight, weightUnit } from '../bodyUnits.js';
import { artIcon } from '../artIcons.js';
import { append, clear, closeModal, h, openModal, pushBackLayer, removeBackLayer, renderIcon, svg, toast, today } from '../ui.js';
import * as sound from '../sound.js';

/* ── Options ─────────────────────────────────────────────────────────── */

const KCAL_PER_GRAM = { protein: 4, carbs: 4, fats: 9 };
const MACROS = [
  ['protein', 'Protein'],
  ['carbs', 'Carbs'],
  ['fats', 'Fat'],
];

const GOALS = [
  { value: 'lose', icon: 'trendDown', title: 'Lose weight', sub: 'Burn fat while keeping your muscle' },
  { value: 'maintain', icon: 'target', title: 'Maintain weight', sub: 'Stay where you are and get fitter' },
  { value: 'gain', icon: 'trendUp', title: 'Build muscle', sub: 'Add lean mass with a small surplus' },
];
const SEXES = [
  { value: 'male', icon: 'member', title: 'Male' },
  { value: 'female', icon: 'member', title: 'Female' },
  { value: 'other', icon: 'heart', title: 'Prefer not to say', sub: 'We use the average of both formulas' },
];
const ACTIVITY = [
  { value: 'sedentary', icon: 'monitor', title: 'Mostly sitting', sub: 'Desk job or studying, little walking' },
  { value: 'light', icon: 'activity', title: 'Lightly active', sub: 'Some walking, on your feet now and then' },
  { value: 'moderate', icon: 'zap', title: 'Active', sub: 'On your feet most of the day — shop, classroom' },
  { value: 'very_active', icon: 'truck', title: 'Very active', sub: 'Physical work — construction, delivery, farming' },
];
const INTENSITY = [
  { value: 'light', icon: 'leaf', title: 'Light', sub: 'Easy pace, plenty left in the tank' },
  { value: 'moderate', icon: 'flame', title: 'Moderate', sub: 'Working sets that challenge you' },
  { value: 'hard', icon: 'zap', title: 'Hard', sub: 'Close to failure, short rests' },
];
const PACE_NAMES = { 0.25: 'Relaxed', 0.5: 'Steady', 0.75: 'Fast', 1: 'Aggressive' };
const pacesFor = (goal) => (goal === 'gain' ? [0.25, 0.5] : [0.25, 0.5, 0.75, 1]);
const ADDBACK = [
  { value: 100, title: 'All', sub: 'Eat back everything you burn' },
  { value: 50, title: 'Half', sub: 'The cautious middle' },
  { value: 0, title: 'None', sub: 'Fixed daily budget' },
];
const ADDBACK_HINT = {
  100: 'Every calorie you burn is added to what you can eat that day.',
  50: 'Half of what you burn is added — burn estimates run high, so this is the cautious choice.',
  0: 'Your budget stays fixed. The calculator builds your usual training into it instead.',
};
const TRAINING_WORDS = ['Not training right now', 'Just getting started', 'Just getting started', 'Building a habit', 'Consistent', 'Dedicated', 'Dedicated', 'Every single day'];
const FIELD_NAMES = { weight_kg: 'weight', height_cm: 'height', sex: 'gender', birth_date: 'date of birth' };

/* ── Small helpers ───────────────────────────────────────────────────── */

const round1 = (n) => Math.round(n * 10) / 10;
const fmtInt = (n) => Math.round(n).toLocaleString();
const isLb = () => weightUnit.get() === 'lb';
const showWeight = (kg) => (kg == null ? '—' : `${round1(toDisplayWeight(kg))} ${weightUnit.get()}`);
const showRate = (kg) => `${isLb() ? round1(kg * LB_PER_KG) : kg} ${weightUnit.get()}`;
const showHeight = (cm) => {
  if (!cm) return '—';
  if (heightUnit.get() === 'cm') return `${Math.round(cm)} cm`;
  const { ft, inch } = cmToFeetInches(cm);
  return `${ft}′ ${inch}″`;
};
const yearsAgo = (n) => `${Number(today().slice(0, 4)) - n}${today().slice(4)}`;
function ageOf(iso) {
  if (!iso) return null;
  const [by, bm, bd] = iso.split('-').map(Number);
  const [ty, tm, td] = today().split('-').map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}
const monthYear = (weeks) => {
  const d = new Date();
  d.setDate(d.getDate() + weeks * 7);
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
};
const optionTitle = (options, value) => options.find((o) => o.value === value)?.title ?? '—';

/** The calculator's inputs, kept in kg and cm whatever the display units. */
function bodyFrom(data) {
  const p = data.profile;
  return {
    goal: p.goal,
    sex: p.sex,
    birth_date: p.birth_date,
    height_cm: p.height_cm,
    weight_kg: data.latest_weight?.weight_kg ?? null,
    goal_weight_kg: p.goal_weight_kg,
    goal_rate_kg: p.goal_rate_kg || 0.5,
    activity_level: p.activity_level,
    training_days: p.training_days,
    training_intensity: p.training_intensity,
    exercise_addback_pct: p.exercise_addback_pct,
  };
}

function bodyPayload(body, latestWeight) {
  const out = {
    goal: body.goal,
    goal_rate_kg: body.goal_rate_kg,
    activity_level: body.activity_level,
    training_days: body.training_days,
    training_intensity: body.training_intensity,
    exercise_addback_pct: body.exercise_addback_pct,
  };
  if (body.sex) out.sex = body.sex;
  if (body.birth_date) out.birth_date = body.birth_date;
  if (body.height_cm) out.height_cm = round1(body.height_cm);
  if (body.goal_weight_kg) out.goal_weight_kg = round1(body.goal_weight_kg);
  // Only a changed weight becomes a weigh-in.
  if (body.weight_kg && !(latestWeight && Math.abs(body.weight_kg - latestWeight.weight_kg) < 0.05)) {
    out.weight_kg = Math.round(body.weight_kg * 100) / 100;
  }
  return out;
}

/** Whether a goal weight points the way the goal does. */
const goalWeightFits = (body) =>
  !body.goal_weight_kg || !body.weight_kg || body.goal === 'maintain'
    ? true
    : body.goal === 'lose'
      ? body.goal_weight_kg < body.weight_kg
      : body.goal_weight_kg > body.weight_kg;

function errorText(err, fallback) {
  const fields = Object.keys(err.details ?? {}).map((k) => FIELD_NAMES[k] ?? k.replace(/^target_|_g$|_ml$/g, '').replace(/_/g, ' '));
  return fields.length ? `${err.message}: ${fields.join(', ')}` : err.message || fallback;
}

/* ── Pickers (shared by the flow and the settings sheet) ─────────────── */

/**
 * Big tappable answer cards, one chosen. Classes are toggled rather than the
 * cards rebuilt, so keyboard focus stays on the card just pressed.
 */
function choiceCards(options, value, onPick, { compact = false, columns = false } = {}) {
  const wrap = h('div', { class: `ds-choices${compact ? ' is-compact' : ''}${columns ? ' is-columns' : ''}`, role: 'radiogroup' });
  const buttons = options.map((o) =>
    h(
      'button',
      {
        type: 'button',
        role: 'radio',
        class: 'ds-choice',
        onclick: () => {
          sound.playSelect();
          mark(o.value);
          onPick(o.value);
        },
      },
      o.icon ? h('span', { class: 'ds-choice-icon' }, renderIcon(o.icon, { size: compact ? 18 : 22 })) : null,
      h('span', { class: 'ds-choice-text' }, h('strong', {}, o.title), o.sub ? h('small', {}, o.sub) : null),
      o.badge ? h('em', { class: 'ds-choice-badge' }, o.badge) : null,
      h('span', { class: 'ds-choice-tick' }, renderIcon('check', { size: 13, stroke: 3 })),
    ),
  );
  function mark(current) {
    options.forEach((o, i) => {
      buttons[i].classList.toggle('is-on', o.value === current);
      buttons[i].setAttribute('aria-checked', String(o.value === current));
    });
  }
  mark(value);
  wrap.append(...buttons);
  return wrap;
}

/** A small pill switch for units (kg / lb, cm / ft). */
function unitSwitch(options, current, onPick) {
  const wrap = h('div', { class: 'ds-units', role: 'group' });
  const paint = (value) =>
    clear(wrap).append(
      ...options.map(([v, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: v === value ? 'is-on' : '',
            'aria-pressed': String(v === value),
            onclick: () => {
              if (v === value) return;
              sound.tapHaptic();
              sound.playPickerTick({ major: true });
              paint(v);
              onPick(v);
            },
          },
          label,
        ),
      ),
    );
  paint(current);
  return wrap;
}

const RULER_TICK = 10;

/**
 * A horizontal measuring tape that scrolls under a fixed needle — the picker
 * the big fitness apps use for height and weight. Native scrolling does the
 * flinging; it settles on the nearest tick once it stops. Arrow keys, the
 * mouse wheel and a mouse drag work too, for the desktop browser.
 */
export function ruler({ min, max, step, value, major, mid = 0, labelEvery = major, label = String, onChange }) {
  const count = Math.round((max - min) / step);
  const decimals = (String(step).split('.')[1] || '').length;
  const valueAt = (i) => Number((min + i * step).toFixed(decimals));
  const indexOf = (v) => Math.max(0, Math.min(count, Math.round(((v ?? min) - min) / step)));
  let index = indexOf(value);

  const track = h('div', {
    class: 'ds-ruler-track',
    style: [
      `width:${count * RULER_TICK + 2}px`,
      `--tick:${RULER_TICK}px`,
      `--major:${RULER_TICK * major}px`,
      `--mid-x:${RULER_TICK * mid}px`,
      `--mid-h:${mid ? 24 : 0}px`,
    ].join(';'),
  });
  for (let i = 0; i <= count; i += labelEvery) {
    track.append(h('span', { class: 'ds-ruler-label', style: `left:${i * RULER_TICK + 1}px` }, label(valueAt(i))));
  }
  const scroller = h(
    'div',
    { class: 'ds-ruler-scroll', tabindex: '0', role: 'slider', 'aria-valuemin': String(min), 'aria-valuemax': String(max) },
    h('i', { class: 'ds-ruler-pad' }),
    track,
    h('i', { class: 'ds-ruler-pad' }),
  );
  const node = h('div', { class: 'ds-ruler' }, scroller, h('i', { class: 'ds-ruler-needle', 'aria-hidden': 'true' }));

  let ready = false;
  let dragging = false;
  let settleTimer = null;
  const place = () => {
    scroller.scrollLeft = index * RULER_TICK;
  };
  const pick = (i, { from = 'scroll' } = {}) => {
    i = Math.max(0, Math.min(count, i));
    if (i === index) return;
    // A buzz under the finger on each whole unit, not on every tenth; a soft
    // click on every mark, a fuller one on the whole units.
    const crossed = Math.floor(i / major) !== Math.floor(index / major);
    if (crossed || from === 'key') sound.tapHaptic();
    sound.playPickerTick({ major: crossed });
    index = i;
    scroller.setAttribute('aria-valuenow', String(valueAt(i)));
    onChange(valueAt(i));
  };
  scroller.setAttribute('aria-valuenow', String(valueAt(index)));

  scroller.addEventListener(
    'scroll',
    () => {
      if (!ready) return;
      pick(Math.round(scroller.scrollLeft / RULER_TICK));
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        if (dragging) return;
        const target = index * RULER_TICK;
        if (Math.abs(scroller.scrollLeft - target) > 0.5) scroller.scrollTo({ left: target, behavior: 'smooth' });
      }, 140);
    },
    { passive: true },
  );
  // Laid out (or shown again after being hidden): put the needle on the value.
  new ResizeObserver(() => {
    if (!scroller.clientWidth) return;
    place();
    ready = true;
  }).observe(scroller);

  scroller.addEventListener('keydown', (event) => {
    const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -major, PageUp: major }[event.key];
    if (!by) return;
    event.preventDefault();
    pick(index + by, { from: 'key' });
    place();
  });
  scroller.addEventListener(
    'wheel',
    (event) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      scroller.scrollLeft += event.deltaY;
    },
    { passive: false },
  );
  let dragX = 0;
  let dragLeft = 0;
  scroller.addEventListener('pointerdown', (event) => {
    if (event.pointerType !== 'mouse') return;
    dragging = true;
    dragX = event.clientX;
    dragLeft = scroller.scrollLeft;
    scroller.setPointerCapture(event.pointerId);
  });
  scroller.addEventListener('pointermove', (event) => {
    if (dragging) scroller.scrollLeft = dragLeft - (event.clientX - dragX);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    scroller.scrollTo({ left: index * RULER_TICK, behavior: 'smooth' });
  };
  scroller.addEventListener('pointerup', endDrag);
  scroller.addEventListener('pointercancel', endDrag);

  return {
    node,
    /** Moves by whole steps, for the − / + buttons beside the readout. */
    nudge(by) {
      pick(index + by, { from: 'key' });
      scroller.scrollTo({ left: index * RULER_TICK, behavior: 'smooth' });
    },
  };
}

/** The big number above a ruler, with − / + for a precise final step. */
function readout(ruler_, text, sub) {
  const value = h('strong', {}, text);
  const subline = h('span', {}, sub ?? '');
  const btn = (icon, by, label) =>
    h('button', { type: 'button', class: 'ds-readout-btn', 'aria-label': label, onclick: () => ruler_.nudge(by) }, renderIcon(icon, { size: 18, stroke: 2.4 }));
  return {
    node: h('div', { class: 'ds-readout' }, btn('minus', -1, 'Less'), h('div', { class: 'ds-readout-value' }, value, subline), btn('plus', 1, 'More')),
    set(t, s) {
      value.textContent = t;
      subline.textContent = s ?? '';
    },
  };
}

function heightPicker(body, onChange) {
  if (!body.height_cm) body.height_cm = body.sex === 'female' ? 162 : body.sex === 'male' ? 175 : 168;
  const wrap = h('div', { class: 'ds-measure' });
  const build = () => {
    const ft = heightUnit.get() === 'ft';
    // The other unit underneath, for anyone who knows their height both ways.
    const other = () => {
      if (ft) return `${Math.round(body.height_cm)} cm`;
      const { ft: feet, inch } = cmToFeetInches(body.height_cm);
      return `${feet}′ ${inch}″`;
    };
    let out;
    const r = ft
      ? ruler({
          min: 48,
          max: 96,
          step: 1,
          major: 12,
          mid: 6,
          value: Math.round(body.height_cm / 2.54),
          label: (v) => `${v / 12} ft`,
          onChange: (inches) => {
            body.height_cm = round1(inches * 2.54);
            out.set(showHeight(body.height_cm), other());
            onChange();
          },
        })
      : ruler({
          min: 120,
          max: 230,
          step: 1,
          major: 10,
          mid: 5,
          value: Math.round(body.height_cm),
          onChange: (cm) => {
            body.height_cm = cm;
            out.set(showHeight(cm), other());
            onChange();
          },
        });
    out = readout(r, showHeight(body.height_cm), other());
    clear(wrap).append(
      out.node,
      r.node,
      unitSwitch(
        [
          ['cm', 'cm'],
          ['ft', 'ft · in'],
        ],
        heightUnit.get(),
        (unit) => {
          heightUnit.set(unit);
          build();
          onChange();
        },
      ),
    );
  };
  build();
  return wrap;
}

/** Body weight or a goal weight (`key`), on a 0.1 kg / 0.2 lb tape. */
function weightPicker(body, key, onChange, { sub } = {}) {
  const wrap = h('div', { class: 'ds-measure' });
  const build = () => {
    const lb = isLb();
    let out;
    const r = ruler({
      min: lb ? 65 : 30,
      max: lb ? 550 : 250,
      step: lb ? 0.2 : 0.1,
      major: lb ? 5 : 10,
      mid: lb ? 0 : 5,
      labelEvery: lb ? 25 : 10,
      value: round1(toDisplayWeight(body[key])),
      onChange: (v) => {
        body[key] = lb ? Math.round((v / LB_PER_KG) * 100) / 100 : v;
        out.set(showWeight(body[key]), sub?.());
        onChange();
      },
    });
    out = readout(r, showWeight(body[key]), sub?.());
    clear(wrap).append(
      out.node,
      r.node,
      unitSwitch(
        [
          ['kg', 'kg'],
          ['lb', 'lb'],
        ],
        weightUnit.get(),
        (unit) => {
          weightUnit.set(unit);
          build();
          onChange();
        },
      ),
    );
  };
  build();
  return wrap;
}

const WHEEL_ITEM = 44;

/** One column of an iOS-style scroll wheel. CSS scroll-snap does the settling. */
function wheel(items, index, onChange, { label }) {
  const list = h('div', { class: 'ds-wheel-list', tabindex: '0', role: 'listbox', 'aria-label': label });
  let current = index;
  // What onChange last heard: settling on the starting row is not a change.
  let reported = index;
  let ready = false;
  let timer = null;
  let nodes = [];
  const fill = (labels) => {
    nodes = labels.map((text, i) =>
      h('div', { class: 'ds-wheel-item', role: 'option', onclick: () => list.scrollTo({ top: i * WHEEL_ITEM, behavior: 'smooth' }) }, text),
    );
    clear(list).append(h('i', { class: 'ds-wheel-pad' }), ...nodes, h('i', { class: 'ds-wheel-pad' }));
    mark();
  };
  const mark = () => nodes.forEach((n, i) => n.classList.toggle('is-on', i === current));
  list.addEventListener(
    'scroll',
    () => {
      if (!ready) return;
      const i = Math.max(0, Math.min(nodes.length - 1, Math.round(list.scrollTop / WHEEL_ITEM)));
      if (i !== current) {
        current = i;
        mark();
        sound.tapHaptic();
        sound.playPickerTick();
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (current === reported) return;
        reported = current;
        sound.playPickerTick({ major: true });
        onChange(current);
      }, 120);
    },
    { passive: true },
  );
  list.addEventListener('keydown', (event) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (!by) return;
    event.preventDefault();
    list.scrollTo({ top: Math.max(0, Math.min(nodes.length - 1, current + by)) * WHEEL_ITEM, behavior: 'smooth' });
  });
  new ResizeObserver(() => {
    if (!list.clientHeight) return;
    list.scrollTop = current * WHEEL_ITEM;
    ready = true;
  }).observe(list);
  fill(items);
  return {
    node: list,
    /** New labels (a shorter month), keeping the pick in range. */
    setItems(labels, i) {
      current = Math.min(i, labels.length - 1);
      reported = current;
      fill(labels);
      list.scrollTop = current * WHEEL_ITEM;
    },
  };
}

/** Day / month / year wheels, between the ages of 13 and 100. */
function birthdayPicker(body, onChange) {
  if (!body.birth_date) body.birth_date = yearsAgo(25);
  const thisYear = Number(today().slice(0, 4));
  const years = Array.from({ length: 88 }, (_, i) => thisYear - 100 + i);
  const months = Array.from({ length: 12 }, (_, m) => new Date(2000, m, 1).toLocaleDateString(undefined, { month: 'short' }));
  let [y, m, d] = body.birth_date.split('-').map(Number);
  y = Math.min(Math.max(y, years[0]), years.at(-1));
  const daysIn = () => new Date(y, m, 0).getDate();
  const dayLabels = () => Array.from({ length: daysIn() }, (_, i) => String(i + 1));
  const age = h('p', { class: 'ds-age' });
  const pad = (n) => String(n).padStart(2, '0');
  const commit = ({ silent = false } = {}) => {
    d = Math.min(d, daysIn());
    body.birth_date = `${y}-${pad(m)}-${pad(d)}`;
    const a = ageOf(body.birth_date);
    const ok = a >= 13 && a <= 100;
    age.classList.toggle('is-warn', !ok);
    age.replaceChildren(ok ? h('span', {}, 'You are ', h('b', {}, String(a)), ' years old') : 'You need to be at least 13');
    if (!silent) onChange();
  };
  const dayWheel = wheel(dayLabels(), d - 1, (i) => {
    d = i + 1;
    commit();
  }, { label: 'Day' });
  const resizeDays = () => dayWheel.setItems(dayLabels(), d - 1);
  const monthWheel = wheel(months, m - 1, (i) => {
    m = i + 1;
    resizeDays();
    commit();
  }, { label: 'Month' });
  const yearWheel = wheel(years.map(String), years.indexOf(y), (i) => {
    y = years[i];
    resizeDays();
    commit();
  }, { label: 'Year' });
  commit({ silent: true });
  return h('div', { class: 'ds-birthday' }, h('div', { class: 'ds-wheels' }, dayWheel.node, monthWheel.node, yearWheel.node), age);
}

function trainingPicker(body, onChange) {
  const caption = h('p', { class: 'ds-days-caption' });
  const dayButtons = Array.from({ length: 8 }, (_, n) =>
    h(
      'button',
      {
        type: 'button',
        class: 'ds-day',
        'aria-label': `${n} days a week`,
        onclick: () => {
          sound.playSelect();
          body.training_days = n;
          paint();
          onChange();
        },
      },
      String(n),
    ),
  );
  const paint = () => {
    dayButtons.forEach((b, n) => {
      b.classList.toggle('is-on', n === body.training_days);
      b.classList.toggle('is-filled', n > 0 && n <= body.training_days);
      b.setAttribute('aria-pressed', String(n === body.training_days));
    });
    caption.replaceChildren(
      h('b', {}, body.training_days === 0 ? 'No workouts' : `${body.training_days} day${body.training_days === 1 ? '' : 's'} a week`),
      ` · ${TRAINING_WORDS[body.training_days]}`,
    );
  };
  paint();
  return h(
    'div',
    { class: 'ds-training' },
    h('h3', { class: 'ds-sub-q' }, 'How many days a week do you train?'),
    h('div', { class: 'ds-days' }, ...dayButtons),
    caption,
    h('h3', { class: 'ds-sub-q' }, 'How hard are your sessions?'),
    choiceCards(INTENSITY, body.training_intensity, (v) => {
      body.training_intensity = v;
      onChange();
    }, { compact: true }),
  );
}

function pacePicker(body, onChange) {
  const projection = h('div', { class: 'ds-projection' });
  const paintProjection = () => {
    const towards = body.goal_weight_kg && body.weight_kg && goalWeightFits(body);
    projection.hidden = !towards;
    if (!towards) return;
    const weeks = Math.ceil(Math.abs(body.weight_kg - body.goal_weight_kg) / body.goal_rate_kg);
    projection.replaceChildren(
      renderIcon('calendar', { size: 18 }),
      h('span', {}, 'You could reach ', h('b', {}, showWeight(body.goal_weight_kg)), ' around ', h('b', {}, monthYear(weeks)), ` · ${weeks} weeks`),
    );
  };
  const options = pacesFor(body.goal).map((rate) => ({
    value: rate,
    title: `${PACE_NAMES[rate]} · ${showRate(rate)} a week`,
    sub: `About ${fmtInt((rate * 7700) / 7)} kcal ${body.goal === 'lose' ? 'under' : 'over'} maintenance a day`,
    badge: rate === 0.5 ? 'Recommended' : null,
  }));
  if (!pacesFor(body.goal).includes(body.goal_rate_kg)) body.goal_rate_kg = 0.5;
  paintProjection();
  return h(
    'div',
    { class: 'ds-pace' },
    choiceCards(options, body.goal_rate_kg, (rate) => {
      body.goal_rate_kg = rate;
      paintProjection();
      onChange();
    }, { compact: true }),
    projection,
  );
}

function goalWeightPicker(body, onChange) {
  if (!body.goal_weight_kg || !goalWeightFits(body)) {
    const base = body.weight_kg || 70;
    body.goal_weight_kg = round1(body.goal === 'lose' ? base * 0.93 : base * 1.05);
  }
  const diff = () => {
    if (!body.weight_kg) return '';
    const by = body.goal_weight_kg - body.weight_kg;
    if (!goalWeightFits(body)) return body.goal === 'lose' ? 'Pick a weight below your current one' : 'Pick a weight above your current one';
    return `${by > 0 ? '+' : '−'}${showWeight(Math.abs(by))} from today`;
  };
  return weightPicker(body, 'goal_weight_kg', onChange, { sub: diff });
}

/* ── Results ─────────────────────────────────────────────────────────── */

/** A ring split into the three macros' share of energy, drawn as it opens. */
function macroRing(grams, size = 200) {
  const stroke = 16;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const kcal = MACROS.map(([k]) => (grams[k] || 0) * KCAL_PER_GRAM[k]);
  const total = kcal.reduce((a, b) => a + b, 0) || 1;
  const gap = 4;
  let offset = 0;
  const arcs = MACROS.map(([k], i) => {
    const len = Math.max(0, (kcal[i] / total) * c - gap);
    const arc = svg('circle', {
      class: `ds-ring-arc ${k}`,
      cx: size / 2,
      cy: size / 2,
      r,
      'stroke-width': stroke,
      'stroke-dasharray': `0 ${c}`,
      'stroke-dashoffset': -offset,
      style: `transition-delay:${0.15 + i * 0.2}s`,
    });
    // Drawn in once it is on the page: the transition runs from the empty
    // dash above to the arc's real length.
    setTimeout(() => (arc.style.strokeDasharray = `${len} ${c}`), 60);
    offset += (kcal[i] / total) * c;
    return arc;
  });
  return svg(
    'svg',
    { class: 'ds-ring', viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
    svg('circle', { class: 'ds-ring-bg', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke }),
    svg('g', { transform: `rotate(-90 ${size / 2} ${size / 2})` }, ...arcs),
  );
}

/** Counts a number up from zero, for the moment the plan appears. */
function countUp(el, to, { ms = 1100 } = {}) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = fmtInt(to);
    return;
  }
  const start = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - start) / ms);
    el.textContent = fmtInt(to * (1 - (1 - t) ** 3));
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function macroTiles(grams, calories) {
  return h(
    'div',
    { class: 'ds-macros' },
    ...MACROS.map(([k, label]) =>
      h(
        'div',
        { class: `ds-macro ${k}` },
        h('i', {}),
        h('strong', {}, `${grams[k]} g`),
        h('span', {}, label),
        h('small', {}, calories ? `${Math.round(((grams[k] * KCAL_PER_GRAM[k]) / calories) * 100)}%` : ''),
      ),
    ),
  );
}

/** Start → goal on a gently curving line, with the month it lands in. */
function projectionCard(body, weeks) {
  const from = body.weight_kg;
  const to = body.goal_weight_kg;
  const W = 280;
  const H = 70;
  const down = to < from;
  const y0 = down ? 14 : H - 14;
  const y1 = down ? H - 14 : 14;
  const path = `M12 ${y0} C ${W * 0.45} ${y0}, ${W * 0.55} ${y1}, ${W - 12} ${y1}`;
  return h(
    'div',
    { class: 'ds-goalcard' },
    h('div', { class: 'ds-goalcard-head' }, h('span', {}, 'Your goal'), h('b', {}, monthYear(weeks))),
    svg(
      'svg',
      { viewBox: `0 0 ${W} ${H}`, class: 'ds-goalcard-chart', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svg('path', { d: path, class: 'ds-goalcard-line' }),
      svg('circle', { cx: 12, cy: y0, r: 5, class: 'ds-goalcard-dot' }),
      svg('circle', { cx: W - 12, cy: y1, r: 6, class: 'ds-goalcard-dot is-goal' }),
    ),
    h('div', { class: 'ds-goalcard-ends' }, h('span', {}, `Now · ${showWeight(from)}`), h('span', {}, `Goal · ${showWeight(to)}`)),
  );
}

function breakdown(res, goal) {
  const line = (label, value) => h('div', { class: 'ds-break-line' }, h('span', {}, label), h('b', {}, value));
  const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtInt(Math.abs(n))} kcal`;
  return h(
    'details',
    { class: 'ds-break' },
    h('summary', {}, renderIcon('info', { size: 16 }), 'How we worked this out', renderIcon('chevronDown', { size: 16 })),
    h(
      'div',
      { class: 'ds-break-body' },
      line('Resting burn (BMR)', `${fmtInt(res.bmr)} kcal`),
      line('With your daily activity', `${fmtInt(res.maintenance - res.training_built_in)} kcal`),
      res.training_built_in ? line('Your training, built in', signed(res.training_built_in)) : null,
      res.goal_adjustment ? line(goal === 'lose' ? 'Deficit to lose weight' : 'Surplus to build muscle', signed(res.goal_adjustment)) : null,
      h('p', {}, 'Mifflin-St Jeor equation, the best-validated formula for resting burn. Protein is set by your training effort, fat takes a healthy share and carbs fill the rest.'),
    ),
  );
}

/* ── The guided flow ─────────────────────────────────────────────────── */

/**
 * One question a screen over everything else, a progress bar on top and
 * Continue at the bottom; answer cards move on by themselves.
 *
 * `mode` 'first' is the first-run setup: it opens on a welcome screen and
 * can be skipped (which counts as done). 'recalc' starts at the first
 * question with the member's saved answers filled in.
 */
export async function openDietSetup({ mode = 'first', gymName = '', onDone, onClose } = {}) {
  const data = await api.portal.nutrition();
  const body = bodyFrom(data);
  const trainerPlan = data.trainer_plan;
  const first = mode === 'first';
  let source = data.effective.source === 'own' || !trainerPlan ? 'own' : 'trainer';
  let result = null;
  let busy = false;

  const needsGoalDetail = () => body.goal !== 'maintain';
  const steps = [
    first && { key: 'welcome', bare: true },
    { key: 'goal', title: 'What is your main goal?', sub: 'This sets whether we plan a deficit, a surplus or neither.', auto: true },
    { key: 'sex', title: 'What is your gender?', sub: 'Men and women burn energy at different rates at rest.', auto: true, valid: () => Boolean(body.sex) },
    { key: 'birthday', title: 'When were you born?', sub: 'Your metabolism slows a little each decade.', valid: () => { const a = ageOf(body.birth_date); return a >= 13 && a <= 100; } },
    { key: 'height', title: 'How tall are you?', sub: 'Drag the tape, or tap − and + for the last step.' },
    { key: 'weight', title: 'What do you weigh today?', sub: 'This becomes your first weigh-in. Morning weight is most accurate.' },
    { key: 'goalWeight', title: 'What is your goal weight?', sub: 'Optional — it lets us show when you would get there.', when: needsGoalDetail, valid: () => goalWeightFits(body), skip: 'I don’t have a target' },
    { key: 'pace', title: 'How fast do you want to go?', sub: 'Slower is easier to stick to and keeps more muscle.', when: needsGoalDetail },
    { key: 'activity', title: 'How active is your day outside the gym?', sub: 'Leave your workouts out — those are counted next.', auto: true },
    { key: 'training', title: 'Tell us about your training', sub: 'Used to build your workouts into your plan.' },
    { key: 'building', bare: true },
    { key: 'result', bare: true },
  ].filter(Boolean);
  const questions = steps.filter((s) => !s.bare);

  let at = 0;
  const visible = () => steps.filter((s) => !s.when || s.when());

  const progressFill = h('i', {});
  const backBtn = h('button', { type: 'button', class: 'ds-flow-icon', 'aria-label': 'Back', onclick: () => goBack() }, renderIcon('chevronLeft', { size: 22 }));
  const endBtn = first
    ? h('button', { type: 'button', class: 'ds-flow-skip', onclick: () => skip() }, 'Skip')
    : h('button', { type: 'button', class: 'ds-flow-icon', 'aria-label': 'Close', onclick: () => close() }, renderIcon('close', { size: 20 }));
  const head = h('header', { class: 'ds-flow-head' }, backBtn, h('div', { class: 'ds-progress', 'aria-hidden': 'true' }, progressFill), endBtn);
  const stage = h('main', { class: 'ds-flow-stage' });
  const nextBtn = h('button', { type: 'button', class: 'btn primary block ds-next', onclick: () => next() }, 'Continue');
  const altBtn = h('button', { type: 'button', class: 'ds-alt' });
  const foot = h('footer', { class: 'ds-flow-foot' }, nextBtn, altBtn);
  const overlay = h(
    'div',
    { class: 'ds-flow', role: 'dialog', 'aria-modal': 'true', 'aria-label': first ? 'Set up your diet plan' : 'Recalculate your targets' },
    h('div', { class: 'ds-flow-inner' }, head, stage, foot),
  );

  let layer = pushBackLayer(onHardwareBack);
  function onHardwareBack() {
    layer = null;
    if (!overlay.isConnected) return false;
    const step = visible()[at];
    if (at > 0 && step.key !== 'building') {
      layer = pushBackLayer(onHardwareBack);
      goBack();
    } else if (step.key === 'building') {
      layer = pushBackLayer(onHardwareBack);
    } else {
      // Back on the welcome screen closes it for now; it comes back next launch.
      close();
    }
  }

  function close() {
    if (!overlay.isConnected) return;
    if (layer) removeBackLayer(layer);
    layer = null;
    overlay.classList.add('is-leaving');
    document.body.classList.remove('ds-flow-open');
    setTimeout(() => overlay.remove(), 260);
    onClose?.();
  }

  async function skip() {
    close();
    try {
      await api.portal.saveNutrition({});
    } catch {
      // Not marked: it simply asks again next time.
    }
    toast('No problem — set it up any time in Diet settings');
  }

  const valid = () => {
    const step = visible()[at];
    return !step.valid || step.valid();
  };
  const refreshNext = () => {
    nextBtn.disabled = !valid();
  };

  function render(direction = 'fwd') {
    const list = visible();
    const step = list[at];
    const qIndex = questions.filter((q) => !q.when || q.when()).indexOf(step);
    const qTotal = questions.filter((q) => !q.when || q.when()).length;
    progressFill.style.width = step.key === 'welcome' ? '0%' : step.bare ? '100%' : `${((qIndex + 1) / qTotal) * 100}%`;
    overlay.dataset.step = step.key;
    backBtn.style.visibility = at > 0 && step.key !== 'building' ? '' : 'hidden';
    endBtn.style.visibility = step.key === 'building' || (first && step.key === 'result') ? 'hidden' : '';

    // ui.js append, not the native one: it would print the nulls in a
    // screen's list (no warning, no trainer plan) as the text "null".
    const section = h('section', { class: `ds-step is-in-${direction}` });
    if (step.key === 'welcome') append(section, welcomeStep());
    else if (step.key === 'building') append(section, buildingStep());
    else if (step.key === 'result') append(section, resultStep());
    else {
      section.append(
        h('div', { class: 'ds-step-count' }, `${qIndex + 1} of ${qTotal}`),
        h('h1', { class: 'ds-step-title' }, step.title),
        h('p', { class: 'ds-step-sub' }, step.sub),
        h('div', { class: 'ds-step-body' }, questionBody(step)),
      );
    }
    clear(stage).append(section);
    stage.scrollTop = 0;

    foot.hidden = step.key === 'building';
    nextBtn.textContent =
      step.key === 'welcome' ? 'Get started' : step.key === 'training' ? 'Build my plan' : step.key === 'result' ? (first ? 'Start my plan' : 'Use these targets') : 'Continue';
    altBtn.hidden = !(step.key === 'welcome' || step.skip);
    altBtn.textContent = step.key === 'welcome' ? 'Maybe later' : step.skip ?? '';
    altBtn.onclick = step.key === 'welcome' ? () => skip() : () => {
      body.goal_weight_kg = null;
      go(1);
    };
    refreshNext();
    if (step.key === 'building') build();
  }

  /** How far through the questions the member is, 0–1, for the pitch of
   * the Continue sound. */
  const progressAt = () => {
    const qs = questions.filter((q) => !q.when || q.when());
    return Math.max(0, qs.indexOf(visible()[at])) / Math.max(1, qs.length - 1);
  };

  function questionBody(step) {
    const changed = () => refreshNext();
    const pickAndGo = (apply) => (value) => {
      apply(value);
      refreshNext();
      setTimeout(() => {
        if (overlay.isConnected && visible()[at] === step) next();
      }, 260);
    };
    switch (step.key) {
      case 'goal':
        return choiceCards(GOALS, body.goal, pickAndGo((v) => (body.goal = v)));
      case 'sex':
        return choiceCards(SEXES, body.sex, pickAndGo((v) => (body.sex = v)));
      case 'birthday':
        return birthdayPicker(body, changed);
      case 'height':
        return heightPicker(body, changed);
      case 'weight':
        if (!body.weight_kg) body.weight_kg = body.sex === 'female' ? 60 : 72;
        return weightPicker(body, 'weight_kg', changed);
      case 'goalWeight':
        return goalWeightPicker(body, changed);
      case 'pace':
        return pacePicker(body, changed);
      case 'activity':
        return choiceCards(ACTIVITY, body.activity_level, pickAndGo((v) => (body.activity_level = v)));
      case 'training':
        return trainingPicker(body, changed);
      default:
        return null;
    }
  }

  function welcomeStep() {
    const point = (icon, title, text) =>
      h('li', {}, h('span', { class: 'ds-welcome-ico' }, renderIcon(icon, { size: 18 })), h('div', {}, h('b', {}, title), h('small', {}, text)));
    return [
      h('div', { class: 'ds-welcome-art' }, h('span', { class: 'ds-welcome-glow' }), artIcon('nutrition', { size: 112 })),
      h('h1', { class: 'ds-step-title is-center' }, 'Let’s build your nutrition plan'),
      h(
        'p',
        { class: 'ds-step-sub is-center' },
        `Answer a few quick questions and ${gymName || 'we'} will work out exactly what to eat to hit your goal. It takes about a minute.`,
      ),
      h(
        'ul',
        { class: 'ds-welcome-list' },
        point('flame', 'Daily calorie target', 'Matched to your body, activity and goal'),
        point('target', 'Protein, carbs and fat', 'In grams, so logging meals is simple'),
        point('droplet', 'Water goal', 'How much to drink on a training day'),
      ),
      h(
        'p',
        { class: 'ds-privacy' },
        renderIcon('shield', { size: 14 }),
        // A GymVym account with no gym has no trainer to share them with.
        pathSlug === PERSONAL_SLUG ? 'Only you see your answers.' : 'Only you and your trainer see your answers.',
      ),
    ];
  }

  function buildingStep() {
    const lines = [
      'Working out your resting metabolism',
      'Adding your daily activity',
      body.training_days ? `Building in ${body.training_days} training day${body.training_days === 1 ? '' : 's'} a week` : 'Setting your activity baseline',
      body.goal === 'lose' ? 'Planning a safe deficit' : body.goal === 'gain' ? 'Planning a lean surplus' : 'Balancing your intake',
      'Splitting protein, carbs and fat',
    ];
    return [
      h('div', { class: 'ds-building' }, h('div', { class: 'ds-building-orb' }, h('i', {}), h('i', {}), renderIcon('sparkle', { size: 34 }))),
      h('h1', { class: 'ds-step-title is-center' }, 'Building your plan…'),
      h(
        'ul',
        { class: 'ds-building-list' },
        ...lines.map((text, i) => h('li', { style: `--i:${i}` }, h('span', { class: 'ds-building-tick' }, renderIcon('check', { size: 12, stroke: 3 })), text)),
      ),
    ];
  }

  async function build() {
    const started = Date.now();
    // One note per checklist line as its tick pops in (see buildingStep).
    sound.playBuildingSteps(stage.querySelectorAll('.ds-building-list li').length);
    try {
      const payload = bodyPayload(body, null);
      payload.weight_kg = body.weight_kg;
      result = await api.portal.suggestNutrition(payload);
      const wait = Math.max(0, 2600 - (Date.now() - started));
      setTimeout(() => {
        if (!overlay.isConnected || visible()[at]?.key !== 'building') return;
        at += 1;
        render('fwd');
        sound.playPlanReady();
      }, wait);
    } catch (err) {
      toast(errorText(err, 'Could not work out your plan'), 'error');
      at -= 1;
      render('back');
    }
  }

  function resultStep() {
    const t = result.targets;
    const kcal = h('strong', {}, '0');
    setTimeout(() => countUp(kcal, t.target_calories), 200);
    const grams = { protein: t.target_protein_g, carbs: t.target_carbs_g, fats: t.target_fats_g };
    const maintenance = result.maintenance;
    const diff = t.target_calories - maintenance;
    const stat = (icon, value, label) => h('div', { class: 'ds-stat' }, renderIcon(icon, { size: 18 }), h('b', {}, value), h('span', {}, label));
    const weeks = result.weeks_to_goal;
    return [
      h('div', { class: 'ds-result-badge' }, renderIcon('checkCircle', { size: 16 }), 'Your plan is ready'),
      h('h1', { class: 'ds-step-title is-center' }, 'Eat this much every day'),
      h(
        'div',
        { class: 'ds-result-ring' },
        macroRing(grams, 210),
        h('div', { class: 'ds-result-kcal' }, kcal, h('span', {}, 'kcal a day')),
      ),
      macroTiles(grams, t.target_calories),
      h(
        'div',
        { class: 'ds-stats' },
        stat('droplet', `${(t.target_water_ml / 1000).toFixed(1)} L`, 'water'),
        stat('flame', `${fmtInt(maintenance)}`, 'to maintain'),
        stat(body.goal === 'gain' ? 'trendUp' : body.goal === 'lose' ? 'trendDown' : 'target', diff ? `${diff > 0 ? '+' : '−'}${fmtInt(Math.abs(diff))}` : '±0', diff < 0 ? 'deficit' : diff > 0 ? 'surplus' : 'balance'),
      ),
      result.floored
        ? h('p', { class: 'ds-warn' }, renderIcon('alert', { size: 16 }), 'That pace would take you below a safe minimum, so your calories are held at the floor. A slower pace is kinder.')
        : null,
      weeks && body.goal_weight_kg ? projectionCard(body, weeks) : null,
      trainerPlan
        ? h(
            'div',
            { class: 'ds-result-source' },
            h('h3', { class: 'ds-sub-q' }, 'Which targets should your Diet tab follow?'),
            choiceCards(
              [
                { value: 'own', icon: 'sparkle', title: 'These new targets', sub: `${fmtInt(t.target_calories)} kcal · worked out for you` },
                { value: 'trainer', icon: 'member', title: `Trainer’s plan: ${trainerPlan.name}`, sub: trainerPlan.target_calories ? `${fmtInt(trainerPlan.target_calories)} kcal · set by your trainer` : 'Set by your trainer' },
              ],
              source,
              (v) => (source = v),
              { compact: true },
            ),
          )
        : null,
      breakdown(result, body.goal),
    ];
  }

  async function finish() {
    if (busy) return;
    busy = true;
    nextBtn.disabled = true;
    const t = result.targets;
    try {
      await api.portal.saveNutrition({
        ...bodyPayload(body, data.latest_weight),
        use_own_targets: Boolean(trainerPlan) && source === 'own',
        target_calories: t.target_calories,
        target_protein_g: t.target_protein_g,
        target_carbs_g: t.target_carbs_g,
        target_fats_g: t.target_fats_g,
        target_fiber_g: null,
        target_sugar_g: null,
        target_water_ml: t.target_water_ml,
      });
      close();
      toast(first ? 'Your plan is set — happy tracking!' : 'New targets saved');
      await onDone?.();
    } catch (err) {
      toast(errorText(err, 'Could not save your plan'), 'error');
      busy = false;
      nextBtn.disabled = false;
    }
  }

  function go(by) {
    const list = visible();
    at = Math.max(0, Math.min(list.length - 1, at + by));
    render(by < 0 ? 'back' : 'fwd');
  }
  function next() {
    const step = visible()[at];
    if (!valid()) return;
    if (step.key === 'result') return finish();
    if (step.key !== 'training') sound.playStepForward(step.key === 'welcome' ? 0 : progressAt());
    // A goal changed to "maintain" drops two screens; changed back, the
    // screens reappear — `at` always indexes the current visible list.
    go(1);
  }
  function goBack() {
    const step = visible()[at];
    sound.playStepBack();
    if (step.key === 'result') {
      // Back from the plan returns to the last question, not the spinner.
      at = visible().findIndex((s) => s.key === 'training');
      return render('back');
    }
    go(-1);
  }

  document.body.append(overlay);
  document.body.classList.add('ds-flow-open');
  render('fwd');
  return overlay;
}

/* ── Settings sheet ──────────────────────────────────────────────────── */

/**
 * Diet settings, Lifesum-style: a summary of the targets being followed at
 * the top, the numbers to fine-tune below it, then the body stats as rows
 * that open in place. One Save at the bottom: a suggestion only fills the
 * target fields, so the member sees the numbers before they apply.
 */
export async function openNutritionSettings({ onSaved, gymName = '' } = {}) {
  const data = await api.portal.nutrition();
  const { profile, trainer_plan: trainerPlan, effective, latest_weight: latestWeight } = data;
  const body = bodyFrom(data);

  // Blank own targets start from whatever the member follows today, so
  // switching to "my own" is a tweak rather than a blank form.
  const seed = profile.target_calories ? profile : effective.targets;
  const state = {
    source: effective.source === 'own' || !trainerPlan ? 'own' : 'trainer',
    mode: 'g',
    calories: seed.target_calories || 0,
    grams: { protein: seed.target_protein_g ?? 0, carbs: seed.target_carbs_g ?? 0, fats: seed.target_fats_g ?? 0 },
    fiber: profile.target_fiber_g,
    sugar: profile.target_sugar_g,
    water: seed.target_water_ml ?? 3000,
  };
  const trainerGrams = trainerPlan
    ? { protein: trainerPlan.target_protein_g ?? 0, carbs: trainerPlan.target_carbs_g ?? 0, fats: trainerPlan.target_fats_g ?? 0 }
    : null;
  const pctOf = (key) => (state.calories ? Math.round(((state.grams[key] * KCAL_PER_GRAM[key]) / state.calories) * 100) : 0);

  /* Hero: what the Diet tab will follow once saved. */
  const heroKcal = h('strong', {});
  const heroBar = h('div', { class: 'ds-hero-bar' });
  const heroLegend = h('div', { class: 'ds-hero-legend' });
  const heroPill = h('span', { class: 'ds-hero-pill' });
  const heroWater = h('span', { class: 'ds-hero-water' });
  function paintHero() {
    const trainer = state.source === 'trainer' && trainerPlan;
    const calories = trainer ? trainerPlan.target_calories : state.calories;
    const grams = trainer ? trainerGrams : state.grams;
    heroKcal.textContent = calories ? fmtInt(calories) : '—';
    heroPill.replaceChildren(renderIcon(trainer ? 'member' : 'sparkle', { size: 13 }), trainer ? `Trainer: ${trainerPlan.name}` : 'Your own targets');
    const kcal = MACROS.map(([k]) => (grams[k] || 0) * KCAL_PER_GRAM[k]);
    const total = kcal.reduce((a, b) => a + b, 0);
    // Shares of the calorie target, as the macro rows below show them.
    const of = calories || total;
    clear(heroBar).append(...MACROS.map(([k], i) => h('i', { class: k, style: `flex-grow:${total ? kcal[i] : 1}` })));
    clear(heroLegend).append(
      ...MACROS.map(([k, label], i) =>
        h('div', { class: `ds-hero-macro ${k}` }, h('span', {}, h('i', {}), label), h('b', {}, `${grams[k] || 0} g`), h('small', {}, of ? `${Math.round((kcal[i] / of) * 100)}%` : '')),
      ),
    );
    const water = trainer ? trainerPlan.target_water_ml ?? state.water : state.water;
    heroWater.replaceChildren(renderIcon('droplet', { size: 14 }), `${((water || 0) / 1000).toFixed(1)} L water`);
  }

  const guidedBtn = h(
    'button',
    {
      type: 'button',
      class: 'ds-hero-cta',
      onclick: () => {
        closeModal();
        openDietSetup({
          mode: 'recalc',
          gymName,
          onDone: async () => {
            await onSaved?.();
            openNutritionSettings({ onSaved, gymName }).catch(() => {});
          },
        }).catch((err) => toast(err.message || 'Could not open the guided setup', 'error'));
      },
    },
    h('span', { class: 'ds-hero-cta-ico' }, renderIcon('sparkle', { size: 18 })),
    h('span', {}, h('b', {}, 'Recalculate my targets'), h('small', {}, 'Guided setup · about a minute')),
    renderIcon('chevronRight', { size: 18 }),
  );
  const hero = h(
    'section',
    { class: 'ds-hero' },
    h('div', { class: 'ds-hero-top' }, h('span', { class: 'ds-hero-eyebrow' }, 'Daily target'), heroPill),
    h('div', { class: 'ds-hero-kcal' }, heroKcal, h('span', {}, 'kcal'), heroWater),
    heroBar,
    heroLegend,
    guidedBtn,
  );

  /* Whose targets */
  const editor = h('div', { class: 'ds-card ds-editor' });
  const sourceHint = h('p', { class: 'ds-hint' });
  const paintSource = () => {
    sourceHint.textContent =
      state.source === 'own'
        ? `Your numbers replace ${trainerPlan?.name ?? 'your trainer’s plan'}. Its meals stay visible as suggestions, and you can switch back any time.`
        : 'Following your trainer’s plan. Your own numbers below are kept for when you switch.';
    editor.classList.toggle('is-muted', state.source === 'trainer');
    paintHero();
  };
  const sourceSection = trainerPlan
    ? h(
        'div',
        { class: 'ds-section' },
        h('h4', { class: 'ds-label' }, 'Targets to follow'),
        choiceCards(
          [
            { value: 'trainer', icon: 'member', title: 'Trainer’s plan', sub: `${trainerPlan.name}${trainerPlan.target_calories ? ` · ${fmtInt(trainerPlan.target_calories)} kcal` : ''}` },
            { value: 'own', icon: 'sparkle', title: 'My own numbers', sub: 'Set below or recalculated' },
          ],
          state.source,
          (v) => {
            state.source = v;
            paintSource();
          },
          { compact: true, columns: true },
        ),
        sourceHint,
      )
    : null;

  /* Daily targets editor */
  const macroRows = {};
  const totalChip = h('div', { class: 'ds-total' });
  const kcalInput = h('input', {
    class: 'ds-kcal-input',
    type: 'number',
    inputmode: 'numeric',
    step: 10,
    min: 0,
    placeholder: '2200',
    'aria-label': 'Daily calories',
    oninput: (e) => {
      state.calories = Number(e.target.value) || 0;
      onCaloriesChanged();
    },
  });
  const stepKcal = (by) => {
    sound.tapHaptic();
    state.calories = Math.max(0, Math.round(((state.calories || 0) + by) / 10) * 10);
    kcalInput.value = state.calories;
    onCaloriesChanged();
  };
  function onCaloriesChanged() {
    // In % mode the split is what the member set, so grams follow the calories.
    if (state.mode === 'pct') {
      for (const [k] of MACROS) state.grams[k] = Math.round((state.calories * (macroRows[k].pct || 0)) / 100 / KCAL_PER_GRAM[k]);
    }
    paintMacros();
  }

  function macroRow(key, label) {
    const slider = h('input', { type: 'range', class: 'ds-slider', 'aria-label': `${label} slider` });
    const input = h('input', { type: 'number', class: 'ds-macro-input', inputmode: 'numeric', min: 0, 'aria-label': label });
    const unit = h('b', {});
    const aside = h('small', {});
    const row = {
      pct: pctOf(key),
      node: h(
        'div',
        { class: `ds-mrow ${key}` },
        h('div', { class: 'ds-mrow-head' }, h('span', { class: 'ds-mrow-name' }, h('i', {}), label), h('label', { class: 'ds-mrow-val' }, input, unit), aside),
        slider,
      ),
      paint() {
        const pct = state.mode === 'pct';
        const max = pct ? 70 : Math.max(50, Math.round((state.calories || 2000) / KCAL_PER_GRAM[key] * (key === 'fats' ? 0.6 : 0.7)));
        slider.min = 0;
        slider.max = max;
        slider.step = pct ? 1 : 1;
        const value = pct ? row.pct : state.grams[key];
        slider.value = value;
        slider.style.setProperty('--fill', `${Math.min(100, (value / max) * 100)}%`);
        if (document.activeElement !== input) input.value = value;
        unit.textContent = pct ? '%' : 'g';
        aside.textContent = pct ? `${state.grams[key]} g` : `${pctOf(key)}%`;
      },
    };
    const set = (value) => {
      if (state.mode === 'pct') {
        row.pct = value;
        state.grams[key] = Math.round((state.calories * value) / 100 / KCAL_PER_GRAM[key]);
      } else {
        state.grams[key] = value;
        row.pct = pctOf(key);
      }
      paintMacros();
    };
    slider.addEventListener('input', () => set(Number(slider.value) || 0));
    input.addEventListener('input', () => set(Number(input.value) || 0));
    macroRows[key] = row;
    return row.node;
  }

  function paintMacros() {
    for (const [k] of MACROS) {
      if (state.mode === 'g') macroRows[k].pct = pctOf(k);
      macroRows[k].paint();
    }
    if (document.activeElement !== kcalInput) kcalInput.value = state.calories || '';
    if (state.mode === 'pct') {
      const total = MACROS.reduce((s, [k]) => s + (macroRows[k].pct || 0), 0);
      const ok = total === 100;
      totalChip.className = `ds-total${ok ? ' is-ok' : ' is-warn'}`;
      totalChip.replaceChildren(renderIcon(ok ? 'checkCircle' : 'alert', { size: 15 }), ok ? 'Split adds up to 100%' : `Split adds up to ${total}% — aim for 100%`);
    } else {
      const kcal = MACROS.reduce((s, [k]) => s + state.grams[k] * KCAL_PER_GRAM[k], 0);
      const ok = !state.calories || Math.abs(kcal - state.calories) <= state.calories * 0.05;
      totalChip.className = `ds-total${ok ? ' is-ok' : ' is-warn'}`;
      totalChip.replaceChildren(
        renderIcon(ok ? 'checkCircle' : 'alert', { size: 15 }),
        ok ? `Macros add up to ${fmtInt(kcal)} kcal` : `Macros add up to ${fmtInt(kcal)} kcal, ${fmtInt(Math.abs(kcal - state.calories))} ${kcal > state.calories ? 'over' : 'under'} your target`,
      );
    }
    paintHero();
  }

  const extra = (label, icon, value, { step = 1, placeholder = 'Auto', unit, onInput }) =>
    h(
      'label',
      { class: 'ds-extra' },
      h('span', { class: 'ds-extra-name' }, renderIcon(icon, { size: 15 }), label),
      h(
        'span',
        { class: 'ds-extra-in' },
        h('input', { type: 'number', inputmode: 'numeric', min: 0, step, placeholder, value: value ?? '', oninput: (e) => onInput(e.target.value) }),
        h('b', {}, unit),
      ),
    );

  editor.append(
    h(
      'div',
      { class: 'ds-kcal' },
      h('button', { type: 'button', class: 'ds-kcal-step', 'aria-label': '50 kcal less', onclick: () => stepKcal(-50) }, renderIcon('minus', { size: 20, stroke: 2.4 })),
      h('div', { class: 'ds-kcal-mid' }, kcalInput, h('span', {}, 'kcal a day')),
      h('button', { type: 'button', class: 'ds-kcal-step', 'aria-label': '50 kcal more', onclick: () => stepKcal(50) }, renderIcon('plus', { size: 20, stroke: 2.4 })),
    ),
    h(
      'div',
      { class: 'ds-editor-row' },
      h('strong', {}, 'Macros'),
      unitSwitch(
        [
          ['g', 'Grams'],
          ['pct', '% split'],
        ],
        state.mode,
        (mode) => {
          state.mode = mode;
          for (const [k] of MACROS) macroRows[k].pct = pctOf(k);
          paintMacros();
        },
      ),
    ),
    ...MACROS.map(([k, label]) => macroRow(k, label)),
    totalChip,
    h(
      'div',
      { class: 'ds-extras' },
      extra('Fibre', 'leaf', state.fiber, { unit: 'g', onInput: (v) => (state.fiber = v === '' ? null : Number(v)) }),
      extra('Sugar max', 'apple', state.sugar, { unit: 'g', onInput: (v) => (state.sugar = v === '' ? null : Number(v)) }),
      extra('Water', 'droplet', state.water, {
        step: 250,
        placeholder: '3000',
        unit: 'ml',
        onInput: (v) => {
          state.water = Number(v) || 0;
          paintHero();
        },
      }),
    ),
    h('p', { class: 'ds-hint' }, 'Leave fibre and sugar blank to follow your calories (14 g fibre per 1000 kcal, sugar under 10%).'),
  );

  /* Exercise calories */
  const addbackHint = h('p', { class: 'ds-hint' }, ADDBACK_HINT[body.exercise_addback_pct]);
  const addbackCard = h(
    'div',
    { class: 'ds-card' },
    h('p', { class: 'ds-q' }, 'How much of what you burn in workouts goes back into your food budget?'),
    choiceCards(ADDBACK, body.exercise_addback_pct, (v) => {
      body.exercise_addback_pct = v;
      addbackHint.textContent = ADDBACK_HINT[v];
      bodyChanged();
    }, { compact: true, columns: true }),
    addbackHint,
  );

  /* About you: rows that open their picker in place. */
  const suggestSlot = h('div', {});
  const suggestNote = h('div', { class: 'ds-suggest-note', hidden: true });
  let openRow = null;
  const rows = [];
  function aboutRow({ key, icon, label, value, editor: makeEditor, when }) {
    const valueEl = h('span', { class: 'ds-row-value' });
    const panel = h('div', { class: 'ds-row-panel' });
    const btn = h(
      'button',
      { type: 'button', class: 'ds-row-btn', 'aria-expanded': 'false' },
      h('span', { class: 'ds-row-ico' }, renderIcon(icon, { size: 18 })),
      h('span', { class: 'ds-row-label' }, label),
      valueEl,
      h('span', { class: 'ds-row-chev' }, renderIcon('chevronDown', { size: 18 })),
    );
    const node = h('div', { class: 'ds-row', dataset: { key } }, btn, panel);
    const row = {
      node,
      paint() {
        valueEl.textContent = value();
        node.hidden = when ? !when() : false;
      },
      close() {
        node.classList.remove('is-open');
        btn.setAttribute('aria-expanded', 'false');
        clear(panel);
      },
    };
    btn.addEventListener('click', () => {
      sound.tapHaptic();
      const opening = openRow !== row;
      openRow?.close();
      openRow = opening ? row : null;
      if (!opening) return;
      node.classList.add('is-open');
      btn.setAttribute('aria-expanded', 'true');
      clear(panel).append(h('div', { class: 'ds-row-panel-in' }, makeEditor(() => {
        row.paint();
        bodyChanged();
      })));
      setTimeout(() => node.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 60);
    });
    rows.push(row);
    return node;
  }
  const paintRows = () => rows.forEach((r) => r.paint());
  function bodyChanged() {
    paintRows();
    suggestNote.hidden = false;
  }

  const aboutCard = h(
    'div',
    { class: 'ds-card ds-rows' },
    aboutRow({
      key: 'goal',
      icon: 'target',
      label: 'Goal',
      value: () => (body.goal === 'maintain' ? 'Maintain weight' : `${optionTitle(GOALS, body.goal)} · ${showRate(body.goal_rate_kg)}/wk`),
      editor: (changed) => {
        const paceSlot = h('div', {});
        const paintPace = () => {
          clear(paceSlot);
          if (body.goal !== 'maintain') paceSlot.append(h('h3', { class: 'ds-sub-q' }, 'Pace'), pacePicker(body, changed));
        };
        paintPace();
        return h(
          'div',
          {},
          choiceCards(GOALS, body.goal, (v) => {
            body.goal = v;
            paintPace();
            changed();
          }, { compact: true }),
          paceSlot,
        );
      },
    }),
    aboutRow({
      key: 'goalWeight',
      icon: 'trophy',
      label: 'Goal weight',
      when: () => body.goal !== 'maintain',
      value: () => (body.goal_weight_kg ? showWeight(body.goal_weight_kg) : 'Not set'),
      editor: (changed) => goalWeightPicker(body, changed),
    }),
    aboutRow({ key: 'weight', icon: 'weight', label: 'Current weight', value: () => showWeight(body.weight_kg), editor: (changed) => {
      if (!body.weight_kg) body.weight_kg = body.sex === 'female' ? 60 : 72;
      return weightPicker(body, 'weight_kg', changed);
    } }),
    aboutRow({ key: 'height', icon: 'arrowUp', label: 'Height', value: () => showHeight(body.height_cm), editor: (changed) => heightPicker(body, changed) }),
    aboutRow({
      key: 'birthday',
      icon: 'cake',
      label: 'Age',
      value: () => (body.birth_date ? `${ageOf(body.birth_date)} years` : 'Not set'),
      editor: (changed) => birthdayPicker(body, changed),
    }),
    aboutRow({ key: 'sex', icon: 'member', label: 'Gender', value: () => (body.sex ? optionTitle(SEXES, body.sex) : 'Not set'), editor: (changed) => choiceCards(SEXES, body.sex, (v) => {
      body.sex = v;
      changed();
    }, { compact: true }) }),
    aboutRow({ key: 'activity', icon: 'activity', label: 'Daily activity', value: () => optionTitle(ACTIVITY, body.activity_level), editor: (changed) => choiceCards(ACTIVITY, body.activity_level, (v) => {
      body.activity_level = v;
      changed();
    }, { compact: true }) }),
    aboutRow({
      key: 'training',
      icon: 'barbell',
      label: 'Training',
      value: () => (body.training_days ? `${body.training_days}×/wk · ${optionTitle(INTENSITY, body.training_intensity)}` : 'None'),
      editor: (changed) => trainingPicker(body, changed),
    }),
  );
  paintRows();

  const suggestBtn = h('button', { type: 'button', class: 'btn block ds-suggest-btn' }, renderIcon('sparkle', { size: 16 }), 'Suggest targets from my details');
  suggestNote.append(renderIcon('info', { size: 15 }), 'Your details changed — get fresh targets to match.');
  suggestBtn.addEventListener('click', async () => {
    suggestBtn.disabled = true;
    try {
      const res = await api.portal.suggestNutrition({ ...bodyPayload(body, null), ...(body.weight_kg ? { weight_kg: body.weight_kg } : {}) });
      const t = res.targets;
      const grams = { protein: t.target_protein_g, carbs: t.target_carbs_g, fats: t.target_fats_g };
      const was = state.calories;
      const kcal = h('strong', {}, '0');
      clear(suggestSlot).append(
        h(
          'div',
          { class: 'ds-suggestion' },
          h('div', { class: 'ds-suggestion-top' }, h('div', { class: 'ds-suggestion-ring' }, macroRing(grams, 96)), h('div', {}, h('span', { class: 'ds-hero-eyebrow' }, 'Suggested'), h('div', { class: 'ds-suggestion-kcal' }, kcal, h('span', {}, 'kcal a day')), was && was !== t.target_calories ? h('small', {}, `Now ${fmtInt(was)} kcal`) : null)),
          macroTiles(grams, t.target_calories),
          res.floored ? h('p', { class: 'ds-warn' }, renderIcon('alert', { size: 15 }), 'Held at a safe minimum — a slower pace is kinder.') : null,
          res.weeks_to_goal ? h('p', { class: 'ds-hint' }, `At this pace you would reach your goal weight in about ${res.weeks_to_goal} weeks (${monthYear(res.weeks_to_goal)}).`) : null,
          breakdown(res, body.goal),
          h(
            'button',
            {
              type: 'button',
              class: 'btn primary block',
              onclick: () => {
                state.calories = t.target_calories;
                state.grams = { ...grams };
                state.water = t.target_water_ml;
                state.fiber = null;
                state.sugar = null;
                state.source = 'own';
                if (sourceSection) sourceSection.querySelectorAll('.ds-choice').forEach((b, i) => {
                  b.classList.toggle('is-on', i === 1);
                  b.setAttribute('aria-checked', String(i === 1));
                });
                editor.querySelectorAll('.ds-extra input').forEach((input, i) => (input.value = i === 2 ? state.water : ''));
                paintSource();
                paintMacros();
                clear(suggestSlot);
                suggestNote.hidden = true;
                hero.scrollIntoView({ behavior: 'smooth', block: 'start' });
                toast('Targets filled in — tap Save to start using them');
              },
            },
            'Use these targets',
          ),
        ),
      );
      countUp(kcal, t.target_calories, { ms: 700 });
      suggestNote.hidden = true;
      suggestSlot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) {
      toast(errorText(err, 'Could not work that out'), 'error');
    } finally {
      suggestBtn.disabled = false;
    }
  });

  /* Save */
  const saveBtn = h('button', { class: 'btn primary block', type: 'button' }, 'Save changes');
  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const own = state.source === 'own';
      const payload = {
        ...bodyPayload(body, latestWeight),
        // Without a trainer plan their own numbers apply anyway; leaving the
        // switch off means a plan assigned later still takes over.
        use_own_targets: Boolean(trainerPlan) && own,
      };
      // Untouched targets on the trainer's side are not saved as the
      // member's own: the seed numbers came from the plan, not from them.
      if (own || profile.target_calories) {
        Object.assign(payload, {
          target_calories: state.calories || null,
          target_protein_g: state.grams.protein,
          target_carbs_g: state.grams.carbs,
          target_fats_g: state.grams.fats,
          target_fiber_g: state.fiber ?? null,
          target_sugar_g: state.sugar ?? null,
          target_water_ml: state.water,
        });
      }
      await api.portal.saveNutrition(payload);
      closeModal();
      toast('Diet settings saved');
      await onSaved?.();
    } catch (err) {
      toast(errorText(err, 'Could not save'), 'error');
      saveBtn.disabled = false;
    }
  });

  paintMacros();
  paintSource();

  const backdrop = openModal({
    title: 'Diet settings',
    className: 'ds-settings-modal',
    autofocus: false,
    body: append(h('div', { class: 'ds-settings' }), [
      hero,
      sourceSection,
      h('div', { class: 'ds-section' }, h('h4', { class: 'ds-label' }, 'Daily targets'), editor),
      h('div', { class: 'ds-section' }, h('h4', { class: 'ds-label' }, 'Exercise calories'), addbackCard),
      h(
        'div',
        { class: 'ds-section' },
        h('h4', { class: 'ds-label' }, 'About you'),
        h('p', { class: 'ds-hint ds-label-hint' }, 'Used to suggest targets and estimate what your workouts burn. Only you and your trainer see it.'),
        aboutCard,
        suggestNote,
        suggestBtn,
        suggestSlot,
      ),
      h('div', { class: 'ds-save' }, saveBtn),
    ]),
  });
  backdrop.scrollTop = 0;
  return backdrop;
}
