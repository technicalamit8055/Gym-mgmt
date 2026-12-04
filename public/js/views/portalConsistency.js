import { api } from '../api.js';
import { artIcon } from '../artIcons.js';
import * as sound from '../sound.js';
import { clear, h, openModal, renderIcon, svg, toast } from '../ui.js';

/**
 * The member's consistency identity in the app: the weekly streak card on
 * Home, the Consistency sheet (streak freezes, weekly goal, milestone rings,
 * the last twelve weeks) and the celebration that fires when their pass or
 * fingerprint is scanned at the gym door.
 *
 * Every number comes from the server (src/consistency.js), which is the one
 * place the rules live; this file only draws them.
 */

const REASONS = {
  travel: { label: 'Travelling', icon: 'mapPin' },
  illness: { label: 'Unwell', icon: 'heartPulse' },
  injury: { label: 'Injured', icon: 'alert' },
  other: { label: 'Something else', icon: 'calendar' },
};
const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isoToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const weekLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** A plain progress ring; `cls` tints it through CSS. */
function ring(pct, { size = 64, stroke = 6, cls = '' } = {}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, pct));
  return svg(
    'svg',
    { class: `cs-ring ${cls}`, viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
    svg('circle', { class: 'cs-ring-track', cx: size / 2, cy: size / 2, r, 'stroke-width': stroke, fill: 'none' }),
    svg('circle', {
      class: 'cs-ring-fill',
      cx: size / 2,
      cy: size / 2,
      r,
      'stroke-width': stroke,
      fill: 'none',
      'stroke-linecap': 'round',
      'stroke-dasharray': c.toFixed(2),
      'stroke-dashoffset': (c * (1 - clamped)).toFixed(2),
      transform: `rotate(-90 ${size / 2} ${size / 2})`,
    }),
  );
}

/** Monday to Sunday, trained days filled. */
function dayDots(week) {
  const now = isoToday();
  return h(
    'div',
    { class: 'cs-days', role: 'img', 'aria-label': `${week.done} of ${week.goal} training days this week` },
    ...week.days.map((day, i) =>
      h(
        'span',
        { class: `cs-day${day.trained ? ' is-done' : ''}${day.date === now ? ' is-today' : ''}${day.date > now ? ' is-future' : ''}` },
        day.trained ? renderIcon('check', { size: 14, stroke: 3 }) : WEEKDAYS[i],
      ),
    ),
  );
}

/** The freezes held, as snowflakes: lit for each one in hand. */
function freezeTokens(freezes, { size = 16 } = {}) {
  return h(
    'span',
    { class: 'cs-tokens', title: `${plural(freezes.available, 'streak freeze')} available`, 'aria-label': `${plural(freezes.available, 'streak freeze')} available` },
    ...Array.from({ length: freezes.max }, (_, i) =>
      h('span', { class: `cs-token${i < freezes.available ? ' is-on' : ''}` }, renderIcon('snowflake', { size, stroke: 2 })),
    ),
  );
}

function weekLine(week) {
  if (week.status === 'hit') return week.done > week.goal ? `Goal reached · ${week.done} of ${week.goal}, bonus day!` : `Goal reached · ${week.done} of ${week.goal}`;
  if (week.status === 'frozen') return `Week frozen · ${REASONS[week.freeze_reason]?.label ?? 'Paused'}`;
  const left = week.goal - week.done;
  return `${week.done} of ${week.goal} this week · ${left} more in ${plural(week.days_left, 'day')}`;
}

/* ── Home card ────────────────────────────────────────────────────────── */

/** Home's streak card: weeks in a row, this week's days, freezes in hand and
 * the next milestone ring. Opens the Consistency sheet. */
export function consistencyCard(c, onOpen) {
  if (!c) return null;
  const next = c.milestones.next;
  return h(
    'div',
    { class: 'portal-section' },
    h(
      'button',
      { class: 'portal-focus-card cs-card', type: 'button', onclick: onOpen, 'aria-label': 'Open your consistency' },
      h(
        'div',
        { class: 'cs-card-head' },
        h('div', { class: `cs-flame${c.streak_weeks ? '' : ' is-cold'}` }, artIcon('flame', { size: 36 })),
        h(
          'div',
          { class: 'cs-card-title' },
          c.streak_weeks
            ? h('strong', {}, `${c.streak_weeks}-week streak`)
            : h('strong', {}, c.week.status === 'hit' ? 'Streak started!' : 'Start your streak'),
          h('small', {}, weekLine(c.week)),
        ),
        freezeTokens(c.freezes),
      ),
      dayDots(c.week),
      next
        ? h(
            'div',
            { class: 'cs-card-next' },
            h('div', { class: 'cs-mini-ring' }, ring(next.progress, { size: 30, stroke: 4, cls: 'is-next' })),
            h('span', {}, `Workout #${c.milestones.total}`, h('span', { class: 'muted' }, ` · ${next.left} to your ${next.at} ring`)),
            renderIcon('chevronRight', { size: 16, class: 'cs-card-go' }),
          )
        : h('div', { class: 'cs-card-next' }, artIcon('trophy', { size: 26 }), h('span', {}, `${c.milestones.total} workouts. Every ring closed!`)),
    ),
  );
}

