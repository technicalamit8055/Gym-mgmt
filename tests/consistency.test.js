import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { giveMemberPassword } from './helpers/memberAuth.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-consistency-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.MAIL_TRANSPORT = 'memory';

const { createApp } = await import('../src/app.js');
const { closeDb, get, run, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, tenantDbPath } = await import('../src/tenants.js');
const c = await import('../src/consistency.js');
const { weeklyConsistency } = await import('../src/coachBrief.js');
const { addDays, today } = await import('../src/validate.js');

const SLUG = 'streakgym';
const inGym = (fn) => tenantStorage.run({ slug: SLUG, dbFile: tenantDbPath(SLUG), timezone: 'UTC', businessType: 'gym' }, fn);

let base;
let server;
let staffToken;
let planId;

const call = async (method, urlPath, body, { token, tenant = SLUG } = {}) => {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

let n = 0;
/** A member with an active membership; `token` signs them into the app. */
async function member({ app = false, tenant = SLUG, staff = staffToken, plan = planId } = {}) {
  n += 1;
  const created = await call('POST', '/api/members', { first_name: `M${n}`, last_name: 'Test', phone: `98${String(n).padStart(8, '0')}` }, { token: staff, tenant });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const sub = await call('POST', '/api/subscriptions', { member_id: created.body.id, plan_id: plan }, { token: staff, tenant });
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  let token = null;
  if (app) {
    const password = await giveMemberPassword(call, { staffToken: staff, memberId: created.body.id, tenant });
    token = (await call('POST', '/api/portal/login', { identifier: created.body.code, password }, { tenant })).body.token;
  }
  return { id: created.body.id, code: created.body.code, token };
}

const logWorkout = (id, date) =>
  run("INSERT INTO workout_logs (member_id, workout_name, log_date, started_at) VALUES (?, 'W', ?, ?)", [id, date, `${date} 10:00:00`]);
const visit = (id, date, time = '09:00:00') =>
  run("INSERT INTO attendance (member_id, source, check_in, check_out) VALUES (?, 'manual', ?, ?)", [id, `${date} ${time}`, `${date} 10:30:00`]);
const setGoal = (id, goal) =>
  run(
    `INSERT INTO member_nutrition_profiles (member_id, training_days) VALUES (?, ?)
     ON CONFLICT(member_id) DO UPDATE SET training_days = excluded.training_days`,
    [id, goal],
  );
/** `count` training days in the week starting `monday`, via logs. */
const trainWeek = (id, monday, count) => {
  for (let i = 0; i < count; i += 1) logWorkout(id, addDays(monday, i * 2));
};

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/platform/signup', {
    slug: SLUG,
    gym_name: 'Streak Gym',
    admin_name: 'Owner',
    admin_email: 'owner@streak.test',
    admin_password: 'ownerpass123',
  }, { tenant: null });
  staffToken = (await call('POST', '/api/auth/login', { email: 'owner@streak.test', password: 'ownerpass123' })).body.token;
  planId = (await call('POST', '/api/plans', { name: 'Streak Monthly', price: 1000, duration_days: 30 }, { token: staffToken })).body.id;
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Weekly streaks and streak freezes', () => {
  // A fixed Wednesday, so weeks line up the same way every run.
  const ON = '2026-06-10';
  const MON = c.weekStart(ON); // 2026-06-08
  const weeksAgo = (k) => addDays(MON, -7 * k);

  it('counts a check-in day and a logged-workout day once, whichever it was', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 3);
      visit(id, MON);
      logWorkout(id, MON); // Same day, logged too: still one day.
      logWorkout(id, addDays(MON, 1)); // Trained, never scanned in.
      const s = c.consistencySummary(id, ON);
      assert.equal(s.week.done, 2);
      assert.equal(s.milestones.total, 2);
      assert.deepEqual(s.week.days.map((d) => d.trained), [true, true, false, false, false, false, false]);
    });
  });

  it('earns a freeze every 4 weeks hit, and a missed week then uses it automatically', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 2);
      for (let k = 6; k >= 3; k -= 1) trainWeek(id, weeksAgo(k), 2); // 4 weeks hit
      // weeksAgo(2) missed; weeksAgo(1) hit.
      trainWeek(id, weeksAgo(1), 2);
      const s = c.consistencySummary(id, ON);
      const [last, missed, fourth] = s.history;
      assert.equal(fourth.earned_freeze, true);
      assert.equal(missed.status, 'frozen');
      assert.equal(missed.source, 'auto');
      assert.equal(last.status, 'hit');
      assert.equal(s.streak_weeks, 5, 'the frozen week keeps the streak but does not add to it');
      assert.equal(s.freezes.available, 0);
      assert.equal(s.freezes.used, 1);
      assert.equal(s.freezes.progress, 1);
    });
  });

  it('breaks the streak on a missed week with no freeze in hand', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 2);
      trainWeek(id, weeksAgo(3), 2);
      trainWeek(id, weeksAgo(2), 2);
      const s = c.consistencySummary(id, ON); // weeksAgo(1) missed
      assert.equal(s.streak_weeks, 0);
      assert.equal(s.best_streak_weeks, 2);
      assert.equal(s.history[0].status, 'missed');
      // Same rule the coach reads.
      assert.equal(weeklyConsistency(id, ON).weeks, 0);
    });
  });

  it('never breaks the current week while there are days left, and counts it once reached', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 2);
      trainWeek(id, weeksAgo(1), 2);
      assert.equal(c.consistencySummary(id, ON).streak_weeks, 1);
      assert.equal(c.consistencySummary(id, ON).week.status, 'in_progress');
      trainWeek(id, MON, 2);
      const s = c.consistencySummary(id, ON);
      assert.equal(s.week.status, 'hit');
      assert.equal(s.streak_weeks, 2);
    });
  });

  it('holds at most two freezes', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 1);
      for (let k = 13; k >= 1; k -= 1) trainWeek(id, weeksAgo(k), 1);
      const s = c.consistencySummary(id, ON);
      assert.equal(s.streak_weeks, 13);
      assert.equal(s.freezes.available, c.MAX_FREEZES);
      assert.equal(s.freezes.earned, 2, 'the 12-week mark found the cap full');
    });
  });

  it('a freeze set ahead of time reserves one, records why, and comes back if they train anyway', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 1);
      for (let k = 4; k >= 1; k -= 1) trainWeek(id, weeksAgo(k), 1);
      assert.throws(() => c.freezeThisWeek(id, 'vacation', ON), /reason must be one of/);
      let s = c.freezeThisWeek(id, 'travel', ON);
      assert.equal(s.week.status, 'frozen');
      assert.equal(s.week.freeze_reason, 'travel');
      assert.equal(s.freezes.available, 0);
      assert.equal(s.freezes.can_freeze, false);
      assert.equal(weeklyConsistency(id, ON).frozen, 'travel');
      // A frozen week, finished, keeps the streak and is marked as theirs.
      s = c.consistencySummary(id, addDays(ON, 7));
      assert.equal(s.history[0].status, 'frozen');
      assert.equal(s.history[0].source, 'manual');
      assert.equal(s.history[0].reason, 'travel');
      assert.equal(s.streak_weeks, 4);
      // They made it to the gym after all: the week counts and the freeze is back.
      logWorkout(id, addDays(MON, 1));
      s = c.consistencySummary(id, ON);
      assert.equal(s.week.status, 'hit');
      assert.equal(s.freezes.available, 1);
      assert.equal(s.streak_weeks, 5);
      c.unfreezeThisWeek(id, ON);
      assert.equal(get('SELECT COUNT(*) AS n FROM streak_freezes WHERE member_id = ?', [id]).n, 0);
    });
  });

  it('refuses a freeze with no streak to protect or none in hand', async () => {
    const { id } = await member();
    inGym(() => {
      setGoal(id, 1);
      assert.throws(() => c.freezeThisWeek(id, 'illness', ON), /no streak to protect/);
      trainWeek(id, weeksAgo(1), 1);
      assert.throws(() => c.freezeThisWeek(id, 'illness', ON), /No streak freezes left/);
    });
  });
});

