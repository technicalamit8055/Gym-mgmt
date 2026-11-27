import { all, get, run } from './db.js';
import { exerciseHistory, liveWorkoutFor } from './fitness.js';
import { gymNowTime } from './clock.js';
import { effectiveDietTargets, nutritionProfile } from './nutrition.js';
import { mainExercises } from './workoutStats.js';
import { addDays, today } from './validate.js';
import { consistencySummary } from './consistency.js';

/**
 * The coach's daily brief: what the member should know and do today, worked
 * out from their own logs with plain rules. It costs nothing (no AI call), so
 * it can open every chat, sit on Home and be the daily check-in notification.
 *
 * Consistency is counted in weeks against the member's own training days, not
 * in consecutive days: a streak that a rest day breaks would push people to
 * train when they should be recovering.
 */

const round1 = (n) => Math.round(n * 10) / 10;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const muscleName = (group) => String(group ?? '').replace(/_/g, ' ');
/** Groups that say nothing about which muscle is tired. */
const NOT_MUSCLES = new Set(['cardio', 'other', 'full_body']);

/* ── Settings ─────────────────────────────────────────────────────────── */

export const COACH_STYLES = ['friendly', 'tough', 'calm', 'expert'];
export const COACH_LENGTHS = ['short', 'balanced', 'detailed'];

export function coachSettings(memberId) {
  const row = get('SELECT style, length, daily_checkin, checkin_time FROM ai_coach_settings WHERE member_id = ?', [memberId]);
  return {
    style: row?.style ?? 'friendly',
    length: row?.length ?? 'balanced',
    daily_checkin: Boolean(row?.daily_checkin),
    checkin_time: row?.checkin_time ?? '08:00',
  };
}

export function saveCoachSettings(memberId, patch) {
  const next = { ...coachSettings(memberId) };
  for (const key of Object.keys(next)) if (patch[key] !== undefined && patch[key] !== null) next[key] = patch[key];
  run(
    `INSERT INTO ai_coach_settings (member_id, style, length, daily_checkin, checkin_time) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(member_id) DO UPDATE SET style = excluded.style, length = excluded.length,
       daily_checkin = excluded.daily_checkin, checkin_time = excluded.checkin_time, updated_at = datetime('now')`,
    [memberId, next.style, next.length, next.daily_checkin ? 1 : 0, next.checkin_time],
  );
  return coachSettings(memberId);
}

/* ── Pieces ───────────────────────────────────────────────────────────── */

/** The plan day that is up next: the one after the last they logged. */
export function nextPlanDay(memberId) {
  const { plan_id: planId } = liveWorkoutFor(memberId);
  if (!planId) return null;
  const days = all('SELECT id, day_name FROM workout_plan_days WHERE plan_id = ? ORDER BY sort_order, day_number', [planId]);
  if (!days.length) return null;
  const last = get(
    `SELECT day_id FROM workout_logs WHERE member_id = ? AND plan_id = ? AND day_id IS NOT NULL
     ORDER BY log_date DESC, id DESC LIMIT 1`,
    [memberId, planId],
  );
  const day = days[((last ? days.findIndex((d) => d.id === last.day_id) : -1) + 1) % days.length];
  const exercises = all(
    'SELECT exercise_name, muscle_group FROM workout_plan_exercises WHERE day_id = ? ORDER BY sort_order, id',
    [day.id],
  );
  return {
    plan_id: planId,
    day_id: day.id,
    name: day.day_name,
    exercises: exercises.length,
    muscles: [...new Set(exercises.map((e) => e.muscle_group))].filter((g) => !NOT_MUSCLES.has(g)),
  };
}

/** How many of this week's training days are done, and for how many weeks in a
 * row they reached their own number. This week only adds to the run once it is
 * reached — it never breaks it while there are days left. A week covered by a
 * streak freeze keeps the run going (see src/consistency.js, which this reads
 * so the coach and the streak card can never disagree). */
