import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { memberToken as signInMember } from './helpers/memberAuth.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-stats-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');

const TENANT = 'statsgym';
let base;
let server;
let adminToken;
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

const set = (exercise_name, muscle_group, extra = {}) => ({ exercise_name, muscle_group, set_type: 'normal', weight_kg: 40, reps: 8, ...extra });

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/platform/signup', {
    slug: TENANT,
    gym_name: 'Stats Gym',
    admin_name: 'Owner',
    admin_email: 'owner@statsgym.test',
    admin_password: 'ownerpass123',
  }, { auth: null, tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'owner@statsgym.test', password: 'ownerpass123' }, { auth: null })).body.token;

  const id = (await call('POST', '/api/members', { first_name: 'Sam', last_name: 'Lee', phone: '9876500201' }, { auth: adminToken })).body.id;
  const plans = (await call('GET', '/api/plans', undefined, { auth: adminToken })).body.items;
  await call('POST', '/api/subscriptions', { member_id: id, plan_id: plans[0].id }, { auth: adminToken });
  await call('POST', '/api/fitness-addons/subscribe', { member_id: id, months: 1, method: 'cash' }, { auth: adminToken });
  token = await signInMember((m, p, b, o = {}) => call(m, p, b, { auth: o.token }), { staffToken: adminToken, memberId: id });

  const push = await call('POST', '/api/portal/workouts/logs', {
    workout_name: 'Push',
    duration_seconds: 3600,
    sets: [
      set('Barbell Bench Press', 'chest', { set_type: 'warmup', weight_kg: 20 }),
      set('Barbell Bench Press', 'chest'),
      set('Barbell Bench Press', 'chest', { weight_kg: 60 }),
      set('Overhead Press', 'shoulders'),
      set('Triceps Pushdown', 'triceps', { completed: false }),
    ],
  });
  assert.equal(push.status, 201);
  const pull = await call('POST', '/api/portal/workouts/logs', {
    workout_name: 'Pull',
    sets: [set('Lat Pulldown', 'lats'), set('Barbell Bench Press', 'chest')],
  });
  assert.equal(pull.status, 201);
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('member statistics', () => {
  it('builds the 7-day body graph from completed working sets only', async () => {
    const res = await call('GET', '/api/portal/workouts/stats');
    assert.equal(res.status, 200);
    assert.equal(res.body.range, 'week');
    assert.equal(res.body.week.length, 7);
    const today = res.body.week.at(-1);
    assert.equal(today.date, res.body.today);
    assert.equal(today.workouts, 2);
    // The warmup and the unticked pushdown are left out.
    assert.deepEqual(today.muscles, { chest: 3, shoulders: 1, lats: 1 });
    assert.equal(res.body.totals.sets, 5);
    assert.equal(res.body.totals.workouts, 2);
    assert.deepEqual(res.body.muscles[0], { group: 'chest', sets: 3, prev_sets: 0 });
  });

  it('accepts the longer ranges and falls back to a week for anything else', async () => {
    const year = await call('GET', '/api/portal/workouts/stats?range=year');
    assert.equal(year.body.range, 'year');
    assert.equal(year.body.from > year.body.prev_to, true);
    const junk = await call('GET', '/api/portal/workouts/stats?range=forever');
    assert.equal(junk.body.range, 'week');
  });

  it('lists the most-done exercises first', async () => {
    const res = await call('GET', '/api/portal/workouts/stats/exercises');
    assert.equal(res.status, 200);
    assert.equal(res.body.items[0].exercise_name, 'Barbell Bench Press');
    assert.equal(res.body.items[0].sessions, 2);
    assert.equal(res.body.items[0].sets, 3);
    assert.equal(res.body.items[0].best_weight_kg, 60);
  });

  it('recaps the current month', async () => {
    const res = await call('GET', '/api/portal/workouts/stats/monthly');
    assert.equal(res.status, 200);
    assert.equal(res.body.month, res.body.from.slice(0, 7));
    assert.equal(res.body.totals.workouts, 2);
    assert.equal(res.body.totals.active_days, 1);
    assert.equal(res.body.totals.sets, 5);
    assert.equal(res.body.days.length, 1);
    assert.equal(res.body.next_month, null);
    assert.equal(res.body.has_earlier, false);
    assert.equal(res.body.best_workout.workout_name, 'Push');

    const earlier = await call('GET', `/api/portal/workouts/stats/monthly?month=${res.body.prev_month}`);
    assert.equal(earlier.body.totals.workouts, 0);
    assert.equal(earlier.body.next_month, res.body.month);
  });

  it('needs a signed-in member', async () => {
    const res = await call('GET', '/api/portal/workouts/stats', undefined, { auth: null });
    assert.equal(res.status, 401);
  });
});
