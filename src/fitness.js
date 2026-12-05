/**
 * The rules behind the Diet & Workout feature that more than one route needs:
 * who is entitled to it, what a set is worth, and when a lift becomes a
 * personal record.
 *
 * Kept out of the routers because entitlement in particular is asked three
 * ways — the staff console asks about a member, the member portal asks about
 * itself, and the billing route asks before taking money — and all three have
 * to agree.
 *
 * Weight is kilograms everywhere in this file and in the database. Pounds are
 * a display unit the client converts at the edge: a member switching units
 * mid-programme must not silently rewrite their own history, and a PR has to
 * stay comparable across that switch.
 */

import { all, get, run } from './db.js';
import { addDays, addMonths, today } from './validate.js';

export { MUSCLE_GROUPS, muscleGroupOf, muscleLabel } from './muscles.js';
/** What an exercise is performed with — Hevy's list, trimmed to what a gym floor has. */
export const EQUIPMENT_TYPES = ['barbell', 'dumbbell', 'cable', 'machine', 'smith_machine', 'kettlebell', 'plate', 'band', 'bodyweight', 'cardio', 'other'];
export const SET_TYPES = ['normal', 'warmup', 'drop', 'failure'];
export const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'pre_workout', 'post_workout'];
export const WORKOUT_GOALS = ['muscle_gain', 'fat_loss', 'strength', 'endurance', 'general_fitness'];
export const WORKOUT_LEVELS = ['beginner', 'intermediate', 'advanced'];
export const DIET_GOALS = ['fat_loss', 'muscle_gain', 'maintenance', 'keto', 'high_protein'];

/** The default targets a member sees before a trainer has assigned them
 * anything: enough to make the rings mean something on day one, deliberately
 * middle-of-the-road rather than a guess dressed up as a prescription. Shared
 * with the hydration reminders (notifications.js), which have to measure a
 * member against the same goal their Diet tab shows them. */
export const DEFAULT_DIET_TARGETS = {
  target_calories: 2000,
  target_protein_g: 120,
  target_carbs_g: 220,
  target_fats_g: 65,
  target_water_ml: 3000,
};

/**
 * Epley's estimate: what a set of `reps` at `weight` projects to for a single.
 *
 * Rounded to one decimal because the input is already an approximation and a
 * PR that moves by 0.03 kg between sessions is noise, not progress. A single
 * is its own 1RM, which the formula gets right on its own at reps = 1.
 */
export function estimate1rm(weightKg, reps) {
  const weight = Number(weightKg) || 0;
  const count = Number(reps) || 0;
  if (weight <= 0 || count <= 0) return 0;
  return Math.round(weight * (1 + count / 30) * 10) / 10;
}

/** A warmup is deliberately not a candidate: it is submaximal by definition,
 * so counting it would let a light single poison the member's PR wall. */
const COUNTS_TOWARDS_PR = new Set(['normal', 'drop', 'failure']);

export function fitnessSettings() {
  return (
    get('SELECT * FROM fitness_addon_settings WHERE id = 1') ?? {
      id: 1,
      enabled: 1,
      monthly_price: 499,
      trial_days: 0,
      description: 'Unlock personalised Diet & Workout tracking with trainer guidance.',
    }
  );
}

/**
 * Retires add-ons whose last paid day has passed.
 *
 * Called from the read paths rather than a timer, the same way
 * expireOverdueSubscriptions() is: an add-on that lapsed overnight has to read
 * as lapsed on the first request of the morning, whether or not a sweep has
 * run. Cheap — the partial index means this touches only live rows.
 */
export function expireLapsedFitnessAddons() {
  run("UPDATE member_fitness_addons SET status = 'expired' WHERE status = 'active' AND end_date < ?", [today()]);
}

/**
 * Whether `memberId` may use the tracker, and on what basis.
 *
 * Four ways in, checked in the order a member would expect to be told about
 * them: the gym does not charge at all, they bought the add-on, their
 * membership plan bundles it, or they are inside a free trial. `source` is
 * null when none apply, which is what raises the portal paywall.
 */