/* ── Consistency sheet ────────────────────────────────────────────────── */

export function openConsistencySheet(initial, { onChange } = {}) {
  let c = initial;
  let picking = false;
  let busy = false;
  const body = h('div', { class: 'cs-sheet' });

  async function act(call, done) {
    if (busy) return;
    busy = true;
    try {
      const res = await call();
      c = res.consistency;
      picking = false;
      onChange?.(c);
      if (done) toast(done);
    } catch (err) {
      toast(err.message || 'Could not save that', 'error');
    } finally {
      busy = false;
      paint();
    }
  }

  const hero = () =>
    h(
      'div',
      { class: 'cs-hero' },
      h('div', { class: `cs-hero-flame${c.streak_weeks ? '' : ' is-cold'}` }, artIcon('flame', { size: 64 })),
      h('div', { class: 'cs-hero-num' }, String(c.streak_weeks)),
      h('div', { class: 'cs-hero-label' }, `week${c.streak_weeks === 1 ? '' : 's'} in a row`),
      h(
        'div',
        { class: 'cs-hero-stats' },
        h('span', {}, h('strong', {}, String(c.best_streak_weeks)), ' best'),
        h('span', {}, h('strong', {}, String(c.milestones.total)), ' workouts'),
        h('span', {}, h('strong', {}, String(c.freezes.used)), ` week${c.freezes.used === 1 ? '' : 's'} saved`),
      ),
    );

  const weekSection = () =>
    h(
      'section',
      { class: 'cs-section' },
      h('h3', {}, 'This week'),
      dayDots(c.week),
      h('p', { class: 'cs-week-line' }, weekLine(c.week)),
      h(
        'div',
        { class: 'cs-goal' },
        h('div', {}, h('strong', {}, 'Weekly goal'), h('small', { class: 'muted' }, 'Rest days never break a streak, only a missed week.')),
        h(
          'div',
          { class: 'cs-stepper' },
          h(
            'button',
            { type: 'button', 'aria-label': 'Fewer days', disabled: c.goal <= 1 || busy, onclick: () => act(() => api.portal.setWeeklyGoal(c.goal - 1)) },
            renderIcon('minus', { size: 16, stroke: 2.5 }),
          ),
          h('span', {}, h('strong', {}, String(c.goal)), ` day${c.goal === 1 ? '' : 's'}`),
          h(
            'button',
            { type: 'button', 'aria-label': 'More days', disabled: c.goal >= 7 || busy, onclick: () => act(() => api.portal.setWeeklyGoal(c.goal + 1)) },
            renderIcon('plus', { size: 16, stroke: 2.5 }),
          ),
        ),
      ),
    );

  function freezeAction() {
    const { week, freezes } = c;
    if (week.status === 'frozen') {
      const reason = REASONS[week.freeze_reason] ?? REASONS.other;
      return h(
        'div',
        { class: 'cs-frozen' },
        h('span', { class: 'cs-frozen-badge' }, renderIcon('snowflake', { size: 18, stroke: 2 })),
        h('div', {}, h('strong', {}, 'This week is frozen'), h('small', {}, `${reason.label}. Your streak is safe. Train anyway and the freeze comes back.`)),
        h('button', { class: 'btn sm', type: 'button', disabled: busy, onclick: () => act(() => api.portal.unfreezeWeek(), 'Freeze handed back') }, 'Undo'),
      );
    }
    if (picking) {
      return h(
        'div',
        { class: 'cs-reasons' },
        h('p', {}, 'Why are you taking this week off?'),
        h(
          'div',
          { class: 'cs-reason-grid' },
          ...Object.entries(REASONS).map(([key, r]) =>
            h(
              'button',
              { class: 'cs-reason', type: 'button', disabled: busy, onclick: () => act(() => api.portal.freezeWeek(key), 'Week frozen. Your streak is safe ❄️') },
              artIcon(r.icon, { size: 26 }),
              h('span', {}, r.label),
            ),
          ),
        ),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { picking = false; paint(); } }, 'Cancel'),
      );
    }
    if (freezes.can_freeze) {
      return h(
        'button',
        { class: 'btn block cs-freeze-btn', type: 'button', onclick: () => { picking = true; paint(); } },
        renderIcon('snowflake', { size: 16, stroke: 2 }),
        ' Freeze this week',
      );
    }
    const why = week.status === 'hit'
      ? 'This week’s goal is done, so there’s nothing to freeze.'
      : c.streak_weeks === 0
        ? 'Hit your goal this week to start a streak worth protecting.'
        : 'No freezes left. Keep hitting your goal to earn the next one.';
    return h('p', { class: 'cs-muted-note' }, why);
  }

  const freezeSection = () => {
    const { freezes } = c;
    const full = freezes.available >= freezes.max;
    return h(
      'section',
      { class: 'cs-section' },
      h('div', { class: 'cs-section-head' }, h('h3', {}, 'Streak freezes'), freezeTokens(freezes, { size: 18 })),
      h(
        'p',
        { class: 'muted cs-explain' },
        `Hit your goal ${freezes.every} weeks in a row to earn a freeze (you can hold ${freezes.max}). If you miss a week, a freeze covers it automatically. Going away or feeling ill? Freeze the week in advance.`,
      ),
      full
        ? h('p', { class: 'cs-muted-note' }, 'You’re holding the most freezes you can. Nice.')
        : h(
            'div',
            { class: 'cs-earn' },
            h(
              'div',
              { class: 'cs-earn-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': freezes.every, 'aria-valuenow': freezes.progress },
              ...Array.from({ length: freezes.every }, (_, i) => h('i', { class: i < freezes.progress ? 'is-on' : '' })),
            ),
            h('small', {}, `${freezes.progress} of ${freezes.every} weeks toward your next freeze`),
          ),
      freezeAction(),
    );
  };

  const ringsSection = () =>
    h(
      'section',
      { class: 'cs-section' },
      h('h3', {}, 'Milestone rings'),
      h(
        'div',
        { class: 'cs-rings' },
        ...c.milestones.rings.map((r) => {
          const reached = Boolean(r.reached_on);
          const isNext = c.milestones.next?.at === r.at;
          const pct = reached ? 1 : Math.min(1, c.milestones.total / r.at);
          return h(
            'div',
            { class: `cs-ring-badge${reached ? ' is-reached' : ''}${isNext ? ' is-next' : ''}` },
            h('div', { class: 'cs-ring-wrap' }, ring(pct, { size: 58, stroke: 6, cls: reached ? 'is-reached' : isNext ? 'is-next' : '' }), h('strong', {}, String(r.at))),
            h('small', {}, reached ? shortDate(r.reached_on) : isNext ? `${c.milestones.next.left} to go` : 'Locked'),
          );
        }),
      ),
    );

  const historySection = () => {
    if (!c.history.length) return null;
    const weeks = [...c.history].reverse();
    const label = { hit: 'Goal hit', frozen: 'Frozen', missed: 'Missed' };
    return h(
      'section',
      { class: 'cs-section' },
      h('h3', {}, 'Recent weeks'),
      h(
        'div',
        { class: 'cs-history' },
        ...weeks.map((w) =>
          h(
            'span',
            {
              class: `cs-week is-${w.status}`,
              title: `Week of ${weekLabel(w.start)}: ${label[w.status]} (${w.done} of ${w.goal})${w.source === 'auto' ? ', covered automatically' : ''}`,
            },
            w.status === 'frozen' ? renderIcon('snowflake', { size: 12, stroke: 2.4 }) : w.status === 'hit' ? renderIcon('check', { size: 12, stroke: 3 }) : null,
            w.earned_freeze ? h('i', { class: 'cs-week-earned', 'aria-hidden': 'true' }) : null,
          ),
        ),
      ),
      h(
        'div',
        { class: 'cs-legend' },
        h('span', {}, h('i', { class: 'is-hit' }), 'Goal hit'),
        h('span', {}, h('i', { class: 'is-frozen' }), 'Frozen'),
        h('span', {}, h('i', { class: 'is-missed' }), 'Missed'),
      ),
    );
  };

  function paint() {
    clear(body).append(hero(), weekSection(), freezeSection(), ringsSection(), historySection() ?? '');
  }

  paint();
  openModal({ title: 'Consistency', subtitle: 'Show up every week, not every day', className: 'cs-modal', body, autofocus: false });
  // The copy on Home may be minutes old; this one is now.
  api.portal
    .consistency()
    .then((res) => {
      c = res.consistency;
      onChange?.(c);
      paint();
    })
    .catch(() => {});
}

