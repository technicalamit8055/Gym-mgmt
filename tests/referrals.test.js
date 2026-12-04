import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { memberToken } from './helpers/memberAuth.js';

/**
 * GymVym member referrals (src/referrals.js): a member's invite link, a
 * friend claiming a free trial pass through it under the gym's normal trial
 * rules, the desk checking that friend in, and the member's reward once the
 * friend joins and pays — bonus days, held days, and store credit the desk
 * marks used.
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-referrals-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.WHATSAPP_TRANSPORT = 'memory';
process.env.WHATSAPP_MESSAGE_GAP_MS = '0';
process.env.WHATSAPP_CHAT_GAP_MS = '0';

const { createApp } = await import('../src/app.js');
const { closeDb, get, run, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, tenantDbPath } = await import('../src/tenants.js');
const { addDays, today } = await import('../src/validate.js');
const { cleanInviteCode } = await import('../src/referrals.js');

const GYM = 'iron-den';
const HALL = 'quiet-hall';

let root;
let server;
let ownerToken;
let planId;

const call = async (method, urlPath, body, { token = ownerToken, slug = GYM } = {}) => {
  const res = await fetch(`${root}${slug ? `/g/${slug}` : ''}${urlPath}`, {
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
const anon = { token: null };

const signup = (slug, name, email, businessType) =>
  call(
    'POST',
    '/api/platform/signup',
    { slug, gym_name: name, admin_name: 'Owner Name', admin_email: email, admin_password: 'strongpass123', business_type: businessType, currency: 'INR' },
    { token: null, slug: null },
  );

const inGym = (fn) => tenantStorage.run({ slug: GYM, dbFile: tenantDbPath(GYM), businessType: 'gym' }, fn);

let phoneSeq = 0;
const newPhone = () => `96${String(++phoneSeq).padStart(8, '0')}`;

/** A member on the roster, with a paid membership unless `paid: false`. */
async function addMember(firstName, { paid = true } = {}) {
  const phone = newPhone();
  const res = await call('POST', '/api/members', { first_name: firstName, last_name: 'Kapoor', phone });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const member = res.body;
  if (paid) await sell(member.id, 2000);
  return { ...member, phone };
}

