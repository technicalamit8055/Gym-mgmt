import { all, get, run } from './db.js';
import { gymDateOf } from './clock.js';
import { badRequest } from './errors.js';
import { nutritionProfile } from './nutrition.js';
import { withMemberData } from './personal.js';
import { addDays, today } from './validate.js';

/**
 * Consistency identity: weekly streaks, streak freezes and milestone rings.
 *
 * A "workout" here is a training day: a gym-local date on which the member
 * checked in at the door (QR, fingerprint, desk, device) or logged a workout in
 * the app. Two scans or a scan plus a logged session on one day are one day,
 * so a member who checks in and also logs is never counted twice, and one who
 * trains at home and logs still counts.
 *
 * Streaks are counted in weeks against the member's own weekly goal
 * (member_nutrition_profiles.training_days, the same number the coach plans
 * around), never in consecutive days: a rest day is part of training.
 *
 * Streak freezes work like this:
 *  - Every WEEKS_PER_FREEZE weeks hit in a row earns one, up to MAX_FREEZES held.
 *  - A finished week that misses the goal while a streak is running uses one
 *    automatically, so a member who falls ill and never opens the app still
 *    keeps their streak. A frozen week keeps the streak but does not add to it.
 *  - A member can freeze the current week ahead of time (travel, illness).
 *    That reserves a freeze and records why; if they hit the goal anyway, the
 *    freeze is handed back.
 *
 * Nothing here is cached: the whole history is re-walked from the raw days on
 * every read. A workout logged late for last week, or a check-in an admin
 * corrects, simply changes the answer, with no ledger to repair. The only
 * stored state is what the raw days cannot tell: the goal each week was held
 * to (consistency_goals) and the weeks a member froze on purpose
 * (streak_freezes).
 */

export const MILESTONES = [10, 25, 50, 100, 365];
export const WEEKS_PER_FREEZE = 4;
export const MAX_FREEZES = 2;
export const FREEZE_REASONS = ['travel', 'illness', 'injury', 'other'];
/** How far back weeks are walked. A streak older than this starts from here,
 * which is generous: two years of unbroken weeks. */
const LOOKBACK_WEEKS = 104;
const HISTORY_WEEKS = 12;

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The Monday of a date's week. */
export function weekStart(date) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

/** Every training day the member has, oldest first, up to `on`. */
export function trainingDays(memberId, on = today()) {
  const visits = all(`SELECT DISTINCT ${gymDateOf('check_in')} AS d FROM attendance WHERE member_id = ?`, [memberId]).map((r) => r.d);
  // Workouts are read where the member keeps them: here, or in their GymVym
  // account (src/personal.js); check-ins are always this gym's.
  const logged = withMemberData(memberId, (id) =>
    all('SELECT DISTINCT log_date AS d FROM workout_logs WHERE member_id = ?', [id]).map((r) => r.d),
  );
  return [...new Set([...visits, ...logged])].filter((d) => d <= on).sort();
}

/** The member's weekly goal: their training days, 1 to 7. */
export function currentGoal(memberId) {
  return Math.min(7, Math.max(1, Number(withMemberData(memberId, (id) => nutritionProfile(id)).training_days) || 3));
}

/**
 * Which goal each week was held to.
 *
 * A member who moves from 3 to 5 a week should not see last month's weeks
 * re-judged at 5. Whenever the goal is read on a real "today", the current
 * week's goal is recorded if it differs from the last one recorded; past weeks
 * then use the goal that was in force, and weeks before the first record use
 * the first one. That catches a change made anywhere (the Diet tab's profile,
 * this module's own setter) without hooking every writer.
 */
/** The first goal ever recorded covers every week before it. */
const SINCE_FOREVER = '0000-01-01';

/**
 * Records the goal in force this week, if it differs from the last one
 * recorded. Call it before changing training_days, so the old number is kept
 * for the weeks it applied to.
 */
export function noteGoal(memberId, on = today()) {
  const goal = currentGoal(memberId);
  const thisWeek = weekStart(on);
  const last = get('SELECT goal FROM consistency_goals WHERE member_id = ? AND week_start <= ? ORDER BY week_start DESC LIMIT 1', [
    memberId,
    thisWeek,
  ]);
  if (last?.goal === goal) return;
  run(
    `INSERT INTO consistency_goals (member_id, week_start, goal) VALUES (?, ?, ?)
     ON CONFLICT(member_id, week_start) DO UPDATE SET goal = excluded.goal`,
    [memberId, last ? thisWeek : SINCE_FOREVER, goal],
  );
}

export function goalLookup(memberId, on) {
  const goal = currentGoal(memberId);
  const thisWeek = weekStart(on);
  if (on === today()) noteGoal(memberId, on);
  const rows = all('SELECT week_start, goal FROM consistency_goals WHERE member_id = ? ORDER BY week_start', [memberId]);
  return (week) => {
    if (week >= thisWeek) return goal;
    let found = rows[0]?.goal ?? goal;
    for (const row of rows) {
      if (row.week_start > week) break;
      found = row.goal;
    }
    return found;
  };
}

