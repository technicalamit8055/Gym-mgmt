import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { memberToken as signInMember } from './helpers/memberAuth.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-hevy-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');
const { parseCsv, parseHevyDateTime, formatHevyDateTime, WORKOUT_COLUMNS, MEASUREMENT_COLUMNS } = await import('../src/hevy.js');

const TENANT = 'hevygym';
let base;
let server;
let adminToken;
let token;

const call = async (method, urlPath, body, { auth = token, tenant = TENANT, raw = false } = {}) => {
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
  return { status: res.status, headers: res.headers, body: raw || !text ? text : JSON.parse(text) };
};

// Rows as Hevy writes them: newest workout first, a warmup, RPE on some sets,
// a bodyweight set with no weight, and an exercise done twice in one session.
const WORKOUT_CSV = [
  '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"',
  '"Chest Triceps 🏋️","20 Nov 2026, 21:55","20 Nov 2026, 22:12","","Butterfly (Pec Deck)",,"",0,"warmup",20,15,,,8',
  '"Chest Triceps 🏋️","20 Nov 2026, 21:55","20 Nov 2026, 22:12","","Butterfly (Pec Deck)",,"",1,"normal",25,21,,,7.5',
  '"Chest Triceps 🏋️","20 Nov 2026, 21:55","20 Nov 2026, 22:12","","Bench Press (Barbell)",,"slow eccentric, ""pause""",0,"normal",40,12,,,',
  '"Chest Triceps 🏋️","20 Nov 2026, 21:55","20 Nov 2026, 22:12","","Bench Press (Barbell)",,"slow eccentric, ""pause""",1,"dropset",35,11,,,',
  '"Back, Biceps and abs","2 Oct 2026, 08:58","2 Oct 2026, 09:47","","Bicep Curl (Dumbbell)",,"",0,"normal",15,20,,,',
  '"Back, Biceps and abs","2 Oct 2026, 08:58","2 Oct 2026, 09:47","","Knee Raise Parallel Bars",,"",0,"normal",,12,,,',
  '"Back, Biceps and abs","2 Oct 2026, 08:58","2 Oct 2026, 09:47","","Bicep Curl (Dumbbell)",,"",0,"normal",10,18,,,',
  '"Back, Biceps and abs","2 Oct 2026, 08:58","2 Oct 2026, 09:47","","Bench Press (Barbell)",,"",0,"normal",30,10,,,',
].join('\n');

const MEASUREMENT_CSV = [
  '"date","weight_kg","fat_percent","neck_cm","shoulder_cm","chest_cm","left_bicep_cm","right_bicep_cm","left_forearm_cm","right_forearm_cm","abdomen_cm","waist_cm","hips_cm","left_thigh_cm","right_thigh_cm","left_calf_cm","right_calf_cm"',
  '"10 Nov 2026, 00:00",78.4,18.5,,,,,,,,,84,,,,,',
  '"1 Nov 2026, 00:00",79.1,,,,,,,,,,,,,,,',
  '"20 Oct 2026, 00:00",,,38,,102,35,35.5,,,,86,98,,,,',
].join('\n');

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/platform/signup', {
    slug: TENANT,
    gym_name: 'Hevy Gym',
    admin_name: 'Owner',
    admin_email: 'owner@hevygym.test',
    admin_password: 'ownerpass123',
  }, { auth: null, tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'owner@hevygym.test', password: 'ownerpass123' }, { auth: null })).body.token;

  const id = (await call('POST', '/api/members', { first_name: 'Asha', last_name: 'Rao', phone: '9876500301' }, { auth: adminToken })).body.id;
  const plans = (await call('GET', '/api/plans', undefined, { auth: adminToken })).body.items;
  await call('POST', '/api/subscriptions', { member_id: id, plan_id: plans[0].id }, { auth: adminToken });
  await call('POST', '/api/fitness-addons/subscribe', { member_id: id, months: 1, method: 'cash' }, { auth: adminToken });
  token = await signInMember((m, p, b, o = {}) => call(m, p, b, { auth: o.token }), { staffToken: adminToken, memberId: id });
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('reading Hevy files', () => {
  it('parses quoted fields, doubled quotes and a byte-order mark', () => {
    assert.deepEqual(parseCsv('﻿"a","b, c"\r\n"say ""hi""",,3\n'), [['a', 'b, c'], ['say "hi"', '', '3']]);
  });

  it('reads the date layouts Hevy writes', () => {
    assert.deepEqual(parseHevyDateTime('20 Nov 2026, 21:55'), { date: '2026-11-20', time: '21:55' });
    assert.deepEqual(parseHevyDateTime('Nov 20, 2026, 9:55 PM'), { date: '2026-11-20', time: '21:55' });
    assert.deepEqual(parseHevyDateTime('2026-11-20 06:05:00'), { date: '2026-11-20', time: '06:05' });
    assert.deepEqual(parseHevyDateTime('3 Sep 2025'), { date: '2025-09-03', time: '00:00' });
    assert.equal(parseHevyDateTime('31 Feb 2026, 10:00'), null);
    assert.equal(parseHevyDateTime('yesterday'), null);
  });
});