const sell = async (memberId, amount, extra = {}) => {
  const res = await call('POST', '/api/subscriptions', { member_id: memberId, plan_id: planId, ...(amount ? { payment_amount: amount } : {}), ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
};

const setReferral = async (settings) => {
  const res = await call('PATCH', '/api/trials/settings', settings);
  assert.equal(res.status, 200, JSON.stringify(res.body));
};

const endDateOf = (subscriptionId) => inGym(() => get('SELECT end_date FROM subscriptions WHERE id = ?', [subscriptionId]).end_date);
const inviteOf = async (token) => {
  const res = await call('GET', '/api/portal/referrals', undefined, { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const claim = (code, name, phone) => call('POST', `/api/invite/${code}/claim`, { name, phone }, anon);

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  root = `http://127.0.0.1:${server.address().port}`;

  const gym = await signup(GYM, 'Iron Den', 'owner@iron.test', 'gym');
  assert.equal(gym.status, 201, JSON.stringify(gym.body));
  ownerToken = gym.body.token;
  assert.equal((await signup(HALL, 'Quiet Hall', 'owner@hall.test', 'library')).status, 201);

  const plan = await call('POST', '/api/plans', { name: 'Referral Test Monthly', price: 2000, duration_days: 30 });
  assert.equal(plan.status, 201, JSON.stringify(plan.body));
  planId = plan.body.id;
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('a member inviting a friend', () => {
  let asha;
  let ashaToken;
  let invite;
  const friendPhone = newPhone();
  let friendPass;

  before(async () => {
    asha = await addMember('Asha');
    ashaToken = await memberToken(call, { staffToken: ownerToken, memberId: asha.id });
  });

  it('gives an active member a personal link and a message to share', async () => {
    invite = await inviteOf(ashaToken);
    assert.equal(invite.available, true);
    assert.equal(invite.can_invite, true);
    assert.equal(invite.reward, null, 'no reward until the gym picks one');
    assert.match(invite.code, /^[A-Z2-9]{6}$/);
    assert.match(invite.link, new RegExp(`/#/invite\\?ref=${invite.code}$`));
    assert.ok(invite.message.includes(invite.link));
    assert.match(invite.message, /Iron Den/);
    assert.deepEqual(invite.items, []);
    assert.equal((await inviteOf(ashaToken)).code, invite.code, 'the same code every time');
    assert.equal(cleanInviteCode(` ${invite.code.toLowerCase().slice(0, 3)}-${invite.code.slice(3)} `), invite.code);
  });

  it('shows the friend who invited them, by first name only', async () => {
    const res = await call('GET', `/api/invite/${invite.code}`, undefined, anon);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.referrer_first_name, 'Asha');
    assert.equal(res.body.open, true);
    assert.equal(res.body.gym_name, 'Iron Den');
    assert.equal(res.body.trial_days, 3);
    assert.equal(JSON.stringify(res.body).includes('Kapoor'), false, 'no surname for a stranger');
    assert.equal((await call('GET', '/api/invite/ZZZZZZ', undefined, anon)).status, 404);
  });

  it('issues the friend a scannable trial pass and files them as a referral lead', async () => {
    const res = await claim(invite.code, 'Priya Sharma', `+91 ${friendPhone.slice(0, 5)} ${friendPhone.slice(5)}`);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    friendPass = res.body;
    assert.match(friendPass.code, /^TR[A-Z2-9]{6}$/);
    assert.equal(friendPass.payload, `GBT1:${friendPass.code}`);
    assert.match(friendPass.svg, /^<svg/);
    assert.equal(friendPass.valid_from, inGym(today));
    assert.equal(friendPass.visits_allowed, 3);

    const lead = inGym(() => get('SELECT * FROM gym_leads WHERE id = (SELECT lead_id FROM trial_passes WHERE code = ?)', [friendPass.code]));
    assert.equal(lead.source, 'referral');
    assert.equal(lead.status, 'trial');
    assert.match(lead.notes, /Asha Kapoor's \(.+\) invite/);

    const desk = await call('GET', `/api/trials/leads/${lead.id}`);
    assert.equal(desk.body.invited_by.name, 'Asha Kapoor');
    assert.equal(desk.body.pass.invited_by.member_id, asha.id);

    const mine = await inviteOf(ashaToken);
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0].friend, 'Priya S.');
    assert.equal(mine.items[0].stage, 'invited');
  });

  it('holds the friend to the gym’s trial rules', async () => {
    const again = await claim(invite.code, 'Priya Sharma', friendPhone);
    assert.equal(again.status, 409);
    assert.equal(again.body.details.code, 'already_issued');
    assert.equal(JSON.stringify(again.body).includes('TR'), false, 'a typed number never reveals someone’s pass');

    const member = await claim(invite.code, 'Asha Again', asha.phone);
    assert.equal(member.status, 409);
    assert.match(member.body.error, /your friend’s own number/);

    const other = await addMember('Ravi');
    const rosterNumber = await claim(invite.code, 'Ravi K', other.phone);
    assert.equal(rosterNumber.status, 409);
    assert.match(rosterNumber.body.error, /already registered/);
    assert.equal(rosterNumber.body.error.includes(other.code), false, 'no member code for a stranger');

    // A number that had a trial inside the cooldown, revoked passes aside.
    const lapsed = newPhone();
    inGym(() => {
      const lead = run("INSERT INTO gym_leads (name, phone, status) VALUES ('Old Trial', ?, 'new')", [lapsed]).lastInsertRowid;
      run(
        "INSERT INTO trial_passes (lead_id, code, phone_key, valid_from, valid_until, visits_allowed) VALUES (?, 'TRZZZZZ2', ?, ?, ?, 3)",
        [lead, lapsed, addDays(today(), -20), addDays(today(), -18)],
      );
    });
    const cooled = await claim(invite.code, 'Old Trial', lapsed);
    assert.equal(cooled.status, 409);
    assert.match(cooled.body.error, /already had a free trial/);

    await setReferral({ trial_daily_cap: 1 });
    const full = await claim(invite.code, 'Late Comer', newPhone());
    assert.equal(full.status, 409);
    assert.match(full.body.error, /trial spots/);
    await setReferral({ trial_daily_cap: 0 });

    assert.equal((await claim(invite.code, 'X', newPhone())).status, 400, 'a name is needed');
    assert.equal((await claim(invite.code, 'No Number', '1234567')).status, 409);
    assert.equal(inGym(() => get('SELECT COUNT(*) AS n FROM member_referrals').n), 1, 'a refused claim files no referral');
  });

  it('checks the friend in at the desk like any trial visitor', async () => {
    const look = await call('POST', '/api/qr/lookup', { code: friendPass.payload });
    assert.equal(look.status, 200, JSON.stringify(look.body));
    const first = await call('POST', '/api/qr/check-in', { code: friendPass.payload });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.action, 'trial_checked_in');
    assert.equal(first.body.trial.name, 'Priya Sharma');
    assert.equal(first.body.trial.invited_by.name, 'Asha Kapoor');
    assert.equal((await call('POST', '/api/qr/check-in', { code: friendPass.payload })).body.action, 'trial_already_in');
    assert.equal(inGym(() => get('SELECT COUNT(*) AS n FROM trial_visits').n), 1);
    assert.equal((await inviteOf(ashaToken)).items[0].stage, 'visited');
  });

  it('rewards the member with bonus days once the friend joins and pays — once', async () => {
    await setReferral({ referral_reward_type: 'days', referral_reward_days: 7 });
    assert.equal((await inviteOf(ashaToken)).reward, '7 bonus days on your membership');
    const ashaSub = inGym(() => get('SELECT id, end_date FROM subscriptions WHERE member_id = ?', [asha.id]));

    const leadId = inGym(() => get('SELECT lead_id FROM trial_passes WHERE code = ?', [friendPass.code]).lead_id);
    const converted = await call('POST', `/api/trials/leads/${leadId}/convert`, {});
    assert.equal(converted.status, 201, JSON.stringify(converted.body));
    const friendId = converted.body.member_id;
    assert.equal((await inviteOf(ashaToken)).items[0].stage, 'joined', 'joined, not yet paid');
    assert.equal(endDateOf(ashaSub.id), ashaSub.end_date, 'no reward before the friend pays');

    // Sold without money taken, then paid at the desk.
    const friendSub = await sell(friendId, 0);
    assert.equal(endDateOf(ashaSub.id), ashaSub.end_date, 'a sale with no payment is not joining yet');
    const paid = await call('POST', '/api/payments', { member_id: friendId, subscription_id: friendSub.id, amount: 2000 });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));

    assert.equal(endDateOf(ashaSub.id), inGym(() => addDays(ashaSub.end_date, 7)));
    const mine = await inviteOf(ashaToken);
    assert.equal(mine.items[0].stage, 'rewarded');
    assert.equal(mine.items[0].reward_status, 'applied');
    assert.equal(mine.totals.joined, 1);
    assert.equal(mine.totals.days_earned, 7);

    // A renewal later is not a second reward.
    await call('POST', '/api/payments', { member_id: friendId, subscription_id: friendSub.id, amount: 100 });
    await sell(friendId, 2000);
    assert.equal(endDateOf(ashaSub.id), inGym(() => addDays(ashaSub.end_date, 7)));

    const notice = inGym(() => get("SELECT * FROM member_notifications WHERE member_id = ? AND dedupe_key LIKE 'referral-%'", [asha.id]));
    assert.ok(notice, 'the member is told');
    assert.match(notice.body, /Priya joined on your invite — you earned 7 bonus days/);
  });
});