function milestoneRings(days) {
  const total = days.length;
  const rings = MILESTONES.map((at) => ({ at, reached_on: total >= at ? days[at - 1] : null }));
  const nextAt = MILESTONES.find((at) => total < at) ?? null;
  const prevAt = [...MILESTONES].reverse().find((at) => total >= at) ?? 0;
  return {
    total,
    rings,
    next: nextAt
      ? { at: nextAt, left: nextAt - total, progress: Math.round(((total - prevAt) / (nextAt - prevAt)) * 100) / 100 }
      : null,
  };
}

/**
 * The member's whole consistency picture as of `on` (a gym-local date).
 *
 * @returns {{
 *   goal: number,
 *   week: {start: string, done: number, goal: number, days_left: number, status: 'hit'|'frozen'|'in_progress',
 *          freeze_reason: string|null, earned_freeze: boolean, days: {date: string, trained: boolean}[]},
 *   streak_weeks: number, best_streak_weeks: number,
 *   freezes: {available: number, max: number, every: number, progress: number, earned: number, used: number, can_freeze: boolean},
 *   history: {start: string, done: number, goal: number, status: 'hit'|'frozen'|'missed', source: 'auto'|'manual'|null,
 *             reason: string|null, earned_freeze: boolean}[],
 *   milestones: {total: number, rings: {at: number, reached_on: string|null}[], next: {at: number, left: number, progress: number}|null},
 * }}
 */
export function consistencySummary(memberId, on = today()) {
  const thisWeek = weekStart(on);
  const allDays = trainingDays(memberId, on);
  const goalFor = goalLookup(memberId, on);
  const from = addDays(thisWeek, -7 * LOOKBACK_WEEKS);
  const perWeek = new Map();
  for (const date of allDays) {
    if (date < from) continue;
    const week = weekStart(date);
    perWeek.set(week, (perWeek.get(week) ?? 0) + 1);
  }
  const freezes = new Map(
    all('SELECT week_start, reason FROM streak_freezes WHERE member_id = ? AND week_start BETWEEN ? AND ?', [memberId, from, thisWeek]).map(
      (r) => [r.week_start, r.reason],
    ),
  );

  let tokens = 0;
  let streak = 0;
  let best = 0;
  let toward = 0; // weeks hit toward the next freeze
  let earned = 0;
  let used = 0;
  const history = [];

  /** A week reached: the streak grows and, every few weeks, earns a freeze. */
  const hit = () => {
    streak += 1;
    best = Math.max(best, streak);
    toward += 1;
    if (toward < WEEKS_PER_FREEZE) return false;
    toward = 0;
    if (tokens >= MAX_FREEZES) return false;
    tokens += 1;
    earned += 1;
    return true;
  };

  const firstDay = allDays.find((d) => d >= from);
  const firstWeek = firstDay ? weekStart(firstDay) : thisWeek;
  for (let week = firstWeek; week < thisWeek; week = addDays(week, 7)) {
    const done = perWeek.get(week) ?? 0;
    const goal = goalFor(week);
    const row = { start: week, done, goal, status: 'missed', source: null, reason: freezes.get(week) ?? null, earned_freeze: false };
    if (done >= goal) {
      row.status = 'hit';
      row.earned_freeze = hit();
      row.reason = null; // A freeze set for a week they then hit is handed back.
    } else if (streak > 0 && tokens > 0) {
      row.status = 'frozen';
      row.source = freezes.has(week) ? 'manual' : 'auto';
      tokens -= 1;
      used += 1;
    } else {
      streak = 0;
      toward = 0;
    }
    history.push(row);
  }

  const done = perWeek.get(thisWeek) ?? 0;
  const goal = goalFor(thisWeek);
  const week = {
    start: thisWeek,
    done,
    goal,
    days_left: 7 - daysBetween(thisWeek, on),
    status: 'in_progress',
    freeze_reason: null,
    earned_freeze: false,
    days: Array.from({ length: 7 }, (_, i) => {
      const date = addDays(thisWeek, i);
      return { date, trained: allDays.includes(date) };
    }),
  };
  if (done >= goal) {
    week.status = 'hit';
    week.earned_freeze = hit();
  } else if (freezes.has(thisWeek) && streak > 0 && tokens > 0) {
    week.status = 'frozen';
    week.freeze_reason = freezes.get(thisWeek);
    tokens -= 1; // Reserved: handed back if they hit the goal after all.
  }

  return {
    goal,
    week,
    streak_weeks: streak,
    best_streak_weeks: best,
    freezes: {
      available: tokens,
      max: MAX_FREEZES,
      every: WEEKS_PER_FREEZE,
      progress: toward,
      earned,
      used,
      can_freeze: week.status === 'in_progress' && streak > 0 && tokens > 0,
    },
    history: history.slice(-HISTORY_WEEKS).reverse(),
    milestones: milestoneRings(allDays),
  };
}

/* ── Member actions ───────────────────────────────────────────────────── */

/** Freezes the current week ahead of time. Refused when there is no streak to
 * protect or no freeze to spend, so the button can never lie. */
