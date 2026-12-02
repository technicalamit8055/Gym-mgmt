import assert from 'node:assert/strict';
import { memberToken as signInMember } from './helpers/memberAuth.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/*
 * The food sheet before typing: quick-add suggestions from the member's own
 * diary (usual for this meal, usual around now, yesterday's meal to copy),
 * and the A–E food quality grade shown on results and logged items.
 */

const { GRADES, entryQuality, foodQuality, gradeFor, servingGrams } = await import('../public/js/foodQuality.js');

describe('food quality grade', () => {
  it('reads grams off every serving unit the library uses', () => {
    assert.deepEqual(servingGrams('100g'), { grams: 100, liquid: false });
    assert.deepEqual(servingGrams('100 ml'), { grams: 100, liquid: true });
    assert.deepEqual(servingGrams('250 ml'), { grams: 250, liquid: true });
    assert.deepEqual(servingGrams('1 egg (50g)'), { grams: 50, liquid: false });
    assert.deepEqual(servingGrams('1 glass (200ml)'), { grams: 200, liquid: true });
    assert.deepEqual(servingGrams('1 portion, dry (30g)'), { grams: 30, liquid: false });
    assert.deepEqual(servingGrams('2 × 1 egg (50g)'), { grams: 100, liquid: false });
    assert.deepEqual(servingGrams('150 g'), { grams: 150, liquid: false });
    assert.equal(servingGrams('1 serving'), null);
    assert.equal(servingGrams('1 piece'), null);
    assert.equal(servingGrams(''), null);
    assert.equal(servingGrams(undefined), null);
  });

  const per100 = (calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g, serving_unit = '100g') =>
    foodQuality({ serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g })?.grade;

  it('grades nutrient-dense foods high and processed, energy-dense ones low', () => {
    assert.equal(per100(120, 22.5, 0, 2.6, 0, 0), 'A', 'chicken breast');
    assert.equal(per100(105, 7, 19.2, 0.4, 7.6, 2), 'A', 'boiled moong');
    assert.equal(per100(60, 0.8, 15, 0.4, 1.6, 13.7), 'B', 'mango');
    assert.equal(per100(403, 24.9, 1.3, 33.1, 0, 0.5), 'C', 'cheddar');
    assert.equal(per100(541, 37, 1.4, 41.8, 0, 0), 'D', 'bacon');
    assert.equal(per100(884, 0, 0, 100, 0, 0), 'E', 'oil');
    assert.equal(per100(520, 6, 60, 28, 2, 35), 'D', 'cream biscuits');
    assert.equal(per100(539, 6.3, 57.5, 30.9, 3.4, 56.3), 'E', 'chocolate hazelnut spread');
  });

  it('grades drinks on their own, stricter scale', () => {
    assert.equal(per100(0, 0, 0, 0, 0, 0, '100 ml'), 'A', 'water');
    assert.equal(per100(61, 3.2, 4.8, 3.3, 0, 5, '100 ml'), 'B', 'milk');
    assert.equal(per100(42, 0, 10.6, 0, 0, 10.6, '100 ml'), 'E', 'cola');
    // The same cola read as a solid would look harmless — which is why drinks differ.
    assert.equal(per100(42, 0, 10.6, 0, 0, 10.6, '100g'), 'B');
  });

  it('works per 100 g whatever the serving: a whole egg is graded as egg', () => {
    const perEgg = foodQuality({ serving_unit: '1 egg (50g)', calories: 72, protein_g: 6.3, fats_g: 4.8, fiber_g: 0, sugar_g: 0.2 });
    const per100g = foodQuality({ serving_unit: '100g', calories: 144, protein_g: 12.6, fats_g: 9.6, fiber_g: 0, sugar_g: 0.4 });
    assert.deepEqual(perEgg, per100g);
  });

  it('grades a logged entry by its quantity, so 300 g of rice grades as rice', () => {
    const rice = { serving_unit: '100g', calories: 130, protein_g: 2.7, fats_g: 0.3, fiber_g: 0.4, sugar_g: 0.1 };
    const logged = { ...rice, quantity: 3, calories: 390, protein_g: 8.1, fats_g: 0.9, fiber_g: 1.2, sugar_g: 0.3 };
    assert.deepEqual(entryQuality(logged), foodQuality(rice));
  });

  it('gives no grade when there is nothing to go on', () => {
    assert.equal(foodQuality({ serving_unit: '1 serving', calories: 300, protein_g: 10 }), null);
    assert.equal(entryQuality({ serving_unit: 'serving', quantity: 1, calories: 300 }), null);
    assert.equal(foodQuality(null), null);
    // Figures that cannot be a real food: a typo, not an E.
    assert.equal(gradeFor({ calories: 2000, protein_g: 0, fats_g: 0 }, 100), null);
    assert.equal(gradeFor({ calories: 400, protein_g: 80, fats_g: 50 }, 100), null);
    assert.equal(gradeFor({ calories: 100 }, 0), null);
  });

  it('always answers one of A–E', () => {
    for (let kcal = 0; kcal <= 900; kcal += 150) {
      for (const sugar of [0, 20, 60]) {
        const q = gradeFor({ calories: kcal, protein_g: 5, fats_g: kcal / 20, fiber_g: 1, sugar_g: sugar }, 100);
        if (q) assert.ok(GRADES.includes(q.grade));
      }
    }
  });
});

/* ── Suggestions and copying a meal, through the API ─────────────────────── */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-foodsuggest-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.BACKUP_INTERVAL_HOURS = '0';
process.env.AUTH_SECRET = 'test-secret';
process.env.FOOD_SEARCH_ONLINE = 'false';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');

const TENANT = 'suggestgym';
let base;
let server;
let adminToken;
let memberToken;
let otherToken;

const call = async (method, urlPath, body, { token = memberToken, tenant = TENANT } = {}) => {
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

/** A date `days` from a fixed anchor, so the test never depends on the clock. */
const ANCHOR = '2026-03-20';
const day = (days) => {
  const d = new Date(`${ANCHOR}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const log = async (logDate, mealType, food, extra = {}, token = memberToken) => {
  const res = await call(
    'POST',
    '/api/portal/diets/entries',
    { log_date: logDate, meal_type: mealType, ...food, ...extra },
    { token },
  );
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
};

const suggestions = (params, token = memberToken) =>
  call('GET', `/api/portal/diets/suggestions?${new URLSearchParams(params)}`, undefined, { token });

const POHA = { food_name: 'Poha', serving_unit: '1 plate (150g)', calories: 270, protein_g: 5, carbs_g: 45, fats_g: 8, fiber_g: 2, sugar_g: 2 };
const CHAI = { food_name: 'Masala Chai', serving_unit: '1 cup (150ml)', calories: 90, protein_g: 3, carbs_g: 12, fats_g: 3, fiber_g: 0, sugar_g: 10 };
const BANANA = { food_name: 'Banana', serving_unit: '1 medium (118g)', calories: 105, protein_g: 1.3, carbs_g: 27, fats_g: 0.4, fiber_g: 3.1, sugar_g: 14 };
const DAL = { food_name: 'Dal Tadka', serving_unit: '1 bowl (200g)', calories: 240, protein_g: 12, carbs_g: 30, fats_g: 8, fiber_g: 6, sugar_g: 2 };

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  await call('POST', '/api/platform/signup', {
    slug: TENANT, gym_name: 'Suggest Gym', admin_name: 'Owner', admin_email: 'owner@suggestgym.test', admin_password: 'ownerpass123',
  }, { token: null, tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'owner@suggestgym.test', password: 'ownerpass123' }, { token: null })).body.token;
  for (const [name, phone] of [['Ravi', '9876501111'], ['Meera', '9876502222']]) {
    const member = (await call('POST', '/api/members', { first_name: name, phone }, { token: adminToken })).body;
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.id }, { token: adminToken });
    const token = await signInMember(call, { staffToken: adminToken, memberId: member.id });
    if (name === 'Ravi') memberToken = token;
    else otherToken = token;
  }

  // Ravi's breakfasts: poha most days, chai often, oats once long ago.
  for (const d of [-1, -2, -3, -5, -8]) await log(day(d), 'breakfast', POHA);
  for (const d of [-1, -4]) await log(day(d), 'breakfast', CHAI);
  await log(day(-50), 'breakfast', { ...POHA, food_name: 'Oats' });
  // A banana, always a snack — and two dals at dinner.
  await log(day(-2), 'snack', BANANA);
  await log(day(-1), 'dinner', DAL);
  await log(day(-3), 'dinner', DAL);
  // Something from outside the 60-day window never counts.
  await log(day(-90), 'breakfast', { ...POHA, food_name: 'Upma' });
  // Meera's diary is hers alone.
  await log(day(-1), 'breakfast', { ...POHA, food_name: 'Idli' }, {}, otherToken);
});

after(() => {
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('quick-add suggestions', () => {
  it('ranks what the member usually has for this meal, most often first', async () => {
    const res = await suggestions({ meal_type: 'breakfast', log_date: ANCHOR });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const names = res.body.usual.map((s) => s.food_name);
    assert.deepEqual(names.slice(0, 2), ['Poha', 'Masala Chai']);
    assert.ok(names.includes('Oats'), 'older foods still count, just less');
    assert.ok(!names.includes('Upma'), 'outside the 60-day window');
    assert.ok(!names.includes('Idli'), 'another member’s food');
    assert.ok(!names.includes('Dal Tadka'), 'a dinner food is not a breakfast suggestion');
    const poha = res.body.usual[0];
    assert.equal(poha.times, 5);
    assert.equal(poha.reason, 'meal');
    // The figures of the last time, ready to re-log.
    assert.equal(poha.calories, 270);
    assert.equal(poha.serving_unit, '1 plate (150g)');
  });

  it('leaves out a food already eaten in this meal today', async () => {
    const res = await suggestions({ meal_type: 'breakfast', log_date: day(-1) });
    const names = res.body.usual.map((s) => s.food_name);
    assert.ok(!names.includes('Poha') && !names.includes('Masala Chai'), JSON.stringify(names));
  });

  it("offers yesterday's same meal to copy", async () => {
    const res = await suggestions({ meal_type: 'breakfast', log_date: ANCHOR });
    const { yesterday } = res.body;
    assert.equal(yesterday.log_date, day(-1));
    assert.equal(yesterday.meal_type, 'breakfast');
    assert.deepEqual(yesterday.items.map((i) => i.food_name), ['Poha', 'Masala Chai']);
    assert.equal(yesterday.totals.calories, 360);

    const lunch = await suggestions({ meal_type: 'lunch', log_date: ANCHOR });
    assert.equal(lunch.body.yesterday, null, 'nothing was logged at lunch yesterday');
    assert.deepEqual(lunch.body.usual, []);
  });

  it('suggests foods logged around this time of day in other meals', async () => {
    // Entries logged today, dated today: their logged_at is a real clock time.
    const now = new Date();
    const todayUtc = now.toISOString().slice(0, 10);
    const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    await log(todayUtc, 'snack', { ...BANANA, food_name: 'Apple' });

    const near = await suggestions({ meal_type: 'post_workout', log_date: todayUtc, minutes, tz: 0 });
    const apple = near.body.usual.find((s) => s.food_name === 'Apple');
    assert.ok(apple, JSON.stringify(near.body.usual));
    assert.equal(apple.reason, 'time');

    // Twelve hours away, it is not "around now".
    const far = await suggestions({ meal_type: 'post_workout', log_date: todayUtc, minutes: (minutes + 720) % 1440, tz: 0 });
    assert.ok(!far.body.usual.some((s) => s.food_name === 'Apple'));
    // Without a time of day, only the meal slot counts.
    const none = await suggestions({ meal_type: 'post_workout', log_date: todayUtc });
    assert.deepEqual(none.body.usual, []);
  });

  it('attaches the library food for foods logged from the library', async () => {
    const lib = await call('GET', '/api/portal/diets/foods?q=Chicken');
    const food = lib.body.items[0];
    assert.ok(food, 'the catalogue has chicken');
    await log(day(-2), 'lunch', { food_id: food.id, quantity: 1.5 });
    const res = await suggestions({ meal_type: 'lunch', log_date: ANCHOR });
    const pick = res.body.usual.find((s) => s.food_id === food.id);
    assert.equal(pick.food.id, food.id);
    assert.equal(pick.quantity, 1.5);
  });

  it('checks its input', async () => {
    assert.equal((await suggestions({ log_date: ANCHOR })).status, 400);
    assert.equal((await suggestions({ meal_type: 'brunch' })).status, 400);
    assert.equal((await suggestions({ meal_type: 'lunch', minutes: 2000 })).status, 400);
    assert.equal((await suggestions({ meal_type: 'lunch', log_date: 'yesterday' })).status, 400);
    assert.equal((await call('GET', '/api/portal/diets/suggestions?meal_type=lunch', undefined, { token: null })).status, 401);
  });
});

describe('copying a meal', () => {
  it("copies yesterday's breakfast into today, figures and all", async () => {
    const res = await call('POST', '/api/portal/diets/copy-meal', { from_date: day(-1), meal_type: 'breakfast', to_date: ANCHOR });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.copied, 2);
    assert.deepEqual(res.body.entries.map((e) => e.food_name), ['Poha', 'Masala Chai']);
    assert.ok(res.body.entries.every((e) => e.meal_type === 'breakfast'));

    const dayView = await call('GET', `/api/portal/diets/daily?date=${ANCHOR}`);
    assert.equal(dayView.body.meals.breakfast.length, 2);
    assert.equal(dayView.body.totals.calories, 360);

    // Copied, so no longer suggested for today.
    const after = await suggestions({ meal_type: 'breakfast', log_date: ANCHOR });
    assert.ok(!after.body.usual.some((s) => s.food_name === 'Poha'));
    // And yesterday's breakfast is not offered again: a second tap would double it.
    assert.equal(after.body.yesterday, null);
  });

  it('can copy into a different meal', async () => {
    const res = await call('POST', '/api/portal/diets/copy-meal', {
      from_date: day(-1), meal_type: 'dinner', to_date: ANCHOR, to_meal_type: 'lunch',
    });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.entries.map((e) => [e.food_name, e.meal_type]), [['Dal Tadka', 'lunch']]);
  });

  it('refuses an empty meal, a meal onto itself, and another member’s diary', async () => {
    const empty = await call('POST', '/api/portal/diets/copy-meal', { from_date: day(-1), meal_type: 'lunch', to_date: ANCHOR });
    assert.equal(empty.status, 404);
    const self = await call('POST', '/api/portal/diets/copy-meal', { from_date: ANCHOR, meal_type: 'breakfast', to_date: ANCHOR });
    assert.equal(self.status, 400);
    // Meera has no dinner yesterday, whatever Ravi had.
    const theirs = await call('POST', '/api/portal/diets/copy-meal', { from_date: day(-1), meal_type: 'dinner', to_date: ANCHOR }, { token: otherToken });
    assert.equal(theirs.status, 404);
  });
});
