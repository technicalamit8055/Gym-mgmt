import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-staff-perms-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');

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
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
};

async function addStaff(role, email, permissions) {
  const created = await call('POST', '/api/staff', {
    name: `${role} person`,
    email,
    password: 'strongpass123',
    role,
    ...(permissions ? { permissions } : {}),
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const login = await call('POST', '/api/auth/login', { email, password: 'strongpass123' }, null);
  assert.equal(login.status, 200);
  return { id: created.body.id, token: login.body.token, user: login.body.user, row: created.body };
}

let memberId;
let trainer;
let desk;
let manager;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  const signup = await call(
    'POST',
    '/api/platform/signup',
    {
      slug: 'iron-house',
      gym_name: 'Iron House',
      admin_name: 'Gym Owner',
      admin_email: 'owner@iron-house.test',
      admin_password: 'strongpass123',
      currency: 'INR',
    },
    null,
  );
  assert.equal(signup.status, 201);
  owner = signup.body.token;
  base = `${base}/g/iron-house`;

  const member = await call('POST', '/api/members', { first_name: 'Ravi', last_name: 'K', phone: '9876543210' });
  assert.equal(member.status, 201, JSON.stringify(member.body));
  memberId = member.body.id;
  const paid = await call('POST', '/api/payments', { member_id: memberId, amount: 1800, method: 'cash' });
  assert.equal(paid.status, 201, JSON.stringify(paid.body));

  trainer = await addStaff('trainer', 'trainer@iron-house.test');
  desk = await addStaff('staff', 'desk@iron-house.test');
  manager = await addStaff('manager', 'manager@iron-house.test');
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('staff money permissions', () => {
  it('starts trainers and front desk with no money access, managers with both', () => {
    assert.deepEqual(trainer.row.permissions, { finance: false, fees: false });
    assert.deepEqual(desk.row.permissions, { finance: false, fees: false });
    assert.deepEqual(manager.row.permissions, { finance: true, fees: true });
    assert.deepEqual(trainer.user.permissions, { finance: false, fees: false });
  });

  it('gives the owner full access regardless of stored flags', async () => {
    const me = await call('GET', '/api/auth/me');
    assert.deepEqual(me.body.user.permissions, { finance: true, fees: true });
    const dash = await call('GET', '/api/dashboard');
    assert.equal(dash.body.revenue.this_month, 1800);
  });

  it('hides takings from a trainer on the dashboard and in the API', async () => {
    const dash = await call('GET', '/api/dashboard', undefined, trainer.token);
    assert.equal(dash.status, 200);
    assert.equal(dash.body.revenue, null);
    assert.equal(dash.body.revenueTrend, null);
    assert.equal(dash.body.recentPayments, null);
    assert.equal(typeof dash.body.members.active, 'number');

    assert.equal((await call('GET', '/api/reports/revenue', undefined, trainer.token)).status, 403);
    assert.equal((await call('GET', '/api/reports/pnl', undefined, trainer.token)).status, 403);
    assert.equal((await call('GET', '/api/reports/export/payments', undefined, trainer.token)).status, 403);
    assert.equal((await call('GET', '/api/reports/export/members', undefined, trainer.token)).status, 200);
    assert.equal((await call('GET', '/api/payments', undefined, trainer.token)).status, 403);
    assert.equal((await call('GET', `/api/payments?member_id=${memberId}`, undefined, trainer.token)).status, 403);

    const growth = await call('GET', '/api/reports/growth', undefined, trainer.token);
    assert.equal(growth.status, 200);
    for (const row of growth.body.renewals) assert.equal(row.value, null);

    const member = await call('GET', `/api/members/${memberId}`, undefined, trainer.token);
    assert.equal(member.status, 200);
    assert.equal(member.body.payments, null);
  });

  it('stops a front desk account from recording payments until the owner allows it', async () => {
    const denied = await call('POST', '/api/payments', { member_id: memberId, amount: 500 }, desk.token);
    assert.equal(denied.status, 403);
    assert.match(denied.body.error?.message ?? denied.body.message ?? JSON.stringify(denied.body), /owner/i);

    const updated = await call('PATCH', `/api/staff/${desk.id}`, { permissions: { fees: true } });
    assert.equal(updated.status, 200);
    assert.deepEqual(updated.body.permissions, { finance: false, fees: true });

    // Same token: permissions are read from the account on every request.
    const ok = await call('POST', '/api/payments', { member_id: memberId, amount: 500, method: 'upi' }, desk.token);
    assert.equal(ok.status, 201, JSON.stringify(ok.body));

    // Collecting for one member shows that member's history, not the ledger.
    assert.equal((await call('GET', `/api/payments?member_id=${memberId}`, undefined, desk.token)).status, 200);
    assert.equal((await call('GET', '/api/payments', undefined, desk.token)).status, 403);
    const dash = await call('GET', '/api/dashboard', undefined, desk.token);
    assert.equal(dash.body.revenue, null);
    const member = await call('GET', `/api/members/${memberId}`, undefined, desk.token);
    assert.equal(member.body.payments.length, 2);
  });

  it('lets the owner give a trainer revenue access, and take a manager\'s away', async () => {
    await call('PATCH', `/api/staff/${trainer.id}`, { permissions: { finance: true } });
    const dash = await call('GET', '/api/dashboard', undefined, trainer.token);
    assert.equal(dash.body.revenue.this_month, 2300);
    assert.equal((await call('GET', '/api/reports/revenue', undefined, trainer.token)).status, 200);

    await call('PATCH', `/api/staff/${manager.id}`, { permissions: { finance: false, fees: false } });
    assert.equal((await call('GET', '/api/dashboard', undefined, manager.token)).body.revenue, null);
    assert.equal((await call('POST', '/api/payments', { member_id: memberId, amount: 100 }, manager.token)).status, 403);
  });

  it('only lets an admin change permissions', async () => {
    const res = await call('PATCH', `/api/staff/${desk.id}`, { permissions: { finance: true } }, manager.token);
    assert.equal(res.status, 403);
  });
});