export function fitnessAccessFor(memberId) {
  expireLapsedFitnessAddons();
  const settings = fitnessSettings();

  const addon = get(
    "SELECT * FROM member_fitness_addons WHERE member_id = ? AND status = 'active' ORDER BY end_date DESC LIMIT 1",
    [memberId],
  );

  // Bundled entitlement rides on the membership: it lasts exactly as long as
  // the membership does, so an expired plan takes the tracker with it.
  const bundled = get(
    `SELECT p.name AS plan_name, s.end_date
     FROM subscriptions s JOIN plans p ON p.id = s.plan_id
     WHERE s.member_id = ? AND s.status = 'active' AND p.includes_fitness_addon = 1 AND s.end_date >= ?
     ORDER BY s.end_date DESC LIMIT 1`,
    [memberId, today()],
  );

  // Anchored on the join date, so a trial is a welcome offer rather than
  // something a member can restart by clicking around. Staff can still end it
  // early for one member, which is the only way it closes before its date.
  const member = get('SELECT joined_on, fitness_trial_cancelled_at FROM members WHERE id = ?', [memberId]);
  const trialEndsOn = settings.trial_days > 0 && member ? addDays(member.joined_on, settings.trial_days) : null;
  const inTrialWindow = Boolean(trialEndsOn) && today() <= trialEndsOn;
  const trialCancelled = Boolean(member?.fitness_trial_cancelled_at);
  const onTrial = inTrialWindow && !trialCancelled;

  let source = null;
  if (!settings.enabled) source = 'free';
  else if (addon) source = 'addon';
  else if (bundled) source = 'plan';
  else if (onTrial) source = 'trial';

  return {
    has_access: source !== null,
    source,
    addon: addon ?? null,
    is_bundled: Boolean(bundled),
    bundled_plan: bundled?.plan_name ?? null,
    trial_ends_on: onTrial ? trialEndsOn : null,
    // A cancelled trial whose window is still open, so the console can offer
    // to put it back.
    trial_cancelled: inTrialWindow && trialCancelled,
    settings: {
      enabled: settings.enabled,
      monthly_price: settings.monthly_price,
      trial_days: settings.trial_days,
      description: settings.description,
    },
    // Valid-until, whichever entitlement is carrying them — the one date the
    // member and the front desk both care about.
    valid_until: addon?.end_date ?? bundled?.end_date ?? (onTrial ? trialEndsOn : null),
  };
}

/**
 * Extends a member's add-on by `months`, or opens a new one.
 *
 * Extension rather than a second row, for the reason the partial unique index
 * exists (see the migration in db.js): entitlement stays a single-row read.
 * A renewal bought early stacks onto the unused tail instead of throwing it
 * away — the same courtesy subscriptions.js extends to memberships.
 */