/* ── At the door ──────────────────────────────────────────────────────── */

const CELEBRATED_KEY = 'gymbook.portal.celebratedVisits';
const celebrated = new Set(
  (() => {
    try {
      return JSON.parse(sessionStorage.getItem(CELEBRATED_KEY) || '[]');
    } catch {
      return [];
    }
  })(),
);
function markCelebrated(id) {
  celebrated.add(id);
  try {
    sessionStorage.setItem(CELEBRATED_KEY, JSON.stringify([...celebrated].slice(-20)));
  } catch {
    // Storage blocked: the in-memory set still stops a double celebration.
  }
}

const CONFETTI_COLORS = ['#f97316', '#22c55e', '#3b82f6', '#f59e0b', '#ec4899', '#a855f7'];

function confettiLayer(pieces, delay = 0) {
  return h(
    'div',
    { class: 'cs-confetti', 'aria-hidden': 'true' },
    ...Array.from({ length: pieces }, (_, i) =>
      h('i', {
        style: [
          `--x:${Math.round(Math.random() * 100)}vw`,
          `--drift:${Math.round((Math.random() - 0.5) * 160)}px`,
          `--spin:${Math.round(360 + Math.random() * 720)}deg`,
          `--delay:${(delay + Math.random() * 0.5).toFixed(2)}s`,
          `--dur:${(2.2 + Math.random() * 1.6).toFixed(2)}s`,
          `--c:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]}`,
        ].join(';'),
      }),
    ),
  );
}

