import { addDays, h, renderIcon, today } from '../ui.js';
import { artIcon } from '../artIcons.js';
import { muscleQuest } from './muscleQuest.js';
import { BODY_H, BODY_W, bodyFigure, musclesWorked } from '../bodyMap.js';

/**
 * The building blocks of the member's Workout tab, one function per card. They
 * draw what they are given and report taps through callbacks: the fetching,
 * the plan actions and the session logger all stay in portal.js, which also
 * hands over its unit formatting as `fmt` ({ weight, volume }).
 */

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const words = (group) => {
  const text = String(group ?? '').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const parseDate = (iso) => new Date(`${iso}T00:00:00`);
const dayMonth = (iso) => parseDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The Monday of a date's week. */
const weekStartOf = (iso) => addDays(iso, -((parseDate(iso).getDay() + 6) % 7));

/** "1h 19m", "45m": long enough to compare, short enough for a row. */
function shortDuration(seconds) {
  const minutes = Math.max(0, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes}m`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)}h ${rest}m` : `${Math.floor(minutes / 60)}h`;
}

/** A day name that may wrap after its slashes: "Shoulder/Forearms" would
 * otherwise be one long word, broken anywhere. */
const breakable = (name) => name.split(/(?<=[/&+])/).flatMap((part, i) => (i ? [h('wbr'), part] : [part]));

/** A section title with an optional link, in the tab's own type. */
export function workoutSection(title, linkLabel, onLink) {
  return h(
    'div',
    { class: 'wo-head' },
    h('h3', {}, title),
    linkLabel
      ? h('button', { class: 'wo-link', type: 'button', onclick: onLink }, linkLabel, renderIcon('chevronRight', { size: 15, stroke: 2.4 }))
      : null,
  );
}

/** A small pill switch; `onPick` runs only when the choice changes. */
function segment(options, current, onPick, label) {
  let picked = current;
  const buttons = options.map((option) =>
    h(
      'button',
      {
        type: 'button',
        class: option.key === picked ? 'active' : '',
        'aria-pressed': String(option.key === picked),
        onclick: () => {
          if (option.key === picked) return;
          picked = option.key;
          buttons.forEach((button, i) => {
            button.classList.toggle('active', options[i].key === picked);
            button.setAttribute('aria-pressed', String(options[i].key === picked));
          });
          onPick(picked);
        },
      },
      option.label,
    ),
  );
  return h('div', { class: 'wo-seg', role: 'group', 'aria-label': label }, ...buttons);
}

/* ------------------------------------------------------------------ header */

/**
 * The tab's title, and under it the switch between its views (Today, Progress,
 * History) when there is more than one. The pair stays pinned while the view
 * scrolls, so another view is always one tap away.
 *
 *   views    [{ key, label }], or none for a single-view tab
 *   current  the key shown now
 *   onView   runs with the key picked
 */
export function workoutHeader({ views = null, current, onView } = {}) {
  return h(
    'header',
    { class: `wo-top pin-top${views ? ' has-views' : ''}` },
    h(
      'div',
      { class: 'wo-top-title' },
      h('p', {}, new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })),
      h('h1', {}, 'Workout'),
    ),
    views ? segment(views, current, onView, 'Workout view') : null,
  );
}

/* --------------------------------------------------------------- this week */

/** Weeks in a row with a workout, up to now. A week still in progress with
 * nothing logged yet doesn't break the run. */
function weekStreak(logs) {
  const weeks = new Set(logs.map((log) => weekStartOf(log.log_date)));
  let week = weekStartOf(today());
  if (!weeks.has(week)) week = addDays(week, -7);
  let run = 0;
  while (weeks.has(week)) {
    run += 1;
    week = addDays(week, -7);
  }
  return run;
}

/** Monday to Sunday with the trained days filled in; a filled day opens what
 * was logged on it. `goal` is the plan's days a week, when there is a plan.
 * `streak` is the server's weekly streak (src/consistency.js: check-ins count,
 * freezes bridge a missed week); without one it is counted from these logs. */