export function weeklyConsistency(memberId, on = today()) {
  const summary = consistencySummary(memberId, on);
  return {
    done: summary.week.done,
    goal: summary.week.goal,
    weeks: summary.streak_weeks,
    days_left: summary.week.days_left,
    frozen: summary.week.status === 'frozen' ? summary.week.freeze_reason : null,
    freezes_available: summary.freezes.available,
    workouts_total: summary.milestones.total,
  };
}

/** Which muscles are fresh and which are still recovering, from the working
 * sets of the last few days. A rule of thumb, and labelled as one. */
export function muscleRecovery(memberId, on = today()) {
  const rows = all(
    `SELECT s.muscle_group AS muscle, l.log_date AS date, COUNT(*) AS sets
     FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date BETWEEN ? AND ? AND s.completed = 1 AND s.set_type != 'warmup'
     GROUP BY s.muscle_group, l.log_date ORDER BY l.log_date DESC`,
    [memberId, addDays(on, -28), on],
  );
  const latest = new Map();
  for (const row of rows) if (row.muscle && !NOT_MUSCLES.has(row.muscle) && !latest.has(row.muscle)) latest.set(row.muscle, row);
  const recovering = [];
  const fresh = [];
  for (const row of latest.values()) {
    const ago = daysBetween(row.date, on);
    const tired = ago === 0 ? row.sets >= 2 : ago === 1 ? row.sets >= 4 : ago === 2 && row.sets >= 10;
    (tired ? recovering : fresh).push({ muscle: muscleName(row.muscle), days_ago: ago, sets: row.sets });
  }
  fresh.sort((a, b) => b.days_ago - a.days_ago);
  return { recovering: recovering.slice(0, 5), fresh: fresh.slice(0, 5) };
}

/** Lifts they do often whose best has not moved over the last four sessions. */
function stalledLift(memberId) {
  for (const lift of mainExercises(memberId, { limit: 6 })) {
    if (lift.sessions < 5 || !(lift.best_1rm_kg > 0)) continue;
    const { sessions } = exerciseHistory(memberId, lift.exercise_name, { limit: 8 });
    const bests = sessions.map((s) => s.best_1rm_kg).filter((n) => n > 0);
    if (bests.length < 5) continue;
    const recent = Math.max(...bests.slice(0, 3));
    const before = Math.max(...bests.slice(3));
    if (recent <= before && daysBetween(sessions[0].log_date, today()) <= 21) return { name: lift.exercise_name, sessions: 3 };
  }
  return null;
}

function weightTrend(memberId, on) {
  const rows = all('SELECT log_date, weight_kg FROM body_weight_logs WHERE member_id = ? AND log_date >= ? ORDER BY log_date', [
    memberId,
    addDays(on, -30),
  ]);
  if (rows.length < 2) return null;
  const [first, last] = [rows[0], rows.at(-1)];
  const days = daysBetween(first.log_date, last.log_date);
  if (days < 7) return null;
  const change = round1(last.weight_kg - first.weight_kg);
  return { change_kg: change, days, per_week_kg: Math.round((change / days) * 700) / 100, latest_kg: last.weight_kg };
}

/* ── The brief ────────────────────────────────────────────────────────── */

