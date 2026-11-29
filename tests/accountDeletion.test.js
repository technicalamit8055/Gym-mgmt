import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { giveMemberPassword } from './helpers/memberAuth.js';

/**
 * What Google Play requires of an app with accounts: a public privacy policy,
 * a way to delete the account inside the app, and a web page to ask for it
 * without the app (src/legalPages.js, src/memberDeletion.js).
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-deletion-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.MAIL_TRANSPORT = 'memory';
process.env.PLATFORM_ADMIN_EMAIL = 'operator@platform.test';

const { createApp } = await import('../src/app.js');
const { all, closeDb, get, run, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, getRegistryDb, tenantDbPath } = await import('../src/tenants.js');
const { RETAINED_TABLES } = await import('../src/memberDeletion.js');
const { outbox } = await import('../src/mailer.js');

const SLUG = 'delgym';
const inGym = (fn) => tenantStorage.run({ slug: SLUG, dbFile: tenantDbPath(SLUG), timezone: 'UTC', businessType: 'gym' }, fn);

let base;
let server;

const call = async (method, urlPath, body, { token, tenant = SLUG, form } = {}) => {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body && !form ? { 'Content-Type': 'application/json' } : {}),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: form ? new URLSearchParams(body).toString() : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const isJson = (res.headers.get('content-type') || '').includes('json');
  return { status: res.status, type: res.headers.get('content-type') || '', body: isJson && text ? JSON.parse(text) : text };
};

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

describe('public privacy policy', () => {
  it('is served as plain HTML at /privacy, without a gym or a sign-in', async () => {
    const res = await call('GET', '/privacy', undefined, { tenant: null });
    assert.equal(res.status, 200);
    assert.match(res.type, /text\/html/);
    assert.match(res.body, /<title>Privacy Policy/);
    // What Play's Data safety and Health Connect reviews look for, by name.
    for (const topic of [/Health Connect/, /Camera/, /Microphone/, /Push notifications/, /Delete account/, /Limited Use/]) {
      assert.match(res.body, topic);
    }
    assert.match(res.body, /href="\/delete-account"/);
    assert.doesNotMatch(res.body, /<script/, 'readable with JavaScript off');
  });

  it('is the same page under any gym address, and at /privacy-policy', async () => {
    const onGym = await call('GET', '/privacy', undefined, { tenant: 'some-gym-that-does-not-exist' });
    assert.equal(onGym.status, 200);
    assert.match(onGym.body, /Privacy Policy/);
    assert.equal((await call('GET', '/privacy-policy', undefined, { tenant: null })).status, 200);
  });

  it('gives the privacy contact address', async () => {
    const res = await call('GET', '/privacy', undefined, { tenant: null });
    assert.match(res.body, /mailto:operator@platform\.test/);
  });
});

describe('account deletion', () => {
  let staffToken;
  let memberId;
  let memberCode;
  let token;
  const password = 'member-pass-123';

  it('sets up a gym with a member who has a membership, a payment and personal data', async () => {
    await call('POST', '/api/platform/signup', {
      slug: SLUG,
      gym_name: 'Deletion Gym',
      admin_name: 'Owner',
      admin_email: 'owner@delgym.test',
      admin_password: 'ownerpass123',
    }, { tenant: null });
    staffToken = (await call('POST', '/api/auth/login', { email: 'owner@delgym.test', password: 'ownerpass123' })).body.token;

    const member = await call(
      'POST',
      '/api/members',
      {
        first_name: 'Priya', last_name: 'Sharma', phone: '9811122233', email: 'priya@example.test',
        date_of_birth: '1995-04-02', address: '12 MG Road', health_notes: 'Knee injury',
      },
      { token: staffToken },
    );
    assert.equal(member.status, 201, JSON.stringify(member.body));
    memberId = member.body.id;
    memberCode = member.body.code;

    const plan = await call('POST', '/api/plans', { name: 'Deletion Monthly', price: 1000, duration_days: 30 }, { token: staffToken });
    const sub = await call('POST', '/api/subscriptions', { member_id: memberId, plan_id: plan.body.id }, { token: staffToken });
    assert.equal(sub.status, 201, JSON.stringify(sub.body));
    const pay = await call(
      'POST',
      '/api/payments',
      { member_id: memberId, subscription_id: sub.body.id, amount: 1000, method: 'upi' },
      { token: staffToken },
    );
    assert.equal(pay.status, 201, JSON.stringify(pay.body));

    await giveMemberPassword(call, { staffToken, memberId, password });
    token = (await call('POST', '/api/portal/login', { identifier: memberCode, password })).body.token;
    assert.ok(token);

    inGym(() => {
      run('INSERT INTO attendance (member_id) VALUES (?)', [memberId]);
      run("INSERT INTO member_photos (member_id, mime, bytes) VALUES (?, 'image/jpeg', ?)", [memberId, Buffer.from([1, 2, 3])]);
      run("INSERT INTO body_weight_logs (member_id, log_date, weight_kg) VALUES (?, '2026-11-01', 64.5)", [memberId]);
      run(
        "INSERT INTO push_subscriptions (member_id, endpoint, p256dh, auth, platform) VALUES (?, 'fcm:token-abc', 'k', 'a', 'android')",
        [memberId],
      );
    });
  });

  it('needs the password and DELETE typed out', async () => {
    const noWord = await call('POST', '/api/portal/account/delete', { password, confirm: 'yes' }, { token });
    assert.equal(noWord.status, 400);
    const wrong = await call('POST', '/api/portal/account/delete', { password: 'not-my-password', confirm: 'DELETE' }, { token });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.details.password, 'does not match');
    const anonymous = await call('POST', '/api/portal/account/delete', { password, confirm: 'DELETE' });
    assert.equal(anonymous.status, 401);
    // Nothing happened on any of those.
    inGym(() => assert.equal(get('SELECT first_name FROM members WHERE id = ?', [memberId]).first_name, 'Priya'));
  });

  it('deletes everything personal and signs every device out', async () => {
    const res = await call('POST', '/api/portal/account/delete', { password, confirm: 'delete' }, { token });
    assert.equal(res.status, 200);

    inGym(() => {
      const row = get('SELECT * FROM members WHERE id = ?', [memberId]);
      assert.equal(row.first_name, 'Deleted');
      assert.equal(row.last_name, 'member');
      assert.equal(row.code, memberCode, 'the member number stays, for the receipts');
      assert.equal(row.status, 'inactive');
      assert.ok(row.account_deleted_at);
      for (const col of ['phone', 'email', 'date_of_birth', 'address', 'health_notes', 'portal_password_hash', 'qr_token']) {
        assert.equal(row[col], null, col);
      }

      // Every table that points at members, read live, is empty for them...
      const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
      for (const table of tables) {
        if (RETAINED_TABLES.has(table)) continue;
        for (const fk of all(`PRAGMA foreign_key_list("${table}")`)) {
          if (fk.table !== 'members') continue;
          const { n } = get(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${fk.from}" = ?`, [memberId]);
          assert.equal(n, 0, `${table}.${fk.from} still has rows`);
        }
      }
      // ...except the gym's bookkeeping.
      assert.equal(get('SELECT COUNT(*) AS n FROM subscriptions WHERE member_id = ?', [memberId]).n, 1);
      assert.equal(get('SELECT amount FROM payments WHERE member_id = ?', [memberId]).amount, 1000);
    });

    const me = await call('GET', '/api/portal/me', undefined, { token });
    assert.equal(me.status, 401, 'the old session no longer works');
  });

  it('never signs in again, and the desk cannot hand the account back out', async () => {
    for (const identifier of [memberCode, '9811122233']) {
      const login = await call('POST', '/api/portal/login', { identifier, password });
      assert.equal(login.status, 401, identifier);
    }
    const forgot = await call('POST', '/api/portal/password/forgot', { identifier: memberCode });
    assert.equal(forgot.status, 404);
    const issue = await call('POST', `/api/members/${memberId}/app-login`, { deliver: 'show' }, { token: staffToken });
    assert.equal(issue.status, 409);
  });

  it('leaves the gym\'s other members alone', async () => {
    const other = await call('POST', '/api/members', { first_name: 'Arjun', phone: '9811100000' }, { token: staffToken });
    assert.equal(other.status, 201);
    inGym(() => assert.equal(get('SELECT first_name FROM members WHERE id = ?', [other.body.id]).first_name, 'Arjun'));
  });
});

describe('public account deletion page', () => {
  it('explains the in-app route and shows the request form', async () => {
    const res = await call('GET', '/delete-account', undefined, { tenant: null });
    assert.equal(res.status, 200);
    assert.match(res.body, /Profile/);
    assert.match(res.body, /Delete account/);
    assert.match(res.body, /<form method="post" action="\/delete-account"/);
    assert.match(res.body, /href="\/privacy"/);
  });

  it('asks again for what is missing, keeping what was typed', async () => {
    const res = await call('POST', '/delete-account', { gym: 'Deletion Gym', identifier: '', contact: 'me@x.test' }, { form: true, tenant: null });
    assert.equal(res.status, 400);
    assert.match(res.body, /Please fill in/);
    assert.match(res.body, /value="Deletion Gym"/);
  });

  it('records a request, matches the gym, escapes what it echoes, and tells the operator', async () => {
    outbox.length = 0;
    const res = await call(
      'POST',
      '/delete-account',
      { gym: SLUG, identifier: 'M-0001', contact: '<b>me@x.test</b>', details: 'Moved city' },
      { form: true, tenant: null },
    );
    assert.equal(res.status, 200);
    assert.match(res.body, /Request received/);
    assert.doesNotMatch(res.body, /<b>me@x\.test<\/b>/);

    const saved = getRegistryDb().prepare('SELECT * FROM account_deletion_requests ORDER BY id DESC').get();
    assert.equal(saved.tenant_slug, SLUG);
    assert.equal(saved.identifier, 'M-0001');
    assert.equal(saved.status, 'open');
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].to, 'operator@platform.test');
    assert.match(outbox[0].subject, /Account deletion request/);
  });
});