export function activateFitnessAddon({ memberId, months = 1, price, startDate, paymentId, userId, note, channel }) {
  const from = startDate || today();
  const existing = get(
    "SELECT * FROM member_fitness_addons WHERE member_id = ? AND status = 'active' ORDER BY end_date DESC LIMIT 1",
    [memberId],
  );

  if (existing) {
    // Extend from whichever is later: an add-on still running keeps its
    // remaining days, a lapsed-today one restarts from today.
    const base = existing.end_date >= from ? existing.end_date : addDays(from, -1);
    run(
      `UPDATE member_fitness_addons
       SET end_date = ?, price = price + ?, payment_id = COALESCE(?, payment_id),
           assigned_by = COALESCE(?, assigned_by), notes = COALESCE(?, notes), channel = COALESCE(?, channel)
       WHERE id = ?`,
      [addMonths(base, months), price, paymentId ?? null, userId ?? null, note ?? null, channel ?? null, existing.id],
    );
    return get('SELECT * FROM member_fitness_addons WHERE id = ?', [existing.id]);
  }

  const info = run(
    `INSERT INTO member_fitness_addons (member_id, start_date, end_date, price, payment_id, assigned_by, notes, channel)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [memberId, from, addMonths(addDays(from, -1), months), price, paymentId ?? null, userId ?? null, note ?? null, channel ?? 'desk'],
  );
  return get('SELECT * FROM member_fitness_addons WHERE id = ?', [info.lastInsertRowid]);
}

/**
 * Records whatever `sets` beat the member's stored best, and returns the PRs.
 *
 * A PR here means a new best *estimated* 1RM for that exercise, not merely a
 * heavier bar: 100 kg × 5 is a better set than 105 kg × 1, and a wall that
 * ranked the single above it would be telling the member the wrong thing.
 * max_weight_kg/max_reps are the actual set that produced the estimate, so the
 * wall can say "112.5 kg × 5" rather than an abstract projection.
 *
 * Idempotent per set: called once, inside the transaction that writes the log.
 */
export function recordPersonalRecords(memberId, sets) {
  const best = new Map();
  for (const set of sets) {
    if (!COUNTS_TOWARDS_PR.has(set.set_type) || !set.completed) continue;
    const oneRm = estimate1rm(set.weight_kg, set.reps);
    if (oneRm <= 0) continue;
    const incumbent = best.get(set.exercise_name);
    if (!incumbent || oneRm > incumbent.est_1rm_kg) {
      best.set(set.exercise_name, { ...set, est_1rm_kg: oneRm });
    }
  }

  const prs = [];
  for (const [exerciseName, set] of best) {
    const previous = get('SELECT * FROM exercise_prs WHERE member_id = ? AND exercise_name = ?', [
      memberId,
      exerciseName,
    ]);
    if (previous && previous.est_1rm_kg >= set.est_1rm_kg) continue;

    if (previous) {
      run(
        `UPDATE exercise_prs
         SET max_weight_kg = ?, max_reps = ?, est_1rm_kg = ?, achieved_at = datetime('now'), log_set_id = ?
         WHERE id = ?`,
        [set.weight_kg, set.reps, set.est_1rm_kg, set.id ?? null, previous.id],
      );
    } else {
      run(
        `INSERT INTO exercise_prs (member_id, exercise_name, max_weight_kg, max_reps, est_1rm_kg, log_set_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [memberId, exerciseName, set.weight_kg, set.reps, set.est_1rm_kg, set.id ?? null],
      );
    }
    if (set.id) run('UPDATE workout_log_sets SET is_pr = 1 WHERE id = ?', [set.id]);

    prs.push({
      exercise_name: exerciseName,
      weight_kg: set.weight_kg,
      reps: set.reps,
      est_1rm_kg: set.est_1rm_kg,
      previous_est_1rm_kg: previous?.est_1rm_kg ?? null,
    });
  }
  return prs;
}

/**
 * The records one finished session broke, for its share cards — Hevy's "Best
 * One Rep Max" and "Heaviest Weight Lifted", in the order the exercises were
 * done.
 *
 * Only a best that beat an earlier session's counts. The is_pr medal also
 * goes to an exercise's first-ever set, but a card for every new exercise
 * would bury the lifts that actually went up. Read off the history rather than
 * exercise_prs, which keeps only the latest best, so an old session still
 * shows the records it set at the time.
 */
export function sessionRecords(memberId, log, sets) {
  const qualifying = sets.filter((set) => COUNTS_TOWARDS_PR.has(set.set_type) && set.completed);
  const records = [];
  for (const exerciseName of new Set(qualifying.map((set) => set.exercise_name))) {
    const mine = qualifying.filter((set) => set.exercise_name === exerciseName);
    const earlier = get(
      `SELECT MAX(s.est_1rm_kg) AS best_1rm, MAX(s.weight_kg) AS heaviest
       FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
       WHERE l.member_id = ? AND s.exercise_name = ?
         AND s.set_type IN ('normal', 'drop', 'failure') AND s.completed = 1
         AND (l.log_date < ? OR (l.log_date = ? AND l.id < ?))`,
      [memberId, exerciseName, log.log_date, log.log_date, log.id],
    );

    const best1rm = Math.max(0, ...mine.map((set) => Number(set.est_1rm_kg) || 0));
    if (earlier.best_1rm > 0 && best1rm > earlier.best_1rm) {
      records.push({ exercise_name: exerciseName, kind: 'best_1rm', value_kg: best1rm });
    }
    const heaviest = Math.max(0, ...mine.map((set) => Number(set.weight_kg) || 0));
    if (earlier.heaviest > 0 && heaviest > earlier.heaviest) {
      records.push({ exercise_name: exerciseName, kind: 'heaviest_weight', value_kg: heaviest });
    }
  }
  return records;
}

