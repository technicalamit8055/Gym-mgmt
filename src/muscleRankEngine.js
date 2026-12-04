import { muscleLabel } from './muscles.js';

/**
 * Muscle ranks: the RPG-style progression that turns completed working sets
 * into a rank per muscle, per macro pillar and for the athlete overall.
 *
 * This file is the pure engine. It never touches a database: src/muscleRanks.js
 * loads a member's sets, training days, weekly goals and freezes and hands them
 * here. Like the consistency streak, nothing is stored. The whole history is
 * re-walked on every read, so a workout logged late or a set an admin corrects
 * simply changes the answer, with no ledger to repair.
 *
 * Points:
 *  - Every completed working set (not a warmup, not an unticked row) is worth
 *    POINTS_PER_SET to the muscle it targets and half that to each muscle that
 *    assists it. The weight and reps don't matter: a set is a set, so a
 *    bodyweight move ranks a muscle as fairly as a barbell one.
 *  - cardio, full_body and other are not muscles, so they earn nothing.
 *    A full-body move still pays its assisting muscles.
 *
 * Ranks: eight tiers, Silver to Radiant, each split into divisions I, II and
 * III, which gives 24 steps. The cost of each step grows roughly linearly
 * (the thresholds follow a curve of about points ∝ step²). The curve is
 * pinned at two points: a muscle trained at REFERENCE_WEEKLY_POINTS a week
 * (about 12 direct working sets) reaches Gold I in GOLD_AFTER_WEEKS and
 * Radiant I in RADIANT_AFTER_WEEKS.
 *
 * Decay: each finished week in which the member trained on fewer days than
 * their weekly goal (the same goal the streak uses) costs every ranked muscle
 * DECAY_PER_MISSED_DAY of its points per missed day, compounded. It is gentle
 * on purpose:
 *  - It never takes a muscle below DECAY_FLOOR of its peak.
 *  - The week a member first trains is never judged, since they joined part
 *    of the way through it.
 *  - A week they froze ahead of time (travel, illness) is never judged either.
 *  - The week in progress is judged only once it ends.
 *
 * Comeback boost: a muscle that decay drops below the rank it peaked at earns
 * double points until it climbs back to the floor of that peak rank. A set
 * that crosses the line is split: the part needed to get back is doubled and
 * the rest is earned at the normal rate.
 */

export const POINTS_PER_SET = 10;
export const SECONDARY_SHARE = 0.5;