describe('rewards when things happen in another order', () => {
  it('rewards a friend the desk files by hand, matched on their number', async () => {
    const neha = await addMember('Neha');
    const token = await memberToken(call, { staffToken: ownerToken, memberId: neha.id });
    await setReferral({ referral_reward_type: 'days', referral_reward_days: 5 });
    const { code } = await inviteOf(token);
    const phone = newPhone();
    assert.equal((await claim(code, 'Karan Mehta', phone)).status, 201);

    const nehaSub = inGym(() => get('SELECT id, end_date FROM subscriptions WHERE member_id = ?', [neha.id]));
    const karan = await call('POST', '/api/members', { first_name: 'Karan', last_name: 'Mehta', phone });
    assert.equal(karan.status, 201);
    await sell(karan.body.id, 2000);
    assert.equal(endDateOf(nehaSub.id), inGym(() => addDays(nehaSub.end_date, 5)));
    const lead = inGym(() => get("SELECT * FROM gym_leads WHERE name = 'Karan Mehta'"));
    assert.equal(lead.status, 'converted', 'the lead is closed as joined');
    assert.equal(lead.member_id, karan.body.id);
  });

  it('holds reward days for a member with no membership running and adds them at renewal', async () => {
    const omar = await addMember('Omar');
    const token = await memberToken(call, { staffToken: ownerToken, memberId: omar.id });
    await setReferral({ referral_reward_type: 'days', referral_reward_days: 10 });
    const { code } = await inviteOf(token);
    const phone = newPhone();
    assert.equal((await claim(code, 'Zara Ali', phone)).status, 201);

    // Omar's membership lapses before Zara joins.
    inGym(() => run("UPDATE subscriptions SET start_date = ?, end_date = ?, status = 'expired' WHERE member_id = ?", [addDays(today(), -40), addDays(today(), -10), omar.id]));
    assert.equal((await inviteOf(token)).can_invite, false, 'no invites without a running membership');

    const zara = await call('POST', '/api/members', { first_name: 'Zara', last_name: 'Ali', phone });
    await sell(zara.body.id, 2000);
    let mine = await inviteOf(token);
    assert.equal(mine.items[0].reward_status, 'held');
    assert.equal(mine.totals.days_waiting, 10);

    const renewal = await sell(omar.id, 2000);
    assert.equal(renewal.end_date, inGym(() => addDays(today(), 29 + 10)), 'the held days are on the new membership');
    mine = await inviteOf(token);
    assert.equal(mine.items[0].reward_status, 'applied');
    assert.equal(mine.totals.days_waiting, 0);
  });

  it('gives store credit the desk marks used, once', async () => {
    const leena = await addMember('Leena');
    const token = await memberToken(call, { staffToken: ownerToken, memberId: leena.id });
    await setReferral({ referral_reward_type: 'credit', referral_reward_credit: 500 });
    const { code, reward } = await inviteOf(token);
    assert.equal(reward, '₹500 store credit');
    const phone = newPhone();
    assert.equal((await claim(code, 'Dev Rao', phone)).status, 201);
    const dev = await call('POST', '/api/members', { first_name: 'Dev', last_name: 'Rao', phone });
    await sell(dev.body.id, 2000);

    assert.equal((await inviteOf(token)).totals.credit_available, 500);
    const owed = await call('GET', '/api/trials/referrals?reward=credit');
    assert.equal(owed.status, 200);
    assert.equal(owed.body.items.length, 1);
    assert.equal(owed.body.items[0].referrer_name, 'Leena Kapoor');
    assert.equal(owed.body.items[0].reward_credit, 500);

    const used = await call('POST', `/api/trials/referrals/${owed.body.items[0].id}/redeem`, {});
    assert.equal(used.status, 200, JSON.stringify(used.body));
    assert.equal((await call('POST', `/api/trials/referrals/${owed.body.items[0].id}/redeem`, {})).status, 400);
    assert.equal((await inviteOf(token)).totals.credit_available, 0);
  });
});

