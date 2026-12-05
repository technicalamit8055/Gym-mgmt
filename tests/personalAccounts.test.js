import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { giveMemberPassword } from './helpers/memberAuth.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-personal-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.MAIL_TRANSPORT = 'memory';
delete process.env.PERSONAL_DB_FILE;
delete process.env.PERSONAL_FITNESS_FREE;
delete process.env.PERSONAL_TRIAL_DAYS;

const { createApp } = await import('../src/app.js');
const { config } = await import('../src/config.js');
const { closeDb, get, all, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, getRegistryDb, tenantDbPath } = await import('../src/tenants.js');
const { inPersonalSpace } = await import('../src/personal.js');
const { attachPurchasesToAccount, listMemberOrders, settleAddonPayment, monetizationSettings } = await import('../src/monetization.js');

const inGym = (slug, fn) => tenantStorage.run({ slug, dbFile: tenantDbPath(slug), timezone: 'UTC', businessType: 'gym' }, fn);

let base;
let server;

const call = async (method, urlPath, body, { token, tenant } = {}) => {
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

/** A personal-space call, addressed the way the app does it: /g/personal. */
const me = (method, urlPath, body, token) => call(method, `/g/personal${urlPath}`, body, { token });

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const workout = (name, extra = {}) => ({
  workout_name: name,
  duration_seconds: 1800,
  sets: [{ exercise_name: 'Barbell Bench Press', muscle_group: 'chest', set_type: 'normal', weight_kg: 70, reps: 5 }],
  ...extra,
});

async function setUpGym(slug) {
  await call('POST', '/api/platform/signup', {
    slug,
    gym_name: `${slug} Fitness`,
    admin_name: 'Owner',
    admin_email: `owner@${slug}.test`,
    admin_password: 'ownerpass123',
  });
  const staffToken = (await call('POST', '/api/auth/login', { email: `owner@${slug}.test`, password: 'ownerpass123' }, { tenant: slug })).body.token;
  // Free tracker at this gym, so the add-on paywall does not get in the way.
  const free = await call('PUT', '/api/fitness-addons/settings', { enabled: false }, { token: staffToken, tenant: slug });
  assert.equal(free.status, 200);
  return staffToken;
}

async function gymMember(slug, staffToken, fields) {
  const created = await call('POST', '/api/members', fields, { token: staffToken, tenant: slug });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const password = await giveMemberPassword(call, { staffToken, memberId: created.body.id, tenant: slug });
  const login = await call('POST', '/api/portal/login', { identifier: created.body.code, password }, { tenant: slug });
  assert.equal(login.status, 200);
  return { id: created.body.id, code: created.body.code, password, token: login.body.token };
}

describe('GymVym personal account with no gym', () => {
  let token;

  it('serves /g/personal as GymVym, not as a gym', async () => {
    const res = await call('GET', '/g/personal/api/platform/tenant');
    assert.equal(res.status, 200);
    assert.equal(res.body.tenant.personal, true);
    assert.equal(res.body.tenant.gym_name, 'GymVym');
  });

  it('signs up with phone, email and password — no gym needed', async () => {
    const res = await me('POST', '/api/portal/signup', {
      first_name: 'Asha',
      last_name: 'Rao',
      phone: '+91 98111 22233',
      email: 'Asha@Example.com',
      password: 'asha-secret-1',
      timezone: 'Asia/Kolkata',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.ok(res.body.token);
    assert.match(res.body.member.code, /^GV[A-Z2-9]{7}$/);
    assert.equal(res.body.member.email, 'asha@example.com');
    token = res.body.token;
  });

  it('refuses a second account on the same phone or email', async () => {
    const samePhone = await me('POST', '/api/portal/signup', {
      first_name: 'Other',
      phone: '9811122233',
      email: 'other@example.com',
      password: 'other-secret-1',
    });
    assert.equal(samePhone.status, 409);
    assert.equal(samePhone.body.details.code, 'account_exists');
    const sameEmail = await me('POST', '/api/portal/signup', {
      first_name: 'Other',
      phone: '9000000001',
      email: 'ASHA@example.com',
      password: 'other-secret-1',
    });
    assert.equal(sameEmail.status, 409);
  });

  it('signs in with the email or the phone number', async () => {
    const byEmail = await me('POST', '/api/portal/login', { identifier: 'asha@example.com', password: 'asha-secret-1' });
    assert.equal(byEmail.status, 200);
    const byPhone = await me('POST', '/api/portal/login', { identifier: '98111 22233', password: 'asha-secret-1' });
    assert.equal(byPhone.status, 200);
    const wrong = await me('POST', '/api/portal/login', { identifier: 'asha@example.com', password: 'nope-nope-1' });
    assert.equal(wrong.status, 401);
  });

  it('tracks workouts, weight and food on the account, inside its free trial', async () => {
    const status = await me('GET', '/api/portal/fitness/status', undefined, token);
    assert.equal(status.body.has_access, true);
    assert.equal(status.body.source, 'trial');

    const log = await me('POST', '/api/portal/workouts/logs', workout('Solo push'), token);
    assert.equal(log.status, 201, JSON.stringify(log.body));
    const weight = await me('POST', '/api/portal/weight', { weight_kg: 61.5 }, token);
    assert.ok([200, 201].includes(weight.status), JSON.stringify(weight.body));

    const logs = await me('GET', '/api/portal/workouts/logs', undefined, token);
    assert.equal(logs.body.items.length, 1);
    const meRes = await me('GET', '/api/portal/me', undefined, token);
    assert.equal(meRes.body.personal, true);
    assert.equal(meRes.body.subscription, null);
  });

  it('never sends a GymVym account to a front desk for the add-on', async () => {
    const meRes = await me('GET', '/api/portal/me', undefined, token);
    assert.equal(meRes.body.gym_lapsed, false);
    // No Razorpay keys in tests: with no desk to fall back to, it says so.
    assert.equal(meRes.body.monetization.addon_collection_mode, 'unavailable');
    const status = await me('GET', '/api/portal/fitness/status', undefined, token);
    assert.equal(status.body.monetization.addon_collection_mode, 'unavailable');
  });

  it('lets the account owner edit their own name, never blank', async () => {
    const res = await me('PATCH', '/api/portal/me', { first_name: 'Asha K', last_name: '' }, token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.first_name, 'Asha K');
    const blank = await me('PATCH', '/api/portal/me', { first_name: '  ' }, token);
    assert.equal(blank.status, 400);
    await me('PATCH', '/api/portal/me', { first_name: 'Asha', last_name: 'Rao' }, token);
  });

  it('offers delivery only in the store, with no gym to collect from', async () => {
    const store = await me('GET', '/api/portal/store', undefined, token);
    assert.equal(store.status, 200, JSON.stringify(store.body));
    assert.equal(store.body.delivery.pickup_enabled, false);
    assert.equal(store.body.delivery.gym_name, 'GymVym');
  });

  it('has no gym screens and no staff side', async () => {
    assert.equal((await me('GET', '/api/portal/classes', undefined, token)).status, 404);
    assert.equal((await me('GET', '/api/portal/leaderboard/hub', undefined, token)).status, 404);
    assert.equal((await me('POST', '/api/auth/login', { email: 'x@y.z', password: 'whatever1' })).status, 404);
    assert.equal((await me('GET', '/api/members', undefined, token)).status, 404);
  });

  it('cannot use a personal token at a gym, nor a gym token in the personal space', async () => {
    await setUpGym('isolgym');
    assert.equal((await call('GET', '/api/portal/me', undefined, { token, tenant: 'isolgym' })).status, 401);
  });
});

describe('a gym member upgrading into a portable account', () => {
  let staffToken;
  let member;
  let other;
  let trainerPlanId;
  let accountToken;

  it('sets up a gym, a member with history and a trainer plan', async () => {
    staffToken = await setUpGym('irongym');
    member = await gymMember('irongym', staffToken, { first_name: 'Ravi', last_name: 'Kumar', phone: '9822200011', email: 'ravi@example.com' });
    other = await gymMember('irongym', staffToken, { first_name: 'Neha', phone: '9822200099' });

    const templates = (await call('GET', '/api/workouts/templates', undefined, { token: staffToken, tenant: 'irongym' })).body.items;
    trainerPlanId = templates[0].id;
    const assigned = await call('POST', '/api/workouts/assign', { member_id: member.id, plan_id: trainerPlanId }, { token: staffToken, tenant: 'irongym' });
    assert.equal(assigned.status, 201);

    const current = (await call('GET', '/api/portal/workouts/current', undefined, { token: member.token, tenant: 'irongym' })).body;
    const first = await call(
      'POST',
      '/api/portal/workouts/logs',
      workout(current.today_day.day_name, { plan_id: current.plan.id, day_id: current.today_day.id }),
      { token: member.token, tenant: 'irongym' },
    );
    assert.equal(first.status, 201);
    await call('POST', '/api/portal/weight', { weight_kg: 80 }, { token: member.token, tenant: 'irongym' });
    await call('POST', '/api/portal/workouts/logs', workout('Neha legs'), { token: other.token, tenant: 'irongym' });
  });

  it('offers an upgrade using the login’s own phone and email', async () => {
    const res = await call('GET', '/api/portal/account', undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(res.status, 200);
    assert.equal(res.body.linked, false);
    assert.equal(res.body.upgrade.phone_ok, true);
    assert.equal(res.body.upgrade.account_exists, false);
  });

  it('needs the password again to upgrade', async () => {
    const res = await call('POST', '/api/portal/account/link', { mode: 'create', password: 'wrong-pass-1' }, { token: member.token, tenant: 'irongym' });
    assert.equal(res.status, 400);
  });

  it('creates the account and moves the history out of the gym', async () => {
    const res = await call('POST', '/api/portal/account/link', { mode: 'create', password: member.password }, { token: member.token, tenant: 'irongym' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.linked, true);
    assert.equal(res.body.moved.workouts, 1);
    assert.equal(res.body.moved.weigh_ins, 1);

    inGym('irongym', () => {
      assert.equal(get('SELECT COUNT(*) AS n FROM workout_logs WHERE member_id = ?', [member.id]).n, 0, 'moved, not copied');
      assert.equal(get('SELECT COUNT(*) AS n FROM body_weight_logs WHERE member_id = ?', [member.id]).n, 0);
      assert.ok(get('SELECT account_id FROM members WHERE id = ?', [member.id]).account_id);
      // The trainer's assignment is the gym's and stays where it is.
      assert.equal(get("SELECT COUNT(*) AS n FROM member_workout_assignments WHERE member_id = ? AND status = 'active'", [member.id]).n, 1);
    });
  });

  it('keeps the gym login working, now on the account’s history', async () => {
    const logs = await call('GET', '/api/portal/workouts/logs', undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(logs.status, 200);
    assert.equal(logs.body.items.length, 1);

    const meRes = await call('GET', '/api/portal/me', undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(meRes.body.account.linked, true);
    assert.ok(meRes.body.subscription === null || typeof meRes.body.subscription === 'object');
  });

  it('still shows the trainer’s plan, and follows its rotation', async () => {
    const current = await call('GET', '/api/portal/workouts/current', undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(current.status, 200);
    assert.equal(current.body.source, 'trainer');
    assert.ok(current.body.plan.days.length > 1);
    assert.equal(current.body.sessions_logged, 1);
    assert.equal(current.body.today_day.day_name, current.body.plan.days[1].day_name, 'the moved session counted for day one');

    const next = await call(
      'POST',
      '/api/portal/workouts/logs',
      workout(current.body.today_day.day_name, { plan_id: current.body.plan.id, day_id: current.body.today_day.id }),
      { token: member.token, tenant: 'irongym' },
    );
    assert.equal(next.status, 201, JSON.stringify(next.body));
    inGym('irongym', () => {
      assert.equal(get('SELECT COUNT(*) AS n FROM workout_logs WHERE member_id = ?', [member.id]).n, 0, 'new sessions land in the account');
    });
  });

  it('picks up a plan change the trainer makes at the gym', async () => {
    const templates = (await call('GET', '/api/workouts/templates', undefined, { token: staffToken, tenant: 'irongym' })).body.items;
    const another = templates.find((t) => t.id !== trainerPlanId);
    const res = await call('POST', '/api/workouts/assign', { member_id: member.id, plan_id: another.id }, { token: staffToken, tenant: 'irongym' });
    assert.equal(res.status, 201);
    const current = await call('GET', '/api/portal/workouts/current', undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(current.body.plan.name, another.name);
  });

  it('lets staff and the trainer still see the member’s workouts', async () => {
    const res = await call('GET', `/api/workouts/members/${member.id}`, undefined, { token: staffToken, tenant: 'irongym' });
    assert.equal(res.status, 200);
    assert.equal(res.body.logs.length, 2);
  });

  it('shows a linked member their own sets and best when they scan a machine', async () => {
    const created = await call('POST', '/api/equipment', { name: 'Flat Bench', exercises: 'Barbell Bench Press' }, { token: staffToken, tenant: 'irongym' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const page = await call('GET', `/api/portal/machines/${created.body.id}`, undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.tracker.has_access, true);
    const [bench] = page.body.exercises;
    assert.equal(bench.name, 'Barbell Bench Press');
    assert.equal(bench.previous.weight_kg, 70, 'last sets come from the account');
    assert.equal(bench.pr.max_weight_kg, 70, 'the record comes from the account');
  });

  it('keeps a linked member on the gym leaderboard, and staff can moderate their lift', async () => {
    const optIn = await call('PUT', '/api/portal/leaderboard/settings', { show_on_leaderboard: true }, { token: member.token, tenant: 'irongym' });
    assert.equal(optIn.status, 200, JSON.stringify(optIn.body));
    const board = await call(
      'GET',
      `/api/portal/leaderboard?exercise=${encodeURIComponent('Barbell Bench Press')}&metric=heaviest&period=all`,
      undefined,
      { token: other.token, tenant: 'irongym' },
    );
    assert.equal(board.status, 200, JSON.stringify(board.body));
    const row = board.body.items.find((r) => r.member_id === member.id);
    assert.ok(row, 'the linked member is ranked');
    assert.equal(row.value_kg, 70);

    const staffView = await call(
      'GET',
      `/api/leaderboard/board?exercise=${encodeURIComponent('Barbell Bench Press')}&metric=heaviest&period=all`,
      undefined,
      { token: staffToken, tenant: 'irongym' },
    );
    assert.equal(staffView.status, 200, JSON.stringify(staffView.body));
    const lift = staffView.body.items.find((r) => r.member_id === member.id);
    assert.ok(lift.log_id < 0, 'a session from the account is told apart by its sign');
    const removed = await call('POST', '/api/leaderboard/lifts/remove', { log_id: lift.log_id, exercise_name: 'Barbell Bench Press' }, { token: staffToken, tenant: 'irongym' });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    // Two sessions hit 70 kg: with one removed, the board falls back to the other.
    const after = await call(
      'GET',
      `/api/leaderboard/board?exercise=${encodeURIComponent('Barbell Bench Press')}&metric=heaviest&period=all`,
      undefined,
      { token: staffToken, tenant: 'irongym' },
    );
    const next = after.body.items.find((r) => r.member_id === member.id);
    assert.ok(next && next.log_id !== lift.log_id, 'the removed session no longer counts');
    const hidden = inPersonalSpace(() => get('SELECT COUNT(*) AS n FROM workout_log_sets WHERE log_id = ? AND lb_hidden = 1', [-lift.log_id]).n);
    assert.ok(hidden > 0);
    await call('POST', '/api/leaderboard/lifts/restore', { log_id: lift.log_id, exercise_name: 'Barbell Bench Press' }, { token: staffToken, tenant: 'irongym' });
  });

  it('shows the trainer the linked client’s week, and staff their diet days', async () => {
    const client = await call('GET', `/api/trainer/clients/${member.id}`, undefined, { token: staffToken, tenant: 'irongym' });
    assert.equal(client.status, 200, JSON.stringify(client.body));
    assert.equal(client.body.logs.length, 2);
    assert.equal(client.body.client.workouts_total, 2);
    assert.equal(client.body.weights.length, 1);
    const detail = await call('GET', `/api/workouts/logs/${client.body.logs[0].id}?member_id=${member.id}`, undefined, { token: staffToken, tenant: 'irongym' });
    assert.equal(detail.status, 200);
    assert.ok(detail.body.sets.length > 0);
    const diet = await call('GET', `/api/diets/members/${member.id}`, undefined, { token: staffToken, tenant: 'irongym' });
    assert.equal(diet.status, 200);
    assert.equal(diet.body.body.latest_weight.weight_kg, 80);
  });

  it('opens the same history from the personal account, with no gym', async () => {
    const login = await me('POST', '/api/portal/login', { identifier: 'ravi@example.com', password: member.password });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    accountToken = login.body.token;
    const logs = await me('GET', '/api/portal/workouts/logs', undefined, accountToken);
    assert.equal(logs.body.items.length, 2);
    const account = await me('GET', '/api/portal/account', undefined, accountToken);
    assert.deepEqual(account.body.gyms.map((g) => g.tenant_slug), ['irongym']);

    // Logged with no gym, seen from the gym.
    await me('POST', '/api/portal/workouts/logs', workout('Hotel gym'), accountToken);
    const fromGym = await call('GET', '/api/portal/workouts/logs', undefined, { token: member.token, tenant: 'irongym' });
    assert.equal(fromGym.body.items.length, 3);
  });

  it('leaves a member who never linked exactly as before', async () => {
    const logs = await call('GET', '/api/portal/workouts/logs', undefined, { token: other.token, tenant: 'irongym' });
    assert.equal(logs.body.items.length, 1);
    inGym('irongym', () => {
      assert.equal(get('SELECT COUNT(*) AS n FROM workout_logs WHERE member_id = ?', [other.id]).n, 1);
      assert.equal(get('SELECT account_id FROM members WHERE id = ?', [other.id]).account_id, null);
    });
  });

  it('refuses to link the same login twice', async () => {
    const res = await call('POST', '/api/portal/account/link', { mode: 'create', password: member.password }, { token: member.token, tenant: 'irongym' });
    assert.equal(res.status, 409);
  });

  it('carries the history to a second gym linked with the existing account', async () => {
    const staff2 = await setUpGym('steelgym');
    const second = await gymMember('steelgym', staff2, { first_name: 'Ravi', phone: '9822200011' });
    await call('POST', '/api/portal/workouts/logs', workout('Steel day'), { token: second.token, tenant: 'steelgym' });

    const offer = await call('GET', '/api/portal/account', undefined, { token: second.token, tenant: 'steelgym' });
    assert.equal(offer.body.upgrade.account_exists, true, 'the phone already has an account');

    const wrong = await call(
      'POST',
      '/api/portal/account/link',
      { mode: 'existing', identifier: 'ravi@example.com', account_password: 'not-it-123' },
      { token: second.token, tenant: 'steelgym' },
    );
    assert.equal(wrong.status, 400);

    const linked = await call(
      'POST',
      '/api/portal/account/link',
      { mode: 'existing', identifier: 'ravi@example.com', account_password: member.password },
      { token: second.token, tenant: 'steelgym' },
    );
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    const logs = await call('GET', '/api/portal/workouts/logs', undefined, { token: second.token, tenant: 'steelgym' });
    assert.equal(logs.body.items.length, 4, 'both gyms and the gym-less session, in one history');

    const account = await me('GET', '/api/portal/account', undefined, accountToken);
    assert.deepEqual(account.body.gyms.map((g) => g.tenant_slug).sort(), ['irongym', 'steelgym']);
  });

  it('keeps add-on purchases and store orders with the account', async () => {
    const accountId = inGym('irongym', () => get('SELECT account_id FROM members WHERE id = ?', [member.id]).account_id);
    monetizationSettings();
    const registry = getRegistryDb();
    registry
      .prepare(
        `INSERT INTO store_orders (order_code, tenant_slug, member_id, member_name, subtotal, mrp_total, total_amount,
           commission_pct, commission_amount, razorpay_order_id, fulfillment_method, shipping_name, shipping_phone, payment_status)
         VALUES ('GB-TEST-1', 'irongym', ?, 'Ravi', 100, 120, 100, 0, 0, 'order_store_1', 'delivery', 'Ravi', '9822200011', 'paid')`,
      )
      .run(member.id);
    attachPurchasesToAccount('irongym', member.id, accountId);
    // Seen from another gym's login, and from the account with no gym.
    assert.equal(listMemberOrders('steelgym', 999, accountId).length, 1);
    const fromPersonal = await me('GET', '/api/portal/store/orders', undefined, accountToken);
    assert.equal(fromPersonal.body.items.length, 1);

    registry
      .prepare(
        `INSERT INTO addon_payments (tenant_slug, member_id, tier, months, amount, commission_pct, razorpay_order_id, account_id)
         VALUES ('irongym', ?, '1m', 1, 79, 25, 'order_addon_1', ?)`,
      )
      .run(member.id, accountId);
    const settled = settleAddonPayment({ razorpayOrderId: 'order_addon_1', paymentId: 'pay_1' });
    assert.equal(settled.settled, true);
    inPersonalSpace(() => {
      assert.equal(all("SELECT * FROM member_fitness_addons WHERE member_id = ? AND status = 'active'", [accountId]).length, 1);
    });
    const status = await me('GET', '/api/portal/fitness/status', undefined, accountToken);
    assert.equal(status.body.source, 'addon');
    // The gym that sold it in its app still earns its cut.
    assert.equal(registry.prepare("SELECT COUNT(*) AS n FROM gym_commissions WHERE tenant_slug = 'irongym' AND source_type = 'fitness_addon'").get().n, 1);
  });

  it('deleting the account unlinks every gym, which carry on as gym-only logins', async () => {
    const res = await me('POST', '/api/portal/account/delete', { password: member.password, confirm: 'DELETE' }, accountToken);
    assert.equal(res.status, 200);
    inGym('irongym', () => assert.equal(get('SELECT account_id FROM members WHERE id = ?', [member.id]).account_id, null));
    const relogin = await call('POST', '/api/portal/login', { identifier: member.code, password: member.password }, { tenant: 'irongym' });
    assert.equal(relogin.status, 200);
    const logs = await call('GET', '/api/portal/workouts/logs', undefined, { token: relogin.body.token, tenant: 'irongym' });
    assert.equal(logs.status, 200);
    assert.equal(logs.body.items.length, 0);
    // The phone and email are free for a new account again.
    const again = await me('POST', '/api/portal/signup', { first_name: 'Ravi', phone: '9822200011', email: 'ravi@example.com', password: 'new-secret-12' });
    assert.equal(again.status, 201, JSON.stringify(again.body));
  });

  it('keeps a gym member’s name as the gym’s record', async () => {
    const res = await call('PATCH', '/api/portal/me', { first_name: 'Renamed' }, { token: other.token, tenant: 'irongym' });
    assert.equal(res.status, 400, 'a gym login cannot rename itself');
  });

  it('puts the personal database beside the platform database', () => {
    assert.equal(path.dirname(config.personalDbFile), path.dirname(path.resolve(process.env.PLATFORM_DB_FILE)));
  });
});

describe('no dead ends at a front desk', () => {
  it('lets someone with no desk to go to pay for the add-on in the app', async () => {
    const { addonCollectionMode } = await import('../src/monetization.js');
    const desk = { fitness_addon_collection_mode: 'desk' };
    assert.equal(addonCollectionMode(desk, { noGym: true }), 'online');
    assert.equal(addonCollectionMode(desk, { hasMembership: false }), 'both', 'online beside the desk');
    assert.equal(addonCollectionMode(desk, { hasMembership: true }), 'desk', 'the operator’s choice for a member on a plan');
    assert.equal(addonCollectionMode({ fitness_addon_collection_mode: 'online' }, { hasMembership: false }), 'online');
  });

  it('keeps a lapsed gym’s members in their own data, and only that', async () => {
    const { isMemberOwnPath } = await import('../src/tenant.js');
    for (const path of ['/portal/login', '/portal/me', '/portal/workouts/logs', '/portal/diets/daily', '/portal/fitness/checkout', '/portal/account/link', '/portal/notifications']) {
      assert.equal(isMemberOwnPath(path), true, path);
    }
    for (const path of ['/portal/pass', '/portal/classes', '/portal/payments', '/portal/store/checkout', '/portal/leaderboard', '/portal/workouts/shared', '/portal/workouts/routines/4/share', '/members', '/portalx']) {
      assert.equal(isMemberOwnPath(path), false, path);
    }
  });
});
