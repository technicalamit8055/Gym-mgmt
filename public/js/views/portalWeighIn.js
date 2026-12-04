/**
 * The weigh-in sheet (Diet tab → Weight). The weight is dialled in on the
 * same measuring tape as the diet setup, under a scale-style readout whose
 * digits roll to each new value. Below it, the recent weigh-ins with today's
 * entry as a live point that follows the tape, so the member sees where it
 * lands before saving. Units are a Profile setting, so there is no switch here.
 */
import { api } from '../api.js';
import { LB_PER_KG, toDisplayWeight, weightLabel, weightUnit } from '../bodyUnits.js';
import { addDays, closeModal, dateField, h, openModal, renderIcon, svg, toast, today } from '../ui.js';
import * as sound from '../sound.js';
import { ruler } from './portalNutrition.js';

const TREND_POINTS = 10;
const CHART = { w: 320, h: 96, padX: 12, padY: 14 };

const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** A number whose digits roll like a scale's display: one vertical strip per digit. */
function rollingNumber() {
  const node = h('span', { class: 'wi-figure', 'aria-hidden': 'true' });
  const slots = [];
  const makeSlot = (digit) => {
    if (!digit) return { el: h('span', { class: 'wi-sep' }), strip: null };
    const strip = h('span', { class: 'wi-strip' }, ...'0123456789'.split('').map((d) => h('span', {}, d)));
    return { el: h('span', { class: 'wi-slot' }, strip), strip };
  };
  return {
    node,
    set(text) {
      // Slots are added and dropped on the left, so the tenths stay the tenths.
      while (slots.length < text.length) {
        const slot = makeSlot(true);
        slots.unshift(slot);
        node.prepend(slot.el);
      }
      while (slots.length > text.length) slots.shift().el.remove();
      [...text].forEach((char, i) => {
        const digit = /\d/.test(char);
        if (digit !== Boolean(slots[i].strip)) {
          const slot = makeSlot(digit);
          slots[i].el.replaceWith(slot.el);
          slots[i] = slot;
        }
        if (digit) slots[i].strip.style.setProperty('--d', char);
        else slots[i].el.textContent = char;
      });
    },
  };
}

/** Today / Yesterday / Earlier, with a thumb that slides to the chosen day. */
function daySwitch(initial, onPick) {
  const days = [
    ['today', 'Today'],
    ['yesterday', 'Yesterday'],
    ['earlier', 'Earlier'],
  ];
  const thumb = h('span', { class: 'wi-days-thumb', 'aria-hidden': 'true' });
  const wrap = h('div', { class: 'wi-days', role: 'group', 'aria-label': 'Day' }, thumb);
  const buttons = days.map(([key, label], i) =>
    h(
      'button',
      {
        type: 'button',
        class: 'wi-day',
        onclick: () => {
          if (wrap.dataset.on === key) return;
          sound.playPickerTick({ major: true });
          mark(key, i);
          onPick(key);
        },
      },
      label,
    ),
  );
  const mark = (key, index) => {
    wrap.dataset.on = key;
    thumb.style.setProperty('--at', String(index));
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
  };
  wrap.append(...buttons);
  mark(initial, days.findIndex(([key]) => key === initial));
  return wrap;
}

/**
 * Recent weigh-ins as a line, with the entry being made as a live point.
 * `draw(value)` moves that point (and rescales when it leaves the range);
 * `setDate(iso)` re-slots it among the others.
 */
