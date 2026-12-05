import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { giveMemberPassword } from './helpers/memberAuth.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-gymconnect-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.MAIL_TRANSPORT = 'memory';
delete process.env.WHATSAPP_TRANSPORT;
delete process.env.PERSONAL_DB_FILE;
process.env.PERSONAL_FITNESS_FREE = '1';

const { createApp } = await import('../src/app.js');
const { closeDb, get, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, getRegistryDb, setTenantStatus, tenantDbPath } = await import('../src/tenants.js');
const { inPersonalSpace } = await import('../src/personal.js');
const { attachPurchasesToAccount, monetizationSettings } = await import('../src/monetization.js');
const { outbox } = await import('../src/mailer.js');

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

/** The personal space, addressed the way the app does it. */
const me = (method, urlPath, body, token) => call(method, `/g/personal${urlPath}`, body, { token });
/** A gym, addressed by path the way the store app does it. */
const atGym = (slug, method, urlPath, body, token) => call(method, `/g/${slug}${urlPath}`, body, { token });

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

const workout = (name) => ({
  workout_name: name,
  duration_seconds: 1800,
  sets: [{ exercise_name: 'Barbell Squat', muscle_group: 'legs', set_type: 'normal', weight_kg: 100, reps: 5 }],
});

async function setUpGym(slug, { onlinePay = true } = {}) {
  const signup = await call('POST', '/api/platform/signup', {
    slug,
    gym_name: `${slug} Fitness`,
    admin_name: 'Owner',
    admin_email: `owner@${slug}.test`,
    admin_password: 'ownerpass123',
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.body));
  const staff = (await call('POST', '/api/auth/login', { email: `owner@${slug}.test`, password: 'ownerpass123' }, { tenant: slug })).body.token;
  assert.equal((await call('PUT', '/api/fitness-addons/settings', { enabled: false }, { token: staff, tenant: slug })).status, 200);
  const plan = await call('POST', '/api/plans', { name: 'Joiner Monthly', price: 1500, duration_days: 30 }, { token: staff, tenant: slug });
  assert.equal(plan.status, 201, JSON.stringify(plan.body));
  await call('POST', '/api/plans', { name: 'Hidden Plan', price: 900, duration_days: 30, active: false }, { token: staff, tenant: slug });
  if (onlinePay) {
    const pay = await call('PUT', '/api/online-payments/settings', { enabled: true, upi_vpa: `${slug}@okaxis`, payee_name: `${slug} Fitness` }, { token: staff, tenant: slug });
    assert.equal(pay.status, 200, JSON.stringify(pay.body));
  }
  return { staff, planId: plan.body.id, code: signup.body.tenant?.gym_code ?? null };
}

async function gymMember(slug, staff, fields) {
  const created = await call('POST', '/api/members', fields, { token: staff, tenant: slug });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const password = await giveMemberPassword(call, { staffToken: staff, memberId: created.body.id, tenant: slug });
  const login = await call('POST', '/api/portal/login', { identifier: created.body.code, password }, { tenant: slug });
  assert.equal(login.status, 200);
  return { id: created.body.id, code: created.body.code, password, token: login.body.token };
}

