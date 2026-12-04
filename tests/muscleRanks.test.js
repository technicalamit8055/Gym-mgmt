import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { memberToken as signInMember } from './helpers/memberAuth.js';

/**
 * Muscle ranks: the pure engine (point math, the curve, decay, the comeback
 * boost, pillar and athlete rollups) and the member endpoint that feeds it
 * real logged sets.
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-ranks-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';

const r = await import('../src/muscleRankEngine.js');

/** A Monday, so week maths in the scenarios reads plainly. */
const MON = '2026-01-05';
const addDays = (date, n) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** `n` working sets for one muscle on one date. */
const sets = (date, n, muscle_group = 'chest', extra = {}) => Array.from({ length: n }, () => ({ date, muscle_group, ...extra }));
const daysOf = (list) => [...new Set(list.map((s) => s.date))];
/** Runs history through the timeline and the walk, returning the raw state. */
const walk = ({ sets: list, goal = 3, on, frozenWeeks = [], trainingDays = daysOf(list) }) =>
  r.walkRanks(r.buildTimeline({ sets: list, trainingDays, goalFor: () => goal, frozenWeeks, on }));
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.02, `${label}: ${actual} ≈ ${expected}`);

describe('points for a set', () => {
  it('gives the primary muscle full points and each assisting muscle half', () => {
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', secondary_muscles: ['triceps', 'shoulders'] }), {
      chest: r.POINTS_PER_SET,
      triceps: r.POINTS_PER_SET / 2,
      shoulders: r.POINTS_PER_SET / 2,
    });
    assert.equal(r.POINTS_PER_SET, 10);
  });

  it('counts drop and failure sets but never warmups or unticked rows', () => {
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', set_type: 'drop' }), { chest: 10 });
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', set_type: 'failure' }), { chest: 10 });
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', set_type: 'warmup', secondary_muscles: ['triceps'] }), {});
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', completed: 0 }), {});
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', completed: false }), {});
  });

  it('pays a muscle once per set, at its best role', () => {
    assert.deepEqual(r.pointsForSet({ muscle_group: 'chest', secondary_muscles: ['chest', 'triceps', 'triceps'] }), { chest: 10, triceps: 5 });
  });

  it('pays nothing to cardio, full body or unknown groups, but still pays their assisting muscles', () => {
    assert.deepEqual(r.pointsForSet({ muscle_group: 'cardio' }), {});
    assert.deepEqual(r.pointsForSet({ muscle_group: 'full_body', secondary_muscles: ['glutes', 'hamstrings', 'other'] }), { glutes: 5, hamstrings: 5 });
  });

  it('splits a logged session between primary and assisting muscles', () => {
    const { muscles } = walk({ sets: sets(MON, 4, 'chest', { secondary_muscles: ['triceps', 'shoulders'] }), on: MON });
    assert.equal(muscles.get('chest').points, 40);
    assert.equal(muscles.get('chest').sets, 4);
    assert.equal(muscles.get('triceps').points, 20);
    assert.equal(muscles.get('triceps').assist_sets, 4);
    assert.equal(muscles.get('shoulders').points, 20);
    assert.equal(muscles.get('biceps').points, 0);
  });
});