function trendPreview({ items, goal }) {
  const line = svg('path', { class: 'wi-line', pathLength: '1' });
  const link = svg('path', { class: 'wi-link' });
  const goalLine = svg('line', { class: 'wi-goal', x1: CHART.padX, x2: CHART.w - CHART.padX });
  const goalText = svg('text', { class: 'wi-goal-text', x: CHART.w - CHART.padX, 'text-anchor': 'end' }, 'Goal');
  const dots = svg('g', {});
  const ghost = svg('circle', { class: 'wi-ghost', r: '6' });
  const chart = svg(
    'svg',
    { class: 'wi-chart', viewBox: `0 0 ${CHART.w} ${CHART.h}`, 'aria-hidden': 'true' },
    goalLine,
    goalText,
    line,
    link,
    dots,
    ghost,
  );
  const caption = h('span', {});
  const goalNote = h('span', {});
  const node = h('div', { class: 'wi-trend' }, chart, h('div', { class: 'wi-trend-foot' }, caption, goalNote));

  let series = [];
  let dotNodes = [];
  let path = line;
  // The scale is fixed when the day is picked, with room either side, so the
  // live point visibly moves with the tape; it widens only if the point leaves.
  let range = { lo: 0, hi: 1 };

  const setDate = (iso) => {
    series = [
      ...items.filter((item) => item.log_date !== iso).map((item) => ({ date: item.log_date, value: toDisplayWeight(item.weight_kg) })),
      { date: iso, ghost: true },
    ]
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
      .slice(-TREND_POINTS);
    const real = series.filter((p) => !p.ghost);
    // New nodes each time, so the line draws itself in again for the new day.
    const fresh = path.cloneNode(false);
    path.replaceWith(fresh);
    dotNodes = real.map((_, i) => svg('circle', { class: 'wi-dot', r: '3', style: `--i:${i}` }));
    dots.replaceChildren(...dotNodes);
    ghost.style.display = series.some((p) => p.ghost) ? '' : 'none';
    caption.textContent = real.length === 1 ? 'Your last weigh-in' : `Last ${real.length} weigh-ins`;
    return fresh;
  };

  const fitRange = (value) => {
    const values = series.filter((p) => !p.ghost).map((p) => p.value);
    let lo = Math.min(...values, value);
    let hi = Math.max(...values, value);
    const span = Math.max(hi - lo, 1);
    // The goal joins the scale only when it is near enough not to flatten the line.
    if (goal != null && goal >= lo - span * 0.6 && goal <= hi + span * 0.6) {
      lo = Math.min(lo, goal);
      hi = Math.max(hi, goal);
    }
    const room = Math.max(hi - lo, 1) * 0.35;
    range = { lo: lo - room, hi: hi + room };
  };

  const draw = (value) => {
    const edge = (range.hi - range.lo) * 0.04;
    const lo = Math.min(range.lo, value - edge);
    const hi = Math.max(range.hi, value + edge);
    const showGoal = goal != null && goal >= lo && goal <= hi;
    const x = (i) => (series.length < 2 ? CHART.w / 2 : CHART.padX + (i * (CHART.w - CHART.padX * 2)) / (series.length - 1));
    const y = (v) => CHART.padY + ((hi - v) / (hi - lo)) * (CHART.h - CHART.padY * 2);

    const at = series.map((p, i) => ({ x: x(i), y: y(p.ghost ? value : p.value), ghost: p.ghost }));
    const real = at.filter((p) => !p.ghost);
    // Broken where the new entry sits, so its dashed detour is the only line there.
    path.setAttribute('d', at.map((p, i) => (p.ghost ? '' : `${i && !at[i - 1].ghost ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)).join(' ').trim());
    real.forEach((p, i) => {
      dotNodes[i].setAttribute('cx', p.x.toFixed(1));
      dotNodes[i].setAttribute('cy', p.y.toFixed(1));
    });
    const gi = at.findIndex((p) => p.ghost);
    if (gi >= 0) {
      const g = at[gi];
      ghost.setAttribute('cx', g.x.toFixed(1));
      ghost.setAttribute('cy', g.y.toFixed(1));
      const before = at[gi - 1];
      const after = at[gi + 1];
      link.setAttribute(
        'd',
        [before ? `M${before.x.toFixed(1)} ${before.y.toFixed(1)} L${g.x.toFixed(1)} ${g.y.toFixed(1)}` : '', after ? `M${g.x.toFixed(1)} ${g.y.toFixed(1)} L${after.x.toFixed(1)} ${after.y.toFixed(1)}` : '']
          .join(' ')
          .trim(),
      );
    } else link.removeAttribute('d');

    goalLine.style.display = showGoal ? '' : 'none';
    goalText.style.display = showGoal ? '' : 'none';
    if (showGoal) {
      const gy = y(goal).toFixed(1);
      goalLine.setAttribute('y1', gy);
      goalLine.setAttribute('y2', gy);
      // Above the line, unless that would leave the chart.
      goalText.setAttribute('y', String(Number(gy) - 5 < 10 ? Number(gy) + 13 : Number(gy) - 5));
    }
    if (goal != null) {
      const left = Math.round(Math.abs(value - goal) * 10) / 10;
      goalNote.textContent = left < 0.05 ? 'At your goal' : `${left} ${weightUnit.get()} to goal`;
    }
  };

  return {
    node,
    setDate(iso, value) {
      path = setDate(iso);
      fitRange(value);
      draw(value);
    },
    draw,
  };
}

/**
 * Opens the weigh-in sheet. `weights` is GET /portal/weight's answer (items
 * oldest first, latest, goal_weight_kg) or null when it could not be loaded.
 */
export function openWeighIn({ weights, onSaved }) {
  const items = weights?.items ?? [];
  const latest = weights?.latest ?? null;
  const unit = weightUnit.get();
  const lb = unit === 'lb';
  const goal = weights?.goal_weight_kg ? Math.round(toDisplayWeight(weights.goal_weight_kg) * 10) / 10 : null;
  const tape = lb ? { min: 65, max: 550, step: 0.2, major: 5, mid: 0, labelEvery: 25 } : { min: 30, max: 250, step: 0.1, major: 10, mid: 5, labelEvery: 10 };
  const snap = (v) => Number((tape.min + Math.round((v - tape.min) / tape.step) * tape.step).toFixed(1));

  const now = today();
  const yesterday = addDays(now, -1);
  let logDate = now;
  const entryOn = (iso) => items.find((item) => item.log_date === iso) ?? (latest?.log_date === iso ? latest : null);
  const startKg = entryOn(now)?.weight_kg ?? latest?.weight_kg ?? (lb ? 155 / LB_PER_KG : 70);
  let value = snap(toDisplayWeight(startKg));

  /* Readout: the rolling figure, the change since the last weigh-in. */
  const figure = rollingNumber();
  const arrow = h('span', { class: 'wi-arrow' }, renderIcon('arrowUp', { size: 14, stroke: 2.4 }));
  const deltaText = h('span', {});
  const delta = h('span', { class: 'wi-delta' }, arrow, deltaText);

  const previousTo = (iso) => [...items].reverse().find((item) => item.log_date < iso) ?? null;
  const paintDelta = () => {
    const base = previousTo(logDate);
    if (!base) {
      delta.dataset.dir = 'flat';
      delta.dataset.tone = 'flat';
      deltaText.textContent = items.length ? 'Earliest weigh-in' : 'Your first weigh-in';
      return;
    }
    const from = toDisplayWeight(base.weight_kg);
    const diff = Math.round((value - from) * 10) / 10;
    if (Math.abs(diff) < 0.05) {
      delta.dataset.dir = 'flat';
      delta.dataset.tone = 'flat';
      deltaText.textContent = `Same as ${shortDate(base.log_date)}`;
      return;
    }
    delta.dataset.dir = diff > 0 ? 'up' : 'down';
    // Green or amber only against a goal; without one a change is just a change.
    delta.dataset.tone = goal == null || Math.abs(goal - from) < 0.05 ? 'flat' : Math.sign(goal - from) === Math.sign(diff) ? 'good' : 'off';
    deltaText.textContent = `${diff > 0 ? '+' : '−'}${Math.abs(diff)} ${unit} since ${shortDate(base.log_date)}`;
  };

  const trend = items.length ? trendPreview({ items, goal }) : null;

  let tapeScroller = null;
  const update = (v) => {
    value = v;
    figure.set(v.toFixed(1));
    tapeScroller?.setAttribute('aria-valuetext', `${v.toFixed(1)} ${unit}`);
    paintDelta();
    trend?.draw(v);
  };

  const r = ruler({ ...tape, value, onChange: update });
  tapeScroller = r.node.querySelector('.ds-ruler-scroll');
  tapeScroller.setAttribute('aria-label', `Weight in ${unit}`);
  tapeScroller.setAttribute('aria-valuetext', `${value.toFixed(1)} ${unit}`);

  const stepBtn = (icon, by, label) =>
    h('button', { type: 'button', class: 'ds-readout-btn', 'aria-label': label, onclick: () => r.nudge(by) }, renderIcon(icon, { size: 18, stroke: 2.4 }));

  const readout = h(
    'div',
    { class: 'wi-readout' },
    stepBtn('minus', -1, `${tape.step} ${unit} less`),
    h('div', { class: 'wi-value' }, h('div', { class: 'wi-number' }, figure.node, h('span', { class: 'wi-unit' }, unit)), delta),
    stepBtn('plus', 1, `${tape.step} ${unit} more`),
  );

  /* Day: today by default; Earlier opens the calendar. */
  const note = h('p', { class: 'wi-note' });
  const paintNote = () => {
    const existing = entryOn(logDate);
    const when = logDate === now ? 'today' : logDate === yesterday ? 'yesterday' : `on ${shortDate(logDate)}`;
    note.textContent = existing
      ? `Replaces the ${weightLabel(existing.weight_kg)} logged ${when}.`
      : 'Weigh in at the same time each day, ideally first thing in the morning.';
  };
  const setDay = (iso) => {
    logDate = iso;
    paintNote();
    paintDelta();
    trend?.setDate(iso, value);
  };
  const dateIn = dateField({ value: addDays(now, -2), class: 'portal-date', max: now, onchange: () => dateIn.value && setDay(dateIn.value) });
  const dateRow = h('div', { class: 'wi-date', hidden: true }, h('span', {}, 'Date'), dateIn);
  const days = daySwitch('today', (key) => {
    dateRow.hidden = key !== 'earlier';
    setDay(key === 'today' ? now : key === 'yesterday' ? yesterday : dateIn.value || addDays(now, -2));
  });

  const save = h('button', { class: 'btn primary block wi-save', type: 'button' }, 'Save weigh-in');
  save.addEventListener('click', async () => {
    const kg = lb ? Math.round((value / LB_PER_KG) * 100) / 100 : value;
    save.disabled = true;
    try {
      await api.portal.logWeight({ weight_kg: kg, log_date: logDate });
    } catch (err) {
      toast(err.message || 'Could not save that', 'error');
      save.disabled = false;
      return;
    }
    sound.playSaved();
    save.classList.add('is-done');
    save.replaceChildren(renderIcon('check', { size: 18, stroke: 2.6 }), 'Saved');
    // Long enough to see the tick land, then back to the tab.
    setTimeout(async () => {
      closeModal();
      toast('Weigh-in saved');
      await onSaved();
    }, reducedMotion() ? 0 : 700);
  });

  openModal({
    title: 'Log weight',
    className: 'wi-sheet',
    autofocus: false,
    body: h('div', { class: 'wi' }, readout, r.node, trend?.node, days, dateRow, note, save),
  });

  // Digits start at zero and roll up to the weight, like a scale waking up.
  figure.set(value.toFixed(1).replace(/\d/g, '0'));
  paintDelta();
  paintNote();
  trend?.setDate(logDate, value);
  if (reducedMotion()) figure.set(value.toFixed(1));
  else requestAnimationFrame(() => requestAnimationFrame(() => figure.set(value.toFixed(1))));
}
