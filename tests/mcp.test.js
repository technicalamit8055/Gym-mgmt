import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { giveMemberPassword } from './helpers/memberAuth.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-mcp-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.PLATFORM_ADMIN_EMAIL = 'ops@mcpgym.test';
process.env.PLATFORM_ADMIN_PASSWORD = 'operator-pass-123';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb, findTenantBySlug } = await import('../src/tenants.js');

const TENANT = 'mcpgym';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
let base;
let server;
let staffToken;
let memberCode;
let gymCode;

const call = async (method, urlPath, body, { token, tenant = TENANT } = {}) => {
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
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
};

const form = (urlPath, fields) =>
  fetch(`${base}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
  });

let rpcId = 0;
const rpc = async (token, method, params) => {
  rpcId += 1;
  return call('POST', '/mcp', { jsonrpc: '2.0', id: rpcId, method, params }, { token, tenant: null });
};

/** The whole ChatGPT connect flow: register, sign in on our page, swap the code. */
async function connect({ password = 'member-pass-123', code = gymCode, clientName = 'ChatGPT', redirect = REDIRECT } = {}) {
  const REDIRECT = redirect;
  const reg = await call('POST', '/oauth/register', { client_name: clientName, redirect_uris: [REDIRECT] }, { tenant: null });
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const auth = {
    client_id: reg.body.client_id,
    redirect_uri: REDIRECT,
    state: 'xyz',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'workouts',
    resource: `${base}/mcp`,
  };
  const page = await fetch(`${base}/oauth/authorize?${new URLSearchParams({ ...auth, response_type: 'code' })}`);
  assert.equal(page.status, 200);
  const signIn = await form('/oauth/authorize', { ...auth, gym_code: code, identifier: memberCode, password });
  if (signIn.status !== 302) return { failed: await signIn.text() };
  const back = new URL(signIn.headers.get('location'));
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'xyz');
  const exchange = { grant_type: 'authorization_code', code: back.searchParams.get('code'), redirect_uri: REDIRECT, client_id: reg.body.client_id, code_verifier: verifier };
  const tokens = await form('/oauth/token', exchange);
  return { tokens: await tokens.json(), status: tokens.status, exchange, clientId: reg.body.client_id };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/platform/signup', {
    slug: TENANT,
    gym_name: 'MCP Gym',
    admin_name: 'Owner',
    admin_email: 'owner@mcpgym.test',
    admin_password: 'ownerpass123',
  }, { tenant: null });
  gymCode = findTenantBySlug(TENANT).gym_code;
  staffToken = (await call('POST', '/api/auth/login', { email: 'owner@mcpgym.test', password: 'ownerpass123' })).body.token;
  const member = await call('POST', '/api/members', { first_name: 'Rahul', phone: '9876543210' }, { token: staffToken });
  memberCode = member.body.code;
  const plans = (await call('GET', '/api/plans', undefined, { token: staffToken })).body.items;
  await call('POST', '/api/subscriptions', { member_id: member.body.id, plan_id: plans[0].id }, { token: staffToken });
  await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id, months: 1, method: 'cash' }, { token: staffToken });
  await giveMemberPassword(call, { staffToken, memberId: member.body.id });
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('GymVym for ChatGPT (MCP)', () => {
  let tokens;
  let exchange;
  let clientId;

  it('points an unauthenticated client at the OAuth metadata', async () => {
    const res = await rpc(null, 'initialize', { protocolVersion: '2025-06-18' });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate'), /resource_metadata=".*\/\.well-known\/oauth-protected-resource"/);
    const resource = await call('GET', '/.well-known/oauth-protected-resource', undefined, { tenant: null });
    assert.equal(resource.body.resource, `${base}/mcp`);
    const as = await call('GET', '/.well-known/oauth-authorization-server', undefined, { tenant: null });
    assert.deepEqual(as.body.code_challenge_methods_supported, ['S256']);
    assert.equal(as.body.registration_endpoint, `${base}/oauth/register`);
  });

  it('refuses unregistered redirect addresses without redirecting', async () => {
    const reg = await call('POST', '/oauth/register', { redirect_uris: ['http://evil.example/cb'] }, { tenant: null });
    assert.equal(reg.status, 400);
    const ok = await call('POST', '/oauth/register', { redirect_uris: [REDIRECT] }, { tenant: null });
    const res = await fetch(`${base}/oauth/authorize?${new URLSearchParams({
      response_type: 'code', client_id: ok.body.client_id, redirect_uri: 'https://evil.example/cb', code_challenge: 'x', code_challenge_method: 'S256',
    })}`, { redirect: 'manual' });
    assert.equal(res.status, 400);
  });

  it('shows a wrong password on the sign-in page', async () => {
    const result = await connect({ password: 'nope-nope-nope' });
    assert.match(result.failed, /Incorrect password/);
  });

  it('connects with gym code + app login and swaps the code once', async () => {
    ({ tokens, exchange, clientId } = await connect());
    assert.equal(tokens.token_type, 'Bearer');
    assert.ok(tokens.access_token && tokens.refresh_token);
    const again = await form('/oauth/token', exchange);
    assert.equal(again.status, 400);
    assert.equal((await again.json()).error, 'invalid_grant');
  });

  it('lists tools after initialize', async () => {
    const init = await rpc(tokens.access_token, 'initialize', { protocolVersion: '2025-06-18' });
    assert.equal(init.body.result.protocolVersion, '2025-06-18');
    const list = await rpc(tokens.access_token, 'tools/list');
    const names = list.body.result.tools.map((t) => t.name);
    assert.ok(names.includes('create_routine') && names.includes('get_workout_history'));
  });

  it('saves a routine into the member account and reads it back', async () => {
    const created = await rpc(tokens.access_token, 'tools/call', {
      name: 'create_routine',
      arguments: {
        name: 'ChatGPT PPL',
        activate: true,
        days: [
          { day_name: 'Push', exercises: [{ exercise_name: 'Bench Press', muscle_group: 'chest', target_sets: 4, target_reps: '6-8' }] },
          { day_name: 'Pull', exercises: [{ exercise_name: 'Barbell Row', muscle_group: 'lats' }] },
        ],
      },
    });
    assert.equal(created.body.result.isError, undefined, JSON.stringify(created.body));
    assert.equal(created.body.result.structuredContent.days.length, 2);

    const routines = await rpc(tokens.access_token, 'tools/call', { name: 'list_routines', arguments: {} });
    const item = routines.body.result.structuredContent.items.find((r) => r.name === 'ChatGPT PPL');
    assert.ok(item);
    assert.equal(routines.body.result.structuredContent.active.plan_id, item.id);
  });

  it('turns app validation errors into tool errors the model can fix', async () => {
    const res = await rpc(tokens.access_token, 'tools/call', {
      name: 'create_routine',
      arguments: { name: 'Bad', days: [{ day_name: 'Legs', exercises: [{ exercise_name: 'Squat', target_sets: 99 }] }] },
    });
    assert.equal(res.body.result.isError, true);
    assert.match(res.body.result.content[0].text, /target_sets/);
  });

  it('keeps the ChatGPT token out of the rest of the member API', async () => {
    assert.equal((await call('GET', '/api/portal/workouts/prs', undefined, { token: tokens.access_token })).status, 200);
    assert.equal((await call('GET', '/api/portal/me', undefined, { token: tokens.access_token })).status, 401);
    assert.equal((await call('GET', '/api/portal/sessions', undefined, { token: tokens.access_token })).status, 401);
  });

  it('refreshes, and is cut off when the member signs ChatGPT out from Devices', async () => {
    const refreshed = await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
    assert.equal(refreshed.status, 200);
    const fresh = await refreshed.json();
    assert.equal((await rpc(fresh.access_token, 'ping')).status, 200);

    const phone = (await call('POST', '/api/portal/login', { identifier: memberCode, password: 'member-pass-123' })).body.token;
    const sessions = (await call('GET', '/api/portal/sessions', undefined, { token: phone })).body.sessions;
    const chatgpt = sessions.find((s) => s.device === 'ChatGPT');
    assert.ok(chatgpt, JSON.stringify(sessions));
    assert.equal((await call('DELETE', `/api/portal/sessions/${chatgpt.id}`, undefined, { token: phone })).status, 200);

    assert.equal((await rpc(fresh.access_token, 'ping')).status, 401);
    const denied = await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: fresh.refresh_token });
    assert.equal(denied.status, 400);
  });
});

describe('GymVym for Claude and other AI apps: diet and store tools', () => {
  let tokens;
  const tool = async (name, args = {}) => {
    const res = await rpc(tokens.access_token, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    return res.body.result;
  };

  before(async () => {
    const ops = (await call('POST', '/api/platform/admin/login', { email: 'ops@mcpgym.test', password: 'operator-pass-123' }, { tenant: null })).body.token;
    const opsCall = (method, urlPath, body) => call(method, `/api/platform/admin${urlPath}`, body, { token: ops, tenant: null });
    const product = await opsCall('POST', '/store/products', {
      title: 'Gold Standard Whey',
      brand: 'Optimum Nutrition',
      category: 'protein',
      mrp: 3500,
      price: 2999,
      nutrition_facts: { serving_size: '1 scoop (30g)', protein_g: 24, calories: 120 },
      variants: [{ flavor: 'Chocolate', weight: '1 kg' }, { flavor: 'Vanilla', weight: '1 kg', in_stock: false }],
    });
    assert.equal(product.status, 201, JSON.stringify(product.body));
    await opsCall('POST', '/store/products', { title: 'Micronised Creatine', brand: 'MuscleBlaze', category: 'creatine', mrp: 900, price: 749 });
    assert.equal((await opsCall('PUT', '/monetization', { store_status: 'live' })).status, 200);
    ({ tokens } = await connect({ clientName: 'Claude', redirect: 'https://claude.ai/api/mcp/auth_callback' }));
  });

  it('names the Devices-screen row after the AI app and lists the new tools', async () => {
    const phone = (await call('POST', '/api/portal/login', { identifier: memberCode, password: 'member-pass-123' })).body.token;
    const sessions = (await call('GET', '/api/portal/sessions', undefined, { token: phone })).body.sessions;
    assert.ok(sessions.some((s) => s.device === 'Claude'), JSON.stringify(sessions));
    const list = await rpc(tokens.access_token, 'tools/list');
    const names = list.body.result.tools.map((t) => t.name);
    for (const name of ['browse_store', 'get_store_orders', 'get_desk_holds', 'get_diet_plan', 'get_food_log', 'list_meal_plans']) {
      assert.ok(names.includes(name), name);
    }
  });

  it('browses the store with prices, variants and nutrition, and filters by query', async () => {
    const all = await tool('browse_store');
    assert.equal(all.isError, undefined, JSON.stringify(all));
    assert.equal(all.structuredContent.store_open, true);
    assert.equal(all.structuredContent.products.length, 2);
    const whey = await tool('browse_store', { query: 'whey' });
    const [item] = whey.structuredContent.products;
    assert.equal(whey.structuredContent.total_matches, 1);
    assert.equal(item.price, 2999);
    assert.equal(item.nutrition_facts.protein_g, 24);
    assert.deepEqual(item.variants.map((v) => v.in_stock), [true, false]);
    assert.equal(item.image_url, undefined);
    const creatine = await tool('browse_store', { category: 'creatine' });
    assert.equal(creatine.structuredContent.products[0].brand, 'MuscleBlaze');
  });

  it('keeps phone and address out of what the AI app can read', async () => {
    const store = await call('GET', '/api/portal/store', undefined, { token: tokens.access_token });
    assert.equal(store.status, 200);
    assert.equal(store.body.shipping, null);
    const orders = await tool('get_store_orders');
    assert.equal(orders.isError, undefined, JSON.stringify(orders));
    assert.deepEqual(orders.structuredContent.items, []);
    // Buying stays in the app.
    assert.equal((await call('POST', '/api/portal/store/checkout', { items: [] }, { token: tokens.access_token })).status, 401);
    assert.equal((await call('POST', '/api/portal/store/desk-holds', { product_id: 1 }, { token: tokens.access_token })).status, 401);
  });

  it('reads the diet plan, a day of food and saved meal plans', async () => {
    const plan = await tool('get_diet_plan');
    assert.equal(plan.isError, undefined, JSON.stringify(plan));
    assert.ok(plan.structuredContent.targets);
    const day = await tool('get_food_log', { date: '2026-01-05' });
    assert.equal(day.isError, undefined, JSON.stringify(day));
    const plans = await tool('list_meal_plans');
    assert.deepEqual(plans.structuredContent.items, []);
    const holds = await tool('get_desk_holds');
    assert.deepEqual(holds.structuredContent.items, []);
  });
});

describe('GymVym for AI apps: body profile and logging from chat', () => {
  let tokens;
  let phone;
  const tool = async (name, args = {}) => {
    const res = await rpc(tokens.access_token, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    return res.body.result;
  };
  const ok = (result) => {
    assert.equal(result.isError, undefined, JSON.stringify(result));
    return result.structuredContent;
  };

  before(async () => {
    ({ tokens } = await connect({ clientName: 'Claude', redirect: 'https://claude.ai/api/mcp/auth_callback' }));
    phone = (await call('POST', '/api/portal/login', { identifier: memberCode, password: 'member-pass-123' })).body.token;
    const saved = await call('PUT', '/api/portal/nutrition', {
      height_cm: 175, birth_date: '1995-06-15', sex: 'male', goal: 'lose', goal_weight_kg: 72,
    }, { token: phone });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
  });

  it('shares age, height, weight and goal, but not the date of birth', async () => {
    ok(await tool('log_weight', { weight_kg: 80.5 }));
    const body = ok(await tool('get_body_profile'));
    assert.equal(body.height_cm, 175);
    assert.equal(body.sex, 'male');
    assert.equal(body.goal, 'lose');
    assert.equal(body.goal_weight_kg, 72);
    assert.ok(body.age >= 30, String(body.age));
    assert.equal(body.latest_weight.weight_kg, 80.5);
    assert.deepEqual(body.missing, []);
    assert.ok(!JSON.stringify(body).includes('1995-06-15'));
    const raw = await call('GET', '/api/portal/nutrition', undefined, { token: tokens.access_token });
    assert.equal(raw.body.profile.birth_date, undefined);
  });

  it('logs a meal from the library and by hand, and can undo an entry', async () => {
    const found = ok(await tool('search_foods', { query: 'banana' }));
    assert.ok(found.foods.length, 'the library has a banana');
    const banana = found.foods[0];
    const meal = ok(await tool('log_food', {
      meal_type: 'breakfast',
      items: [
        { food_id: banana.food_id, quantity: 1 },
        { food_name: 'Protein bar', calories: 210, protein_g: 20, carbs_g: 22, fats_g: 7 },
      ],
    }));
    assert.equal(meal.logged.length, 2);
    assert.equal(meal.logged[0].calories, Math.round(banana.calories));
    assert.equal(meal.day_totals.calories, meal.logged[0].calories + 210);
    ok(await tool('delete_food_entry', { entry_id: meal.logged[1].entry_id }));
    const day = ok(await tool('get_food_log'));
    assert.equal(day.totals.calories, meal.logged[0].calories);
    assert.equal(ok(await tool('log_water', { add_ml: 500 })).water_ml, 500);
  });

  it('reports which items landed when one item in a meal fails', async () => {
    const res = await tool('log_food', { meal_type: 'snack', items: [{ food_name: 'Apple', calories: 80 }, { food_id: 999999 }] });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /Item 2 was not logged.*Apple/);
  });

  it('logs a workout with PRs once, even if the AI app retries', async () => {
    const args = {
      workout_name: 'Chat push day',
      duration_minutes: 45,
      exercises: [{ exercise_name: 'Overhead Press', muscle_group: 'shoulders', sets: [{ weight_kg: 40, reps: 8 }, { weight_kg: 45, reps: 5 }] }],
    };
    const first = ok(await tool('log_workout', args));
    assert.equal(first.summary.total_sets, 2);
    assert.equal(first.new_personal_records[0].exercise_name, 'Overhead Press');
    assert.ok(first.calories_burned > 0);
    const again = ok(await tool('log_workout', args));
    assert.equal(again.workout_id, first.workout_id);
    assert.equal(again.already_logged, true);
  });

  it('undoes a mistyped chat workout and its PR, but never an app-tracked one', async () => {
    const appLog = await call('POST', '/api/portal/workouts/logs', {
      workout_name: 'App session', sets: [{ exercise_name: 'Deadlift', muscle_group: 'lower_back', weight_kg: 100, reps: 5 }],
    }, { token: phone });
    assert.equal(appLog.status, 201, JSON.stringify(appLog.body));
    const typo = ok(await tool('log_workout', {
      workout_name: 'Chat deadlifts',
      date: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      exercises: [{ exercise_name: 'Deadlift', muscle_group: 'lower_back', sets: [{ weight_kg: 1000, reps: 5 }] }],
    }));
    let prs = ok(await tool('get_personal_records')).records;
    assert.equal(prs.find((p) => p.exercise_name === 'Deadlift').max_weight_kg, 1000);

    ok(await tool('delete_workout', { workout_id: typo.workout_id }));
    prs = ok(await tool('get_personal_records')).records;
    assert.equal(prs.find((p) => p.exercise_name === 'Deadlift').max_weight_kg, 100);

    const refused = await tool('delete_workout', { workout_id: appLog.body.log.id });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /Delete it in the GymVym app/);
  });
});

describe('GymVym for AI apps: saving body stats from chat', () => {
  let tokens;
  let memberId;
  const tool = async (name, args = {}) => {
    const res = await rpc(tokens.access_token, 'tools/call', { name, arguments: args });
    assert.equal(res.status, 200);
    return res.body.result;
  };
  const ok = (result) => {
    assert.equal(result.isError, undefined, JSON.stringify(result));
    return result.structuredContent;
  };

  before(async () => {
    // A member with nothing in their profile yet.
    const member = await call('POST', '/api/members', { first_name: 'Neha', phone: '9876500001' }, { token: staffToken });
    memberId = member.body.id;
    const plans = (await call('GET', '/api/plans', undefined, { token: staffToken })).body.items;
    await call('POST', '/api/subscriptions', { member_id: member.body.id, plan_id: plans[0].id }, { token: staffToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id, months: 1, method: 'cash' }, { token: staffToken });
    await giveMemberPassword(call, { staffToken, memberId: member.body.id });
    const previous = memberCode;
    memberCode = member.body.code;
    ({ tokens } = await connect({ clientName: 'Claude', redirect: 'https://claude.ai/api/mcp/auth_callback' }));
    memberCode = previous;
  });

  it('fills in height and age from chat, and the targets follow', async () => {
    const before = ok(await tool('get_body_profile'));
    assert.ok(before.missing.includes('height_cm') && before.missing.includes('age'), JSON.stringify(before.missing));

    const saved = ok(await tool('update_body_profile', { height_cm: 168, age: 29, sex: 'female', goal: 'lose' }));
    assert.equal(saved.height_cm, 168);
    assert.equal(saved.age, 29);
    assert.equal(saved.sex, 'female');
    assert.deepEqual(saved.saved.sort(), ['age', 'goal', 'height_cm', 'sex']);
    assert.match(saved.note, /exact date of birth/);
    assert.ok(!('birth_date' in saved));
    assert.ok(saved.daily_targets.target_calories > 0);

    // Saying the same age again leaves the stored date alone.
    const same = ok(await tool('update_body_profile', { age: 29 }));
    assert.deepEqual(same.saved, []);
    // An exact date wins, and is never read back to the AI app.
    const exact = ok(await tool('update_body_profile', { birth_date: '1990-03-02' }));
    assert.ok(exact.age >= 36);
    assert.equal(exact.note, undefined);
    const raw = await call('PUT', '/api/portal/nutrition', { height_cm: 169 }, { token: tokens.access_token });
    assert.equal(raw.body.profile.birth_date, undefined);
  });

  it('refuses an impossible age', async () => {
    assert.equal((await tool('update_body_profile', { age: 7 })).isError, true);
  });

  it('suggests targets from the saved stats, saving nothing', async () => {
    const missing = await tool('suggest_targets');
    assert.equal(missing.isError, true, 'no weigh-in yet');
    assert.match(missing.content[0].text, /weight_kg/);
    ok(await tool('log_weight', { weight_kg: 68 }));
    const s = ok(await tool('suggest_targets'));
    assert.ok(s.suggested_targets.target_calories > 800);
    assert.ok(s.maintenance_calories > s.bmr);
    assert.equal(ok(await tool('get_body_profile')).targets_from, 'default');
  });

  it('sets calories and protein, rebalancing carbs and fats to fit', async () => {
    const set = ok(await tool('set_nutrition_targets', { target_calories: 1800, target_protein_g: 120 }));
    const t = set.daily_targets;
    assert.equal(set.targets_from, 'own');
    assert.equal(t.target_calories, 1800);
    assert.equal(t.target_protein_g, 120);
    assert.match(set.note, /adjusted/);
    const kcal = t.target_protein_g * 4 + t.target_carbs_g * 4 + t.target_fats_g * 9;
    assert.ok(Math.abs(kcal - 1800) <= 10, String(kcal));

    // Protein alone: calories stay, the rest makes room.
    const more = ok(await tool('set_nutrition_targets', { target_protein_g: 140 }));
    assert.equal(more.daily_targets.target_calories, 1800);
    assert.equal(more.daily_targets.target_protein_g, 140);
    assert.ok(more.daily_targets.target_carbs_g < t.target_carbs_g);
  });

  it("asks before replacing the trainer's diet plan", async () => {
    // Back to following whatever the trainer sets, then the trainer assigns.
    await call('PUT', '/api/portal/nutrition', { use_own_targets: false }, { token: tokens.access_token });
    const template = (await call('GET', '/api/diets/templates', undefined, { token: staffToken })).body.items[0];
    const assigned = await call('POST', '/api/diets/assign', { member_id: memberId, plan_id: template.id }, { token: staffToken });
    assert.equal(assigned.status, 201, JSON.stringify(assigned.body));
    assert.equal(ok(await tool('get_body_profile')).targets_from, 'trainer');

    const asked = await tool('set_nutrition_targets', { target_protein_g: 150 });
    assert.equal(asked.isError, true);
    assert.match(asked.content[0].text, /trainer assigned.*override_trainer_plan/s);
    assert.equal(ok(await tool('get_body_profile')).targets_from, 'trainer');

    const confirmed = ok(await tool('set_nutrition_targets', { target_protein_g: 150, override_trainer_plan: true }));
    assert.equal(confirmed.targets_from, 'own');
    assert.equal(confirmed.daily_targets.target_protein_g, 150);
    assert.ok(confirmed.replaced_trainer_plan);
  });
});

describe('GymVym for AI apps: Health Connect data stays out', () => {
  it('leaves watch data out of the food log and nutrition summary, but not in the app', async () => {
    const { tokens } = await connect({ clientName: 'Claude', redirect: 'https://claude.ai/api/mcp/auth_callback' });
    const phone = (await call('POST', '/api/portal/login', { identifier: memberCode, password: 'member-pass-123' })).body.token;
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await call('POST', '/api/portal/wearables/health_connect/connect', undefined, { token: phone })).status, 201);
    const sync = await call('POST', '/api/portal/wearables/health_connect/sync', {
      days: [{ date: today, steps: 23456, active_calories: 3000, distance_m: 15000, active_minutes: 200 }],
    }, { token: phone });
    assert.equal(sync.status, 200, JSON.stringify(sync.body));

    // The app itself still counts the watch.
    const inApp = (await call('GET', `/api/portal/diets/daily?date=${today}`, undefined, { token: phone })).body;
    assert.ok(inApp.exercise.wearable.extra > 0);

    const tool = async (name, args) =>
      (await rpc(tokens.access_token, 'tools/call', { name, arguments: args })).body.result;
    const day = await tool('get_food_log', { date: today });
    assert.equal(day.isError, undefined, JSON.stringify(day));
    assert.equal(day.structuredContent.exercise.wearable, null);
    assert.equal(day.structuredContent.exercise.total_burned, inApp.exercise.total_burned - inApp.exercise.wearable.extra);
    const text = JSON.stringify(day.structuredContent);
    assert.ok(!text.includes('23456') && !text.includes('health_connect'), text);

    const summary = await tool('get_nutrition_summary', { days: 1, end: today });
    assert.equal(summary.structuredContent.days[0].burned, day.structuredContent.exercise.total_burned);
  });
});