export function freezeThisWeek(memberId, reason, on = today()) {
  if (!FREEZE_REASONS.includes(reason)) throw badRequest(`reason must be one of: ${FREEZE_REASONS.join(', ')}`);
  const summary = consistencySummary(memberId, on);
  if (summary.week.status === 'frozen') return summary;
  if (summary.week.status === 'hit') throw badRequest('This week’s goal is already reached — no freeze needed');
  if (summary.streak_weeks === 0) throw badRequest('There is no streak to protect yet. Hit your goal this week to start one');
  if (summary.freezes.available === 0) throw badRequest(`No streak freezes left. You earn one every ${WEEKS_PER_FREEZE} weeks you hit your goal`);
  run(
    `INSERT INTO streak_freezes (member_id, week_start, reason) VALUES (?, ?, ?)
     ON CONFLICT(member_id, week_start) DO UPDATE SET reason = excluded.reason`,
    [memberId, summary.week.start, reason],
  );
  return consistencySummary(memberId, on);
}

/** Takes back this week's freeze (plans changed). */
export function unfreezeThisWeek(memberId, on = today()) {
  run('DELETE FROM streak_freezes WHERE member_id = ? AND week_start = ?', [memberId, weekStart(on)]);
  return consistencySummary(memberId, on);
}

/** Sets the weekly goal. It is the same number as the training days on the
 * member's nutrition profile, so the coach, the calorie maths and the streak
 * all agree on it. */
export function setWeeklyGoal(memberId, goal) {
  const n = Number(goal);
  if (!Number.isInteger(n) || n < 1 || n > 7) throw badRequest('goal must be a whole number from 1 to 7');
  noteGoal(memberId); // Keep the old goal for the weeks it applied to.
  withMemberData(memberId, (id) =>
    run(
      `INSERT INTO member_nutrition_profiles (member_id, training_days) VALUES (?, ?)
       ON CONFLICT(member_id) DO UPDATE SET training_days = excluded.training_days, updated_at = datetime('now')`,
      [id, n],
    ),
  );
  return consistencySummary(memberId);
}

/* ── The door ─────────────────────────────────────────────────────────── */

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ordinal = (n) => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
};

/**
 * What a check-in at the door is worth celebrating, for the member's phone and
 * for the desk screen. `level` picks how big the celebration is:
 *  - 'milestone': this day was their 10th / 25th / 50th / 100th / 365th
 *  - 'goal': it completed this week's goal (and maybe earned a freeze)
 *  - 'visit': an ordinary check-in, still worth a "you're in"
 *  - 'return': a second scan the same day, after a checkout (no new day)
 */
export function checkInCelebration(memberId, on = today()) {
  const summary = consistencySummary(memberId, on);
  const scansToday = get(`SELECT COUNT(*) AS n FROM attendance WHERE member_id = ? AND ${gymDateOf('check_in')} = ?`, [memberId, on]).n;
  const loggedToday = withMemberData(memberId, (id) => get('SELECT 1 AS ok FROM workout_logs WHERE member_id = ? AND log_date = ? LIMIT 1', [id, on]));
  const newDay = scansToday === 1 && !loggedToday;
  const total = summary.milestones.total;
  const { week } = summary;
  const milestone = newDay && MILESTONES.includes(total) ? total : null;
  const goalReached = newDay && week.done === week.goal;

  let level = newDay ? 'visit' : 'return';
  let title;
  let body;
  if (milestone) {
    level = 'milestone';
    title = `${ordinal(milestone)} workout! 🏆`;
    body = `You just closed your ${milestone}-workout ring.${summary.streak_weeks > 1 ? ` ${summary.streak_weeks}-week streak and counting.` : ''}`;
  } else if (goalReached) {
    level = 'goal';
    title = week.earned_freeze ? 'Week goal hit — freeze earned ❄️' : 'Week goal hit 🔥';
    body = `${week.done} of ${week.goal} this week. ${summary.streak_weeks > 1 ? `${summary.streak_weeks}-week streak.` : 'Your streak starts now.'}${
      week.earned_freeze ? ' You earned a streak freeze for a week you can’t make it.' : ''
    }`;
  } else if (newDay) {
    title = `You’re in! Workout #${total}`;
    const left = Math.max(0, week.goal - week.done);
    body = week.status === 'hit'
      ? `Bonus day — this week’s goal is already done.${summary.streak_weeks > 1 ? ` ${summary.streak_weeks}-week streak.` : ''}`
      : `${week.done} of ${week.goal} this week, ${left} more to go.${summary.milestones.next ? ` ${summary.milestones.next.left} to your ${summary.milestones.next.at} ring.` : ''}`;
  } else {
    title = 'Welcome back';
    body = 'Today already counts toward your week.';
  }

  return {
    level,
    title,
    body,
    workout_number: total,
    milestone,
    // `days` (Monday first, trained or not) and `today` (0-6) draw the week
    // track on the phone's streak screen.
    week: { done: week.done, goal: week.goal, status: week.status, days: week.days.map((d) => d.trained), today: daysBetween(week.start, on) },
    streak_weeks: summary.streak_weeks,
    freeze_earned: goalReached && week.earned_freeze,
    freezes_available: summary.freezes.available,
    next_milestone: summary.milestones.next,
  };
}