/**
 * Puts records right after a session's sets were edited and re-inserted.
 *
 * `sets` are the session's new rows (with ids); `ownedNames` the exercises
 * whose record pointed at one of the replaced rows, captured before they were
 * deleted. Three things follow:
 *
 *  - A set in this session is marked is_pr when it beats every earlier
 *    session's best on that exercise, which is what the flag meant when the
 *    session was first logged.
 *  - A record that came from this session is re-derived from everything the
 *    member has logged, so fixing a 400 kg typo to 40 kg takes the record back
 *    to their real best (or removes it when nothing qualifies any more).
 *  - Any other record is only ever raised, exactly as at logging time.
 *
 * Runs inside the caller's transaction.
 */
export function reconcileEditedRecords(memberId, log, sets, ownedNames) {
  const loggedAt = log.ended_at ?? log.started_at;
  const bestIn = new Map();
  for (const set of sets) {
    if (!COUNTS_TOWARDS_PR.has(set.set_type) || !set.completed || !(set.est_1rm_kg > 0)) continue;
    const incumbent = bestIn.get(set.exercise_name);
    if (!incumbent || set.est_1rm_kg > incumbent.est_1rm_kg) bestIn.set(set.exercise_name, set);
  }

  const qualifying = `s.set_type IN ('normal', 'drop', 'failure') AND s.completed = 1 AND s.est_1rm_kg > 0`;
  for (const [exerciseName, set] of bestIn) {
    const earlier = get(
      `SELECT MAX(s.est_1rm_kg) AS best
       FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
       WHERE l.member_id = ? AND s.exercise_name = ? AND ${qualifying}
         AND (l.log_date < ? OR (l.log_date = ? AND l.id < ?))`,
      [memberId, exerciseName, log.log_date, log.log_date, log.id],
    ).best;
    if (!earlier || set.est_1rm_kg > earlier) run('UPDATE workout_log_sets SET is_pr = 1 WHERE id = ?', [set.id]);
  }

  for (const exerciseName of new Set([...ownedNames, ...bestIn.keys()])) {
    const record = get('SELECT * FROM exercise_prs WHERE member_id = ? AND exercise_name = ?', [memberId, exerciseName]);
    if (ownedNames.has(exerciseName)) {
      const best = get(
        `SELECT s.id, s.weight_kg, s.reps, s.est_1rm_kg, COALESCE(l.ended_at, l.started_at) AS at
         FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
         WHERE l.member_id = ? AND s.exercise_name = ? AND ${qualifying}
         ORDER BY s.est_1rm_kg DESC, l.log_date, s.id LIMIT 1`,
        [memberId, exerciseName],
      );
      if (!best) {
        run('DELETE FROM exercise_prs WHERE member_id = ? AND exercise_name = ?', [memberId, exerciseName]);
      } else {
        run(
          `UPDATE exercise_prs SET max_weight_kg = ?, max_reps = ?, est_1rm_kg = ?, achieved_at = ?, log_set_id = ?
           WHERE member_id = ? AND exercise_name = ?`,
          [best.weight_kg, best.reps, best.est_1rm_kg, best.at, best.id, memberId, exerciseName],
        );
      }
      continue;
    }

    const set = bestIn.get(exerciseName);
    if (record && record.est_1rm_kg >= set.est_1rm_kg) continue;
    if (record) {
      run(
        `UPDATE exercise_prs SET max_weight_kg = ?, max_reps = ?, est_1rm_kg = ?, achieved_at = ?, log_set_id = ?
         WHERE id = ?`,
        [set.weight_kg, set.reps, set.est_1rm_kg, loggedAt, set.id, record.id],
      );
    } else {
      run(
        `INSERT INTO exercise_prs (member_id, exercise_name, max_weight_kg, max_reps, est_1rm_kg, achieved_at, log_set_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [memberId, exerciseName, set.weight_kg, set.reps, set.est_1rm_kg, loggedAt, set.id],
      );
    }
  }
}

/**
 * The member's last logged set for each of `exerciseNames`, which is the
 * "Previous" column in the set table — the single most useful number on the
 * screen, because it is what the member is trying to beat.
 *
 * One query for the whole session rather than one per exercise: a 6-exercise
 * day would otherwise be six round trips before the first set is even entered.
 */
export function previousSetsFor(memberId, exerciseNames) {
  if (!exerciseNames.length) return {};
  const placeholders = exerciseNames.map(() => '?').join(', ');
  const rows = all(
    `SELECT s.exercise_name, s.weight_kg, s.reps, s.duration_seconds, s.distance_km, s.est_1rm_kg, l.log_date
     FROM workout_log_sets s
     JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND s.exercise_name IN (${placeholders})
       AND s.set_type != 'warmup' AND s.completed = 1
     ORDER BY s.exercise_name, l.log_date DESC, s.id DESC`,
    [memberId, ...exerciseNames],
  );

  const out = {};
  for (const row of rows) {
    // Rows arrive newest-first per exercise, so the first one wins.
    if (!out[row.exercise_name]) out[row.exercise_name] = row;
  }
  return out;
}

/**
 * Every working set of each exercise's most recent session, in the order they
 * were done — what the next-set suggestion (public/js/nextSet.js) reads to
 * decide whether the member earned a heavier weight. previousSetsFor's single
 * set cannot tell "12 reps on all three sets" from "12, then 9, then 7".
 *
 * Warmups are left out (they say nothing about working capacity); drop sets
 * stay in with their type so the engine can skip them itself.
 */
export function lastSessionSetsFor(memberId, exerciseNames) {
  if (!exerciseNames.length) return {};
  const placeholders = exerciseNames.map(() => '?').join(', ');
  const rows = all(
    `SELECT s.exercise_name, s.log_id, s.set_type, s.weight_kg, s.reps, s.rpe, l.log_date
     FROM workout_log_sets s
     JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND s.exercise_name IN (${placeholders})
       AND s.set_type != 'warmup' AND s.completed = 1
     ORDER BY s.exercise_name, l.log_date DESC, l.id DESC, s.set_number, s.id`,
    [memberId, ...exerciseNames],
  );

  const out = {};
  const sessionOf = {};
  for (const row of rows) {
    // Rows arrive newest session first per exercise; only that session counts.
    sessionOf[row.exercise_name] ??= row.log_id;
    if (row.log_id !== sessionOf[row.exercise_name]) continue;
    (out[row.exercise_name] ??= []).push({
      set_type: row.set_type,
      weight_kg: row.weight_kg,
      reps: row.reps,
      rpe: row.rpe,
      log_date: row.log_date,
    });
  }
  return out;
}

/** Enough distinct weights to read a stack's step off, few enough that a
 * member who changes gyms gets the new gym's step within a few sessions. */
const LOGGED_WEIGHTS_PER_EXERCISE = 12;

/**
 * The most recent distinct weights the member has used on each exercise,
 * newest first — what the next-set suggestion (learnGrid in
 * public/js/nextSet.js) reads to learn that this gym's leg press goes up in
 * 6.5 kg, or that it has 1.25 kg plates. Warmups count: 6.5 kg on the stack is
 * the stack's first rung whatever the set was for.
 */
export function loggedWeightsFor(memberId, exerciseNames) {
  if (!exerciseNames.length) return {};
  const placeholders = exerciseNames.map(() => '?').join(', ');
  const rows = all(
    `SELECT s.exercise_name, s.weight_kg
     FROM workout_log_sets s
     JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND s.exercise_name IN (${placeholders})
       AND s.completed = 1 AND s.weight_kg > 0
     ORDER BY s.exercise_name, l.log_date DESC, l.id DESC, s.id DESC`,
    [memberId, ...exerciseNames],
  );

  const out = {};
  for (const row of rows) {
    const weights = (out[row.exercise_name] ??= []);
    if (weights.length < LOGGED_WEIGHTS_PER_EXERCISE && !weights.includes(row.weight_kg)) weights.push(row.weight_kg);
  }
  return out;
}

const round1 = (value) => Math.round(value * 10) / 10;
const round2 = (value) => Math.round(value * 100) / 100;

/** The fastest pace (seconds per km) among sets that logged both a distance
 * and a time, or null when none did. Lower is better, so it is a min. */
function bestPace(sets) {
  const paces = sets.filter((s) => s.distance_km > 0 && s.duration_seconds > 0).map((s) => s.duration_seconds / s.distance_km);
  return paces.length ? Math.round(Math.min(...paces)) : null;
}

/**
 * One member's whole record on one exercise: every session that included it,
 * newest first, plus the bests and lifetime totals the progress sheet charts.
 *
 * Only ticked sets count. Warmups are listed in a session's sets and add to its
 * volume (as summariseSets does), but they never make a record or a best set —
 * an empty-bar warmup of 20 reps is not the member's "most reps". Bests and
 * totals cover the `limit` most recent sessions, which for anyone short of
 * years of daily logging is all of them.
 */
export function exerciseHistory(memberId, exerciseName, { limit = 200 } = {}) {
  const logs = all(
    `SELECT l.id, l.workout_name, l.log_date, l.started_at
     FROM workout_logs l
     WHERE l.member_id = ?
       AND EXISTS (SELECT 1 FROM workout_log_sets s
                   WHERE s.log_id = l.id AND s.completed = 1 AND s.exercise_name = ? COLLATE NOCASE)
     ORDER BY l.log_date DESC, l.id DESC
     LIMIT ?`,
    [memberId, exerciseName, limit],
  );
  const setRows = logs.length
    ? all(
        `SELECT log_id, set_number, set_type, weight_kg, reps, duration_seconds, distance_km, est_1rm_kg, is_pr
         FROM workout_log_sets
         WHERE log_id IN (${logs.map(() => '?').join(', ')})
           AND completed = 1 AND exercise_name = ? COLLATE NOCASE
         ORDER BY sort_order, id`,
        [...logs.map((l) => l.id), exerciseName],
      )
    : [];

  const byLog = new Map(logs.map((l) => [l.id, []]));
  for (const row of setRows) byLog.get(row.log_id).push(row);

  const records = {
    heaviest_weight_kg: 0,
    best_1rm_kg: 0,
    best_set: null,
    best_session_volume_kg: 0,
    most_reps: 0,
    total_sessions: logs.length,
    total_sets: 0,
    total_reps: 0,
    total_volume_kg: 0,
    // Timed holds and cardio, which a weight-based record would show as 0.
    longest_duration_seconds: 0,
    longest_distance_km: 0,
    best_session_duration_seconds: 0,
    best_session_distance_km: 0,
    best_pace_seconds_per_km: null,
    total_duration_seconds: 0,
    total_distance_km: 0,
    first_logged_on: logs.at(-1)?.log_date ?? null,
    last_logged_on: logs[0]?.log_date ?? null,
  };

  const sessions = logs.map((log) => {
    const sets = byLog.get(log.id);
    const working = sets.filter((s) => s.set_type !== 'warmup');
    let bestSet = null;
    for (const s of working) {
      const volume = s.weight_kg * s.reps;
      if (!bestSet || volume > bestSet.weight_kg * bestSet.reps) bestSet = s;
    }
    const session = {
      log_id: log.id,
      workout_name: log.workout_name,
      log_date: log.log_date,
      started_at: log.started_at,
      sets: sets.map(({ log_id: _logId, ...set }) => set),
      heaviest_weight_kg: Math.max(0, ...working.map((s) => s.weight_kg)),
      best_1rm_kg: Math.max(0, ...working.map((s) => s.est_1rm_kg)),
      best_set: bestSet ? { weight_kg: bestSet.weight_kg, reps: bestSet.reps } : null,
      best_set_volume_kg: bestSet ? round1(bestSet.weight_kg * bestSet.reps) : 0,
      volume_kg: round1(sets.reduce((sum, s) => sum + s.weight_kg * s.reps, 0)),
      total_reps: sets.reduce((sum, s) => sum + s.reps, 0),
      most_reps: Math.max(0, ...working.map((s) => s.reps)),
      longest_duration_seconds: Math.max(0, ...working.map((s) => s.duration_seconds)),
      longest_distance_km: Math.max(0, ...working.map((s) => s.distance_km)),
      duration_seconds: sets.reduce((sum, s) => sum + s.duration_seconds, 0),
      distance_km: round2(sets.reduce((sum, s) => sum + s.distance_km, 0)),
      best_pace_seconds_per_km: bestPace(working),
      has_pr: sets.some((s) => s.is_pr),
    };

    records.heaviest_weight_kg = Math.max(records.heaviest_weight_kg, session.heaviest_weight_kg);
    records.best_1rm_kg = Math.max(records.best_1rm_kg, session.best_1rm_kg);
    records.best_session_volume_kg = Math.max(records.best_session_volume_kg, session.volume_kg);
    records.most_reps = Math.max(records.most_reps, 0, ...working.map((s) => s.reps));
    if (session.best_set && (!records.best_set || session.best_set_volume_kg > records.best_set.volume_kg)) {
      records.best_set = { ...session.best_set, volume_kg: session.best_set_volume_kg, log_date: log.log_date };
    }
    records.total_sets += sets.length;
    records.total_reps += session.total_reps;
    records.total_volume_kg += session.volume_kg;
    records.longest_duration_seconds = Math.max(records.longest_duration_seconds, session.longest_duration_seconds);
    records.longest_distance_km = Math.max(records.longest_distance_km, session.longest_distance_km);
    records.best_session_duration_seconds = Math.max(records.best_session_duration_seconds, session.duration_seconds);
    records.best_session_distance_km = Math.max(records.best_session_distance_km, session.distance_km);
    if (session.best_pace_seconds_per_km !== null) {
      records.best_pace_seconds_per_km = Math.min(records.best_pace_seconds_per_km ?? Infinity, session.best_pace_seconds_per_km);
    }
    records.total_duration_seconds += session.duration_seconds;
    records.total_distance_km += session.distance_km;
    return session;
  });
  records.total_volume_kg = round1(records.total_volume_kg);
  records.total_distance_km = round2(records.total_distance_km);

  return { exercise_name: exerciseName, sessions, records };
}

/** Totals a finished session, so the summary modal and the history list read
 * the same numbers the database stores. Warmups count towards volume — they
 * were still lifted — but sets left unticked do not. */
export function summariseSets(sets) {
  let volume = 0;
  let reps = 0;
  let completed = 0;
  for (const set of sets) {
    if (!set.completed) continue;
    completed += 1;
    reps += set.reps;
    volume += set.weight_kg * set.reps;
  }
  return {
    total_sets: completed,
    total_reps: reps,
    total_volume_kg: Math.round(volume * 10) / 10,
  };
}

/**
 * Which plan drives the member's Workout tab: one of their own if they have
 * switched to it, otherwise the trainer's assignment. `assignment` is returned
 * either way, so the portal can offer the way back to the trainer's plan.
 *
 * The own-plan pointer is re-checked against ownership rather than trusted: a
 * stale pointer (a plan since deleted, or never theirs) falls back to the
 * trainer instead of serving someone else's routine.
 */
export function liveWorkoutFor(memberId) {
  const assignment = get(
    `SELECT a.*, COALESCE(u.name, a.assigned_by_name) AS assigned_by_name, wp.name AS plan_name
     FROM member_workout_assignments a
     JOIN workout_plans wp ON wp.id = a.plan_id
     LEFT JOIN users u ON u.id = a.assigned_by
     WHERE a.member_id = ? AND a.status = 'active'`,
    [memberId],
  );
  const own = get(
    `SELECT wp.id FROM members m JOIN workout_plans wp ON wp.id = m.own_workout_plan_id
     WHERE m.id = ? AND wp.member_id = m.id AND wp.member_created = 1`,
    [memberId],
  );
  if (own) return { assignment: assignment ?? null, source: 'own', plan_id: own.id };
  if (assignment) return { assignment, source: 'trainer', plan_id: assignment.plan_id };
  return { assignment: null, source: null, plan_id: null };
}
