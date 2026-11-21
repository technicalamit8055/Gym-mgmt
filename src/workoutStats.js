import { all, get } from './db.js';
import { addDays, today } from './validate.js';

/**
 * The member's Statistics screen: which muscles they trained and how much,
 * day by day and over a period, the exercises they do most and a month's recap.
 *
 * A "set" here is a completed working set: warmups say nothing about how hard a
 * muscle was trained, and an unticked row was never lifted. Days are log_date,
 * the gym's own calendar date (see the header of src/db.js).
 */
const COUNTED = `s.completed = 1 AND s.set_type != 'warmup'`;

/** How far back each range on the screen looks, in days, today included. */
export const STATS_RANGES = { week: 7, month: 30, '3months': 90, year: 365 };

/** { group: sets } for the member's sets between two dates, inclusive. */
function setsPerMuscle(memberId, from, to) {
  const rows = all(
    `SELECT s.muscle_group AS muscle_group, COUNT(*) AS sets
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date BETWEEN ? AND ? AND ${COUNTED}
     GROUP BY s.muscle_group`,
    [memberId, from, to],
  );
  return Object.fromEntries(rows.map((r) => [r.muscle_group, r.sets]));
}

/**
 * The overview: the last seven days muscle by muscle (the body graph), and the
 * chosen range against the one just before it (set counts and distribution).
 */
export function workoutStatistics(memberId, { range = 'week' } = {}) {
  const days = STATS_RANGES[range] ? range : 'week';
  const span = STATS_RANGES[days];
  const to = today();
  const from = addDays(to, -(span - 1));
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(span - 1));

  const weekStart = addDays(to, -6);
  const dayRows = all(
    `SELECT l.log_date AS date, s.muscle_group AS muscle_group, COUNT(*) AS sets
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date BETWEEN ? AND ? AND ${COUNTED}
     GROUP BY l.log_date, s.muscle_group`,
    [memberId, weekStart, to],
  );
  const workoutsByDay = Object.fromEntries(
    all(
      `SELECT log_date AS date, COUNT(*) AS workouts FROM workout_logs
       WHERE member_id = ? AND log_date BETWEEN ? AND ? GROUP BY log_date`,
      [memberId, weekStart, to],
    ).map((r) => [r.date, r.workouts]),
  );
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart, i);
    const muscles = {};
    for (const row of dayRows) if (row.date === date) muscles[row.muscle_group] = row.sets;
    return { date, workouts: workoutsByDay[date] ?? 0, muscles };
  });

  const current = setsPerMuscle(memberId, from, to);
  const previous = setsPerMuscle(memberId, prevFrom, prevTo);
  const muscles = [...new Set([...Object.keys(current), ...Object.keys(previous)])]
    .map((group) => ({ group, sets: current[group] ?? 0, prev_sets: previous[group] ?? 0 }))
    .sort((a, b) => b.sets - a.sets || b.prev_sets - a.prev_sets || a.group.localeCompare(b.group));

  const totals = get(
    `SELECT COUNT(*) AS workouts, COALESCE(SUM(duration_seconds), 0) AS duration_seconds,
            COALESCE(SUM(total_volume_kg), 0) AS volume_kg
     FROM workout_logs WHERE member_id = ? AND log_date BETWEEN ? AND ?`,
    [memberId, from, to],
  );

  return {
    today: to,
    range: days,
    from,
    to,
    prev_from: prevFrom,
    prev_to: prevTo,
    week,
    muscles,
    totals: { ...totals, sets: Object.values(current).reduce((a, b) => a + b, 0) },
  };
}

/** The exercises the member logs most often, all time: how many sessions each
 * appeared in, its working sets and its heaviest set. */
export function mainExercises(memberId, { limit = 30 } = {}) {
  return all(
    `SELECT MIN(s.exercise_name) AS exercise_name, MIN(s.muscle_group) AS muscle_group,
            COUNT(DISTINCT l.id) AS sessions, COUNT(*) AS sets,
            MAX(s.weight_kg) AS best_weight_kg, MAX(s.est_1rm_kg) AS best_1rm_kg,
            MAX(l.log_date) AS last_date
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND ${COUNTED}
     GROUP BY s.exercise_name COLLATE NOCASE
     ORDER BY sessions DESC, sets DESC, last_date DESC
     LIMIT ?`,
    [memberId, limit],
  );
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** "2026-11" → ["2026-11-01", "2026-11-30"]. */
function monthBounds(month) {
  const first = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return [first, addDays(next, -1)];
}

function monthTotals(memberId, from, to) {
  const logs = get(
    `SELECT COUNT(*) AS workouts, COUNT(DISTINCT log_date) AS active_days,
            COALESCE(SUM(duration_seconds), 0) AS duration_seconds,
            COALESCE(SUM(total_volume_kg), 0) AS volume_kg,
            COALESCE(SUM(total_reps), 0) AS reps,
            COALESCE(SUM(calories_burned), 0) AS calories
     FROM workout_logs WHERE member_id = ? AND log_date BETWEEN ? AND ?`,
    [memberId, from, to],
  );
  const sets = get(
    `SELECT COUNT(*) AS sets, COALESCE(SUM(s.is_pr), 0) AS prs
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date BETWEEN ? AND ? AND ${COUNTED}`,
    [memberId, from, to],
  );
  return { ...logs, ...sets };
}

/** A calendar month's recap, with the month before it for the arrows. */
export function monthlyReport(memberId, month) {
  const target = MONTH_RE.test(String(month ?? '')) ? month : today().slice(0, 7);
  const [from, to] = monthBounds(target);
  const prevMonth = addDays(from, -1).slice(0, 7);
  const [prevFrom, prevTo] = monthBounds(prevMonth);

  const muscles = Object.entries(setsPerMuscle(memberId, from, to))
    .map(([group, sets]) => ({ group, sets }))
    .sort((a, b) => b.sets - a.sets);

  const exercises = all(
    `SELECT MIN(s.exercise_name) AS exercise_name, MIN(s.muscle_group) AS muscle_group,
            COUNT(*) AS sets, COUNT(DISTINCT l.id) AS sessions, MAX(s.weight_kg) AS best_weight_kg
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date BETWEEN ? AND ? AND ${COUNTED}
     GROUP BY s.exercise_name COLLATE NOCASE
     ORDER BY sets DESC, sessions DESC LIMIT 5`,
    [memberId, from, to],
  );

  const days = all(
    `SELECT log_date AS date, COUNT(*) AS workouts FROM workout_logs
     WHERE member_id = ? AND log_date BETWEEN ? AND ? GROUP BY log_date ORDER BY log_date`,
    [memberId, from, to],
  );

  const longest = get(
    `SELECT id, workout_name, log_date, duration_seconds, total_volume_kg FROM workout_logs
     WHERE member_id = ? AND log_date BETWEEN ? AND ?
     ORDER BY total_volume_kg DESC, duration_seconds DESC LIMIT 1`,
    [memberId, from, to],
  );

  const first = get('SELECT MIN(log_date) AS d FROM workout_logs WHERE member_id = ?', [memberId])?.d ?? null;

  return {
    month: target,
    from,
    to,
    prev_month: prevMonth,
    next_month: to < today() ? addDays(to, 1).slice(0, 7) : null,
    has_earlier: Boolean(first && first < from),
    totals: monthTotals(memberId, from, to),
    previous: monthTotals(memberId, prevFrom, prevTo),
    days,
    muscles,
    exercises,
    best_workout: longest ?? null,
  };
}