describe('importing Hevy workouts', () => {
  let firstImport;

  it('refuses a file that is not a Hevy export', async () => {
    const res = await call('POST', '/api/portal/workouts/import/hevy', { csv: 'name,price\nApple,3\n' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Hevy/);
  });

  it('turns each session into a workout with its sets, oldest first', async () => {
    firstImport = await call('POST', '/api/portal/workouts/import/hevy', { csv: WORKOUT_CSV });
    assert.equal(firstImport.status, 201);
    assert.equal(firstImport.body.kind, 'workouts');
    assert.equal(firstImport.body.imported, 2);
    assert.equal(firstImport.body.sets, 8);
    assert.equal(firstImport.body.from, '2026-10-02');
    assert.equal(firstImport.body.to, '2026-11-20');

    const logs = (await call('GET', '/api/portal/workouts/logs')).body.items;
    const chest = logs.find((l) => l.workout_name === 'Chest Triceps 🏋️');
    assert.equal(chest.log_date, '2026-11-20');
    assert.equal(chest.duration_seconds, 17 * 60);

    const detail = (await call('GET', `/api/portal/workouts/logs/${chest.id}`)).body;
    assert.deepEqual(detail.sets.map((s) => s.set_type), ['warmup', 'normal', 'normal', 'drop']);
    assert.equal(detail.sets[0].rpe, 8);
    assert.equal(detail.sets[2].notes, 'slow eccentric, "pause"', 'exercise notes kept once per exercise');
    assert.equal(detail.sets[3].notes, null);
    assert.equal(detail.sets[2].muscle_group, 'chest');

    const back = logs.find((l) => l.workout_name === 'Back, Biceps and abs');
    const backSets = (await call('GET', `/api/portal/workouts/logs/${back.id}`)).body.sets;
    assert.equal(backSets.find((s) => s.exercise_name === 'Knee Raise Parallel Bars').weight_kg, 0);
  });

  it('records PRs, dated when they were lifted', async () => {
    const prs = (await call('GET', '/api/portal/workouts/prs')).body.items;
    const bench = prs.find((p) => p.exercise_name === 'Bench Press (Barbell)');
    assert.equal(bench.max_weight_kg, 40, 'the November 40 kg beat the October 30 kg');
    assert.ok(bench.achieved_at.startsWith('2026-11-20'), bench.achieved_at);
  });

  it('skips sessions already imported', async () => {
    const again = await call('POST', '/api/portal/workouts/import/hevy', { csv: WORKOUT_CSV });
    assert.equal(again.status, 201);
    assert.equal(again.body.imported, 0);
    assert.equal(again.body.duplicates, 2);
  });

  it('exports in Hevy\'s layout, and the export imports back as duplicates', async () => {
    const res = await call('GET', '/api/portal/workouts/export/hevy/workouts.csv', undefined, { raw: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    const rows = parseCsv(res.body);
    assert.deepEqual(rows[0], WORKOUT_COLUMNS);
    assert.equal(rows.length, 1 + 8);
    // Newest first, wall-clock times as Hevy writes them.
    assert.equal(rows[1][0], 'Chest Triceps 🏋️');
    assert.equal(rows[1][1], '20 Nov 2026, 21:55');
    assert.equal(rows[4][8], 'dropset');
    assert.equal(rows[4][7], '1', 'set_index counts within the exercise');

    const back = await call('POST', '/api/portal/workouts/import/hevy', { csv: res.body });
    assert.equal(back.body.imported, 0);
    assert.equal(back.body.duplicates, 2);
  });

  it('round-trips a stored time through Hevy\'s format', () => {
    const shown = formatHevyDateTime('2026-11-20 10:00:00');
    assert.match(shown, /^\d{1,2} [A-Z][a-z]{2} 2026, \d{2}:\d{2}$/);
  });
});

describe('importing Hevy measurements', () => {
  it('stores weigh-ins and tape measurements, and exports them back', async () => {
    const res = await call('POST', '/api/portal/workouts/import/hevy', { csv: MEASUREMENT_CSV });
    assert.equal(res.status, 201);
    assert.equal(res.body.kind, 'measurements');
    assert.equal(res.body.imported, 3);
    assert.equal(res.body.weigh_ins, 2);

    const weights = (await call('GET', '/api/portal/weight?days=730')).body.items;
    assert.deepEqual(weights.map((w) => [w.log_date, w.weight_kg]), [['2026-11-01', 79.1], ['2026-11-10', 78.4]]);

    const summary = (await call('GET', '/api/portal/workouts/transfer')).body;
    assert.equal(summary.workouts, 2);
    assert.equal(summary.weigh_ins, 2);
    assert.equal(summary.measurement_days, 2);

    const csv = (await call('GET', '/api/portal/workouts/export/hevy/measurements.csv', undefined, { raw: true })).body;
    const rows = parseCsv(csv);
    assert.deepEqual(rows[0], MEASUREMENT_COLUMNS);
    const oct = rows.find((r) => r[0].startsWith('20 Oct 2026'));
    const col = (name) => MEASUREMENT_COLUMNS.indexOf(name);
    assert.equal(oct[col('weight_kg')], '');
    assert.equal(oct[col('chest_cm')], '102');
    assert.equal(oct[col('waist_cm')], '86');
  });

  it('merges a later import into the day already stored', async () => {
    const csv = `${MEASUREMENT_CSV.split('\n')[0]}\n"20 Oct 2026, 00:00",80,,,,,,,,,,85,,,,,`;
    await call('POST', '/api/portal/workouts/import/hevy', { csv });
    const rows = parseCsv((await call('GET', '/api/portal/workouts/export/hevy/measurements.csv', undefined, { raw: true })).body);
    const oct = rows.find((r) => r[0].startsWith('20 Oct 2026'));
    const col = (name) => MEASUREMENT_COLUMNS.indexOf(name);
    assert.equal(oct[col('weight_kg')], '80');
    assert.equal(oct[col('waist_cm')], '85', 'a value in the file replaces the stored one');
    assert.equal(oct[col('chest_cm')], '102', 'a blank leaves the stored one');
  });
});