describe('the rank curve', () => {
  it('has eight tiers of three divisions, Silver I at zero, always climbing', () => {
    assert.deepEqual(r.TIERS, ['silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'radiant']);
    assert.equal(r.THRESHOLDS.length, 24);
    assert.equal(r.THRESHOLDS[0], 0);
    for (let i = 1; i < r.THRESHOLDS.length; i += 1) {
      assert.ok(r.THRESHOLDS[i] > r.THRESHOLDS[i - 1], `step ${i} climbs`);
      if (i > 1) assert.ok(r.THRESHOLDS[i] - r.THRESHOLDS[i - 1] >= r.THRESHOLDS[i - 1] - r.THRESHOLDS[i - 2], `step ${i} costs at least as much as the one before`);
    }
  });

  it('pins Gold I to a week and Radiant I to a year of consistent training', () => {
    assert.equal(r.THRESHOLDS[3], r.REFERENCE_WEEKLY_POINTS * 1);
    assert.equal(r.THRESHOLDS[21], r.REFERENCE_WEEKLY_POINTS * 52);
    assert.equal(r.rankLabel(3), 'Gold I');
    assert.equal(r.rankLabel(21), 'Radiant I');
  });

  it('reads a rank, its progress and the next step off the points', () => {
    assert.equal(r.rankOf(0).label, 'Silver I');
    assert.equal(r.rankOf(119.9).label, 'Silver III');
    const gold = r.rankOf(170);
    assert.equal(gold.label, 'Gold I');
    assert.equal(gold.tier, 'gold');
    assert.equal(gold.division, 'I');
    assert.deepEqual(gold.next, { label: 'Gold II', at: 220, left: 50 });
    assert.equal(gold.progress, 0.5);
  });

  it('stops at Radiant III, with points still counting', () => {
    const top = r.rankOf(99_999);
    assert.equal(top.label, 'Radiant III');
    assert.equal(top.points, 99_999);
    assert.equal(top.next, null);
    assert.equal(top.progress, 1);
  });

  // The reference trainee: four sessions a week against a goal of four, three
  // chest sets a session, so 120 points a week and never a missed day.
  const trainee = (weeks) => {
    const list = [];
    for (let w = 0; w < weeks; w += 1) for (const d of [0, 1, 3, 5]) list.push(...sets(addDays(MON, w * 7 + d), 3));
    return list;
  };

  it('reaches Gold in about a week of consistent training', () => {
    const list = trainee(1);
    const rankOn = (on) => r.rankOf(walk({ sets: list, goal: 4, on }).muscles.get('chest').points).label;
    assert.equal(rankOn(addDays(MON, 3)), 'Silver III', 'not after three sessions');
    assert.equal(rankOn(addDays(MON, 6)), 'Gold I', 'Gold by the end of the first week');
  });

  it('reaches Radiant in about a year, and not before', () => {
    const list = trainee(52);
    const rankOn = (on) => walk({ sets: list, goal: 4, on }).muscles.get('chest');
    const week51 = rankOn(addDays(MON, 51 * 7 - 1));
    assert.equal(r.rankOf(week51.points).tier, 'grandmaster');
    assert.equal(week51.decayed, 0, 'never missing a day never decays');
    assert.equal(r.rankOf(rankOn(addDays(MON, 52 * 7 - 1)).points).label, 'Radiant I');
  });
});

describe('macro pillars and the athlete rank', () => {
  it('maps every ranked muscle into exactly one of seven pillars, with weights summing to 1', () => {
    assert.deepEqual(Object.keys(r.PILLARS), ['chest', 'back', 'shoulders', 'arms', 'core', 'glutes', 'legs']);
    for (const [pillar, weights] of Object.entries(r.PILLARS)) {
      near(Object.values(weights).reduce((a, b) => a + b, 0), 1, pillar);
    }
    assert.equal(new Set(r.RANKED_MUSCLES).size, r.RANKED_MUSCLES.length);
    for (const left of ['cardio', 'full_body', 'other']) assert.ok(!r.RANKED_MUSCLES.includes(left));
  });

  it('rolls muscles up into weighted pillars and pillars into an even athlete average', () => {
    const list = [...sets(MON, 10, 'chest'), ...sets(MON, 10, 'biceps'), ...sets(MON, 5, 'triceps'), ...sets(MON, 20, 'lats')];
    const summary = r.rankSummary(walk({ sets: list, on: MON }));
    const pillar = (key) => summary.pillars.find((p) => p.pillar === key);
    assert.equal(pillar('chest').rank.points, 100);
    assert.equal(pillar('arms').rank.points, 60, '0.4 × 100 biceps + 0.4 × 50 triceps + 0.2 × 0 forearms');
    assert.equal(pillar('back').rank.points, 70, '0.35 × 200 lats');
    assert.equal(pillar('legs').rank.points, 0);
    // (100 + 60 + 70) / 7 = 32.86
    assert.equal(summary.athlete.rank.points, 32);
    assert.equal(summary.athlete.rank.label, 'Silver II');
    assert.equal(summary.athlete.strongest, 'chest');
    assert.ok(pillar(summary.athlete.weakest).rank.points === 0);
  });

  it('has no strongest or weakest pillar before the first set', () => {
    const summary = r.computeMuscleRanks({ sets: [], trainingDays: [], on: MON });
    assert.equal(summary.athlete.rank.label, 'Silver I');
    assert.equal(summary.athlete.strongest, null);
    assert.equal(summary.muscles.length, r.RANKED_MUSCLES.length);
    assert.equal(summary.pillars.length, 7);
  });
});

describe('decay', () => {
  it('costs every ranked muscle 2% a missed day, compounded, once the week ends', () => {
    // Week 0 is their first, so never judged; week 1 they miss all three days.
    const list = [...sets(MON, 30, 'chest'), ...sets(MON, 2, 'biceps')];
    const midWeek = walk({ sets: list, on: addDays(MON, 10) });
    assert.equal(midWeek.muscles.get('chest').points, 300, 'a week in progress is not judged yet');
    assert.equal(midWeek.decays.length, 0);

    const { muscles, decays } = walk({ sets: list, on: addDays(MON, 14) });
    near(muscles.get('chest').points, 300 * 0.98 ** 3, 'chest');
    near(muscles.get('biceps').points, 20 * 0.98 ** 3, 'biceps');
    assert.equal(muscles.get('quadriceps').points, 0, 'nothing to lose, nothing lost');
    assert.equal(decays.length, 1);
    assert.equal(decays[0].week, addDays(MON, 7));
    assert.equal(decays[0].missed, 3);
  });

  it('counts only the days short of the goal', () => {
    const list = sets(MON, 30);
    const trainingDays = [MON, addDays(MON, 8), addDays(MON, 10)]; // two of three in week 1
    const { muscles, decays } = walk({ sets: list, trainingDays, on: addDays(MON, 14) });
    assert.equal(decays[0].missed, 1);
    near(muscles.get('chest').points, 300 * 0.98, 'one missed day');
  });

  it('never judges the first week, a frozen week or a week that hit the goal', () => {
    const list = sets(MON, 30);
    assert.equal(walk({ sets: list, on: addDays(MON, 7) }).decays.length, 0, 'the first week, partial by nature');
    const frozen = walk({ sets: list, on: addDays(MON, 14), frozenWeeks: [addDays(MON, 7)] });
    assert.equal(frozen.muscles.get('chest').points, 300, 'a week frozen ahead of time');
    const hit = walk({ sets: list, trainingDays: [MON, addDays(MON, 7), addDays(MON, 9), addDays(MON, 11)], on: addDays(MON, 14) });
    assert.equal(hit.decays.length, 0);
  });

  it('never takes a muscle below half its peak', () => {
    const { muscles, decays } = walk({ sets: sets(MON, 100), goal: 7, on: addDays(MON, 7 * 30) });
    assert.equal(muscles.get('chest').points, 1000 * r.DECAY_FLOOR);
    assert.equal(muscles.get('chest').peak, 1000);
    assert.equal(decays.at(-1).points_lost, 0, 'at the floor, an idle week costs nothing more');
  });

  it('boosts nothing when decay leaves a muscle on its peak rank', () => {
    const { muscles } = walk({ sets: sets(MON, 30), on: addDays(MON, 14) }); // 300 → 282, still Gold II
    assert.equal(r.rankOf(muscles.get('chest').points).label, 'Gold II');
    assert.equal(muscles.get('chest').boost_to, null);
  });
});

describe('the comeback boost', () => {
  // 100 chest sets (1000 points, Platinum III), then five idle weeks against a
  // goal of 7 take chest to its floor of 500 (Platinum I): 1000 × 0.98^35 < 500.
  const peak = [...sets(MON, 100, 'chest'), ...sets(MON, 2, 'triceps')];
  const back = addDays(MON, 42);

  it('switches on for a muscle that decay drops below its peak rank, and only for that muscle', () => {
    const { muscles, decays } = walk({ sets: peak, goal: 7, on: back });
    assert.equal(decays.length, 5);
    const chest = muscles.get('chest');
    assert.equal(chest.points, 500);
    assert.equal(r.rankOf(chest.points).label, 'Platinum I');
    assert.equal(chest.boost_to, r.THRESHOLDS[r.rankIndex(1000)], 'back to the floor of Platinum III');
    assert.equal(muscles.get('triceps').boost_to, null, '20 → 10 points stays Silver II, so no boost');
    assert.ok(decays.some((d) => d.boosted.includes('chest')));

    const summary = r.rankSummary({ muscles, decays });
    const row = summary.muscles.find((m) => m.muscle === 'chest');
    assert.deepEqual(row.boost, { multiplier: 2, until: 'Platinum III', at: 880, left: 380 });
    assert.equal(row.peak.label, 'Platinum III');
    assert.equal(row.decayed_points, 500);
    assert.equal(summary.pillars.find((p) => p.pillar === 'chest').boosted, true);
  });

  it('pays double points until the muscle is back, splitting the set that crosses the line', () => {
    const comeback = [...peak, ...sets(back, 10, 'chest')];
    const doubled = walk({ sets: comeback, goal: 7, on: back }).muscles.get('chest');
    assert.equal(doubled.points, 700, '10 sets × 20 points');
    assert.equal(doubled.bonus, 100);
    assert.equal(doubled.boost_to, 880, 'still short of Platinum III, still boosted');

    // Nine more doubled sets reach 880 exactly; the boost ends there and the
    // tenth earns the normal 10.
    const climbed = walk({ sets: [...comeback, ...sets(back, 10, 'chest')], goal: 7, on: back }).muscles.get('chest');
    assert.equal(climbed.points, 890);
    assert.equal(climbed.bonus, 190);
    assert.equal(climbed.boost_to, null);
    assert.equal(r.rankOf(climbed.points).label, 'Platinum III');
  });

  it('splits a single set that only partly needs the boost', () => {
    // 230 points is Gold II; three missed days take it to 216.47, Gold I, so
    // it is boosted back to 220. The next set doubles the 3.53 it needs (1.77
    // base points) and pays the other 8.23 base points as normal.
    const list = [...sets(MON, 23), ...sets(addDays(MON, 14), 1)];
    const chest = walk({ sets: list, on: addDays(MON, 14) }).muscles.get('chest');
    const decayed = 230 * 0.98 ** 3;
    near(chest.points, 220 + (10 - (220 - decayed) / 2), 'points');
    near(chest.bonus, (220 - decayed) / 2, 'bonus');
    assert.equal(chest.boost_to, null);
  });
});

describe('what one workout changed', () => {
  const summaryOf = (list, on = MON) => r.computeMuscleRanks({ sets: list, trainingDays: daysOf(list), goalFor: () => 3, on });

  it('reports a muscle reaching a new tier, its pillar ranking up and the points earned', () => {
    const before = summaryOf(sets(MON, 11));
    const after = summaryOf([...sets(MON, 11), ...sets(MON, 1, 'chest', { secondary_muscles: ['triceps'] })]);
    const changes = r.rankChanges(before, after);
    const chest = changes.muscles.find((m) => m.muscle === 'chest');
    assert.equal(chest.from.label, 'Silver III');
    assert.equal(chest.to.label, 'Gold I');
    assert.equal(chest.tier_up, true);
    assert.equal(chest.sole, true, 'the Chest pillar is chest alone');
    assert.equal(changes.pillars.find((p) => p.pillar === 'chest').to.label, 'Gold I');
    assert.deepEqual(changes.gains.map((g) => [g.muscle, g.points]), [['chest', 10], ['triceps', 5]]);
    assert.equal(changes.earned, 15);
    assert.equal(changes.celebrate, true);
  });

  it('keeps a muscle moving up a division out of the full-screen moment', () => {
    const changes = r.rankChanges(summaryOf([]), summaryOf(sets(MON, 1, 'forearms')));
    assert.deepEqual(changes.muscles.map((m) => [m.muscle, m.to.label, m.tier_up]), [['forearms', 'Silver II', false]]);
    assert.equal(changes.pillars.length, 0, 'arms gets 0.2 × 10 = 2 points, still Silver I');
    assert.equal(changes.athlete.up, null);
    assert.equal(changes.celebrate, false);
  });

  it('reports the athlete ranking up', () => {
    const everything = (n) => r.RANKED_MUSCLES.flatMap((m) => sets(MON, n, m));
    const changes = r.rankChanges(summaryOf(everything(4)), summaryOf(everything(6)));
    assert.equal(changes.athlete.up.from.label, 'Silver II');
    assert.equal(changes.athlete.up.to.label, 'Silver III');
    assert.equal(changes.athlete.up.tier_up, false);
    assert.equal(changes.celebrate, true);
  });

  it('reports a comeback once a boosted muscle is back at its peak rank, with the bonus it earned', () => {
    // As in the comeback boost tests: chest decays from 1000 to 500 and is
    // boosted back to 880; 19 doubled sets get it there.
    const peak = sets(MON, 100);
    const back = addDays(MON, 42);
    const at = (list) => r.computeMuscleRanks({ sets: list, trainingDays: daysOf(list), goalFor: () => 7, on: back });
    const changes = r.rankChanges(at(peak), at([...peak, ...sets(back, 19)]));
    assert.deepEqual(changes.comebacks.map((c) => [c.muscle, c.rank.label]), [['chest', 'Platinum III']]);
    const chest = changes.gains.find((g) => g.muscle === 'chest');
    assert.equal(chest.points, 380);
    assert.equal(chest.bonus, 190);
    assert.equal(chest.boosted, true);
  });
});

/* ── The member endpoint ─────────────────────────────────────────────── */

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');

const TENANT = 'rankgym';
let base;
let server;
let token;

const call = async (method, urlPath, body, { auth = token, tenant = TENANT } = {}) => {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const logSet = (exercise_name, muscle_group, extra = {}) => ({ exercise_name, muscle_group, set_type: 'normal', weight_kg: 40, reps: 8, ...extra });

describe('GET /api/portal/workouts/ranks', () => {
  before(async () => {
    server = createApp().listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    await call('POST', '/api/platform/signup', {
      slug: TENANT,
      gym_name: 'Rank Gym',
      admin_name: 'Owner',
      admin_email: 'owner@rankgym.test',
      admin_password: 'ownerpass123',
    }, { auth: null, tenant: null });
    const adminToken = (await call('POST', '/api/auth/login', { email: 'owner@rankgym.test', password: 'ownerpass123' }, { auth: null })).body.token;
    const id = (await call('POST', '/api/members', { first_name: 'Ria', last_name: 'Rao', phone: '9876500301' }, { auth: adminToken })).body.id;
    const plans = (await call('GET', '/api/plans', undefined, { auth: adminToken })).body.items;
    await call('POST', '/api/subscriptions', { member_id: id, plan_id: plans[0].id }, { auth: adminToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: id, months: 1, method: 'cash' }, { auth: adminToken });
    token = await signInMember((m, p, b, o = {}) => call(m, p, b, { auth: o.token }), { staffToken: adminToken, memberId: id });
  });

  after(() => {
    server?.close();
    closeDb();
    closeRegistryDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('starts every muscle at Silver I', async () => {
    const res = await call('GET', '/api/portal/workouts/ranks');
    assert.equal(res.status, 200);
    assert.equal(res.body.athlete.rank.label, 'Silver I');
    assert.ok(res.body.muscles.every((m) => m.rank.points === 0));
    assert.equal(res.body.rules.ladder.length, 8);
  });

  it('ranks logged working sets, with assisting muscles from the catalogue', async () => {
    const res = await call('POST', '/api/portal/workouts/logs', {
      workout_name: 'Push',
      sets: [
        logSet('Barbell Bench Press', 'chest', { set_type: 'warmup', weight_kg: 20 }),
        logSet('Barbell Bench Press', 'chest'),
        logSet('Barbell Bench Press', 'chest'),
        logSet('Barbell Bench Press', 'chest', { set_type: 'failure' }),
        logSet('Barbell Bench Press', 'chest', { completed: false }),
        logSet('Overhead Press', 'shoulders'),
        logSet('Treadmill Run', 'cardio'),
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));

    const ranks = (await call('GET', '/api/portal/workouts/ranks')).body;
    const muscle = (key) => ranks.muscles.find((m) => m.muscle === key);
    // Bench: 3 working sets → chest 30, triceps 15, shoulders 15.
    // Overhead press: shoulders 10, triceps 5, traps 5, abdominals 5.
    assert.equal(muscle('chest').rank.points, 30);
    assert.equal(muscle('chest').sets, 3);
    assert.equal(muscle('triceps').rank.points, 20);
    assert.equal(muscle('shoulders').rank.points, 25);
    assert.equal(muscle('shoulders').assist_sets, 3);
    assert.equal(muscle('traps').rank.points, 5);
    assert.equal(muscle('abdominals').rank.points, 5);
    assert.equal(muscle('chest').rank.label, 'Silver II');
    assert.equal(ranks.pillars.find((p) => p.pillar === 'shoulders').rank.points, 25);
    assert.ok(ranks.as_of);

    // The save itself answers with what the workout changed.
    const changes = res.body.ranks;
    assert.equal(changes.earned, 30 + 20 + 25 + 5 + 5);
    assert.equal(changes.gains[0].muscle, 'chest');
    assert.equal(changes.gains[0].points, 30);
    assert.deepEqual(changes.pillars.map((p) => p.pillar).sort(), ['chest', 'shoulders'], 'arms, back and core gain too little to move');
    assert.ok(changes.gains.some((g) => g.muscle === 'triceps'));
    assert.equal(changes.pillars.find((p) => p.pillar === 'chest').to.label, 'Silver II');
    assert.equal(changes.celebrate, true, 'pillars ranked up');
  });

  it('never celebrates a workout twice when the phone re-sends it', async () => {
    const payload = { client_id: 'ranks-resend-1', workout_name: 'Curls', sets: [logSet('Barbell Curl', 'biceps')] };
    const first = await call('POST', '/api/portal/workouts/logs', payload);
    assert.equal(first.status, 201);
    assert.ok(first.body.ranks);
    const again = await call('POST', '/api/portal/workouts/logs', payload);
    assert.equal(again.status, 200);
    assert.equal(again.body.ranks, undefined, 'the stored copy carries no rank-up');
  });

  it('needs a signed-in member', async () => {
    assert.equal((await call('GET', '/api/portal/workouts/ranks', undefined, { auth: null })).status, 401);
  });
});