describe('Goals and milestone rings', () => {
  it('raising the goal judges the weeks ahead, never the weeks already behind', async () => {
    const { id } = await member();
    inGym(() => {
      const mon = c.weekStart(today());
      setGoal(id, 2);
      for (let k = 3; k >= 1; k -= 1) trainWeek(id, addDays(mon, -7 * k), 2);
      assert.equal(c.consistencySummary(id).streak_weeks, 3);
      const s = c.setWeeklyGoal(id, 5);
      assert.equal(s.goal, 5);
      assert.equal(s.week.goal, 5);
      assert.equal(s.streak_weeks, 3, 'last three weeks were hit at 2 a week');
      assert.deepEqual(s.history.map((w) => w.goal), [2, 2, 2]);
      assert.throws(() => c.setWeeklyGoal(id, 0), /1 to 7/);
    });
  });

  it('closes the 10, 25, 50, 100 and 365 rings on the day they were reached', async () => {
    const { id } = await member();
    inGym(() => {
      for (let i = 0; i < 26; i += 1) visit(id, addDays('2026-01-01', i));
      const { milestones } = c.consistencySummary(id, '2026-06-10');
      assert.equal(milestones.total, 26);
      assert.deepEqual(
        milestones.rings.map((r) => [r.at, r.reached_on]),
        [[10, '2026-01-10'], [25, '2026-01-25'], [50, null], [100, null], [365, null]],
      );
      assert.deepEqual(milestones.next, { at: 50, left: 24, progress: 0.04 });
    });
  });
});