export function coachBrief(memberId, { on = today(), now = gymNowTime() } = {}) {
  const hour = Number(now.slice(0, 2));
  const part = hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : hour < 22 ? 'evening' : 'night';
  const name = get('SELECT first_name FROM members WHERE id = ?', [memberId])?.first_name ?? '';
  const profile = nutritionProfile(memberId);
  const week = weeklyConsistency(memberId, on);
  const next = nextPlanDay(memberId);
  const recovery = muscleRecovery(memberId, on);
  const trainedToday = get('SELECT workout_name, total_sets FROM workout_logs WHERE member_id = ? AND log_date = ? ORDER BY id DESC LIMIT 1', [memberId, on]);
  const lastDate = get('SELECT MAX(log_date) AS d FROM workout_logs WHERE member_id = ?', [memberId])?.d ?? null;
  const daysOff = lastDate ? daysBetween(lastDate, on) : null;

  const { targets } = effectiveDietTargets(memberId);
  const food = get(
    `SELECT COALESCE(SUM(e.calories), 0) AS calories, COALESCE(SUM(e.protein_g), 0) AS protein_g, COUNT(e.id) AS items
     FROM diet_logs d JOIN diet_log_entries e ON e.diet_log_id = d.id WHERE d.member_id = ? AND d.log_date = ?`,
    [memberId, on],
  );
  const water = get('SELECT water_ml FROM diet_logs WHERE member_id = ? AND log_date = ?', [memberId, on])?.water_ml ?? 0;
  const proteinLeft = Math.max(0, Math.round(targets.target_protein_g - food.protein_g));
  const caloriesLeft = Math.round(targets.target_calories - food.calories);

  const records = all(
    `SELECT DISTINCT s.exercise_name AS name FROM workout_log_sets s JOIN workout_logs l ON l.id = s.log_id
     WHERE l.member_id = ? AND l.log_date >= ? AND s.is_pr = 1 LIMIT 3`,
    [memberId, addDays(on, -6)],
  ).map((r) => r.name);
  const stalled = stalledLift(memberId);
  const trend = weightTrend(memberId, on);

  /* What is worth saying, most useful first. Each carries the question a tap
     asks the coach. */
  const insights = [];
  if (trainedToday) {
    insights.push({
      icon: 'checkCircle',
      title: `${trainedToday.workout_name} done`,
      text: `${plural(trainedToday.total_sets ?? 0, 'set')} in the book. Recovery is where it turns into results.`,
      ask: 'Review today’s workout: what went well and what should I change next time?',
    });
  } else if (week.frozen) {
    // They told us they are away or unwell: no "days since your last workout".
    insights.push({
      icon: 'heartPulse',
      title: 'This week is frozen',
      text: `Your ${plural(week.weeks, 'week')} streak is safe. ${week.frozen === 'illness' || week.frozen === 'injury' ? 'Rest up.' : 'Enjoy the break.'}`,
      ask: week.frozen === 'travel'
        ? 'I’m travelling this week. Give me a 20-minute hotel-room workout with no equipment.'
        : 'I’m taking this week off to recover. What should I do to come back strong?',
    });
  } else if (daysOff !== null && daysOff >= 5) {
    insights.push({
      icon: 'dumbbell',
      title: `${daysOff} days since your last workout`,
      text: 'No problem. A shorter session is an easy way back in.',
      ask: 'I’ve had a few days off. Give me an easy 30-minute workout to get back into it.',
    });
  }
  if (records.length) {
    insights.push({
      icon: 'trophy',
      title: `${plural(records.length, 'new record')} this week`,
      text: records.join(', '),
      ask: `I hit a new record on ${records[0]}. Show my progress and what to aim for next.`,
    });
  }
  if (stalled) {
    insights.push({
      icon: 'trendUp',
      title: `${stalled.name} has levelled off`,
      text: `No new best in your last ${stalled.sessions} sessions. There are a few good ways to get it moving.`,
      ask: `My ${stalled.name} has stalled. Look at my history and give me a plan to get it moving again.`,
    });
  }
  if (food.items && hour >= 15 && targets.target_protein_g && food.protein_g < targets.target_protein_g * 0.65) {
    insights.push({
      icon: 'utensils',
      title: `${proteinLeft}g protein to go`,
      text: 'One solid dinner covers most of it.',
      ask: `I have ${proteinLeft}g protein left today. Give me a dinner from foods I usually eat that covers it.`,
    });
  }
  const tiredToday = next && !trainedToday
    ? next.muscles.map(muscleName).filter((m) => recovery.recovering.some((r) => r.muscle === m && r.days_ago > 0))
    : [];
  if (tiredToday.length) {
    insights.push({
      icon: 'heartPulse',
      title: `${tiredToday.slice(0, 2).join(' and ')} may still be recovering`,
      text: `Your next day, ${next.name}, works ${tiredToday.length === 1 ? 'it' : 'them'} again.`,
      ask: `My next day is ${next.name} but my ${tiredToday[0]} was trained recently. Should I train it, adjust it or rest?`,
    });
  }
  if (trend && profile.goal !== 'maintain') {
    const wanted = profile.goal === 'lose' ? -1 : 1;
    const onTrack = Math.sign(trend.change_kg) === wanted;
    insights.push({
      icon: 'activity',
      title: `${trend.change_kg > 0 ? '+' : ''}${trend.change_kg} kg in ${trend.days} days`,
      text: onTrack ? 'Moving the way you want.' : 'Not moving the way you planned yet — a small change usually does it.',
      ask: 'Look at my weight trend and what I eat. Am I on track for my goal, and what one thing should I change?',
    });
  }

  const headline = trainedToday
    ? week.done >= week.goal
      ? `Week done: ${week.done} of ${week.goal} workouts. Enjoy the recovery.`
      : `Nice work today. ${plural(week.goal - week.done, 'workout')} left this week.`
    : next
      ? `Up next: ${next.name}, ${plural(next.exercises, 'exercise')}.`
      : lastDate
        ? `${week.done} of ${week.goal} workouts this week.`
        : 'Tell me your goal and I’ll build your first plan.';

  const prompts = [];
  if (!lastDate && !next) prompts.push(['sparkle', 'Build me a workout plan']);
  else if (trainedToday) prompts.push(['activity', 'Review today’s workout']);
  else prompts.push(['dumbbell', 'What should I train today?']);
  if (hour < 11) prompts.push(['utensils', 'Plan my meals for today']);
  else if (hour < 16) prompts.push(['utensils', 'What should I eat next?']);
  else prompts.push(['utensils', 'What should I have for dinner?']);
  prompts.push(['camera', 'Scan my meal']);
  prompts.push(lastDate ? ['barChart', 'How was my week?'] : ['target', 'Help me set a realistic goal']);
  prompts.push(['timer', 'I only have 20 minutes today']);
  if (records.length || lastDate) prompts.push(['trendUp', 'Show my strength progress']);

  return {
    greeting: part === 'night' ? `Hi ${name}`.trim() : `Good ${part}, ${name}`.replace(/, $/, ''),
    headline,
    week,
    next_day: next,
    trained_today: trainedToday ? trainedToday.workout_name : null,
    food: {
      calories_left: caloriesLeft,
      protein_left: proteinLeft,
      calories: Math.round(food.calories),
      protein_g: Math.round(food.protein_g),
      target_calories: targets.target_calories,
      target_protein_g: targets.target_protein_g,
      water_ml: water,
      target_water_ml: targets.target_water_ml,
    },
    recovery,
    insights: insights.slice(0, 3),
    prompts: prompts.map(([icon, text]) => ({ icon, text })),
  };
}