describe('who may invite', () => {
  it('switches off with the gym’s setting and is not offered outside gyms', async () => {
    const member = await addMember('Sana');
    const token = await memberToken(call, { staffToken: ownerToken, memberId: member.id });
    const { code } = await inviteOf(token);

    await setReferral({ referral_enabled: false });
    assert.deepEqual(await inviteOf(token), { available: false });
    assert.equal((await call('GET', `/api/invite/${code}`, undefined, anon)).body.open, false);
    assert.equal((await claim(code, 'Too Late', newPhone())).status, 409);
    await setReferral({ referral_enabled: true });

    assert.equal((await call('GET', `/api/invite/${code}`, undefined, { token: null, slug: HALL })).status, 404, 'a study hall has no invites');
  });

  it('closes the invites of a member without a paid membership', async () => {
    const member = await addMember('Tara', { paid: false });
    const token = await memberToken(call, { staffToken: ownerToken, memberId: member.id });
    const res = await inviteOf(token);
    assert.equal(res.can_invite, false);
    assert.equal(res.code, undefined);
    assert.match(res.blocked_reason, /active membership/);
  });

  it('keeps the reward settings to managers', async () => {
    assert.equal((await call('PATCH', '/api/trials/settings', { referral_reward_type: 'bogus' })).status, 400);
    assert.equal((await call('PATCH', '/api/trials/settings', { referral_reward_days: 0 })).status, 400);
  });
});