async function signUp(fields) {
  const res = await me('POST', '/api/portal/signup', { password: 'gymvym-pass-1', ...fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { token: res.body.token, code: res.body.member.code, id: res.body.member.id };
}

describe('previewing a gym from the finder', () => {
  it('shows its plans on sale, free trial days and whether it takes payment in the app', async () => {
    await setUpGym('forgegym');
    const res = await call('GET', '/api/platform/directory/gym/forgegym');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.gym.slug, 'forgegym');
    assert.equal(res.body.gym.gym_name, 'forgegym Fitness');
    const { offer } = res.body;
    assert.equal(offer.open, true);
    const names = offer.plans.map((p) => p.name);
    assert.ok(names.includes('Joiner Monthly'));
    assert.ok(!names.includes('Hidden Plan'), 'an inactive plan is not on sale');
    assert.equal(offer.plans.find((p) => p.name === 'Joiner Monthly').price, 1500);
    assert.equal(offer.trial.available, true);
    assert.ok(offer.trial.days >= 1 && offer.trial.dates.length >= 1);
    assert.equal(offer.join.available, true);
  });

  it('says so when a gym takes no payment in the app', async () => {
    await setUpGym('deskgym', { onlinePay: false });
    const res = await call('GET', '/api/platform/directory/gym/deskgym');
    assert.equal(res.body.offer.join.available, false);
    assert.ok(res.body.offer.plans.length >= 1, 'plans still show');
  });

  it('knows no gym behind a wrong or reserved address', async () => {
    assert.equal((await call('GET', '/api/platform/directory/gym/nosuchgym')).status, 404);
    assert.equal((await call('GET', '/api/platform/directory/gym/personal')).status, 404);
  });
});

describe('linking a membership the account already has', () => {
  let staff;
  let ravi;
  let account;
  let other;

  it('sets up a gym member with history at the gym, and a GymVym account', async () => {
    ({ staff } = await setUpGym('irongym'));
    ravi = await gymMember('irongym', staff, { first_name: 'Ravi', last_name: 'K', phone: '9822200011', email: 'ravi@example.com' });
    assert.equal((await atGym('irongym', 'POST', '/api/portal/workouts/logs', workout('Gym legs'), ravi.token)).status, 201);
    account = await signUp({ first_name: 'Ravi', last_name: 'K', phone: '9822200099', email: 'ravi.k@gymvym.test' });
    other = await signUp({ first_name: 'Mallory', phone: '9000000077', email: 'mallory@gymvym.test' });
    const listed = await me('GET', '/api/portal/gyms', undefined, account.token);
    assert.deepEqual(listed.body, { gyms: [], trials: [] });
  });

  it('refuses a wrong password, and links nothing', async () => {
    const res = await me('POST', '/api/portal/gyms/irongym/link', { identifier: ravi.code, password: 'not-his-pass' }, other.token);
    assert.equal(res.status, 400);
    assert.equal(res.body.details.reason, 'wrong_password');
    assert.equal(inGym('irongym', () => get('SELECT account_id FROM members WHERE id = ?', [ravi.id]).account_id), null);
  });

  it('refuses a wrong code, sent only to the email on the membership', async () => {
    const before = outbox.length;
    const sent = await me('POST', '/api/portal/gyms/irongym/link/code', { identifier: '98222 00011' }, other.token);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.channel, 'email');
    assert.notEqual(sent.body.hint, 'ravi@example.com', 'the address is masked');
    assert.equal(outbox.length, before + 1);
    assert.equal(outbox.at(-1).to, 'ravi@example.com');
    const wrong = await me('POST', '/api/portal/gyms/irongym/link', { identifier: ravi.code, code: '000000' }, other.token);
    assert.equal(wrong.status, 400);
    assert.equal(inGym('irongym', () => get('SELECT account_id FROM members WHERE id = ?', [ravi.id]).account_id), null);
  });

  it('links on the right code, moves the gym history and opens the gym signed in', async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The earlier code request is inside its resend window: read that code.
    const code = /(\d{6}) is your code/.exec(outbox.filter((m) => m.to === 'ravi@example.com').at(-1).text)[1];
    const res = await me('POST', '/api/portal/gyms/irongym/link', { identifier: ravi.code, code }, account.token);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.moved.workouts, 1);
    assert.ok(res.body.token);
    const accountId = inGym('irongym', () => get('SELECT account_id FROM members WHERE id = ?', [ravi.id]).account_id);
    assert.equal(accountId, account.id);
    // The new session is a gym session, reading the account's history.
    const meAtGym = await atGym('irongym', 'GET', '/api/portal/me', undefined, res.body.token);
    assert.equal(meAtGym.status, 200);
    const logs = await me('GET', '/api/portal/workouts/logs', undefined, account.token);
    assert.equal(logs.body.items?.length ?? logs.body.length, 1);
    // A code is spent once used.
    const again = await me('POST', '/api/portal/gyms/irongym/link', { identifier: ravi.code, code }, other.token);
    assert.equal(again.status, 400);
  });

  it('never hands a linked membership to a second account', async () => {
    const res = await me('POST', '/api/portal/gyms/irongym/link', { identifier: ravi.code, password: ravi.password }, other.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.details.code, 'linked_elsewhere');
  });

  it('lists the gym, and opens it again without a password', async () => {
    const listed = await me('GET', '/api/portal/gyms', undefined, account.token);
    assert.equal(listed.body.gyms.length, 1);
    assert.equal(listed.body.gyms[0].slug, 'irongym');
    assert.equal(listed.body.gyms[0].state, 'open');
    const relation = await me('GET', '/api/portal/gyms/irongym', undefined, account.token);
    assert.ok(relation.body.linked);
    const session = await me('POST', '/api/portal/gyms/irongym/session', {}, account.token);
    assert.equal(session.status, 200);
    assert.equal((await atGym('irongym', 'GET', '/api/portal/me', undefined, session.body.token)).status, 200);
    assert.equal((await me('POST', '/api/portal/gyms/irongym/session', {}, other.token)).status, 404);
  });

  it('is only for a GymVym account, never a gym login', async () => {
    const res = await atGym('irongym', 'GET', '/api/portal/gyms', undefined, ravi.token);
    assert.equal(res.status, 404);
  });
});