export const TIERS = ['silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'radiant'];
export const DIVISIONS = ['I', 'II', 'III'];

/** What "consistent training" means for one muscle, in points a week. */
export const REFERENCE_WEEKLY_POINTS = 120;
export const GOLD_AFTER_WEEKS = 1;
export const RADIANT_AFTER_WEEKS = 52;

export const DECAY_PER_MISSED_DAY = 0.02;
export const DECAY_FLOOR = 0.5;
export const BOOST_MULTIPLIER = 2;

/**
 * The seven macro pillars and how much each muscle weighs in its pillar. The
 * weights sum to 1 within a pillar, so a pillar whose muscles all train evenly
 * climbs at the same rate as one of them. The big movers count for more than
 * a muscle that mostly gets trained as a helper (forearms, neck, abductors).
 */
export const PILLARS = {
  chest: { chest: 1 },
  back: { lats: 0.35, upper_back: 0.3, lower_back: 0.15, traps: 0.15, neck: 0.05 },
  shoulders: { shoulders: 1 },
  arms: { biceps: 0.4, triceps: 0.4, forearms: 0.2 },
  core: { abdominals: 1 },
  glutes: { glutes: 0.8, abductors: 0.2 },
  legs: { quadriceps: 0.4, hamstrings: 0.3, calves: 0.15, adductors: 0.15 },
};

/** Every muscle that earns points, each in exactly one pillar. */
export const RANKED_MUSCLES = Object.values(PILLARS).flatMap((weights) => Object.keys(weights));
const RANKED = new Set(RANKED_MUSCLES);
export const PILLAR_OF = Object.fromEntries(
  Object.entries(PILLARS).flatMap(([pillar, weights]) => Object.keys(weights).map((muscle) => [muscle, pillar])),
);

/* ── The curve ────────────────────────────────────────────────────────── */

/** Points needed for each of the 24 steps, Silver I (0) to Radiant III. The
 * curve is solved through the Gold I and Radiant I anchors, and each step is
 * rounded to the nearest 10, which keeps both anchors exact. */
function buildThresholds() {
  const goldStep = DIVISIONS.length;
  const radiantStep = DIVISIONS.length * (TIERS.length - 1);
  const goldAt = REFERENCE_WEEKLY_POINTS * GOLD_AFTER_WEEKS;
  const radiantAt = REFERENCE_WEEKLY_POINTS * RADIANT_AFTER_WEEKS;
  const exponent = Math.log(radiantAt / goldAt) / Math.log(radiantStep / goldStep);
  const scale = goldAt / goldStep ** exponent;
  return Array.from({ length: TIERS.length * DIVISIONS.length }, (_, step) => Math.round((scale * step ** exponent) / 10) * 10);
}
export const THRESHOLDS = Object.freeze(buildThresholds());

const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const round2 = (n) => Math.round(n * 100) / 100;

/** "Gold II" for step 4. */
export function rankLabel(step) {
  return `${capital(TIERS[Math.floor(step / DIVISIONS.length)])} ${DIVISIONS[step % DIVISIONS.length]}`;
}

/** The step (0 = Silver I … 23 = Radiant III) a points total stands on. */
export function rankIndex(points) {
  let step = 0;
  while (step + 1 < THRESHOLDS.length && points >= THRESHOLDS[step + 1]) step += 1;
  return step;
}

/**
 * Everything a screen needs to draw one rank: the tier and division, the
 * points, and how far it is to the next step. Points beyond Radiant III keep
 * counting, but there is no next step to show.
 */
export function rankOf(points) {
  const total = Math.max(0, Number(points) || 0);
  const index = rankIndex(total);
  const floor = THRESHOLDS[index];
  const nextAt = THRESHOLDS[index + 1];
  return {
    index,
    tier: TIERS[Math.floor(index / DIVISIONS.length)],
    division: DIVISIONS[index % DIVISIONS.length],
    label: rankLabel(index),
    points: Math.floor(total),
    floor,
    next: nextAt === undefined ? null : { label: rankLabel(index + 1), at: nextAt, left: Math.ceil(nextAt - total) },
    progress: nextAt === undefined ? 1 : round2((total - floor) / (nextAt - floor)),
  };
}

/** The whole ladder, for a "how ranks work" sheet. */
export function rankLadder() {
  return TIERS.map((tier, t) => ({
    tier,
    label: capital(tier),
    divisions: DIVISIONS.map((division, d) => ({ division, label: rankLabel(t * DIVISIONS.length + d), at: THRESHOLDS[t * DIVISIONS.length + d] })),
  }));
}

/* ── Points for one set ───────────────────────────────────────────────── */

/** A completed set that is not a warmup. A missing `completed` counts as done,
 * as the database column defaults it. */
export function isWorkingSet(set) {
  return set.set_type !== 'warmup' && set.completed !== 0 && set.completed !== false;
}

/**
 * What one set earns: `{ muscle: points }`. The primary muscle (the set's
 * muscle_group) earns full points, each distinct assisting muscle half. A
 * muscle named as both primary and assisting earns only the full points.
 */
export function pointsForSet(set) {
  const earned = {};
  if (!isWorkingSet(set)) return earned;
  const primary = set.muscle_group;
  if (RANKED.has(primary)) earned[primary] = POINTS_PER_SET;
  for (const muscle of set.secondary_muscles ?? []) {
    if (muscle === primary || !RANKED.has(muscle) || muscle in earned) continue;
    earned[muscle] = POINTS_PER_SET * SECONDARY_SHARE;
  }
  return earned;
}

/* ── The timeline ─────────────────────────────────────────────────────── */

/** validate.js has the same helper, but importing it would drag in the
 * database through its clock re-export, and this module stays pure. */
function addDays(isoDate, days) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The Monday of a date's week (same rule as the streak). */
export function weekStart(date) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

/**
 * Turns a member's raw history into the ordered events the walk replays: their
 * sets day by day, and a decay event at the close of each finished week in
 * which they trained on fewer days than their goal.
 *
 * @param {{
 *   sets: {date: string, muscle_group: string, secondary_muscles?: string[], set_type?: string, completed?: number}[],
 *   trainingDays: string[],            gym-local dates trained (a check-in or a logged workout)
 *   goalFor?: (week: string) => number, the weekly goal a week was held to
 *   frozenWeeks?: string[],            Mondays of weeks frozen ahead of time
 *   on: string,                        the date to rank as of
 * }} history
 */
export function buildTimeline({ sets = [], trainingDays = [], goalFor = () => 3, frozenWeeks = [], on }) {
  const ordered = sets.filter((s) => s.date <= on).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const days = [...new Set(trainingDays)].filter((d) => d <= on).sort();
  const first = [days[0], ordered[0]?.date].filter(Boolean).sort()[0];
  if (!first) return [];

  const daysPerWeek = new Map();
  for (const day of days) daysPerWeek.set(weekStart(day), (daysPerWeek.get(weekStart(day)) ?? 0) + 1);
  const frozen = new Set(frozenWeeks);
  const firstWeek = weekStart(first);
  const events = [];
  let i = 0;
  for (let week = firstWeek; ; week = addDays(week, 7)) {
    const next = addDays(week, 7);
    while (i < ordered.length && ordered[i].date < next) events.push({ type: 'set', ...ordered[i++] });
    if (next > on) break; // This week is still running.
    if (week === firstWeek || frozen.has(week)) continue;
    const missed = Math.max(0, goalFor(week) - (daysPerWeek.get(week) ?? 0));
    if (missed > 0) events.push({ type: 'decay', date: next, week, missed });
  }
  return events;
}

/* ── The walk ─────────────────────────────────────────────────────────── */

const freshMuscle = () => ({ points: 0, peak: 0, boost_to: null, sets: 0, assist_sets: 0, bonus: 0, decayed: 0, last_trained: null });

/** Adds a set's points to one muscle, doubled while it is boosted. */
function award(state, base) {
  let gain = base;
  if (state.boost_to !== null) {
    const gap = state.boost_to - state.points;
    gain = base * BOOST_MULTIPLIER <= gap ? base * BOOST_MULTIPLIER : gap + (base - gap / BOOST_MULTIPLIER);
    state.bonus = round2(state.bonus + gain - base);
  }
  state.points = round2(state.points + gain);
  state.peak = Math.max(state.peak, state.points);
  if (state.boost_to !== null && state.points >= state.boost_to) state.boost_to = null;
}

/** Applies a week's decay to one muscle. Returns the points it lost. */
function decay(state, missed) {
  if (state.points <= 0) return 0;
  const target = round2(Math.max(state.peak * DECAY_FLOOR, state.points * (1 - DECAY_PER_MISSED_DAY) ** missed));
  const lost = round2(state.points - target);
  if (lost <= 0) return 0;
  state.points = target;
  state.decayed = round2(state.decayed + lost);
  const peakStep = rankIndex(state.peak);
  if (rankIndex(state.points) < peakStep) state.boost_to = THRESHOLDS[peakStep];
  return lost;
}

/**
 * Replays a timeline from nothing. Returns each ranked muscle's raw state and
 * every decay that happened.
 */
export function walkRanks(timeline) {
  const muscles = new Map(RANKED_MUSCLES.map((muscle) => [muscle, freshMuscle()]));
  const decays = [];
  for (const event of timeline) {
    if (event.type === 'set') {
      for (const [muscle, points] of Object.entries(pointsForSet(event))) {
        const state = muscles.get(muscle);
        award(state, points);
        if (muscle === event.muscle_group) state.sets += 1;
        else state.assist_sets += 1;
        state.last_trained = event.date;
      }
    } else if (event.type === 'decay') {
      let lost = 0;
      const boosted = [];
      for (const [muscle, state] of muscles) {
        const wasBoosted = state.boost_to !== null;
        lost += decay(state, event.missed);
        if (!wasBoosted && state.boost_to !== null) boosted.push(muscle);
      }
      decays.push({ week: event.week, on: event.date, missed: event.missed, points_lost: round2(lost), boosted });
    }
  }
  return { muscles, decays };
}

/* ── Rollups ──────────────────────────────────────────────────────────── */

/** A pillar's raw points: the weighted mix of its muscles' points. */
export function pillarPoints(pillar, pointsOf) {
  return round2(Object.entries(PILLARS[pillar]).reduce((sum, [muscle, weight]) => sum + weight * (pointsOf(muscle) ?? 0), 0));
}

/** The athlete's raw points: the plain average of the seven pillars, so a
 * neglected pillar holds the overall rank back as much as a strong one lifts
 * it. */
export function athletePoints(pillarTotals) {
  const values = Object.keys(PILLARS).map((pillar) => pillarTotals[pillar] ?? 0);
  return round2(values.reduce((a, b) => a + b, 0) / values.length);
}

/** The walk's raw state, as the API shows it. */
export function rankSummary({ muscles, decays }) {
  const muscleRows = [...muscles].map(([muscle, s]) => ({
    muscle,
    label: muscleLabel(muscle),
    pillar: PILLAR_OF[muscle],
    rank: rankOf(s.points),
    peak: { index: rankIndex(s.peak), label: rankLabel(rankIndex(s.peak)), points: Math.floor(s.peak) },
    boost:
      s.boost_to === null
        ? null
        : { multiplier: BOOST_MULTIPLIER, until: rankLabel(rankIndex(s.peak)), at: s.boost_to, left: Math.ceil(s.boost_to - s.points) },
    sets: s.sets,
    assist_sets: s.assist_sets,
    bonus_points: Math.floor(s.bonus),
    decayed_points: Math.floor(s.decayed),
    last_trained: s.last_trained,
  }));

  const pillarTotals = Object.fromEntries(Object.keys(PILLARS).map((pillar) => [pillar, pillarPoints(pillar, (m) => muscles.get(m).points)]));
  const pillars = Object.keys(PILLARS).map((pillar) => ({
    pillar,
    label: capital(pillar),
    rank: rankOf(pillarTotals[pillar]),
    boosted: Object.keys(PILLARS[pillar]).some((m) => muscles.get(m).boost_to !== null),
    muscles: Object.keys(PILLARS[pillar]),
  }));
  const byPoints = [...pillars].sort((a, b) => pillarTotals[b.pillar] - pillarTotals[a.pillar]);
  const anyPoints = pillars.some((p) => pillarTotals[p.pillar] > 0);

  return {
    athlete: {
      rank: rankOf(athletePoints(pillarTotals)),
      strongest: anyPoints ? byPoints[0].pillar : null,
      weakest: anyPoints ? byPoints[byPoints.length - 1].pillar : null,
    },
    pillars,
    muscles: muscleRows,
    decay: {
      per_missed_day: DECAY_PER_MISSED_DAY,
      floor: DECAY_FLOOR,
      recent: decays.slice(-8).reverse(),
    },
    rules: {
      points_per_set: POINTS_PER_SET,
      secondary_points: POINTS_PER_SET * SECONDARY_SHARE,
      boost_multiplier: BOOST_MULTIPLIER,
      ladder: rankLadder(),
    },
  };
}

/* ── What one workout changed ─────────────────────────────────────────── */

/**
 * The difference between two summaries (rankSummary's shape), taken just
 * before and just after a workout is saved: what the finish screen
 * celebrates.
 *
 *  - athlete / pillars / muscles: every rank that went up, with the rank it
 *    left and the one it reached. `tier_up` marks a new tier (Gold to
 *    Platinum), not just a new division.
 *  - comebacks: muscles whose comeback boost ended because they got back to
 *    their peak rank.
 *  - gains: the points each muscle earned, biggest first, with the bonus the
 *    boost added.
 *  - celebrate: whether this is worth the full-screen moment. That means the
 *    athlete or a pillar ranked up, or a muscle reached a new tier. A muscle
 *    moving up a division is too frequent early on (Silver II is one set
 *    away), so it shows only in the summary.
 */
export function rankChanges(before, after) {
  const step = (from, to) => ({ from, to, tier_up: to.tier !== from.tier });
  const athlete = after.athlete.rank.index > before.athlete.rank.index ? step(before.athlete.rank, after.athlete.rank) : null;

  const pillarsBefore = new Map(before.pillars.map((p) => [p.pillar, p]));
  const pillars = after.pillars
    .filter((p) => p.rank.index > pillarsBefore.get(p.pillar).rank.index)
    .map((p) => ({ pillar: p.pillar, label: p.label, ...step(pillarsBefore.get(p.pillar).rank, p.rank) }));

  const musclesBefore = new Map(before.muscles.map((m) => [m.muscle, m]));
  const muscles = after.muscles
    .filter((m) => m.rank.index > musclesBefore.get(m.muscle).rank.index)
    .map((m) => ({
      muscle: m.muscle,
      label: m.label,
      pillar: m.pillar,
      // Chest, Shoulders and Core are one muscle each: the pillar row says it.
      sole: Object.keys(PILLARS[m.pillar]).length === 1,
      ...step(musclesBefore.get(m.muscle).rank, m.rank),
    }))
    .sort((a, b) => b.to.index - a.to.index);

  const comebacks = after.muscles
    .filter((m) => musclesBefore.get(m.muscle).boost && !m.boost)
    .map((m) => ({ muscle: m.muscle, label: m.label, rank: m.rank }));

  const gains = after.muscles
    .map((m) => {
      const was = musclesBefore.get(m.muscle);
      return {
        muscle: m.muscle,
        label: m.label,
        points: m.rank.points - was.rank.points,
        bonus: m.bonus_points - was.bonus_points,
        rank: m.rank,
        boosted: Boolean(was.boost),
      };
    })
    .filter((g) => g.points > 0)
    .sort((a, b) => b.points - a.points);

  return {
    earned: gains.reduce((sum, g) => sum + g.points, 0),
    boost_multiplier: BOOST_MULTIPLIER,
    athlete: { rank: after.athlete.rank, from: before.athlete.rank, up: athlete },
    pillars,
    muscles,
    comebacks,
    gains,
    celebrate: Boolean(athlete || pillars.length || muscles.some((m) => m.tier_up)),
  };
}

/** History in, ranks out: buildTimeline → walkRanks → rankSummary. */
export function computeMuscleRanks(history) {
  return rankSummary(walkRanks(buildTimeline(history)));
}