/**
 * The full-screen moment when the member's scan goes through at the door:
 * a chime and a buzz sized to the occasion, and a screen that says what it
 * meant. An ordinary day or a week's goal gets the streak screen (the count
 * rolls up, the week track fills to today); a 10th/25th/50th workout gets the
 * ring closing; a second scan the same day a plain "welcome back".
 *
 * The same visit can arrive twice, once by push and once by the Pass screen's
 * poll, so each visit celebrates once.
 */
export function celebrateCheckIn(celebration) {
  if (!celebration) return;
  const id = Number(celebration.visit_id) || null;
  if (id && celebrated.has(id)) return;
  if (id) markCelebrated(id);
  const level = celebration.level || 'visit';
  // A push from a server older than the streak screen carries no week track.
  if ((level === 'visit' || level === 'goal') && Array.isArray(celebration.week?.days)) {
    streakMoment(celebration, level);
    return;
  }
  sound.playCheckIn(level);

  const badge =
    level === 'milestone'
      ? h('div', { class: 'cs-cele-ring' }, ring(1, { size: 132, stroke: 12, cls: 'is-reached' }), h('strong', {}, String(celebration.milestone ?? celebration.workout_number ?? '')))
      : level === 'goal'
        ? h('div', { class: 'cs-cele-icon' }, artIcon('flame', { size: 104 }))
        : h('div', { class: 'cs-cele-icon' }, artIcon('checkCircle', { size: 96 }));

  const confetti = confettiLayer(level === 'return' ? 0 : level === 'milestone' ? 56 : 32);

  let timer;
  const overlay = h(
    'div',
    { class: `cs-celebrate level-${level}`, role: 'alertdialog', 'aria-live': 'assertive', 'aria-label': celebration.title || 'Checked in' },
    confetti,
    h(
      'div',
      { class: 'cs-cele-card' },
      badge,
      h('h2', {}, celebration.title || 'You’re in!'),
      celebration.body ? h('p', {}, celebration.body) : null,
      h('button', { class: 'btn primary block', type: 'button', onclick: () => close() }, level === 'milestone' ? 'Let’s go!' : 'Nice!'),
    ),
  );
  function close() {
    clearTimeout(timer);
    overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 250);
  }
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });
  document.body.append(overlay);
  timer = setTimeout(close, level === 'milestone' ? 9000 : 5500);
}

const TRACK_DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
/** Where a weekday sits on the week track: the middle of its column, in %. */
const trackAt = (i) => `${(((i + 0.5) / 7) * 100).toFixed(2)}%`;

/** What the streak screen says under the track. */
function streakLine(c, level) {
  const { week } = c;
  const streak = Number(c.streak_weeks) || 0;
  if (level === 'goal') {
    if (c.freeze_earned) return 'Week goal hit, and you earned a streak freeze for a week you can’t make it.';
    return streak > 1 ? `Week goal hit: ${week.done} of ${week.goal}. See you next week.` : 'Week goal hit. Your streak starts now.';
  }
  if (week.status === 'hit') return 'Bonus day. This week’s goal is already done.';
  const left = Math.max(0, week.goal - week.done);
  return `${plural(left, 'more day')} this week ${streak ? `makes it ${streak + 1} weeks in a row` : 'starts your streak'}.`;
}