describe('At the door', () => {
  it('a desk check-in comes back with what to celebrate, sized to the moment', async () => {
    const { id, code } = await member();
    inGym(() => {
      setGoal(id, 7);
      for (let i = 1; i <= 9; i += 1) visit(id, addDays(today(), -10 - i));
    });
    const tenth = await call('POST', '/api/attendance/check-in', { code }, { token: staffToken });
    assert.equal(tenth.status, 201);
    assert.equal(tenth.body.celebration.level, 'milestone');
    assert.equal(tenth.body.celebration.milestone, 10);
    assert.match(tenth.body.celebration.title, /10th workout/);

    // Out and back in the same day: no new day, no second milestone.
    await call('POST', '/api/attendance/check-in', { code }, { token: staffToken }); // checks out
    const back = await call('POST', '/api/attendance/check-in', { code }, { token: staffToken });
    assert.equal(back.body.celebration.level, 'return');
    assert.equal(back.body.celebration.workout_number, 10);
  });

  it('says so when the scan completes the week, and when it is just another day', async () => {
    const weekly = await member();
    inGym(() => setGoal(weekly.id, 1));
    const goal = await call('POST', '/api/attendance/check-in', { code: weekly.code }, { token: staffToken });
    assert.equal(goal.body.celebration.level, 'goal');
    assert.equal(goal.body.celebration.streak_weeks, 1);

    const regular = await member();
    inGym(() => setGoal(regular.id, 4));
    const plain = await call('POST', '/api/attendance/check-in', { code: regular.code }, { token: staffToken });
    assert.equal(plain.body.celebration.level, 'visit');
    assert.match(plain.body.celebration.title, /Workout #1/);
    // A check-in is news only in the moment: nothing lands in the inbox.
    inGym(() => assert.equal(get('SELECT COUNT(*) AS n FROM member_notifications WHERE member_id = ?', [regular.id]).n, 0));
  });

  it('the open Pass screen hears its own scan, once', async () => {
    const m = await member({ app: true });
    const first = await call('GET', '/api/portal/consistency/checkin', undefined, { token: m.token });
    assert.equal(first.status, 200);
    assert.equal(first.body.celebration, null);
    const known = first.body.latest_visit_id;

    const quiet = await call('GET', `/api/portal/consistency/checkin?after=${known}`, undefined, { token: m.token });
    assert.equal(quiet.body.celebration, null);

    await call('POST', '/api/attendance/check-in', { code: m.code }, { token: staffToken });
    const heard = await call('GET', `/api/portal/consistency/checkin?after=${known}`, undefined, { token: m.token });
    assert.ok(heard.body.celebration);
    assert.equal(heard.body.celebration.visit_id, heard.body.latest_visit_id);
    assert.equal(heard.body.celebration.workout_number, 1);

    const again = await call('GET', `/api/portal/consistency/checkin?after=${heard.body.latest_visit_id}`, undefined, { token: m.token });
    assert.equal(again.body.celebration, null);
  });
});

describe('Member API', () => {
  it('shows the consistency on /me and lets the member set their goal and freeze a week', async () => {
    const m = await member({ app: true });
    const me = await call('GET', '/api/portal/me', undefined, { token: m.token });
    assert.equal(me.status, 200);
    assert.equal(me.body.consistency.streak_weeks, 0);
    assert.equal(me.body.consistency.freezes.max, c.MAX_FREEZES);

    const got = await call('GET', '/api/portal/consistency', undefined, { token: m.token });
    assert.deepEqual(got.body.freeze_reasons, c.FREEZE_REASONS);

    const goal = await call('PUT', '/api/portal/consistency/goal', { goal: 3 }, { token: m.token });
    assert.equal(goal.status, 200);
    assert.equal(goal.body.consistency.goal, 3);
    assert.equal((await call('PUT', '/api/portal/consistency/goal', { goal: 9 }, { token: m.token })).status, 400);

    // No streak yet, so nothing to freeze.
    const refused = await call('POST', '/api/portal/consistency/freeze', { reason: 'travel' }, { token: m.token });
    assert.equal(refused.status, 400);

    inGym(() => {
      // A member whose goal was always 1 a week (the history above was 4, then 3).
      run('DELETE FROM consistency_goals WHERE member_id = ?', [m.id]);
      setGoal(m.id, 1);
      const mon = c.weekStart(today());
      for (let k = 4; k >= 1; k -= 1) trainWeek(m.id, addDays(mon, -7 * k), 1);
    });
    const frozen = await call('POST', '/api/portal/consistency/freeze', { reason: 'illness' }, { token: m.token });
    assert.equal(frozen.status, 200);
    assert.equal(frozen.body.consistency.week.status, 'frozen');
    const thawed = await call('DELETE', '/api/portal/consistency/freeze', undefined, { token: m.token });
    assert.equal(thawed.body.consistency.week.status, 'in_progress');
    assert.equal(thawed.body.consistency.freezes.available, 1);
  });

  it('is a gym thing: a library has no weekly streak', async () => {
    await call('POST', '/api/platform/signup', {
      slug: 'quiet-hall',
      gym_name: 'Quiet Hall',
      admin_name: 'Owner',
      admin_email: 'owner@quiet.test',
      admin_password: 'ownerpass123',
      business_type: 'library',
    }, { tenant: null });
    const libStaff = (await call('POST', '/api/auth/login', { email: 'owner@quiet.test', password: 'ownerpass123' }, { tenant: 'quiet-hall' })).body.token;
    const libPlan = (await call('POST', '/api/plans', { name: 'Hall Monthly', price: 500, duration_days: 30 }, { token: libStaff, tenant: 'quiet-hall' })).body.id;
    const student = await member({ app: true, tenant: 'quiet-hall', staff: libStaff, plan: libPlan });
    const me = await call('GET', '/api/portal/me', undefined, { token: student.token, tenant: 'quiet-hall' });
    assert.equal(me.status, 200);
    assert.equal(me.body.consistency, null);
    assert.equal((await call('GET', '/api/portal/consistency', undefined, { token: student.token, tenant: 'quiet-hall' })).status, 404);
  });
});
