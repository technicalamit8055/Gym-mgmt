import { goalLookup, trainingDays } from './consistency.js';
import { all } from './db.js';
import { catalogByNames } from './exerciseCatalog.js';
import { computeMuscleRanks } from './muscleRankEngine.js';
import { muscleGroupOf } from './muscles.js';
import { today } from './validate.js';

/**
 * A member's muscle ranks as of `on` (a gym-local date): this loads their
 * history and src/muscleRankEngine.js does the maths.
 *
 *  - Sets: every completed working set they logged, in the order lifted. The
 *    primary muscle is the one stored on the set (what the member logged it
 *    under). The assisting muscles come from the platform catalogue entry of
 *    the same name. A gym's own custom exercise has none, so it pays its
 *    primary muscle only.
 *  - Training days, weekly goals and frozen weeks: the streak's own, so a
 *    week that kept the streak alive is also a week that did not decay.
 */
export function muscleRankSummary(memberId, on = today()) {
  const rows = all(
    `SELECT l.log_date AS date, s.exercise_name, s.muscle_group, s.set_type, s.completed
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date <= ? AND s.completed = 1 AND s.set_type != 'warmup'
     ORDER BY l.log_date, l.started_at, l.id, s.sort_order, s.id`,
    [memberId, on],
  );
  const catalog = catalogByNames(rows.map((r) => r.exercise_name));
  const sets = rows.map((row) => ({
    date: row.date,
    muscle_group: muscleGroupOf(row.muscle_group, row.exercise_name) ?? row.muscle_group,
    secondary_muscles: catalog.get(String(row.exercise_name).trim().toLowerCase())?.secondary_muscles ?? [],
    set_type: row.set_type,
    completed: row.completed,
  }));

  return {
    as_of: on,
    ...computeMuscleRanks({
      sets,
      trainingDays: trainingDays(memberId, on),
      goalFor: goalLookup(memberId, on),
      frozenWeeks: all('SELECT week_start FROM streak_freezes WHERE member_id = ? AND week_start <= ?', [memberId, on]).map((r) => r.week_start),
      on,
    }),
  };
}