describe('booking a free trial pass in the app', () => {
  let staff;
  let account;

  it('issues a pass with its QR, which the desk sees as a lead', async () => {
    ({ staff } = await setUpGym('pulsegym'));
    account = await signUp({ first_name: 'Neha', last_name: 'S', phone: '9811100022', email: 'neha@gymvym.test' });
    const offer = (await call('GET', '/api/platform/directory/gym/pulsegym')).body.offer;
    const res = await me('POST', '/api/portal/gyms/pulsegym/trial', { start_on: offer.trial.dates[0].date }, account.token);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.pass.code, /^TR[A-Z2-9]{6}$/);
    assert.match(res.body.pass.svg, /<svg/);
    assert.equal(res.body.pass.state, 'active');
    const desk = await call('GET', '/api/trials', undefined, { token: staff, tenant: 'pulsegym' });
    assert.equal(desk.status, 200);
    assert.ok(JSON.stringify(desk.body).includes('Neha S'), 'the desk sees the booking');
  });

  it('shows the same pass again rather than booking a second', async () => {
    const res = await me('POST', '/api/portal/gyms/pulsegym/trial', {}, account.token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.created, false);
    const relation = await me('GET', '/api/portal/gyms/pulsegym', undefined, account.token);
    assert.equal(relation.body.trial.code, res.body.pass.code);
    const listed = await me('GET', '/api/portal/gyms', undefined, account.token);
    assert.equal(listed.body.trials.length, 1);
    assert.equal(listed.body.trials[0].slug, 'pulsegym');
  });

  it('tells a member to link instead, without naming whose number it is', async () => {
    await gymMember('pulsegym', staff, { first_name: 'Karan', phone: '9811100033' });
    const member = await signUp({ first_name: 'Karan', phone: '+91 98111 00033', email: 'karan@gymvym.test' });
    const res = await me('POST', '/api/portal/gyms/pulsegym/trial', {}, member.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.details.code, 'member');
    assert.ok(!res.body.error.includes('Karan'));
  });

  it('respects a gym that switched app trials off', async () => {
    assert.equal((await call('PATCH', '/api/trials/settings', { trial_enabled: false }, { token: staff, tenant: 'pulsegym' })).status, 200);
    const fresh = await signUp({ first_name: 'Isha', phone: '9811100044', email: 'isha@gymvym.test' });
    const res = await me('POST', '/api/portal/gyms/pulsegym/trial', {}, fresh.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.details.code, 'trials_off');
    assert.equal((await call('GET', '/api/platform/directory/gym/pulsegym')).body.offer.trial.available, false);
  });
});

