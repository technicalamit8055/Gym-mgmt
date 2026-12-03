import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-trainer-app-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');
const { clientFlags } = await import('../src/routes/trainer.js');

let base;
let server;
let owner;

const call = async (method, urlPath, body, token = owner) => {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

async function addStaff(role, email) {
  const created = await call('POST', '/api/staff', { name: `${role} ${email[0]}`, email, password: 'strongpass123', role });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const login = await call('POST', '/api/auth/login', { email, password: 'strongpass123' }, null);
  return { id: created.body.id, token: login.body.token };
}

let trainer;
let otherTrainer;
let ravi;
let sana;
let templateId;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const signup = await call(
    'POST',
    '/api/platform/signup',
    {
      slug: 'lift-lab',
      gym_name: 'Lift Lab',
      admin_name: 'Gym Owner',
      admin_email: 'owner@lift-lab.test',
      admin_password: 'strongpass123',
      currency: 'INR',
    },
    null,
  );
  assert.equal(signup.status, 201);
  owner = signup.body.token;
  base = `${base}/g/lift-lab`;

  ravi = (await call('POST', '/api/members', { first_name: 'Ravi', last_name: 'K', health_notes: 'Old knee injury' })).body;
  sana = (await call('POST', '/api/members', { first_name: 'Sana', last_name: 'M' })).body;
  trainer = await addStaff('trainer', 'dinesh@lift-lab.test');
  otherTrainer = await addStaff('trainer', 'priya@lift-lab.test');

  const templates = await call('GET', '/api/workouts/templates', undefined, trainer.token);
  templateId = templates.body.items[0]?.id;
  if (!templateId) {
    const made = await call(
      'POST',
      '/api/workouts/templates',
      { name: 'Full body', days: [{ day_number: 1, day_name: 'Day A', exercises: [{ exercise_name: 'Squat', muscle_group: 'legs' }] }] },
      trainer.token,
    );
    templateId = made.body.id;
  }
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('trainer app', () => {
  it('starts a new trainer with no clients', async () => {
    const res = await call('GET', '/api/trainer/today', undefined, trainer.token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.counts.clients, 0);
    assert.deepEqual(res.body.feed, []);
  });

  it('takes a member on as a client when the trainer assigns them a routine', async () => {
    const assigned = await call('POST', '/api/workouts/assign', { member_id: ravi.id, plan_id: templateId }, trainer.token);
    assert.equal(assigned.status, 201, JSON.stringify(assigned.body));
    const list = await call('GET', '/api/trainer/clients', undefined, trainer.token);
    assert.deepEqual(list.body.items.map((c) => c.first_name), ['Ravi']);
    const [client] = list.body.items;
    assert.ok(client.workout_plan_name);
    assert.equal(client.has_health_notes, true);
    // No membership sold: something to act on.
    assert.ok(client.flags.some((f) => f.code === 'no_membership'));
    assert.equal(client.needs_attention, true);
  });

  it('does not take over a member another trainer already looks after', async () => {
    await call('POST', '/api/workouts/assign', { member_id: ravi.id, plan_id: templateId }, otherTrainer.token);
    const theirs = await call('GET', '/api/trainer/clients', undefined, otherTrainer.token);
    assert.equal(theirs.body.items.length, 0);
  });

  it('adds and lets go of clients by hand, only their own', async () => {
    const added = await call('POST', `/api/trainer/clients/${sana.id}`, {}, otherTrainer.token);
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.equal(added.body.trainer_id, otherTrainer.id);
    assert.equal((await call('DELETE', `/api/trainer/clients/${sana.id}`, undefined, trainer.token)).status, 403);
    // A trainer cannot hand a member to someone else; an owner can.
    assert.equal((await call('POST', `/api/trainer/clients/${sana.id}`, { trainer_id: trainer.id }, otherTrainer.token)).status, 403);
    const moved = await call('POST', `/api/trainer/clients/${sana.id}`, { trainer_id: trainer.id });
    assert.equal(moved.body.trainer_id, trainer.id);
    // The member page names the trainer.
    const profile = await call('GET', `/api/members/${sana.id}`);
    assert.equal(profile.body.trainer_name, 'trainer d');
    assert.equal((await call('DELETE', `/api/trainer/clients/${sana.id}`, undefined, trainer.token)).status, 200);
    const search = await call('GET', '/api/trainer/members?q=Sana', undefined, trainer.token);
    assert.equal(search.body.items[0].trainer_id, null);
  });

  it('shows a checked-in client on the floor, first', async () => {
    const plan = await call('POST', '/api/plans', { name: 'Trainer test month', price: 1000, duration_days: 30 });
    for (const member of [ravi, sana]) {
      const sub = await call('POST', '/api/subscriptions', { member_id: member.id, plan_id: plan.body.id });
      assert.equal(sub.status, 201, JSON.stringify(sub.body));
    }
    for (const member of [sana, ravi]) {
      const visit = await call('POST', '/api/attendance/check-in', { member_id: member.id });
      assert.equal(visit.status, 201, JSON.stringify(visit.body));
    }
    const today = await call('GET', '/api/trainer/today', undefined, trainer.token);
    assert.equal(today.body.counts.in_gym, 1);
    assert.equal(today.body.counts.in_gym_total, 2);
    assert.equal(today.body.in_gym[0].first_name, 'Ravi');
    assert.equal(today.body.in_gym[0].is_client, true);
  });

  it('lists only this trainer’s classes for today', async () => {
    const weekday = new Date().getUTCDay();
    // The gym's date can differ from UTC's near midnight; make one each side.
    for (const day of [weekday, (weekday + 6) % 7, (weekday + 1) % 7]) {
      await call('POST', '/api/classes', { name: `Spin ${day}`, weekday: day, start_time: '07:00', trainer_id: trainer.id });
      await call('POST', '/api/classes', { name: `Yoga ${day}`, weekday: day, start_time: '08:00', trainer_id: otherTrainer.id });
    }
    const today = await call('GET', '/api/trainer/today', undefined, trainer.token);
    assert.equal(today.body.classes.length, 1);
    assert.match(today.body.classes[0].name, /^Spin/);
  });

  it('serves one client’s whole picture in a single call', async () => {
    const res = await call('GET', `/api/trainer/clients/${ravi.id}`, undefined, trainer.token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.client.is_mine, true);
    assert.equal(res.body.client.health_notes, 'Old knee injury');
    assert.equal(res.body.fortnight.length, 14);
    assert.equal(res.body.fortnight.at(-1).visited, true);
    assert.equal(res.body.diet.week.length, 7);
    assert.ok(res.body.workout_plan);
    assert.ok(res.body.diet.targets.target_calories > 0);
  });

  it('keeps another trainer’s list to owners and managers', async () => {
    assert.equal((await call('GET', `/api/trainer/clients?trainer_id=${trainer.id}`, undefined, otherTrainer.token)).status, 403);
    const asOwner = await call('GET', `/api/trainer/clients?trainer_id=${trainer.id}`);
    assert.equal(asOwner.body.items.length, 1);
  });
});

describe('clientFlags', () => {
  const base = { status: 'active', joined_on: '2026-01-01', membership_end: '2026-12-31', workout_plan_name: 'PPL', recent_prs: 0 };
  it('marks a client slipping after a week and gone after two', () => {
    assert.equal(clientFlags({ ...base, last_visit_on: '2026-06-20' }, '2026-06-28')[0].tone, 'amber');
    assert.equal(clientFlags({ ...base, last_visit_on: '2026-06-10' }, '2026-06-28')[0].tone, 'red');
    assert.equal(clientFlags({ ...base, last_visit_on: '2026-06-25' }, '2026-06-28').length, 0);
  });
  it('counts a logged workout as being seen', () => {
    assert.equal(clientFlags({ ...base, last_visit_on: '2026-06-01', last_workout_on: '2026-06-27' }, '2026-06-28').length, 0);
  });
  it('warns about a membership running out and celebrates PRs', () => {
    const flags = clientFlags({ ...base, last_visit_on: '2026-12-27', membership_end: '2026-12-30', recent_prs: 2 }, '2026-12-28');
    assert.deepEqual(flags.map((f) => f.code), ['expiring', 'pr']);
  });
});