/**
 * The streak screen at the door: the flame lights, the count rolls up by one
 * (this week's days on an ordinary visit, weeks in a row when this visit hit
 * the week's goal) and the week track fills to today.
 */
function streakMoment(c, level) {
  const { week } = c;
  const goalHit = level === 'goal';
  const to = goalHit ? Number(c.streak_weeks) || 1 : week.done;
  const from = Math.max(0, to - 1);
  const label = goalHit ? 'Week streak' : `${week.done === 1 ? 'Day' : 'Days'} this week`;
  const today = Math.max(0, Math.min(6, Number(week.today) || 0));
  const message = streakLine(c, level);

  const counter = h(
    'div',
    { class: 'cs-st-num', 'aria-hidden': 'true' },
    h('div', { class: `cs-st-roll${from === to ? ' is-still' : ''}` }, ...(from === to ? [to] : [from, to]).map((n) => h('span', {}, String(n)))),
  );

  const track = h(
    'div',
    { class: 'cs-st-week', 'aria-hidden': 'true' },
    h(
      'div',
      { class: 'cs-st-days' },
      ...TRACK_DAYS.map((d, i) => h('span', { class: i === today ? 'is-today' : week.days[i] ? 'is-trained' : '' }, d)),
    ),
    h(
      'div',
      { class: 'cs-st-bar', style: `--from:${today ? trackAt(today - 1) : '0%'};--to:${trackAt(today)}` },
      h('i', { class: 'cs-st-fill' }),
      ...week.days.map((trained, i) => (trained && i < today ? h('i', { class: 'cs-st-dot', style: `--at:${trackAt(i)}` }) : null)).filter(Boolean),
      h('span', { class: 'cs-st-knob', style: `--at:${trackAt(today)}` }, renderIcon('check', { size: 14, stroke: 3.2 })),
    ),
  );

  const button = h('button', { class: 'btn primary block cs-st-go', type: 'button', onclick: () => close() }, goalHit ? 'Keep it going' : 'Let’s train');
  const overlay = h(
    'div',
    {
      class: `cs-streak level-${level}`,
      role: 'alertdialog',
      'aria-modal': 'true',
      'aria-label': `${to} ${label.toLowerCase()}. ${message}`,
      tabindex: '-1',
    },
    goalHit ? confettiLayer(32, 1.1) : null,
    h(
      'div',
      { class: 'cs-st-main' },
      c.workout_number ? h('p', { class: 'cs-st-kicker' }, `You’re in · Workout #${c.workout_number}`) : null,
      h(
        'div',
        { class: 'cs-st-hero' },
        h('div', { class: 'cs-st-flame' }, artIcon('flame', { size: 132 })),
        counter,
        h('h2', { class: 'cs-st-label' }, label),
      ),
      track,
      h('p', { class: 'cs-st-msg' }, message),
    ),
    h('div', { class: 'cs-st-actions' }, button),
  );

  let timer;
  // The chime lands with the number rolling over, not before it.
  const chime = setTimeout(() => sound.playCheckIn(level), 850);
  function close() {
    clearTimeout(timer);
    clearTimeout(chime);
    overlay.classList.add('is-leaving');
    setTimeout(() => overlay.remove(), 250);
  }
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
  document.body.append(overlay);
  // The dialog, not the button, takes focus: no focus ring flashing on a tap-only phone.
  overlay.focus({ preventScroll: true });
  // At the door the phone often goes back in a pocket; don't leave it covering the app.
  timer = setTimeout(close, 9000);
}

/**
 * Listens for the scan while the Pass is on screen: asks every few seconds
 * whether a new visit has opened, and hands its celebration to `onCheckIn`.
 * Works with notifications off, which is when it matters most. Pauses while
 * the app is in the background. Returns the stop function.
 */
export function startCheckinPulse(onCheckIn, { everyMs = 3000 } = {}) {
  let after;
  let stopped = false;
  let timer;
  const tick = async () => {
    if (stopped) return;
    if (document.visibilityState === 'visible') {
      try {
        const res = await api.portal.checkinPulse(after);
        if (stopped) return;
        if (after !== undefined && res.celebration) onCheckIn(res.celebration);
        after = res.latest_visit_id;
      } catch {
        // Offline at the door is normal; the next tick tries again.
      }
    }
    if (!stopped) timer = setTimeout(tick, everyMs);
  };
  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