export function weekCard({ logs, goal, onOpenDay, streak: serverStreak }) {
  const now = today();
  const monday = weekStartOf(now);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const byDay = new Map(days.map((day) => [day, logs.filter((log) => log.log_date === day)]));
  const done = days.reduce((sum, day) => sum + byDay.get(day).length, 0);
  const streak = Number.isFinite(serverStreak) ? serverStreak : weekStreak(logs);

  let line = plural(done, 'workout');
  if (goal) line = done >= goal ? `Goal reached · ${plural(done, 'workout')}` : `${done} of ${plural(goal, 'workout')}`;

  return h(
    'section',
    { class: 'wo-card wo-week', 'aria-label': 'This week' },
    h(
      'div',
      { class: 'wo-week-head' },
      h('div', {}, h('small', {}, 'This week'), h('strong', {}, line)),
      streak > 1 ? h('span', { class: 'wo-streak' }, artIcon('flame', { size: 18 }), `${streak}-week streak`) : null,
    ),
    h(
      'div',
      { class: 'wo-week-days' },
      ...days.map((day) => {
        const entries = byDay.get(day);
        const state = entries.length ? ' is-done' : day > now ? ' is-future' : '';
        const name = parseDate(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
        return h(
          'button',
          {
            class: `wo-day${state}${day === now ? ' is-today' : ''}`,
            type: 'button',
            disabled: !entries.length,
            'aria-label': `${name}: ${entries.length ? entries.map((e) => e.workout_name).join(', ') : 'no workout'}`,
            onclick: () => onOpenDay(entries),
          },
          h('small', {}, parseDate(day).toLocaleDateString('en-GB', { weekday: 'narrow' })),
          h('span', {}, entries.length ? renderIcon('check', { size: 16, stroke: 3 }) : String(parseDate(day).getDate())),
        );
      }),
    ),
    goal
      ? h('div', { class: 'wo-week-bar', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.min(100, (done / goal) * 100)}%` }))
      : null,
  );
}

/* ----------------------------------------------------------- today's workout */

const EXERCISES_SHOWN = 4;

/** What a day's session usually takes: the member's own average on it, else
 * worked out from its sets and rests. */
function estimateMinutes(day, logs) {
  const own = logs.filter((log) => log.day_id === day.id && log.duration_seconds >= 600 && log.duration_seconds <= 3 * 3600).slice(0, 5);
  if (own.length) return Math.round(own.reduce((sum, log) => sum + log.duration_seconds, 0) / own.length / 60);
  const seconds = day.exercises.reduce((sum, e) => sum + (e.target_sets || 0) * (45 + (e.rest_seconds ?? 60)), 0);
  return Math.max(5, Math.round(seconds / 300) * 5);
}

function lastTrainedLabel(day, logs) {
  const last = logs.find((log) => log.day_id === day.id);
  if (!last) return null;
  const ago = Math.round((parseDate(today()) - parseDate(last.log_date)) / 86400000);
  if (ago <= 0) return 'Trained today';
  if (ago === 1) return 'Last trained yesterday';
  return ago < 14 ? `Last trained ${ago} days ago` : `Last trained ${dayMonth(last.log_date)}`;
}

/** Front and back figures with the day's muscles lit. Always drawn for the
 * hero's dark panel, whichever mode the app is in. */
function heroFigure(groups, accent) {
  const gap = 14;
  const colors = { skin: '#34383f', muscle: '#474c55', accent, line: '#16181c' };
  const lit = musclesWorked(groups);
  const wrap = h('div', { class: 'wo-hero-figure', 'aria-hidden': 'true' });
  wrap.innerHTML =
    `<svg viewBox="30 0 ${BODY_W * 2 + gap - 60} ${BODY_H}">` +
    bodyFigure('front', lit, { colors }) +
    bodyFigure('back', lit, { x: BODY_W + gap, colors }) +
    '</svg>';
  return wrap;
}

/**
 * The plan's days as one card: a tab per day (the next one up first picked),
 * the day's muscles and numbers, its exercises and Start. Tapping a tab or
 * swiping the panel changes the day in place.
 *
 *   thumb(exercise)    its picture, as portal.js draws it
 *   lastSet(exercise)  "60 kg × 10" from last time, or null
 */
export function planCard({ plan, sourceLabel, todayId, logs, accent, thumb, lastSet, onStart, onSwitch, onExercise }) {
  const { days } = plan;
  const weekStart = weekStartOf(today());
  const doneThisWeek = new Set(logs.filter((log) => log.log_date >= weekStart).map((log) => log.day_id));
  let index = Math.max(0, days.findIndex((day) => day.id === todayId));

  const stage = h('div', { class: 'wo-hero-stage' });
  const list = h('div', { class: 'wo-ex-list' });
  const tabs = days.map((day, i) =>
    h(
      'button',
      { class: 'wo-tab', type: 'button', onclick: () => show(i) },
      doneThisWeek.has(day.id) ? h('i', { class: 'wo-tab-done', title: 'Done this week' }, renderIcon('check', { size: 11, stroke: 3.2 })) : null,
      h('span', {}, day.day_name),
      day.id === todayId ? h('em', {}, 'Next') : null,
    ),
  );
  const strip = h('div', { class: 'wo-tabs', role: 'group', 'aria-label': 'Workout days' }, ...tabs);

  const exerciseRow = (exercise) => {
    const last = lastSet(exercise);
    return h(
      'button',
      { class: 'wo-ex', type: 'button', onclick: () => onExercise(exercise) },
      h('span', { class: 'wo-ex-art' }, thumb(exercise)),
      h(
        'span',
        { class: 'wo-ex-text' },
        h('strong', {}, exercise.exercise_name),
        h(
          'small',
          {},
          h('span', {}, words(exercise.muscle_group)),
          last ? h('span', {}, `Last ${last}`) : null,
        ),
      ),
      h('span', { class: 'wo-ex-target' }, h('strong', {}, `${exercise.target_sets} × ${exercise.target_reps}`)),
    );
  };

  function paintList(day) {
    const rows = day.exercises.map(exerciseRow);
    const extra = rows.slice(EXERCISES_SHOWN);
    // One leftover row is shorter than the button that would hide it.
    const collapse = extra.length > 1;
    if (collapse) extra.forEach((row) => (row.hidden = true));
    const label = h('span', {}, `Show all ${rows.length} exercises`);
    const more = collapse
      ? h(
          'button',
          {
            class: 'wo-more',
            type: 'button',
            'aria-expanded': 'false',
            onclick: () => {
              const open = more.getAttribute('aria-expanded') !== 'true';
              more.setAttribute('aria-expanded', String(open));
              label.textContent = open ? 'Show fewer' : `Show all ${rows.length} exercises`;
              extra.forEach((row) => (row.hidden = !open));
            },
          },
          label,
          renderIcon('chevronDown', { size: 16, stroke: 2.4 }),
        )
      : null;
    list.replaceChildren(...rows, ...(more ? [more] : []));
  }

  function show(next, { direction = Math.sign(next - index), scroll = true } = {}) {
    if (!days[next]) return;
    index = next;
    const day = days[index];
    const groups = [...new Set(day.exercises.map((e) => e.muscle_group))];
    const sets = day.exercises.reduce((sum, e) => sum + (e.target_sets || 0), 0);
    const last = lastTrainedLabel(day, logs);
    const stat = (value, label) => h('div', {}, h('strong', {}, value), h('span', {}, label));

    tabs.forEach((tab, i) => {
      tab.classList.toggle('active', i === index);
      tab.setAttribute('aria-pressed', String(i === index));
    });
    if (scroll) {
      const tab = tabs[index];
      strip.scrollTo?.({ left: tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }

    const slide = direction > 0 ? ' from-right' : direction < 0 ? ' from-left' : '';
    stage.replaceChildren(
      h(
        'div',
        { class: `wo-hero-slide${slide}` },
        heroFigure(groups, accent),
        h(
          'div',
          { class: 'wo-hero-text' },
          h('p', { class: 'wo-hero-kicker' }, `${day.id === todayId ? 'Up next · ' : ''}Day ${index + 1} of ${days.length}`),
          h('h2', {}, ...breakable(day.day_name)),
          h('p', { class: 'wo-hero-muscles' }, groups.slice(0, 4).map(words).join(', ') + (groups.length > 4 ? ` +${groups.length - 4}` : '')),
          last ? h('p', { class: 'wo-hero-last' }, last) : null,
        ),
        day.notes ? h('p', { class: 'wo-hero-note' }, day.notes) : null,
        h(
          'div',
          { class: 'wo-hero-stats' },
          stat(String(day.exercises.length), day.exercises.length === 1 ? 'exercise' : 'exercises'),
          stat(String(sets), sets === 1 ? 'set' : 'sets'),
          stat(`~${estimateMinutes(day, logs)}`, 'min'),
        ),
      ),
    );
    paintList(day);
  }

  // Swipe across the panel to change the day, like its tabs. A mostly vertical
  // drag is the page scrolling, so it is left alone.
  let start = null;
  stage.addEventListener('touchstart', (event) => {
    const [touch] = event.touches;
    start = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
  }, { passive: true });
  stage.addEventListener('touchend', (event) => {
    if (!start) return;
    const [touch] = event.changedTouches;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    start = null;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.5) show(index + (dx < 0 ? 1 : -1));
  }, { passive: true });

  show(index, { direction: 0, scroll: false });
  // The strip has no width until it is on the page.
  requestAnimationFrame(() => {
    const tab = tabs[index];
    strip.scrollLeft = tab.offsetLeft - (strip.clientWidth - tab.offsetWidth) / 2;
  });

  return h(
    'section',
    { class: 'wo-plan', 'aria-label': 'Your workout plan' },
    days.length > 1 ? strip : null,
    h(
      'div',
      { class: 'wo-card wo-plan-card' },
      h(
        'div',
        { class: 'wo-hero' },
        h(
          'button',
          { class: 'wo-hero-plan', type: 'button', 'aria-label': `${plan.name}, ${sourceLabel}. Change plan`, onclick: onSwitch },
          h('span', {}, h('strong', {}, plan.name), h('small', {}, sourceLabel)),
          renderIcon('chevronRight', { size: 16, stroke: 2.4 }),
        ),
        stage,
        h(
          'button',
          { class: 'btn primary wo-start', type: 'button', onclick: () => onStart(days[index]) },
          renderIcon('play', { size: 17 }),
          h('span', {}, 'Start workout'),
        ),
      ),
      list,
    ),
  );
}

/* ------------------------------------------------------ secondary actions */

/** The quieter ways into a session under today's plan (an empty workout, the
 * member's plans): plain buttons, so Start stays the one accent on the view.
 * `actions`: { icon, label, onClick }, falsy entries skipped. */
export function secondaryActions(actions) {
  return h(
    'div',
    { class: 'wo-actions' },
    ...actions.filter(Boolean).map((action) =>
      h('button', { type: 'button', onclick: action.onClick }, renderIcon(action.icon, { size: 18, stroke: 2.2 }), h('span', {}, action.label)),
    ),
  );
}

/** A whole-width row into another screen: icon, a title and a line about it. */
export function linkRow({ icon, title, sub, onClick }) {
  return h(
    'button',
    { class: 'wo-card wo-row', type: 'button', onclick: onClick },
    h('span', { class: 'wo-row-icon' }, artIcon(icon, { size: 30 })),
    h('span', { class: 'wo-row-text' }, h('strong', {}, title), sub ? h('small', {}, sub) : null),
    h('span', { class: 'wo-chev' }, renderIcon('chevronRight', { size: 17, stroke: 2.2 })),
  );
}

/* ----------------------------------------------------------------- progress */

const CHART_WEEKS = 8;

/** Eight weeks of training as bars, one measure at a time. Tapping a bar reads
 * that week's number and how it compares with the week before. */
export function progressCard({ logs, lifetime, records, fmt, onMore }) {
  const now = today();
  const thisWeek = weekStartOf(now);
  const starts = Array.from({ length: CHART_WEEKS }, (_, i) => addDays(thisWeek, -7 * (CHART_WEEKS - 1 - i)));
  const sum = (from, to, field) =>
    logs.reduce((total, log) => (log.log_date >= from && log.log_date <= to ? total + (field ? Number(log[field]) || 0 : 1) : total), 0);

  const METRICS = {
    volume: { label: 'Volume', field: 'total_volume_kg', show: fmt.volume },
    time: { label: 'Time', field: 'duration_seconds', show: shortDuration },
    sets: { label: 'Sets', field: 'total_sets', show: (n) => plural(n, 'set') },
    workouts: { label: 'Workouts', field: null, show: (n) => plural(n, 'workout') },
  };
  let metric = 'volume';
  let selected = CHART_WEEKS - 1;

  const value = h('strong', { class: 'wo-chart-value' });
  const when = h('span', { class: 'wo-chart-when' });
  const delta = h('span', { class: 'wo-delta' });
  const bars = starts.map((start, i) =>
    h('button', { class: 'wo-bar', type: 'button', onclick: () => pick(i) }, h('span', { class: 'wo-bar-track' }, h('i')), h('small', {}, '')),
  );
  const weekLabel = (i) =>
    i === CHART_WEEKS - 1 ? 'This week' : i === CHART_WEEKS - 2 ? 'Last week' : `${dayMonth(starts[i])} – ${dayMonth(addDays(starts[i], 6))}`;

  function paintHeadline() {
    const { field, show } = METRICS[metric];
    const start = starts[selected];
    const current = selected === CHART_WEEKS - 1;
    const total = sum(start, addDays(start, 6), field);
    // A week still running is held against the same days of the last one.
    const before = sum(addDays(start, -7), current ? addDays(now, -7) : addDays(start, -1), field);
    value.textContent = show(total);
    when.textContent = weekLabel(selected);
    const diff = before ? Math.round(((total - before) / before) * 100) : null;
    delta.hidden = diff === null;
    if (diff !== null) {
      delta.className = `wo-delta ${diff > 0 ? 'is-up' : diff < 0 ? 'is-down' : ''}`;
      delta.replaceChildren(
        ...(diff ? [renderIcon(diff > 0 ? 'trendUp' : 'trendDown', { size: 13, stroke: 2.6 })] : []),
        `${diff > 0 ? '+' : ''}${diff}% ${current ? 'vs this point last week' : 'vs week before'}`,
      );
    }
    bars.forEach((bar, i) => {
      bar.classList.toggle('active', i === selected);
      bar.setAttribute('aria-pressed', String(i === selected));
    });
  }

  function paintBars() {
    const { field, show } = METRICS[metric];
    const totals = starts.map((start) => sum(start, addDays(start, 6), field));
    const max = Math.max(...totals, 1);
    bars.forEach((bar, i) => {
      const text = `${weekLabel(i)}: ${show(totals[i])}`;
      bar.title = text;
      bar.setAttribute('aria-label', text);
      bar.classList.toggle('is-empty', !totals[i]);
      bar.querySelector('i').style.height = totals[i] ? `${Math.max(4, (totals[i] / max) * 100)}%` : '';
      // Every other week from now back: eight dates don't fit a phone.
      const distance = CHART_WEEKS - 1 - i;
      bar.querySelector('small').textContent = distance === 0 ? 'Now' : distance % 2 ? '' : dayMonth(starts[i]);
    });
  }

  function pick(i) {
    selected = i;
    paintHeadline();
  }

  const card = h(
    'section',
    { class: 'wo-card wo-progress' },
    segment(Object.entries(METRICS).map(([key, m]) => ({ key, label: m.label })), metric, (key) => {
      metric = key;
      paintBars();
      paintHeadline();
    }, 'Measure'),
    h('div', { class: 'wo-chart-head' }, h('div', {}, when, value), delta),
    h('div', { class: 'wo-chart' }, ...bars),
    h(
      'div',
      { class: 'wo-totals' },
      h('div', {}, h('strong', {}, lifetime.total_workouts.toLocaleString()), h('span', {}, 'total workouts')),
      h('div', {}, h('strong', {}, fmt.volume(lifetime.lifetime_volume_kg)), h('span', {}, 'total lifted')),
      h('div', {}, h('strong', {}, records.toLocaleString()), h('span', {}, 'records')),
    ),
  );
  paintBars();
  paintHeadline();

  // Grow from the baseline the first time it is scrolled into view.
  if ('IntersectionObserver' in window && !reducedMotion()) {
    card.classList.add('is-waiting');
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      card.classList.remove('is-waiting');
      observer.disconnect();
    }, { threshold: 0.3 });
    observer.observe(card);
  }

  return h('div', { class: 'wo-block' }, workoutSection('Week by week', 'Statistics', onMore), card);
}

/* ------------------------------------------------------------------ muscles */

/**
 * The muscles trained lately as a heat map, with the most trained beside it.
 * `load(range)` fetches a range's statistics; `figure(sets)` draws the body for
 * a { group: sets } map, or returns null when none of it is a drawn muscle.
 * `rankView()`, when given, adds a Ranks mode: the same body painted in each
 * muscle's rank tier (views/portalRanks.js rankMap). `rankLine`, when given,
 * heads the card: the athlete rank, a tap from the full ranks screen, so the
 * body's training and its ranks share one card.
 */
export function musclesCard({ stats, load, figure, onMore, onError, ranks, rankView = null, rankLine = null }) {
  const cache = new Map([['week', stats]]);
  const body = h('div', { class: 'wo-muscles-body' });

  let show3d = true;
  function paint(data) {
    const toggle = h('button', {
      type: 'button', class: 'mq-switch',
      onclick: () => {
        show3d = !show3d;
        paint(data);
        body.querySelector('.mq-switch').focus({ preventScroll: true });
      },
    }, show3d ? 'View list' : 'View 3D');
    if (show3d) {
      body.replaceChildren(muscleQuest(data.muscles, ranks, toggle));
      return;
    }
    paintList(data);
    body.prepend(toggle);
  }

  function paintList(data) {
    const trained = data.muscles.filter((m) => m.sets);
    const drawing = figure(Object.fromEntries(trained.map((m) => [m.group, m.sets])));
    if (!trained.length || !drawing) {
      body.replaceChildren(
        h('div', { class: 'wo-muscles-empty' }, figure({}, { blank: true }), h('p', {}, 'Nothing trained yet in this period. Your muscles light up here as you log sets.')),
      );
      return;
    }
    const top = trained.slice(0, 5);
    body.replaceChildren(
      drawing,
      h(
        'div',
        { class: 'wo-muscles-list' },
        ...top.map((m) =>
          h(
            'div',
            { class: 'wo-muscle' },
            h('span', {}, words(m.group)),
            h('strong', {}, plural(m.sets, 'set')),
            h('i', {}, h('b', { style: `width:${(m.sets / top[0].sets) * 100}%` })),
          ),
        ),
        trained.length > top.length ? h('small', {}, `+${plural(trained.length - top.length, 'more muscle')}`) : null,
      ),
    );
  }

  let wanted = 'week';
  async function pick(range) {
    wanted = range;
    if (range === 'ranks') {
      body.classList.remove('is-loading');
      body.replaceChildren(rankView());
      return;
    }
    body.classList.add('is-loading');
    try {
      if (!cache.has(range)) cache.set(range, await load(range));
      if (wanted === range) paint(cache.get(range));
    } catch (err) {
      onError(err);
    } finally {
      if (wanted === range) body.classList.remove('is-loading');
    }
  }
  paint(stats);

  return h(
    'div',
    { class: 'wo-block' },
    workoutSection(rankLine ? 'Your body' : 'Muscles trained', 'Heat map', onMore),
    h(
      'section',
      { class: 'wo-card wo-muscles' },
      rankLine,
      segment(
        [
          { key: 'week', label: '7 days' },
          { key: 'month', label: '30 days' },
          { key: '3months', label: '3 months' },
          rankView ? { key: 'ranks', label: 'Ranks' } : null,
        ].filter(Boolean),
        'week',
        pick,
        'Body map',
      ),
      body,
    ),
  );
}

/* -------------------------------------------------------------------- plans */

/** `plans`: { icon, title, sub, active, onUse, onMenu }. `grid` lays the tiles
 * out in rows, for a screen of their own, instead of one sideways rail. */
export function plansRail({ plans, onCreate, footer, grid = false }) {
  return h(
    'div',
    { class: 'wo-block' },
    workoutSection('My plans', plans.length ? 'New plan' : null, onCreate),
    h(
      'div',
      { class: `wo-rail${grid ? ' is-grid' : ''}` },
      ...plans.map((plan) =>
        h(
          'article',
          { class: `wo-card wo-plan-tile${plan.active ? ' is-active' : ''}` },
          h(
            'div',
            { class: 'wo-plan-tile-top' },
            h('span', { class: 'wo-plan-tile-icon' }, artIcon(plan.icon, { size: 30 })),
            h('button', { class: 'wo-icon-btn', type: 'button', 'aria-label': `${plan.title} options`, onclick: plan.onMenu }, renderIcon('more', { size: 19 })),
          ),
          h('strong', {}, plan.title),
          h('small', {}, plan.sub),
          plan.active
            ? h('span', { class: 'wo-plan-state' }, renderIcon('check', { size: 15, stroke: 3 }), 'Active plan')
            : h('button', { class: 'wo-plan-use', type: 'button', onclick: plan.onUse }, 'Use this plan'),
        ),
      ),
      h(
        'button',
        { class: 'wo-plan-new', type: 'button', onclick: onCreate },
        h('span', {}, renderIcon('plus', { size: 22, stroke: 2.4 })),
        h('strong', {}, 'Build your own'),
        h('small', {}, 'Pick exercises, sets and rest'),
      ),
    ),
    footer,
  );
}

/* ------------------------------------------------------------------ records */

export function recordsRail({ records, fmt, thumb, onOpen, onAll }) {
  return h(
    'div',
    { class: 'wo-block' },
    workoutSection('Personal records', records.length > 1 ? `View all ${records.length}` : null, onAll),
    h(
      'div',
      { class: 'wo-rail' },
      ...records.slice(0, 8).map((pr) =>
        h(
          'button',
          { class: 'wo-card wo-pr', type: 'button', onclick: () => onOpen(pr) },
          h('span', { class: 'wo-pr-top' }, h('span', { class: 'wo-ex-art' }, thumb(pr)), h('span', { class: 'wo-pr-badge' }, artIcon('trophy', { size: 16 }), 'PR')),
          h('span', { class: 'wo-pr-name' }, pr.exercise_name),
          h('strong', {}, fmt.weight(pr.max_weight_kg), h('em', {}, ` × ${pr.max_reps}`)),
          h('small', {}, `Est. 1RM ${fmt.weight(pr.est_1rm_kg)}`),
        ),
      ),
    ),
  );
}

/* ------------------------------------------------------------------ history */

const HISTORY_FIRST = 5;
const HISTORY_STEP = 10;

/** Logged sessions by month, newest first, `first` of them before "Show more".
 * `title` heads the list; null leaves it to the view around it. */
export function historyList({ logs, fmt, onOpen, first = HISTORY_FIRST, title = 'Recent workouts' }) {
  const groups = h('div', { class: 'wo-history' });
  const more = h(
    'button',
    {
      class: 'wo-more is-standalone',
      type: 'button',
      onclick: () => {
        shown += Math.max(HISTORY_STEP, first);
        paint();
      },
    },
    'Show more workouts',
    renderIcon('chevronDown', { size: 16, stroke: 2.4 }),
  );
  let shown = first;

  const row = (log) => {
    const when = parseDate(log.log_date);
    const fact = (icon, text) => h('span', {}, renderIcon(icon, { size: 13, stroke: 2.2 }), text);
    return h(
      'button',
      { class: 'wo-log', type: 'button', onclick: () => onOpen(log) },
      h('span', { class: 'wo-log-date' }, h('small', {}, when.toLocaleDateString('en-GB', { weekday: 'short' })), h('strong', {}, String(when.getDate()))),
      h(
        'span',
        { class: 'wo-log-text' },
        h(
          'span',
          { class: 'wo-log-name' },
          h('strong', {}, log.workout_name),
          log.pr_count ? h('em', {}, artIcon('trophy', { size: 14 }), plural(log.pr_count, 'PR')) : null,
        ),
        h(
          'span',
          { class: 'wo-log-facts' },
          fact('timer', shortDuration(Math.max(60, log.duration_seconds))),
          fact('sets', plural(log.total_sets, 'set')),
          log.total_volume_kg > 0 ? fact('weight', fmt.volume(log.total_volume_kg)) : null,
        ),
      ),
      h('span', { class: 'wo-chev' }, renderIcon('chevronRight', { size: 17, stroke: 2.2 })),
    );
  };

  function paint() {
    const months = new Map();
    for (const log of logs.slice(0, shown)) {
      const key = log.log_date.slice(0, 7);
      months.set(key, [...(months.get(key) ?? []), log]);
    }
    groups.replaceChildren(
      ...[...months].map(([key, items]) =>
        h(
          'section',
          {},
          h('h4', {}, parseDate(`${key}-01`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })),
          h('div', { class: 'wo-card wo-log-card' }, ...items.map(row)),
        ),
      ),
    );
    more.hidden = shown >= logs.length;
  }
  paint();

  return h('div', { class: 'wo-block' }, title ? workoutSection(title) : null, groups, more);
}
