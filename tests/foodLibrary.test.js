import assert from 'node:assert/strict';
import { memberToken as signInMember } from './helpers/memberAuth.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

/*
 * The food library as members use it: numbers that add up, names people
 * actually type (dahi, chapathi, "chiken"), portions (a katori, a roti),
 * saved meals whose totals follow their foods, and reports on wrong entries
 * that reach the gym's staff and the platform team.
 *
 * Its own file because config.js reads PLATFORM_ADMIN_* once at import.
 */

/* ── An upstream stub: USDA answers "quinoa", Open Food Facts too ──────── */

let upstreamDown = false;
const stub = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://stub');
  const send = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (upstreamDown) return send(500, {});
  if (url.pathname === '/fdc/v1/foods/search') {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const query = JSON.parse(raw || '{}').query?.toLowerCase();
      send(200, {
        foods: query === 'quinoa'
          ? [{
              fdcId: 168917,
              description: 'Quinoa, cooked',
              dataType: 'SR Legacy',
              foodNutrients: [
                { nutrientId: 1008, unitName: 'KCAL', value: 120 },
                { nutrientId: 1003, unitName: 'G', value: 4.4 },
                { nutrientId: 1005, unitName: 'G', value: 21.3 },
                { nutrientId: 1004, unitName: 'G', value: 1.9 },
              ],
            }]
          : [],
      });
    });
    return undefined;
  }
  if (url.pathname === '/cgi/search.pl') {
    const terms = url.searchParams.get('search_terms')?.toLowerCase();
    return send(200, {
      products: terms === 'quinoa'
        ? [{ code: '8901234500017', product_name: 'Quinoa Puffs', brands: 'Tata Soulfull', lang: 'en', countries_tags: ['en:india'], nutriments: { 'energy-kcal_100g': 380, proteins_100g: 12, carbohydrates_100g: 70, fat_100g: 5 } }]
        : [],
    });
  }
  return send(404, {});
});
stub.listen(0);
await new Promise((resolve) => stub.once('listening', resolve));
const stubUrl = `http://127.0.0.1:${stub.address().port}`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-foodlib-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.EXERCISE_MEDIA_DIR = path.join(tmpDir, 'media');
process.env.BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.BACKUP_INTERVAL_HOURS = '0';
process.env.AUTH_SECRET = 'test-secret';
process.env.PLATFORM_ADMIN_EMAIL = 'ops@gymbook.test';
process.env.PLATFORM_ADMIN_PASSWORD = 'operator-pass-123';
process.env.FOOD_DB_URL = stubUrl;
process.env.USDA_API_URL = `${stubUrl}/fdc/v1`;
process.env.USDA_API_KEY = 'test-key';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');
const { VERIFIED_FOODS } = await import('../src/foodCoreSeed.js');
const { FOODS, STARTER_CORRECTIONS } = await import('../src/fitnessSeed.js');
const { checkNutrition, nutritionError } = await import('../src/foodValidation.js');
const { parseQuery, editDistance, closeEnough } = await import('../src/foodAliases.js');
const { parsePortions, portionsFor, prepState } = await import('../src/foodPortions.js');
const { ageFoodSearchCache, resetFoodSearchCaches } = await import('../src/foodSearch.js');

const TENANT = 'foodlibgym';
let base;
let server;
let adminToken;
let memberToken;
let otherToken;
let ops;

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
const search = (q, extra = '', token = memberToken) =>
  call('GET', `/api/portal/diets/food-search?q=${encodeURIComponent(q)}${extra}`, undefined, { token });