describe('joining a gym online', () => {
  let staff;
  let planId;
  let account;
  let joined;

  it('makes a linked member and a UPI pay sheet for the chosen plan', async () => {
    ({ staff, planId } = await setUpGym('flexgym'));
    account = await signUp({ first_name: 'Arjun', last_name: 'M', phone: '9833300011', email: 'arjun@gymvym.test' });
    const res = await me('POST', '/api/portal/gyms/flexgym/join', { plan_id: planId }, account.token);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.pay.amount, 1500);
    assert.equal(res.body.pay.title, 'Joiner Monthly membership', 'a first membership, not a renewal');
    assert.match(res.body.pay.upi_uri, /^upi:\/\/pay\?/);
    joined = res.body;
    const member = inGym('flexgym', () => get('SELECT * FROM members WHERE phone = ?', ['9833300011']));
    assert.equal(member.account_id, account.id);
    assert.equal(member.first_name, 'Arjun');
    // The GymVym password signs in at the gym too.
    const login = await atGym('flexgym', 'POST', '/api/portal/login', { identifier: member.code, password: 'gymvym-pass-1' });
    assert.equal(login.status, 200);
  });

  it('becomes a membership once the member says paid and the desk confirms', async () => {
    const claim = await atGym('flexgym', 'POST', `/api/portal/pay/${joined.pay.id}/claim`, {}, joined.token);
    assert.equal(claim.status, 200, JSON.stringify(claim.body));
    assert.equal(claim.body.status, 'claimed');
    const confirm = await call('POST', `/api/online-payments/requests/${joined.pay.id}/confirm`, {}, { token: staff, tenant: 'flexgym' });
    assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
    const sub = inGym('flexgym', () => get("SELECT * FROM subscriptions WHERE member_id = (SELECT id FROM members WHERE phone = '9833300011')"));
    assert.equal(sub.status, 'active');
  });

  it('buys another plan as the same member, never a second one', async () => {
    const res = await me('POST', '/api/portal/gyms/flexgym/join', { plan_id: planId }, account.token);
    assert.equal(res.status, 201);
    assert.equal(inGym('flexgym', () => get("SELECT COUNT(*) AS n FROM members WHERE phone = '9833300011'").n), 1);
  });

  it('sends someone already on the roster to link instead', async () => {
    await gymMember('flexgym', staff, { first_name: 'Dev', phone: '9833300022' });
    const dev = await signUp({ first_name: 'Dev', phone: '9833300022', email: 'dev@gymvym.test' });
    const res = await me('POST', '/api/portal/gyms/flexgym/join', { plan_id: planId }, dev.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.details.code, 'member_exists');
  });

  it('refuses at a gym that takes no payment in the app, or a plan not on sale', async () => {
    const res = await me('POST', '/api/portal/gyms/deskgym/join', { plan_id: 1 }, account.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.details.code, 'online_off');
    assert.equal((await me('POST', '/api/portal/gyms/flexgym/join', { plan_id: 999 }, account.token)).status, 404);
  });
});