/** The daily check-in as a notification: the same brief in a line. */
export function checkinMessage(memberId, { on, now }) {
  const brief = coachBrief(memberId, { on, now });
  const bits = [brief.headline];
  if (brief.insights[0] && !brief.insights[0].title.startsWith('Week')) bits.push(`${brief.insights[0].title}.`);
  else if (brief.food.target_protein_g) bits.push(`Protein target: ${brief.food.target_protein_g}g.`);
  return { title: `${brief.greeting} 👋`, body: bits.join(' ') };
}

/** Members whose check-in is on, with a device to receive it. One who has left
 * the last few unread is left alone until they open the app again. */
export function checkinMembers() {
  return all(
    `SELECT s.member_id, s.checkin_time FROM ai_coach_settings s JOIN members m ON m.id = s.member_id
     WHERE s.daily_checkin = 1 AND m.status = 'active'
       AND EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.member_id = s.member_id)`,
  ).filter(({ member_id: id }) => {
    const recent = all(
      "SELECT read_at FROM member_notifications WHERE member_id = ? AND dedupe_key LIKE 'coach:%' ORDER BY id DESC LIMIT 4",
      [id],
    );
    if (recent.length < 4 || recent.some((n) => n.read_at)) return true;
    // Back in the app since the last one: start again.
    return Boolean(
      get(
        `SELECT 1 AS ok FROM workout_logs WHERE member_id = ? AND log_date >= ?
         UNION SELECT 1 FROM ai_coach_usage WHERE member_id = ? AND created_at >= datetime('now', '-2 days')`,
        [id, addDays(today(), -2), id],
      ),
    );
  });
}