const names = (res) => res.body.items.map((f) => f.name);
const libraryFood = async (name) => {
  const res = await call('GET', `/api/portal/diets/foods?q=${encodeURIComponent(name)}`);
  const food = res.body.items.find((f) => f.name === name);
  assert.ok(food, `${name} is in the library`);
  return food;
};

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  await call('POST', '/api/platform/signup', {
    slug: TENANT, gym_name: 'Food Lib Gym', admin_name: 'Owner', admin_email: 'owner@foodlib.test', admin_password: 'ownerpass123',
  }, { token: null, tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'owner@foodlib.test', password: 'ownerpass123' }, { token: null })).body.token;
  const member = (await call('POST', '/api/members', { first_name: 'Asha', phone: '9876506001' }, { token: adminToken })).body;
  const other = (await call('POST', '/api/members', { first_name: 'Vikram', phone: '9876506002' }, { token: adminToken })).body;
  for (const m of [member, other]) await call('POST', '/api/fitness-addons/subscribe', { member_id: m.id }, { token: adminToken });
  memberToken = await signInMember(call, { staffToken: adminToken, memberId: member.id });
  otherToken = await signInMember(call, { staffToken: adminToken, memberId: other.id });
  ops = (await call('POST', '/api/platform/admin/login', { email: 'ops@gymbook.test', password: 'operator-pass-123' }, { tenant: null })).body.token;
});

