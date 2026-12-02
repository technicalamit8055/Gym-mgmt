/**
 * Quick-add suggestions for the food sheet, shown before the member types:
 * what they usually eat for this meal and around this time of day, and
 * yesterday's same meal to copy in one tap.
 *
 * "Usually" is learnt from their own diary, nothing else:
 *
 *   - every time a food was logged in this meal slot in the last 60 days
 *     counts, newer times counting more (half as much every three weeks), so
 *     last month's oats routine gives way to this week's poha;
 *   - a food logged in another slot within 90 minutes of the time it is now
 *     counts half — the 11 am banana the member files under "snack" one day
 *     and "breakfast" the next. Only entries logged on the day they are dated
 *     say anything about the clock: back-filling yesterday's dinner at 9 am
 *     is not a 9 am dinner.
 *
 * Foods already in this meal today are left out — they are eaten. Each
 * suggestion repeats the amount the member had last time, as Recent does.
 */

import { all, get, run, tx } from './db.js';
import { notFound } from './errors.js';
import { addDays } from './validate.js';

const LOOKBACK_DAYS = 60;
const HALF_LIFE_DAYS = 21;
const NEAR_MINUTES = 90;
const MAX_SUGGESTIONS = 6;

const keyOf = (entry) => (entry.food_id ? `id:${entry.food_id}` : `name:${String(entry.food_name).toLowerCase()}`);

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** `logged_at` (UTC, "YYYY-MM-DD HH:MM:SS") on the member's clock, `tz`
 * minutes ahead of UTC: { date, minutes } — minutes since local midnight. */
function localTime(loggedAt, tz) {
  const at = Date.parse(`${String(loggedAt).replace(' ', 'T')}Z`);
  if (Number.isNaN(at)) return null;
  const local = new Date(at + tz * 60_000);
  return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** Distance between two times of day, round the clock: 23:30 and 00:15 are 45 minutes apart. */
const clockGap = (a, b) => {
  const d = Math.abs(a - b) % 1440;
  return Math.min(d, 1440 - d);
};

function libraryFoods(ids) {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!wanted.length) return new Map();
  return new Map(all(`SELECT * FROM food_library WHERE id IN (${wanted.map(() => '?').join(', ')})`, wanted).map((f) => [f.id, f]));
}

const mealEntries = (memberId, logDate, mealType) =>
  all(
    `SELECT e.* FROM diet_log_entries e JOIN diet_logs l ON l.id = e.diet_log_id
     WHERE l.member_id = ? AND l.log_date = ? AND e.meal_type = ?
     ORDER BY e.logged_at, e.id`,
    [memberId, logDate, mealType],
  );

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * { meal_type, usual: [...], yesterday } for `mealType` on `logDate`.
 *   usual     — rows shaped like the foods endpoint's `recent` (the last
 *               entry's figures plus its library `food`), with `times` and a
 *               `reason` ('meal' or 'time')
 *   yesterday — { log_date, meal_type, items, totals } or null when that meal
 *               was empty
 * `minutes` (local time of day) and `tz` (minutes ahead of UTC) are the
 * phone's; without `minutes` only the meal slot counts.
 */
export function foodSuggestions(memberId, { logDate, mealType, minutes = null, tz = 0 }) {
  const since = addDays(logDate, -LOOKBACK_DAYS);
  const entries = all(
    `SELECT e.*, l.log_date FROM diet_log_entries e JOIN diet_logs l ON l.id = e.diet_log_id
     WHERE l.member_id = ? AND l.log_date BETWEEN ? AND ?
     ORDER BY e.logged_at, e.id`,
    [memberId, since, logDate],
  );

  const eatenNow = new Set(entries.filter((e) => e.log_date === logDate && e.meal_type === mealType).map(keyOf));
  const tally = new Map();
  for (const entry of entries) {
    const key = keyOf(entry);
    if (eatenNow.has(key)) continue;
    const age = Math.max(0, daysBetween(entry.log_date, logDate));
    const weight = 0.5 ** (age / HALF_LIFE_DAYS);
    let slot = 0;
    let near = 0;
    if (entry.meal_type === mealType) slot = weight;
    else if (minutes !== null) {
      const local = localTime(entry.logged_at, tz);
      if (local && local.date === entry.log_date && clockGap(local.minutes, minutes) <= NEAR_MINUTES) near = weight / 2;
    }
    if (!slot && !near) continue;
    const t = tally.get(key) ?? { score: 0, slotScore: 0, times: 0, last: entry };
    t.score += slot + near;
    t.slotScore += slot;
    t.times += 1;
    // Entries come oldest first, so the last one seen is the latest amount.
    t.last = entry;
    tally.set(key, t);
  }

  const ranked = [...tally.values()]
    .sort((a, b) => b.score - a.score || String(b.last.logged_at).localeCompare(String(a.last.logged_at)))
    .slice(0, MAX_SUGGESTIONS);
  const library = libraryFoods(ranked.map((t) => t.last.food_id));
  const usual = ranked.map(({ last, times, slotScore, score }) => ({
    food_id: last.food_id,
    food_name: last.food_name,
    quantity: last.quantity,
    serving_unit: last.serving_unit,
    calories: last.calories,
    protein_g: last.protein_g,
    carbs_g: last.carbs_g,
    fats_g: last.fats_g,
    fiber_g: last.fiber_g,
    sugar_g: last.sugar_g,
    meal_type: last.meal_type,
    last_logged: last.logged_at,
    times,
    reason: slotScore >= score / 2 ? 'meal' : 'time',
    food: library.get(last.food_id) ?? null,
  }));

  const yesterdayDate = addDays(logDate, -1);
  const before = mealEntries(memberId, yesterdayDate, mealType);
  // Once every food of it is in today's meal — copied, or eaten again one by
  // one — there is nothing left to copy, and offering it would double it.
  const yesterday = before.length && !before.every((e) => eatenNow.has(keyOf(e)))
    ? {
        log_date: yesterdayDate,
        meal_type: mealType,
        items: before.map((e) => ({
          food_name: e.food_name,
          quantity: e.quantity,
          serving_unit: e.serving_unit,
          calories: e.calories,
          protein_g: e.protein_g,
        })),
        totals: {
          calories: before.reduce((sum, e) => sum + e.calories, 0),
          protein_g: round1(before.reduce((sum, e) => sum + e.protein_g, 0)),
        },
      }
    : null;

  return { meal_type: mealType, usual, yesterday };
}

/**
 * Copies every entry of one meal on `fromDate` into `toMeal` on `toDate`,
 * figures and all — the same plate again, not a re-weighed one. Returns the
 * new entries. `ensureLog(memberId, date)` makes the day's diet_logs row.
 */
export function copyMeal(memberId, { fromDate, fromMeal, toDate, toMeal }, ensureLog) {
  const source = mealEntries(memberId, fromDate, fromMeal);
  if (!source.length) throw notFound('There is nothing logged in that meal to copy');
  return tx(() => {
    const log = ensureLog(memberId, toDate);
    return source.map((e) => {
      const info = run(
        `INSERT INTO diet_log_entries
           (diet_log_id, meal_type, food_id, food_name, quantity, serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [log.id, toMeal, e.food_id, e.food_name, e.quantity, e.serving_unit, e.calories, e.protein_g, e.carbs_g, e.fats_g, e.fiber_g, e.sugar_g],
      );
      return get('SELECT * FROM diet_log_entries WHERE id = ?', [info.lastInsertRowid]);
    });
  });
}