describe('leaving a gym with every bit of history', () => {
  let staff;
  let member;
  let account;
  let accountToken;

  const trainerPlans = (status) =>
    inPersonalSpace(() =>
      get(
        "SELECT COUNT(*) AS n FROM member_workout_assignments a JOIN workout_plans p ON p.id = a.plan_id WHERE a.member_id = ? AND a.status = ? AND p.source_key LIKE 'titangym:%'",
        [account.id, status],
      ).n,
    );

  async function accountCounts() {
    const workouts = await me('GET', '/api/portal/workouts/logs', undefined, accountToken);
    return {
      workouts: workouts.body.items?.length ?? workouts.body.length,
      weighIns: inPersonalSpace(() => get('SELECT COUNT(*) AS n FROM body_weight_logs WHERE member_id = ?', [account.id]).n),
      dietDays: inPersonalSpace(() => get('SELECT COUNT(*) AS n FROM diet_logs WHERE member_id = ?', [account.id]).n),
      wearables: inPersonalSpace(() => get('SELECT COUNT(*) AS n FROM member_daily_activity WHERE member_id = ?', [account.id]).n),
    };
  }

  it('sets up a linked member who trains, eats, weighs in and syncs a watch through the gym', async () => {
    ({ staff } = await setUpGym('titangym'));
    member = await gymMember('titangym', staff, { first_name: 'Sara', phone: '9844400011', email: 'sara@example.com' });
    // The gym's trainer sets her a plan.
    const templates = (await call('GET', '/api/workouts/templates', undefined, { token: staff, tenant: 'titangym' })).body.items;
    const assigned = await call('POST', '/api/workouts/assign', { member_id: member.id, plan_id: templates[0].id }, { token: staff, tenant: 'titangym' });
    assert.equal(assigned.status, 201);
    account = await signUp({ first_name: 'Sara', phone: '9844400099', email: 'sara@gymvym.test' });
    accountToken = account.token;
    const link = await me('POST', '/api/portal/gyms/titangym/link', { identifier: member.code, password: member.password }, accountToken);
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const gymToken = link.body.token;
    assert.equal((await atGym('titangym', 'POST', '/api/portal/workouts/logs', workout('Through the gym'), gymToken)).status, 201);
    assert.ok([200, 201].includes((await atGym('titangym', 'POST', '/api/portal/weight', { weight_kg: 58 }, gymToken)).status));
    const water = await atGym('titangym', 'POST', '/api/portal/diets/water', { add_ml: 500 }, gymToken);
    assert.ok([200, 201].includes(water.status), JSON.stringify(water.body));
    // A day of watch data, synced through the gym login.
    assert.equal((await atGym('titangym', 'POST', '/api/portal/wearables/health_connect/connect', undefined, gymToken)).status, 201);
    const sync = await atGym('titangym', 'POST', '/api/portal/wearables/health_connect/sync', {
      days: [{ date: new Date().toISOString().slice(0, 10), steps: 8000, active_calories: 300, distance_m: 5000, active_minutes: 30 }],
    }, gymToken);
    assert.equal(sync.status, 200, JSON.stringify(sync.body));
    // A store order placed through the gym login follows the account.
    monetizationSettings();
    getRegistryDb()
      .prepare(
        `INSERT INTO store_orders (order_code, tenant_slug, member_id, member_name, subtotal, mrp_total, total_amount,
           commission_pct, commission_amount, razorpay_order_id, fulfillment_method, shipping_name, shipping_phone, payment_status)
         VALUES ('GB-LEAVE-1', 'titangym', ?, 'Sara', 100, 120, 100, 0, 0, 'order_leave_1', 'delivery', 'Sara', '9844400011', 'paid')`,
      )
      .run(member.id);
    attachPurchasesToAccount('titangym', member.id, account.id);
    assert.deepEqual(await accountCounts(), { workouts: 1, weighIns: 1, dietDays: 1, wearables: 1 });
    assert.equal(trainerPlans('active'), 1, 'the trainer plan is copied into the account');
  });

  it('needs the gym login’s password to disconnect from the gym side', async () => {
    const res = await atGym('titangym', 'POST', '/api/portal/account/disconnect', { password: 'wrong-pass-1' }, member.token);
    assert.equal(res.status, 400);
  });

  it('tells a login that never linked to save its history first', async () => {
    const loner = await gymMember('titangym', staff, { first_name: 'Lone', phone: '9844400055' });
    const res = await atGym('titangym', 'POST', '/api/portal/account/disconnect', { password: loner.password }, loner.token);
    assert.equal(res.status, 409);
    assert.equal(res.body.details.code, 'not_linked');
  });

  it('disconnects from the gym login, keeping all of it in the account', async () => {
    const res = await atGym('titangym', 'POST', '/api/portal/account/disconnect', { password: member.password }, member.token);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.gym_side, true);
    assert.equal(inGym('titangym', () => get('SELECT account_id FROM members WHERE id = ?', [member.id]).account_id), null);
    assert.deepEqual(await accountCounts(), { workouts: 1, weighIns: 1, dietDays: 1, wearables: 1 });
    const orders = await me('GET', '/api/portal/store/orders', undefined, accountToken);
    assert.equal(orders.body.items.length, 1, 'the order stays with the account');
    // The gym no longer reads the account: its login is back on its own, empty, history.
    const gymLogs = await atGym('titangym', 'GET', '/api/portal/workouts/logs', undefined, member.token);
    assert.equal(gymLogs.body.items?.length ?? gymLogs.body.length, 0);
    const staffView = await call('GET', `/api/diets/members/${member.id}`, undefined, { token: staff, tenant: 'titangym' });
    assert.equal(staffView.body.body?.latest_weight ?? null, null, 'staff no longer see the weigh-in');
    assert.deepEqual((await me('GET', '/api/portal/gyms', undefined, accountToken)).body.gyms, []);
  });

  it('keeps the history when the gym it was linked to lapses or closes', async () => {
    // Link again, then the gym stops paying, then closes.
    const link = await me('POST', '/api/portal/gyms/titangym/link', { identifier: member.code, password: member.password }, accountToken);
    assert.equal(link.status, 201, JSON.stringify(link.body));
    setTenantStatus('titangym', 'suspended', 'test');
    const listed = await me('GET', '/api/portal/gyms', undefined, accountToken);
    assert.equal(listed.body.gyms[0].state, 'lapsed');
    // A lapsed gym takes no trials or joiners…
    const trial = await me('POST', '/api/portal/gyms/titangym/trial', {}, accountToken);
    assert.equal(trial.status, 409);
    assert.equal(trial.body.details.code, 'gym_unavailable');
    setTenantStatus('titangym', 'cancelled', 'test');
    assert.equal((await me('GET', '/api/portal/gyms', undefined, accountToken)).body.gyms[0].state, 'closed');
    // …but can always be left, and nothing the account holds goes with it.
    const res = await me('DELETE', '/api/portal/gyms/titangym', undefined, accountToken);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(await accountCounts(), { workouts: 1, weighIns: 1, dietDays: 1, wearables: 1 });
    assert.deepEqual((await me('GET', '/api/portal/gyms', undefined, accountToken)).body.gyms, []);
  });

  it('archives the plan the gym’s trainer had set, rather than deleting it', () => {
    assert.equal(trainerPlans('active'), 0);
    assert.ok(trainerPlans('archived') >= 1, 'kept for the workouts logged against it');
  });
});
