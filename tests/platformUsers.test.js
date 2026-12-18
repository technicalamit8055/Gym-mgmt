import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { giveMemberPassword } from './helpers/memberAuth.js';

/**
 * Operator console → Users: GymVym accounts, managed apart from any gym.
 * The operator lists and searches them, corrects details, blocks and
 * unblocks, signs them out, hands over a temporary password, disconnects a
 * gym and deletes an account.
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-platform-users-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.BACKUP_INTERVAL_HOURS = '0';
process.env.AUTH_SECRET = 'test-secret';
process.env.MAIL_TRANSPORT = 'memory';
process.env.PLATFORM_ADMIN_EMAIL = 'ops@gymbook.test';
process.env.PLATFORM_ADMIN_PASSWORD = 'operator-pass-123';
delete process.env.PERSONAL_DB_FILE;

const { createApp } = await import('../src/app.js');
const { closeDb, get, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, tenantDbPath } = await import('../src/tenants.js');

const inGym = (slug, fn) => tenantStorage.run({ slug, dbFile: tenantDbPath(slug), timezone: 'UTC', businessType: 'gym' }, fn);

let base;
let server;
let ops;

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

const me = (method, urlPath, body, token) => call(method, `/g/personal${urlPath}`, body, { token });
const opsCall = (method, urlPath, body) => call(method, `/api/platform/admin${urlPath}`, body, { token: ops });

async function signUp(first, phone, email, password = 'account-pass-1') {
  const res = await me('POST', '/api/portal/signup', { first_name: first, last_name: 'Test', phone, email, password });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { token: res.body.token, code: res.body.member.code, password, email };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  ops = (await call('POST', '/api/platform/admin/login', { email: 'ops@gymbook.test', password: 'operator-pass-123' })).body.token;
});

after(() => {
  server?.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Operator console: GymVym users', () => {
  let asha;
  let ravi;
  let ashaId;

  it('is for the operator only', async () => {
    const anonymous = await call('GET', '/api/platform/admin/users');
    assert.equal(anonymous.status, 401);
    asha = await signUp('Asha', '+91 98111 22233', 'asha@example.com');
    const asMember = await call('GET', '/api/platform/admin/users', undefined, { token: asha.token });
    assert.equal(asMember.status, 403);
  });

  it('lists every account with counts, and searches by name, phone or account number', async () => {
    ravi = await signUp('Ravi', '9000000002', 'ravi@example.com');
    const list = await opsCall('GET', '/users');
    assert.equal(list.status, 200);
    assert.equal(list.body.total, 2);
    assert.equal(list.body.overview.total, 2);
    assert.equal(list.body.overview.new_30d, 2);
    assert.equal(list.body.overview.active_7d, 2, 'signing up signs in');
    const row = list.body.items.find((item) => item.code === asha.code);
    assert.equal(row.name, 'Asha Test');
    assert.equal(row.blocked, false);
    ashaId = row.id;

    assert.deepEqual((await opsCall('GET', '/users?q=asha')).body.items.map((i) => i.code), [asha.code]);
    assert.deepEqual((await opsCall('GET', '/users?q=98111-22233')).body.items.map((i) => i.code), [asha.code]);
    assert.deepEqual((await opsCall('GET', `/users?q=${ravi.code.toLowerCase()}`)).body.items.map((i) => i.code), [ravi.code]);
    assert.equal((await opsCall('GET', '/users?q=%25')).body.total, 0, 'a % is searched for, not a wildcard');
  });

  it('shows one account in detail', async () => {
    const detail = await opsCall('GET', `/users/${ashaId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.account.code, asha.code);
    assert.equal(detail.body.account.has_password, true);
    assert.equal(detail.body.devices.length, 1);
    assert.equal(detail.body.activity.workouts, 0);
    assert.deepEqual(detail.body.gyms, []);
    assert.equal((await opsCall('GET', '/users/99999')).status, 404);
  });

  it('corrects contact details, keeping email and phone unique across GymVym', async () => {
    const taken = await opsCall('PATCH', `/users/${ashaId}`, { email: 'RAVI@example.com' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.details.email, 'already has a GymVym account');

    const fixed = await opsCall('PATCH', `/users/${ashaId}`, { first_name: 'Asha', last_name: 'Rao', email: 'asha.rao@example.com', phone: '9811100000' });
    assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
    assert.equal(fixed.body.account.name, 'Asha Rao');
    assert.equal(fixed.body.account.email, 'asha.rao@example.com');

    // The new email and phone are what she signs in with now.
    assert.equal((await me('POST', '/api/portal/login', { identifier: 'asha.rao@example.com', password: asha.password })).status, 200);
    assert.equal((await me('POST', '/api/portal/login', { identifier: '9811100000', password: asha.password })).status, 200);
    assert.equal((await me('POST', '/api/portal/login', { identifier: 'asha@example.com', password: asha.password })).status, 401);
    asha.email = 'asha.rao@example.com';
  });

  it('blocks an account: every device is signed out and sign-in is refused', async () => {
    const fresh = await me('POST', '/api/portal/login', { identifier: asha.email, password: asha.password });
    const blocked = await opsCall('POST', `/users/${ashaId}/block`, { blocked: true, reason: 'Spam reports' });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.body.blocked, true);
    assert.ok(blocked.body.signed_out >= 1);

    assert.equal((await me('GET', '/api/portal/me', undefined, fresh.body.token)).status, 401);
    const login = await me('POST', '/api/portal/login', { identifier: asha.email, password: asha.password });
    assert.equal(login.status, 403);
    assert.match(login.body.error, /blocked/i);
    // A wrong password still reads as a wrong password: the block is only
    // told to someone who could sign in.
    assert.equal((await me('POST', '/api/portal/login', { identifier: asha.email, password: 'wrong-pass-1' })).status, 401);

    const filtered = await opsCall('GET', '/users?filter=blocked');
    assert.deepEqual(filtered.body.items.map((i) => i.code), [asha.code]);
    assert.equal(filtered.body.items[0].blocked_reason, 'Spam reports');
    assert.equal(filtered.body.overview.blocked, 1);
  });

  it('unblocks an account, and it signs in again', async () => {
    const res = await opsCall('POST', `/users/${ashaId}/block`, { blocked: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.blocked, false);
    const login = await me('POST', '/api/portal/login', { identifier: asha.email, password: asha.password });
    assert.equal(login.status, 200);
    asha.token = login.body.token;
  });

  it('signs an account out of every device', async () => {
    const res = await opsCall('POST', `/users/${ashaId}/sign-out`);
    assert.equal(res.status, 200);
    assert.ok(res.body.signed_out >= 1);
    assert.equal((await me('GET', '/api/portal/me', undefined, asha.token)).status, 401);
    assert.equal((await opsCall('GET', `/users/${ashaId}`)).body.devices.length, 0);
  });

  it('issues a temporary password that the app has them replace', async () => {
    const res = await opsCall('POST', `/users/${ashaId}/password-reset`);
    assert.equal(res.status, 200);
    assert.ok(res.body.password.length >= 8);
    assert.equal(res.body.code, asha.code);
    const login = await me('POST', '/api/portal/login', { identifier: asha.code, password: res.body.password });
    assert.equal(login.status, 200);
    assert.equal(login.body.must_change_password, true);
    assert.equal((await me('POST', '/api/portal/login', { identifier: asha.code, password: asha.password })).status, 401);
  });

  describe('with a linked gym', () => {
    let gymMember;
    let accountId;

    before(async () => {
      await call('POST', '/api/platform/signup', {
        slug: 'irongym',
        gym_name: 'Iron Gym',
        admin_name: 'Owner',
        admin_email: 'owner@irongym.test',
        admin_password: 'ownerpass123',
      });
      const staff = (await call('POST', '/api/auth/login', { email: 'owner@irongym.test', password: 'ownerpass123' }, { tenant: 'irongym' })).body.token;
      await call('PUT', '/api/fitness-addons/settings', { enabled: false }, { token: staff, tenant: 'irongym' });
      const created = await call(
        'POST',
        '/api/members',
        { first_name: 'Neha', last_name: 'S', phone: '9333344444', email: 'neha@example.com' },
        { token: staff, tenant: 'irongym' },
      );
      const password = await giveMemberPassword(call, { staffToken: staff, memberId: created.body.id, tenant: 'irongym' });
      const token = (await call('POST', '/api/portal/login', { identifier: created.body.code, password }, { tenant: 'irongym' })).body.token;
      const linked = await call('POST', '/api/portal/account/link', { mode: 'create', password }, { token, tenant: 'irongym' });
      assert.equal(linked.status, 201, JSON.stringify(linked.body));
      gymMember = { id: created.body.id, token, password };
      accountId = (await opsCall('GET', '/users?q=neha')).body.items[0].id;
    });

    it('shows the gym on the account and counts it as linked', async () => {
      const detail = await opsCall('GET', `/users/${accountId}`);
      assert.deepEqual(detail.body.gyms.map((g) => [g.tenant_slug, g.gym_name, g.gym_status]), [['irongym', 'Iron Gym', 'trial']]);
      assert.equal((await opsCall('GET', '/users?filter=linked')).body.total, 1);
    });

    it('keeps a blocked account’s data out of reach from its gym login', async () => {
      await opsCall('POST', `/users/${accountId}/block`, { blocked: true });
      const data = await call('GET', '/api/portal/workouts/logs', undefined, { token: gymMember.token, tenant: 'irongym' });
      assert.equal(data.status, 403);
      // The gym's own screens carry on.
      const gymSide = await call('GET', '/api/portal/me', undefined, { token: gymMember.token, tenant: 'irongym' });
      assert.equal(gymSide.status, 200);
      await opsCall('POST', `/users/${accountId}/block`, { blocked: false });
      const back = await call('GET', '/api/portal/workouts/logs', undefined, { token: gymMember.token, tenant: 'irongym' });
      assert.equal(back.status, 200);
    });

    it('disconnects the gym from both sides', async () => {
      const res = await opsCall('DELETE', `/users/${accountId}/gyms/irongym`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.gym_side, true);
      inGym('irongym', () => assert.equal(get('SELECT account_id FROM members WHERE id = ?', [gymMember.id]).account_id, null));
      assert.deepEqual((await opsCall('GET', `/users/${accountId}`)).body.gyms, []);
      assert.equal((await opsCall('DELETE', `/users/${accountId}/gyms/irongym`)).status, 404);
    });
  });

  it('deletes an account only when its number is typed back', async () => {
    const wrong = await opsCall('DELETE', `/users/${ashaId}`, { confirm_code: 'GVNOPE' });
    assert.equal(wrong.status, 400);

    const res = await opsCall('DELETE', `/users/${ashaId}`, { confirm_code: asha.code.toLowerCase() });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.code, asha.code);
    assert.equal((await opsCall('GET', `/users/${ashaId}`)).status, 404);
    assert.ok(!(await opsCall('GET', '/users')).body.items.some((i) => i.code === asha.code));
    // The phone and email are free for a new account.
    await signUp('Asha', '9811100000', 'asha.rao@example.com');
  });
});
