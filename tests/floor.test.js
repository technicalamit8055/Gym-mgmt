import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { memberToken as signInMember } from './helpers/memberAuth.js';

/**
 * Machine QR stickers and floor demand (src/floor.js): linking kit to the
 * exercises done on it, the sticker link, a member scanning a machine (demo,
 * their own last sets and PR), reporting it broken (staff bell with the
 * photo), and the owner's report of which kit is a bottleneck.
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-floor-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { closeDb, run, get, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, tenantDbPath } = await import('../src/tenants.js');
const { floorUtilization, hourRange, parseSticker, suggestExercises, stickerUrl } = await import('../src/floor.js');
const { listCatalog } = await import('../src/exerciseCatalog.js');
const { addDays } = await import('../src/validate.js');

const TENANT = 'floorgym';
let base;
let server;
let adminToken;
let memberAuth;
let memberId;

const call = async (method, urlPath, body, { auth, tenant = TENANT } = {}) => {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  if (!type.includes('json')) return { status: res.status, type, bytes: Buffer.from(await res.arrayBuffer()) };
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const staff = (method, urlPath, body) => call(method, urlPath, body, { auth: adminToken });
const member = (method, urlPath, body) => call(method, urlPath, body, { auth: memberAuth });

const inGym = (fn) => tenantStorage.run({ slug: TENANT, dbFile: tenantDbPath(TENANT), businessType: 'gym', timezone: 'UTC' }, fn);

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

async function newMember(first, phone) {
  const res = await staff('POST', '/api/members', { first_name: first, last_name: 'Rao', phone });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/platform/signup', {
    slug: TENANT,
    gym_name: 'Floor Gym',
    admin_name: 'Owner',
    admin_email: 'owner@floorgym.test',
    admin_password: 'ownerpass123',
  }, { tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'owner@floorgym.test', password: 'ownerpass123' })).body.token;

  memberId = await newMember('Asha', '9876500301');
  const plans = (await staff('GET', '/api/plans')).body.items;
  await staff('POST', '/api/subscriptions', { member_id: memberId, plan_id: plans[0].id });
  await staff('POST', '/api/fitness-addons/subscribe', { member_id: memberId, months: 1, method: 'cash' });
  memberAuth = await signInMember((m, p, b, o = {}) => call(m, p, b, { auth: o.token }), { staffToken: adminToken, memberId });
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('stickers and exercise links', () => {
  it('reads its own sticker, as a link or typed, and nothing else', () => {
    assert.equal(parseSticker('GBE:42'), 42);
    assert.equal(parseSticker('gbe:7'), 7);
    assert.equal(parseSticker(stickerUrl('https://floor.example', 15, 'floorgym')), 15);
    assert.equal(parseSticker('https://x.test/#/portal/machine/3'), 3);
    assert.equal(parseSticker('GB1:abcdef'), null, 'a member card is not a machine');
    assert.equal(parseSticker('https://x.test/#/portal/home'), null);
  });

  it('guesses what is done on kit from its name', () => {
    const catalog = listCatalog();
    assert.ok(suggestExercises({ name: 'Flat Bench' }, catalog).includes('Barbell Bench Press'));
    assert.deepEqual(suggestExercises({ name: 'Leg Press Machine' }, catalog), ['Leg Press']);
    assert.deepEqual(suggestExercises({ name: 'Treadmill' }, catalog), ['Treadmill Run']);
    assert.ok(suggestExercises({ name: 'Lat Pulldown' }, catalog).includes('Lat Pulldown'));
    assert.ok(suggestExercises({ name: 'Power Rack' }, catalog).includes('Back Squat'));
    assert.ok(suggestExercises({ name: 'Dumbbell rack 2-30kg' }, catalog).includes('Hammer Curl'));
    assert.ok(suggestExercises({ name: 'Rower' }, catalog).includes('Rowing Machine'));
  });

  it('says peak hours the way an owner does', () => {
    assert.equal(hourRange(18), '6–8 PM');
    assert.equal(hourRange(11), '11 AM–1 PM');
    assert.equal(hourRange(6, 1), '6–7 AM');
  });

  it('stores the exercises linked to a machine and prints stickers that open it', async () => {
    const created = await staff('POST', '/api/equipment', { name: 'Olympic Bench', category: 'Free Weights', exercises: 'Barbell Bench Press, Close-Grip Bench Press, barbell bench press' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual(created.body.exercises, ['Barbell Bench Press', 'Close-Grip Bench Press'], 'trimmed and de-duplicated');

    const options = (await staff('GET', '/api/equipment/exercise-options?name=Leg%20Press')).body;
    assert.deepEqual(options.suggested, ['Leg Press']);
    assert.ok(options.names.includes('Deadlift'));

    const stickers = (await staff('GET', `/api/equipment/stickers?ids=${created.body.id}`)).body;
    assert.equal(stickers.items.length, 1);
    assert.equal(stickers.items[0].code, `GBE:${created.body.id}`);
    assert.equal(parseSticker(stickers.items[0].url), created.body.id);
    assert.match(stickers.items[0].url, /g=floorgym/);
    assert.match(stickers.items[0].svg, /^<svg/);
  });
});

describe('a member scanning a machine', () => {
  let benchId;

  before(async () => {
    benchId = (await staff('GET', '/api/equipment')).body.items.find((e) => e.name === 'Olympic Bench').id;
    const logged = await member('POST', '/api/portal/workouts/logs', {
      workout_name: 'Push',
      duration_seconds: 1800,
      sets: [
        { exercise_name: 'Barbell Bench Press', muscle_group: 'chest', set_type: 'normal', weight_kg: 60, reps: 8 },
        { exercise_name: 'Barbell Bench Press', muscle_group: 'chest', set_type: 'normal', weight_kg: 70, reps: 5 },
      ],
    });
    assert.equal(logged.status, 201, JSON.stringify(logged.body));
  });

  it('shows what is done on it with their own last sets and best', async () => {
    const page = await member('GET', `/api/portal/machines/${benchId}`);
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.equal(page.body.machine.name, 'Olympic Bench');
    assert.equal(page.body.tracker.has_access, true);
    const [first, second] = page.body.exercises;
    assert.equal(first.name, 'Barbell Bench Press', 'what they have done here comes first');
    assert.equal(first.previous.weight_kg, 70);
    assert.equal(first.last_session.length, 2);
    assert.equal(first.pr.max_weight_kg, 70);
    assert.equal(second.previous, null);
    assert.equal(inGym(() => get('SELECT COUNT(*) AS n FROM equipment_scans WHERE equipment_id = ?', [benchId]).n), 1);

    await member('GET', `/api/portal/machines/${benchId}`);
    assert.equal(inGym(() => get('SELECT COUNT(*) AS n FROM equipment_scans WHERE equipment_id = ?', [benchId]).n), 1, 'a reopen is the same visit');
    assert.equal((await call('GET', `/api/portal/machines/${benchId}`)).status, 401);
    assert.equal((await member('GET', '/api/portal/machines/99999')).status, 404);
  });

  it('reports it broken: staff get an alert with the photo, and can take it out of service', async () => {
    assert.equal((await member('POST', `/api/portal/machines/${benchId}/issues`, { kind: 'other' })).status, 400, 'say what is wrong');
    const reported = await member('POST', `/api/portal/machines/${benchId}/issues`, { kind: 'cable', note: 'Cable is fraying near the pulley', photo: PNG });
    assert.equal(reported.status, 201, JSON.stringify(reported.body));
    assert.equal(reported.body.kind_label, 'Frayed or broken cable');

    const bell = (await staff('GET', '/api/staff-alerts')).body;
    const alert = bell.items.find((a) => a.kind === 'equipment_issue');
    assert.ok(alert, 'the owner was alerted');
    assert.equal(alert.link, '/equipment/issues');
    assert.match(alert.title, /Olympic Bench/);
    assert.match(alert.body, /fraying/);

    const queue = (await staff('GET', '/api/equipment/issues')).body.items;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].member_first_name, 'Asha');
    assert.equal(queue[0].photo, undefined, 'never the bytes in JSON');
    const photo = await call('GET', queue[0].photo_url, undefined, { tenant: TENANT });
    assert.equal(photo.status, 200);
    assert.equal(photo.type, 'image/png');

    const page = (await member('GET', `/api/portal/machines/${benchId}`)).body;
    assert.equal(page.machine.open_issues.length, 1, 'the next member sees it is already reported');

    const taken = await staff('PATCH', `/api/equipment/issues/${queue[0].id}`, { status: 'in_progress', equipment_status: 'maintenance' });
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.equal((await staff('GET', '/api/equipment')).body.items.find((e) => e.id === benchId).status, 'maintenance');

    await staff('PATCH', `/api/equipment/issues/${queue[0].id}`, { status: 'resolved', equipment_status: 'operational' });
    const fixed = (await staff('GET', '/api/equipment')).body.items.find((e) => e.id === benchId);
    assert.equal(fixed.status, 'operational');
    assert.equal(fixed.open_issues, 0);
  });
});

describe('floor demand', () => {
  let ids;

  before(async () => {
    // Fresh kit: one bench (linked by name only), one treadmill, one leg press.
    ids = {};
    for (const name of ['Flat Bench', 'Treadmill', 'Leg Press']) {
      ids[name] = (await staff('POST', '/api/equipment', { name, category: 'Floor' })).body.id;
    }
    await staff('DELETE', `/api/equipment/${(await staff('GET', '/api/equipment')).body.items.find((e) => e.name === 'Olympic Bench').id}`);

    const lifters = [await newMember('Ben', '9876500302'), await newMember('Cy', '9876500303')];
    inGym(() => {
      // Wipe the earlier session so only these count.
      run('DELETE FROM workout_logs');
      const end = addDays(new Date().toISOString().slice(0, 10), -1);
      for (let d = 0; d < 4; d++) {
        const day = addDays(end, -d);
        for (const lifter of lifters) {
          // Both on the one bench, 18:00–19:00, twenty sets each.
          const logId = run(
            `INSERT INTO workout_logs (member_id, workout_name, log_date, started_at, ended_at, duration_seconds)
             VALUES (?, 'Chest', ?, ?, ?, 3600)`,
            [lifter, day, `${day} 18:00:00`, `${day} 19:00:00`],
          ).lastInsertRowid;
          for (let i = 0; i < 20; i++) {
            run('INSERT INTO workout_log_sets (log_id, exercise_name, set_number, weight_kg, reps, sort_order) VALUES (?, ?, ?, 60, 8, ?)', [
              logId,
              i === 19 && d === 0 && lifter === lifters[0] ? 'Leg Press' : i === 18 ? 'Hip Thrust' : 'Barbell Bench Press',
              i + 1,
              i,
            ]);
          }
        }
      }
    });
  });

  it('flags the bench as a bottleneck at its peak, and the idle kit', () => {
    const report = inGym(() => floorUtilization({ days: 28 }));
    const bench = report.machines.find((m) => m.id === ids['Flat Bench']);
    assert.equal(bench.auto_matched, true);
    assert.equal(bench.verdict, 'bottleneck');
    assert.equal(bench.peak.label, '6–8 PM');
    assert.ok(bench.peak.utilization > 0.85, String(bench.peak.utilization));
    assert.equal(bench.add_units, 1);
    assert.equal(bench.members, 2);

    assert.equal(report.machines.find((m) => m.id === ids.Treadmill).verdict, 'idle');
    assert.equal(report.machines.find((m) => m.id === ids['Leg Press']).verdict, 'underused');
    assert.equal(report.window.open_days, 4);
    assert.equal(report.coverage.scaled, false, 'everyone who came in logged');

    const unlinked = report.unlinked_exercises.find((e) => e.name === 'Hip Thrust');
    assert.equal(unlinked.sets, 8);
    assert.equal(report.insights[0].kind, 'bottleneck');
    assert.match(report.insights[0].title, /^Flat Bench hits \d+% demand 6–8 PM$/);
  });

  it('scales up to the members who came in but did not log', async () => {
    const before = inGym(() => floorUtilization({ days: 28 })).machines.find((m) => m.id === ids['Flat Bench']).peak.utilization;
    const walkIns = [await newMember('Dev', '9876500304'), await newMember('Eli', '9876500305')];
    inGym(() => {
      const day = addDays(new Date().toISOString().slice(0, 10), -1);
      for (const id of walkIns) run('INSERT INTO attendance (member_id, check_in) VALUES (?, ?)', [id, `${day} 17:30:00`]);
    });
    const report = inGym(() => floorUtilization({ days: 28 }));
    assert.equal(report.coverage.logging_members, 2);
    assert.equal(report.coverage.visiting_members, 4);
    assert.equal(report.coverage.scale_factor, 2);
    const bench = report.machines.find((m) => m.id === ids['Flat Bench']);
    assert.ok(Math.abs(bench.peak.utilization - before * 2) < 0.01);
    assert.equal(bench.add_units, 2);

    const unscaled = inGym(() => floorUtilization({ days: 28, scale: false }));
    assert.equal(unscaled.coverage.scale_factor, 1);
  });

  it('is served to staff', async () => {
    const res = await staff('GET', '/api/equipment/utilization?days=14');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.window.days, 14);
    assert.equal(res.body.machines[0].hourly.length, 24);
  });
});