after(() => {
  server.close();
  stub.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('nutrition that adds up', () => {
  it('accepts consistent numbers, warns on a mismatch, rejects the impossible', () => {
    assert.equal(checkNutrition({ name: 'Paneer', serving_unit: '100g', calories: 265, protein_g: 18.3, carbs_g: 1.2, fats_g: 20.8 }).level, 'ok');
    // A macro left out: saved, with a warning.
    assert.equal(checkNutrition({ name: 'Protein Ladoo', serving_unit: '1 ladoo (40g)', calories: 120, protein_g: 6 }).level, 'warn');
    // kJ typed as kcal: 4.2 × what the macros make.
    const kj = checkNutrition({ name: 'Oats', serving_unit: '100g', calories: 1630, protein_g: 13, carbs_g: 68, fats_g: 7 });
    assert.equal(kj.level, 'reject');
    assert.match(kj.message, /kilojoule|kJ/i);
    // More energy than pure fat; more than 100 g of macros in 100 g.
    assert.equal(checkNutrition({ name: 'X', serving_unit: '100g', calories: 950, fats_g: 99 }).level, 'reject');
    assert.equal(checkNutrition({ name: 'X', serving_unit: '100g', calories: 400, protein_g: 60, carbs_g: 60 }).level, 'reject');
    assert.equal(checkNutrition({ name: 'X', serving_unit: '100g', calories: 100, protein_g: -1 }).level, 'reject');
    assert.equal(checkNutrition({ name: 'X', serving_unit: '100g', calories: 300, carbs_g: 10, sugar_g: 40, protein_g: 20, fats_g: 15 }).level, 'reject');
    // EU labels list fibre beside carbohydrate, at 2 kcal/g.
    assert.equal(checkNutrition({ name: 'Rye Crispbread', serving_unit: '100g', calories: 352, protein_g: 9, carbs_g: 64, fats_g: 1.5, fiber_g: 18 }).level, 'ok');
    // Alcohol carries energy the macros don't.
    assert.equal(checkNutrition({ name: 'Beer (lager)', serving_unit: '100ml', calories: 43, protein_g: 0.5, carbs_g: 3.6, fats_g: 0 }).level, 'ok');
    assert.equal(nutritionError({ name: 'Ok', serving_unit: '100g', calories: 100, protein_g: 25 }), null);
  });

  it('every verified food and every starter food passes its own check', () => {
    for (const [name, , unit, calories, protein_g, carbs_g, fats_g, fiber_g = 0, sugar_g = 0] of VERIFIED_FOODS) {
      const check = checkNutrition({ name, serving_unit: unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g });
      assert.equal(check.level, 'ok', `${name}: ${check.message}`);
    }
    for (const [name, , unit, calories, protein_g, carbs_g, fats_g] of FOODS) {
      assert.equal(checkNutrition({ name, serving_unit: unit, calories, protein_g, carbs_g, fats_g }).level, 'ok', name);
    }
    // Names are unique, so no gym ends up with two "Dal Makhani".
    const seen = new Set();
    for (const [name] of VERIFIED_FOODS) {
      assert.ok(!seen.has(name.toLowerCase()), `duplicate ${name}`);
      seen.add(name.toLowerCase());
    }
  });

  it('says raw or cooked where it matters, and offers both for the staples', () => {
    assert.equal(prepState('White Rice (raw)'), 'raw');
    assert.equal(prepState('Toor Dal (cooked)'), 'cooked');
    const all = new Set(VERIFIED_FOODS.map(([name]) => name));
    for (const name of ['White Rice (raw)', 'Potato (raw)', 'Whole Egg (raw)', 'Toor Dal (raw)', 'Toor Dal (cooked)']) assert.ok(all.has(name), name);
  });
});

describe('search that understands how people type', () => {
  it('parses quantities and portion words away, and knows the other names', () => {
    const [term] = parseQuery('2 katori dahi');
    assert.equal(term.text, 'dahi');
    assert.ok(term.alts.includes('curd') && term.alts.includes('yogurt'));
    assert.ok(parseQuery('chapathi')[0].alts.includes('roti'));
    assert.equal(editDistance('chiken', 'chicken'), 1);
    assert.ok(closeEnough('panner', 'paneer'));
    assert.ok(!closeEnough('rice', 'mice'), 'short words need the same start');
  });

  it('finds curd for "yogurt", roti for "chapathi" and egg for "anda"', async () => {
    assert.ok(names(await search('yogurt', '&external=0')).includes('Curd / Dahi'));
    // Every real match (curd, yogurt) above any close spelling ("curry").
    const dahi = (await search('dahi', '&external=0')).body.items;
    assert.ok(dahi.some((f) => f.name === 'Hung Curd'));
    const firstFuzzy = dahi.findIndex((f) => f.match === 'spelling');
    if (firstFuzzy >= 0) assert.ok(dahi.slice(firstFuzzy).every((f) => f.match === 'spelling'), dahi.map((f) => f.name).join(', '));
    assert.equal(names(await search('chapathi', '&external=0'))[0], 'Roti / Chapati (plain)');
    const anda = names(await search('anda', '&external=0'));
    assert.ok(anda.includes('Whole Boiled Egg'), anda.join(', '));
    assert.ok(!anda.some((n) => /tandoori/i.test(n)), '"anda" is not inside "Tandoori"');
  });

  it('forgives a typo, and says it did', async () => {
    const res = await search('chiken brest', '&external=0');
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length > 0);
    assert.ok(res.body.items.some((f) => f.name.startsWith('Chicken Breast')), names(res).join(', '));
    assert.equal(res.body.spelling, true);
    assert.equal(res.body.items[0].match, 'spelling');
    assert.equal((await search('panner', '&external=0')).body.items[0].name, 'Paneer');
  });

  it('prefers cooked unless "raw" is asked for', async () => {
    assert.equal((await search('toor dal', '&external=0')).body.items[0].name, 'Toor Dal (cooked)');
    assert.equal((await search('toor dal raw', '&external=0')).body.items[0].name, 'Toor Dal (raw)');
    const riceRes = await search('rice raw', '&external=0');
    const rice = riceRes.body.items[0];
    assert.equal(rice.prep, 'raw');
  });

  it('goes online when asked even though the library had answers, and stands in an older answer when an upstream fails', async () => {
    resetFoodSearchCaches();
    upstreamDown = false;
    const first = await search('quinoa', '&external=1');
    assert.equal(first.body.online.searched, true);
    assert.equal(first.body.online.usda, 'ok');
    assert.equal(first.body.online.openfoodfacts, 'ok');
    assert.ok(first.body.remote.some((f) => /Quinoa Puffs/.test(f.name)));

    // Two days on, Open Food Facts' answer is past its day but still kept;
    // with the upstreams down, last answer stands in.
    ageFoodSearchCache(2 * 24 * 3600_000);
    upstreamDown = true;
    try {
      const later = await search('quinoa', '&external=1');
      assert.equal(later.body.online.usda, 'cached');
      assert.equal(later.body.online.openfoodfacts, 'stale');
      assert.ok(later.body.remote.some((f) => /Quinoa Puffs/.test(f.name)));

      // Past a week, nothing stale is left to show.
      ageFoodSearchCache(8 * 24 * 3600_000);
      const gone = await search('quinoa', '&external=1');
      assert.equal(gone.body.online.openfoodfacts, 'unavailable');
    } finally {
      upstreamDown = false;
    }
  });
});

describe('portions', () => {
  it('reads portion lists in the forms people write them', () => {
    assert.deepEqual(parsePortions('1 katori=150; bowl:250'), [{ label: '1 katori', grams: 150 }, { label: '1 bowl', grams: 250 }]);
    assert.throws(() => parsePortions('1 katori=99999'), /weight/i);
    const dal = portionsFor({ name: 'Toor Dal (cooked)', serving_unit: '100g', category: 'protein', serving_size_g: 150, serving_label: '1 katori (150g)' });
    assert.ok(dal.some((p) => p.key === '1-katori' && p.qty === 1.5));
  });

  it('logs "2 rotis" by portion: the server works out grams and keeps the words', async () => {
    const roti = await libraryFood('Roti / Chapati (plain)');
    const portion = roti.portions.find((p) => /roti/.test(p.label));
    assert.ok(portion, JSON.stringify(roti.portions));
    const res = await call('POST', '/api/portal/diets/entries', { meal_type: 'lunch', food_id: roti.id, portion: portion.key, amount: 2 });
    assert.equal(res.status, 201);
    assert.equal(res.body.quantity, 0.8);
    assert.equal(res.body.calories, Math.round(roti.calories * 0.8));
    assert.equal(res.body.portion_label, '2 rotis (80g)');

    // A portion the food doesn't have is refused.
    const bad = await call('POST', '/api/portal/diets/entries', { meal_type: 'lunch', food_id: roti.id, portion: '1-bucket', amount: 1 });
    assert.equal(bad.status, 400);

    // Shown back in the day's log and in Recent with the same words.
    const foods = await call('GET', '/api/portal/diets/foods');
    assert.equal(foods.body.recent.find((r) => r.food_id === roti.id)?.portion_label, '2 rotis (80g)');
  });
});

describe('saved meals', () => {
  let meal;

  it('totals a meal from its foods, per serving', async () => {
    const dal = await libraryFood('Toor Dal (cooked)');
    const roti = await libraryFood('Roti / Chapati (plain)');
    const res = await call('POST', '/api/portal/diets/recipes', {
      name: 'Dal roti lunch',
      servings: 1,
      items: [
        { food_id: dal.id, portion: '1-katori', amount: 1 },
        { food_id: roti.id, portion: roti.portions.find((p) => /roti/.test(p.label)).key, amount: 2 },
      ],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    meal = res.body;
    assert.equal(meal.mine, true);
    assert.equal(meal.items.length, 2);
    assert.ok(Math.abs(meal.calories - (121 * 1.5 + 264 * 0.8)) <= 1, String(meal.calories));
    assert.ok(Math.abs(meal.protein_g - (6.8 * 1.5 + 7.8 * 0.8)) <= 0.2, String(meal.protein_g));
    assert.equal(meal.serving_unit, '1 serving (230g)');

    // The same name again is refused, not saved as a copy beside it.
    const twin = await call('POST', '/api/portal/diets/recipes', { name: 'dal roti lunch', items: [{ food_id: dal.id, quantity: 1 }] });
    assert.equal(twin.status, 409);
    // Another member may use the name; theirs is told apart for the shared library.
    const theirs = await call('POST', '/api/portal/diets/recipes', { name: 'Dal roti lunch', items: [{ food_id: dal.id, quantity: 1 }] }, { token: otherToken });
    assert.equal(theirs.status, 201);
    assert.equal(theirs.body.name, 'Dal roti lunch (mine)');

    // A nested meal is refused, and so is an empty one.
    assert.equal((await call('POST', '/api/portal/diets/recipes', { name: 'Meal of meals', items: [{ food_id: meal.id, quantity: 1 }] })).status, 400);
    assert.equal((await call('POST', '/api/portal/diets/recipes', { name: 'Nothing', items: [] })).status, 400);
  });

  it('logs the meal like any food, and keeps it private to its owner', async () => {
    const logged = await call('POST', '/api/portal/diets/entries', { meal_type: 'lunch', food_id: meal.id, quantity: 1 });
    assert.equal(logged.status, 201);
    assert.equal(logged.body.calories, meal.calories);
    assert.ok(names(await search('dal roti lunch', '&external=0')).includes('Dal roti lunch'));

    // Another member sees neither it in search, nor its id.
    assert.ok(!names(await search('dal roti lunch', '&external=0', otherToken)).includes('Dal roti lunch'));
    assert.equal((await call('POST', '/api/portal/diets/entries', { meal_type: 'lunch', food_id: meal.id }, { token: otherToken })).status, 404);
    assert.equal((await call('GET', `/api/portal/diets/recipes/${meal.id}`, undefined, { token: otherToken })).status, 404);
    // Nor do the staff food list and their search.
    const staffFoods = await call('GET', '/api/diets/foods?q=Dal roti lunch', undefined, { token: adminToken });
    assert.equal(staffFoods.body.items.length, 0);
  });

  it('shares a gym meal with every member, and follows a catalogue fix', async () => {
    const whey = (await call('GET', '/api/diets/foods?q=Whey Protein Isolate', undefined, { token: adminToken })).body.items[0];
    const milk = (await call('GET', '/api/diets/foods?q=Toned Milk', undefined, { token: adminToken })).body.items[0];
    assert.ok(whey && milk);
    const shake = await call('POST', '/api/diets/recipes', {
      name: 'Post-workout shake',
      items: [{ food_id: whey.id, quantity: 0.3 }, { food_id: milk.id, quantity: 2.5 }],
    }, { token: adminToken });
    assert.equal(shake.status, 201, JSON.stringify(shake.body));
    assert.equal(shake.body.mine, false);
    const seen = await call('GET', '/api/portal/diets/recipes', undefined, { token: otherToken });
    assert.ok(seen.body.items.some((m) => m.name === 'Post-workout shake'));

    // The platform corrects toned milk; the gym's meal is recomputed on sync.
    const catalogMilk = (await call('GET', `/api/platform/admin/catalog/foods?q=${encodeURIComponent(milk.name)}`, undefined, { token: ops, tenant: null })).body.items
      .find((f) => f.name === milk.name);
    const before = shake.body.calories;
    const patched = await call('PATCH', `/api/platform/admin/catalog/foods/${catalogMilk.id}`, { calories: catalogMilk.calories + 10, carbs_g: catalogMilk.carbs_g + 2.5 }, { token: ops, tenant: null });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const after = (await call('GET', `/api/portal/diets/recipes/${shake.body.id}`)).body;
    assert.equal(after.calories, before + 25);
  });

  it('lets the owner rename and delete it', async () => {
    const renamed = await call('PUT', `/api/portal/diets/recipes/${meal.id}`, { name: 'Weekday lunch', servings: 2, items: meal.items.map((i) => ({ food_id: i.food_id, quantity: i.quantity })) });
    assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
    assert.equal(renamed.body.name, 'Weekday lunch');
    assert.ok(Math.abs(renamed.body.calories - meal.calories / 2) <= 1);
    assert.equal((await call('DELETE', `/api/portal/diets/recipes/${meal.id}`, undefined, { token: otherToken })).status, 404);
    assert.equal((await call('DELETE', `/api/portal/diets/recipes/${meal.id}`)).status, 200);
    assert.equal((await call('GET', `/api/portal/diets/recipes/${meal.id}`)).status, 404);
  });
});

describe('reports on wrong foods', () => {
  it("reaches the gym's staff and, for a catalogue food, the platform team", async () => {
    const paneer = await libraryFood('Paneer');
    const first = await call('POST', `/api/portal/diets/foods/${paneer.id}/report`, { reason: 'calories', note: 'Amul pack says 296 kcal' });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    // A second report by the same member on the same food updates the first.
    const again = await call('POST', `/api/portal/diets/foods/${paneer.id}/report`, { reason: 'macros', note: 'Fat looks low' });
    assert.equal(again.status, 200);
    assert.equal((await call('POST', `/api/portal/diets/foods/${paneer.id}/report`, { reason: 'nonsense' })).status, 400);

    const staff = await call('GET', '/api/diets/food-reports', undefined, { token: adminToken });
    const mine = staff.body.items.filter((r) => r.food_id === paneer.id);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].reason, 'macros');
    assert.equal(mine[0].member_name, 'Asha');

    const inbox = await call('GET', '/api/platform/admin/catalog/foods/reports', undefined, { token: ops, tenant: null });
    const forwarded = inbox.body.items.find((r) => r.catalog_id === paneer.catalog_id);
    assert.ok(forwarded, 'forwarded to the operator');
    assert.equal(forwarded.tenant_slug, TENANT);
    const listed = await call('GET', '/api/platform/admin/catalog/foods?reported=yes', undefined, { token: ops, tenant: null });
    assert.ok(listed.body.items.some((f) => f.id === paneer.catalog_id && f.open_reports >= 1));

    // Both sides close their own copy.
    assert.equal((await call('PATCH', `/api/diets/food-reports/${mine[0].id}`, { status: 'resolved' }, { token: adminToken })).status, 200);
    assert.equal((await call('GET', '/api/diets/food-reports', undefined, { token: adminToken })).body.items.some((r) => r.id === mine[0].id), false);
    assert.equal((await call('PATCH', `/api/platform/admin/catalog/foods/reports/${forwarded.id}`, { status: 'dismissed' }, { token: ops, tenant: null })).status, 200);
    assert.equal((await call('PATCH', `/api/platform/admin/catalog/foods/reports/${forwarded.id}`, { status: 'maybe' }, { token: ops, tenant: null })).status, 400);
  });

  it('lets staff report a catalogue food too', async () => {
    const egg = (await call('GET', '/api/diets/foods?q=Whole Boiled Egg', undefined, { token: adminToken })).body.items[0];
    const res = await call('POST', `/api/diets/foods/${egg.id}/report`, { reason: 'serving' }, { token: adminToken });
    assert.equal(res.status, 201, JSON.stringify(res.body));
  });
});

describe('staff food library', () => {
  it('saves portions and other names on a custom food, warns on a mismatch and refuses the impossible', async () => {
    const created = await call('POST', '/api/diets/foods', {
      name: 'Gym Protein Ladoo', category: 'supplements', serving_unit: '100g', calories: 420, protein_g: 25, carbs_g: 45, fats_g: 15,
      portion_options: '1 ladoo=40', aliases: 'protein laddu, besan ladoo',
    }, { token: adminToken });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.ok(created.body.portions.some((p) => p.label === '1 ladoo (40g)'));
    assert.equal(created.body.warning, undefined);
    assert.ok(names(await search('laddu', '&external=0')).includes('Gym Protein Ladoo'));

    const off = await call('POST', '/api/diets/foods', { name: 'Mismatch Bar', serving_unit: '1 bar (40g)', calories: 300, protein_g: 5 }, { token: adminToken });
    assert.equal(off.status, 201);
    assert.ok(off.body.warning);

    const kj = await call('POST', '/api/diets/foods', { name: 'Kilojoule Oats', serving_unit: '100g', calories: 1630, protein_g: 13, carbs_g: 68, fats_g: 7 }, { token: adminToken });
    assert.equal(kj.status, 400);
  });

  it('corrected the starter foods: raw and cooked named, numbers fixed', async () => {
    const staff = (q) => call('GET', `/api/diets/foods?q=${encodeURIComponent(q)}`, undefined, { token: adminToken });
    assert.ok((await staff('Salmon')).body.items.some((f) => f.name === 'Salmon (raw)'));
    assert.ok(!(await staff('Salmon')).body.items.some((f) => f.name === 'Salmon'));
    for (const fix of STARTER_CORRECTIONS.filter((c) => c.now.calories !== undefined)) {
      const name = fix.now.name ?? fix.name;
      const row = (await staff(name)).body.items.find((f) => f.name === name);
      if (row) assert.equal(row.calories, fix.now.calories, name);
    }
  });
});
