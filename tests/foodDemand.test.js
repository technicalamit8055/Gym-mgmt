import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { memberToken as signInMember } from './helpers/memberAuth.js';

/**
 * The diet tracker and the store, joined up (src/foodDemand.js): what members
 * log, scan and search becomes demand for the gym owner's desk shelf, a
 * partner shop's heatmap and the operator's onboarding queue; and inside the
 * Diet tab a member is told when a pack is at the front desk or ten minutes
 * away from the gym's dark store.
 *
 * Open Food Facts and Razorpay's Orders API are local stubs.
 */

/** A valid GTIN: the digits given plus their check digit. */
const gtin = (digits) => {
  const sum = digits.split('').map(Number).reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return `${digits}${(10 - (sum % 10)) % 10}`;
};
const WHEY = gtin('890123456789');
const BAR = gtin('890555000111');
const UNKNOWN = gtin('890000000001');

const OFF = {
  [WHEY]: {
    product_name: 'Biozyme Performance Whey',
    brands: 'MuscleBlaze',
    quantity: '1 kg',
    serving_size: '33 g',
    serving_quantity: 33,
    categories_tags: ['en:dietary-supplements', 'en:protein-powders'],
    nutriments: { proteins_100g: 75.8, 'energy-kcal_100g': 393.9, carbohydrates_100g: 9.1, fat_100g: 6 },
  },
  [BAR]: {
    product_name: 'Protein Bar Chocolate Brownie',
    brands: 'Yogabar',
    quantity: '60 g',
    serving_size: '1 bar (60 g)',
    serving_quantity: 60,
    categories_tags: ['en:snacks', 'en:protein-bars'],
    nutriments: { proteins_100g: 33.3, 'energy-kcal_100g': 400, carbohydrates_100g: 40, fat_100g: 15, sugars_100g: 10 },
  },
};

const off = http.createServer((req, res) => {
  const code = /\/api\/v2\/product\/(\d+)\.json/.exec(req.url)?.[1];
  const product = OFF[code];
  res.writeHead(product ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(product ? { status: 1, code, product: { code, ...product } } : { status: 0, code }));
});
off.listen(0);
const rzp = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => (raw += chunk));
  req.on('end', () => {
    if (req.method === 'POST' && req.url === '/orders') {
      const body = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: `order_${crypto.randomBytes(4).toString('hex')}`, amount: body.amount, currency: body.currency }));
    }
    res.writeHead(404).end('{}');
  });
});
rzp.listen(0);
await Promise.all([off, rzp].map((s) => new Promise((resolve) => (s.listening ? resolve() : s.once('listening', resolve)))));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-food-demand-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.BACKUP_INTERVAL_HOURS = '0';
process.env.AUTH_SECRET = 'test-secret';
process.env.PLATFORM_ADMIN_EMAIL = 'ops@gymbook.test';
process.env.PLATFORM_ADMIN_PASSWORD = 'operator-pass-123';
process.env.FOOD_DB_URL = `http://127.0.0.1:${off.address().port}`;
process.env.FOOD_SEARCH_ONLINE = 'false';
process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
process.env.RAZORPAY_KEY_SECRET = 'rzp-test-secret';
process.env.RAZORPAY_API_BASE = `http://127.0.0.1:${rzp.address().port}`;
process.env.MAIL_TRANSPORT = 'memory';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');
const { packGrams } = await import('../src/foodBarcode.js');
const { similarity, packagedIntent } = await import('../src/foodDemand.js');
const { isHousehold, stockGroupOf } = await import('../src/foodStock.js');

let base;
let server;
let ops;
let shop;
let seller;
const gyms = { ironworks: { name: 'Iron Works', members: [] }, pulse: { name: 'Pulse Fitness', members: [] } };

const call = async (method, urlPath, body, { token, tenant = 'ironworks' } = {}) => {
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
const opsCall = (method, urlPath, body) => call(method, `/api/platform/admin${urlPath}`, body, { token: ops, tenant: null });
const shopCall = (method, urlPath, body) => call(method, `/api/seller${urlPath}`, body, { token: shop, tenant: null });
const hub = (method, urlPath, body, gym = 'ironworks') => call(method, `/api/store-hub${urlPath}`, body, { token: gyms[gym].staff, tenant: gym });
const asMember = (gym, i) => (method, urlPath, body) => call(method, `/api/portal${urlPath}`, body, { token: gyms[gym].members[i], tenant: gym });

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const sign = (orderId, paymentId) => crypto.createHmac('sha256', 'rzp-test-secret').update(`${orderId}|${paymentId}`).digest('hex');

let wheyFood;
let barFood;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  ops = (await call('POST', '/api/platform/admin/login', { email: 'ops@gymbook.test', password: 'operator-pass-123' }, { tenant: null })).body.token;

  const roster = { ironworks: ['Asha', 'Bilal', 'Chitra', 'Dev'], pulse: ['Esha'] };
  for (const [slug, gym] of Object.entries(gyms)) {
    const email = `owner@${slug}.test`;
    const signup = await call(
      'POST',
      '/api/platform/signup',
      { slug, gym_name: gym.name, admin_name: 'Owner', admin_email: email, admin_password: 'ownerpass123' },
      { tenant: null },
    );
    assert.equal(signup.status, 201, JSON.stringify(signup.body));
    gym.staff = (await call('POST', '/api/auth/login', { email, password: 'ownerpass123' }, { tenant: slug })).body.token;
    assert.equal((await call('PATCH', '/api/platform/tenant', { city: 'Mumbai' }, { token: gym.staff, tenant: slug })).status, 200);
    // The tracker free for every member, as gyms that bundle coaching set it.
    assert.equal((await call('PUT', '/api/fitness-addons/settings', { enabled: false }, { token: gym.staff, tenant: slug })).status, 200);
    for (const [i, first] of roster[slug].entries()) {
      const member = await call('POST', '/api/members', { first_name: first, phone: `99900011${10 + i}` }, { token: gym.staff, tenant: slug });
      assert.equal(member.status, 201, JSON.stringify(member.body));
      gym.members.push(await signInMember(call, { staffToken: gym.staff, memberId: member.body.id, tenant: slug }));
    }
  }

  // The operator's own dark store, serving both gyms, with 10-minute express.
  const created = await opsCall('POST', '/sellers', {
    name: 'QuickFit Dark Store',
    owner_name: 'Ravi',
    email: 'ravi@quickfit.test',
    phone: '9820011111',
    city: 'Mumbai',
    area: 'Bandra',
    owned: true,
    express_enabled: true,
    express_eta_minutes: 10,
    express_fee: 20,
    express_pincodes: '400050, 400051 x 12',
    gyms: ['ironworks', 'pulse'],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  seller = created.body.seller;
  shop = (await shopCall('POST', '/login', { email: 'ravi@quickfit.test', password: created.body.password })).body.token;
});

after(() => {
  server?.close();
  off.close();
  rzp.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('the pieces', () => {
  it('reads a pack size off a label', () => {
    assert.equal(packGrams('1 kg'), 1000);
    assert.equal(packGrams('500g'), 500);
    assert.equal(packGrams('2 x 200ml'), 400);
    assert.equal(packGrams('1,5 L'), 1500);
    assert.equal(packGrams('4.4 lbs'), 1996);
    assert.equal(packGrams('Chocolate'), null);
  });

  it('tells the same pack apart from a different brand’s', () => {
    assert.equal(similarity('MuscleBlaze Biozyme Performance Whey', 'MuscleBlaze Biozyme'), 1);
    assert.equal(similarity('Amul Whey Protein', 'Protein'), 1);
    assert.equal(similarity('Peanut Butter Crunchy', 'Whey Protein'), 0);
    assert.equal(packagedIntent('pintola peanut butter'), true);
    assert.equal(packagedIntent('boiled egg'), false);
  });

  it('tracks everything members eat but kitchen staples, variants as one item', () => {
    for (const food of ['Boiled Egg', 'Egg White', 'Masala Omelette', 'Egg Curry']) assert.equal(stockGroupOf(food)?.key, 'eggs', food);
    for (const food of ['Full Fat Milk', 'Skimmed Milk', 'Toned Milk (Amul)']) assert.equal(stockGroupOf(food)?.key, 'milk', food);
    assert.equal(stockGroupOf('Buttermilk')?.key, 'buttermilk');
    assert.equal(stockGroupOf('Skimmed Milk Powder'), null);
    assert.equal(stockGroupOf('Egg Noodles (cooked)'), null);
    for (const staple of ['White Rice (cooked)', 'Roti / Chapati', 'Toor Dal (cooked)', 'Garam Masala', 'Mustard Oil', 'Ghee', 'Sugar (white)', 'Onion', 'Aloo Gobi Sabzi']) {
      assert.equal(isHousehold(staple), true, staple);
    }
    for (const food of ['Boiled Egg', 'Paneer', 'Peanut Butter', 'Almond Butter', 'Rice Cakes (puffed brown rice)', 'Banana', 'Almonds', 'Whey Protein', 'Green Tea', 'Chicken Curry']) {
      assert.equal(isHousehold(food), false, food);
    }
  });

  it('keeps the express settings tidy on the shop', () => {
    assert.equal(seller.express_enabled, true);
    assert.equal(seller.express_pincodes, '400050, 400051');
    assert.deepEqual(seller.express, { eta_minutes: 10, eta: 'Delivery in 10 mins', fee: 20, pincodes: ['400050', '400051'], seller_name: 'QuickFit Dark Store' });
  });
});

describe('what members track becomes demand', () => {
  it('records scans (found or not) and searches, one per typed search', async () => {
    for (const i of [0, 1, 2, 3]) {
      const member = asMember('ironworks', i);
      const whey = await member('GET', `/diets/barcode/${WHEY}`);
      assert.equal(whey.status, 200, JSON.stringify(whey.body));
      assert.equal(whey.body.found, true);
      wheyFood = whey.body.food;
      assert.equal((await member('POST', '/diets/entries', { meal_type: 'post_workout', food_id: wheyFood.id, quantity: 0.33 })).status, 201);
      if (i < 3) {
        const bar = await member('GET', `/diets/barcode/${BAR}`);
        barFood = bar.body.food;
        assert.equal((await member('POST', '/diets/entries', { meal_type: 'snack', food_id: barFood.id, quantity: 0.6 })).status, 201);
        assert.equal((await member('GET', `/diets/barcode/${UNKNOWN}`)).body.found, false);
      }
    }
    // The one member at Pulse logs the same whey.
    const esha = asMember('pulse', 0);
    const pulseWhey = (await esha('GET', `/diets/barcode/${WHEY}`)).body.food;
    await esha('POST', '/diets/entries', { meal_type: 'breakfast', food_id: pulseWhey.id, quantity: 0.33 });

    // The pack's whole weight came off the label.
    assert.equal(wheyFood.pack_size_g, 1000);
    assert.equal(barFood.pack_size_g, 60);

    // Typing "pin", "pinto", "pintola peanut butter" is one search.
    const asha = asMember('ironworks', 0);
    for (const q of ['pin', 'pinto', 'pintola peanut butter']) assert.equal((await asha('GET', `/diets/food-search?q=${encodeURIComponent(q)}`)).status, 200);
    for (const i of [1, 2]) await asMember('ironworks', i)('GET', '/diets/food-search?q=pintola%20peanut%20butter');
    await asha('GET', '/diets/food-search?q=boiled%20egg');
  });

  it('shows the gym owner what to stock, with what it is worth', async () => {
    const res = await hub('GET', '/demand');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { shelf } = res.body;
    const names = shelf.items.map((i) => i.name);
    assert.deepEqual(names.slice(0, 2), ['MuscleBlaze Biozyme Performance Whey', 'Yogabar Protein Bar Chocolate Brownie']);
    const whey = shelf.items[0];
    assert.equal(whey.members, 4);
    assert.equal(whey.logs, 4);
    assert.equal(whey.scans, 4);
    assert.equal(whey.pack_label, '1 kg');
    // Nobody lists it yet, so there is no MRP to price the margin from.
    assert.equal(whey.mrp, null);
    assert.equal(whey.est_margin_month, null);
    // A pack scanned three times that no database knows is still demand.
    assert.ok(shelf.items.some((i) => i.barcode === UNKNOWN && i.name === null && i.scans === 3));
    assert.equal(shelf.headline.members, 4, 'four people, however many of the packs each logs');
    assert.deepEqual(shelf.assumptions, { capture_pct: 50, margin_pct: 20 });
  });

  it('stocks a recommended pack on the desk shelf in one step', async () => {
    const bar = (await hub('GET', '/demand')).body.shelf.items.find((i) => i.barcode === BAR);
    assert.equal((await hub('POST', '/demand/stock', { key: bar.key })).status, 400, 'no price known, none given');
    const res = await hub('POST', '/demand/stock', { key: bar.key, price: 120, stock_quantity: 10 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.barcode, BAR);
    assert.equal(res.body.price, 120);
    assert.equal(res.body.stock_quantity, 10);
    assert.match(res.body.name, /Yogabar/);
    assert.equal(res.body.category, 'snacks');
    gyms.ironworks.barProduct = res.body;

    const after = (await hub('GET', '/demand')).body.shelf.items;
    assert.ok(!after.some((i) => i.barcode === BAR), 'stocked packs leave the list');
    // Its demand is still there, but it is on the shelf now.
    assert.equal((await hub('POST', '/demand/stock', { key: bar.key, price: 120 })).status, 409);
  });

  it('counts milk and eggs too, however they are cooked, but not rice', async () => {
    const asha = asMember('ironworks', 0);
    const find = async (q) => (await asha('GET', `/diets/foods?q=${encodeURIComponent(q)}`)).body.items.find((f) => f.name === q);
    const egg = await find('Whole Egg');
    const white = await find('Egg White');
    const milk = await find('Full Fat Milk');
    const rice = await find('White Rice (cooked)');
    assert.ok(egg && white && milk && rice);
    for (const i of [0, 1, 2, 3]) {
      const member = asMember('ironworks', i);
      await member('POST', '/diets/entries', { meal_type: 'lunch', food_id: rice.id, quantity: 2 });
      await member('POST', '/diets/entries', { meal_type: 'breakfast', food_id: i === 2 ? white.id : egg.id, quantity: 3 });
      if (i < 2) await member('POST', '/diets/entries', { meal_type: 'breakfast', food_id: milk.id, quantity: 1 });
    }
    const { items } = (await hub('GET', '/demand')).body.shelf;
    const eggs = items.find((i) => i.key === 'item:eggs');
    assert.equal(eggs.name, 'Eggs');
    assert.equal(eggs.members, 4, 'whole eggs and egg whites are one item');
    assert.equal(eggs.logs, 4);
    assert.equal(eggs.pack_label, '300 g');
    assert.equal(items.find((i) => i.key === 'item:milk')?.members, 2);
    assert.ok(!items.some((i) => /rice/i.test(i.name ?? '')), 'rice is a kitchen staple');

    // Stocked at the desk, the Diet tab says so for any egg food.
    const stocked = await hub('POST', '/demand/stock', { key: 'item:eggs', price: 45, stock_quantity: 5 });
    assert.equal(stocked.status, 201, JSON.stringify(stocked.body));
    assert.equal(stocked.body.name, 'Eggs');
    assert.ok(!(await hub('GET', '/demand')).body.shelf.items.some((i) => i.key === 'item:eggs'));
    const match = (await asha('GET', `/diets/shop-match?food_id=${white.id}`)).body.match;
    assert.equal(match.desk.product_id, stocked.body.id);
    assert.deepEqual((await asha('GET', `/diets/shop-match?food_id=${rice.id}`)).body, { match: null });
    assert.equal((await hub('DELETE', `/products/${stocked.body.id}`)).status < 300, true);
  });
});

describe('the front desk, from the Diet tab', () => {
  it('says a pack is at the desk, and holds one for the member', async () => {
    const asha = asMember('ironworks', 0);
    const match = await asha('GET', `/diets/shop-match?food_id=${barFood.id}&context=detail`);
    assert.equal(match.status, 200, JSON.stringify(match.body));
    assert.equal(match.body.match.desk.product_id, gyms.ironworks.barProduct.id);
    assert.equal(match.body.match.desk.available, 10);
    assert.equal(match.body.match.store, null, 'the store is not open yet');

    // Nothing at the desk or in the store is this food.
    const foods = (await asha('GET', '/diets/foods')).body.items;
    const generic = foods.find((f) => !f.barcode && !f.brand);
    assert.deepEqual((await asha('GET', `/diets/shop-match?food_id=${generic.id}`)).body, { match: null });

    const hold = await asha('POST', '/store/desk-holds', { product_id: gyms.ironworks.barProduct.id, quantity: 2 });
    assert.equal(hold.status, 201, JSON.stringify(hold.body));
    assert.equal((await asha('POST', '/store/desk-holds', { product_id: gyms.ironworks.barProduct.id })).status, 200, 'asking again is the same hold');
    assert.equal((await asha('GET', `/diets/shop-match?food_id=${barFood.id}`)).body.match.desk.hold_id, hold.body.hold.id);
    // Another member is offered what is left.
    const bilal = asMember('ironworks', 1);
    assert.equal((await bilal('GET', `/diets/shop-match?food_id=${barFood.id}`)).body.match.desk.available, 8);

    // The desk sees it, and hears about it.
    const holds = await hub('GET', '/holds');
    assert.equal(holds.body.items.length, 1);
    assert.equal(holds.body.items[0].first_name, 'Asha');
    const bell = await call('GET', '/api/staff-alerts', null, { token: gyms.ironworks.staff });
    assert.ok(bell.body.items.some((a) => a.kind === 'desk_hold' && /Keep 2 ×/.test(a.title)), JSON.stringify(bell.body));

    // Collecting rings it up as a sale to her.
    const collected = await hub('POST', `/holds/${hold.body.hold.id}/collect`, { method: 'upi' });
    assert.equal(collected.status, 201, JSON.stringify(collected.body));
    assert.equal(collected.body.sale.quantity, 2);
    assert.equal(collected.body.sale.total, 240);
    assert.equal(collected.body.product.stock_quantity, 8);
    assert.equal((await hub('GET', '/holds')).body.items.length, 0);
    assert.equal((await hub('POST', `/holds/${hold.body.hold.id}/collect`, {})).status, 404);
  });

  it('works out when the desk shelf runs out, and what to order', async () => {
    await hub('POST', '/sales', { product_id: gyms.ironworks.barProduct.id, quantity: 5 });
    const restock = (await hub('GET', '/demand')).body.restock;
    const bar = restock.find((r) => r.product_id === gyms.ironworks.barProduct.id);
    // 10 stocked, 2 collected, 5 sold: 7 this week is 1 a day, and 3 left.
    assert.equal(bar.sold_7d, 7);
    assert.equal(bar.available, 3);
    assert.equal(bar.days_left, 3);
    assert.equal(bar.status, 'soon');
    assert.equal(bar.reorder_qty, 14); // 3 days' delivery + 14 days' cover at 1 a day, less the 3 left
    assert.equal(bar.demand_members, 3);
  });
});

describe('partner shops and dark stores', () => {
  it('get a heatmap of their gyms’ demand against their own shelf, counts only', async () => {
    const listed = await shopCall('POST', '/products', {
      title: 'Biozyme Performance Whey',
      brand: 'MuscleBlaze',
      category: 'protein',
      mrp: 2600,
      price: 2000,
      nutrition_facts: { serving_size: '33 g', protein_g: 25 },
      variants: [{ flavor: 'Rich Chocolate', weight: '1 kg', barcode: WHEY }],
    });
    assert.equal(listed.status, 201, JSON.stringify(listed.body));
    gyms.wheyListing = listed.body;

    const map = await shopCall('GET', '/demand');
    assert.equal(map.status, 200, JSON.stringify(map.body));
    assert.deepEqual(map.body.gyms.map((g) => g.slug), ['ironworks', 'pulse']);
    const whey = map.body.items.find((i) => i.barcode === WHEY);
    assert.equal(whey.members, 5);
    assert.equal(whey.shelf.status, 'stocked');
    assert.deepEqual(whey.cells.ironworks, { members: 4, logs: 4, heat: 1 });
    // One member at Pulse: present, but not counted out loud.
    assert.deepEqual(whey.cells.pulse, { few: true, heat: 0.25 });
    const bar = map.body.items.find((i) => i.barcode === BAR);
    assert.equal(bar.shelf.status, 'missing');
    // Nothing ties a row to a member.
    assert.ok(!JSON.stringify(map.body).match(/Asha|Bilal|member_id/));
  });
});

describe('10-minute express', () => {
  it('pops up inside the Diet tab with the gym’s dark store promise', async () => {
    assert.equal((await opsCall('PUT', '/monetization', { store_status: 'live' })).status, 200);
    const asha = asMember('ironworks', 0);
    const match = (await asha('GET', `/diets/shop-match?barcode=${WHEY}&context=scan`)).body.match;
    assert.equal(match.store.product_id, gyms.wheyListing.id);
    assert.equal(match.store.variant_id, gyms.wheyListing.variants[0].id);
    assert.equal(match.store.price, 2000);
    assert.equal(match.store.express.eta_minutes, 10);
    assert.equal(match.store.seller_name, 'QuickFit Dark Store');
    assert.equal(match.desk, null);

    // A search for the brand finds it too.
    const searched = (await asha('GET', '/diets/shop-match?q=biozyme&context=search')).body.match;
    assert.equal(searched.store.product_id, gyms.wheyListing.id);

    const store = await asha('GET', '/store');
    assert.equal(store.body.delivery.express.eta_minutes, 10);
  });

  it('only pops up after a log for something the member keeps logging', async () => {
    const asha = asMember('ironworks', 0);
    assert.deepEqual((await asha('GET', `/diets/shop-match?food_id=${wheyFood.id}&context=log`)).body, { match: null });
    for (const n of [1, 2]) {
      await asha('POST', '/diets/entries', { meal_type: 'post_workout', food_id: wheyFood.id, quantity: 0.33, log_date: daysAgo(n) });
    }
    const match = (await asha('GET', `/diets/shop-match?food_id=${wheyFood.id}&context=log`)).body.match;
    assert.equal(match.supply.recurring, true);
    assert.equal(match.supply.logs_14d, 3);
    // No purchase on record: how long a 1 kg tub lasts at 99 g a fortnight.
    assert.equal(match.supply.lasts_days, Math.round(1000 / (99 / 14)));
  });

  it('checks out in 10 minutes, for a fee that is the shop’s, near the gym only', async () => {
    const asha = asMember('ironworks', 0);
    const items = [{ product_id: gyms.wheyListing.id, variant_id: gyms.wheyListing.variants[0].id, quantity: 1 }];
    const shipping = { name: 'Asha', phone: '9990001110', address: '12 Linking Road, Bandra', city: 'Mumbai', pincode: '400050' };
    const far = await asha('POST', '/store/checkout', { method: 'express', items, shipping: { ...shipping, pincode: '400001' } });
    assert.equal(far.status, 400);
    assert.match(far.body.error ?? far.body.message ?? '', /10 minutes only near the gym/);

    const res = await asha('POST', '/store/checkout', { method: 'express', items, shipping });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const order = res.body.order;
    assert.equal(order.express, 1);
    assert.equal(order.fulfillment_method, 'delivery');
    assert.equal(order.subtotal, 2000);
    assert.equal(order.express_fee, 20);
    assert.equal(order.total_amount, 2020);
    assert.equal(res.body.checkout.amount, 2020 * 100);
    // The operator's own store: no fee, no gym cut — and the rider's fee is its own.
    assert.equal(order.seller_amount, 2020);

    const paid = await asha('POST', '/store/verify', {
      razorpay_order_id: res.body.checkout.order_id,
      razorpay_payment_id: 'pay_express_1',
      razorpay_signature: sign(res.body.checkout.order_id, 'pay_express_1'),
    });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    assert.ok(paid.body.order.promised_by, 'the clock starts when she pays');
    const minutes = (Date.parse(`${paid.body.order.promised_by}Z`) - Date.parse(`${paid.body.order.paid_at}Z`)) / 60000;
    assert.equal(minutes, 10);

    const orders = await shopCall('GET', '/orders');
    assert.equal(orders.body.items[0].express, 1);

    // Now the app knows the tub she bought, and how much of it she has used.
    const supply = (await asha('GET', `/diets/shop-match?food_id=${wheyFood.id}&context=detail`)).body.match.supply;
    assert.equal(supply.bought_from, 'store');
    assert.equal(supply.pct_used, 3); // today's 33 g of 1000 g
    assert.equal(supply.days_left, Math.round((1000 - 33) / (99 / 14)));
  });

  it('can be paused by the shop, and is then not offered', async () => {
    assert.equal((await shopCall('PATCH', '/me', { express_paused: true })).status, 200);
    const asha = asMember('ironworks', 0);
    assert.equal((await asha('GET', '/store')).body.delivery.express, null);
    assert.equal((await asha('GET', `/diets/shop-match?barcode=${WHEY}`)).body.match.store.express, null);
    const items = [{ product_id: gyms.wheyListing.id, variant_id: gyms.wheyListing.variants[0].id, quantity: 1 }];
    const shipping = { name: 'Asha', phone: '9990001110', address: '12 Linking Road, Bandra', city: 'Mumbai', pincode: '400050' };
    assert.equal((await asha('POST', '/store/checkout', { method: 'express', items, shipping })).status, 400);
    assert.equal((await asha('POST', '/store/checkout', { method: 'delivery', items, shipping })).status, 201);
    assert.equal((await shopCall('PATCH', '/me', { express_paused: false })).status, 200);
  });

  it('suggests packs that close today’s protein gap, the desk first', async () => {
    const bilal = asMember('ironworks', 1);
    const picks = (await bilal('GET', '/diets/gap-picks?protein_left=40')).body.picks;
    assert.deepEqual(picks.map((p) => p.channel), ['desk', 'express']);
    assert.equal(picks[0].desk_product_id, gyms.ironworks.barProduct.id);
    assert.equal(picks[0].protein_g, 20); // 33.3 g per 100 g × a 60 g bar
    assert.equal(picks[1].protein_g, 25);
    assert.deepEqual((await bilal('GET', '/diets/gap-picks?protein_left=5')).body.picks, []);
  });
});

describe('the operator’s onboarding queue', () => {
  it('ranks packs and searches nobody sells yet, across every gym', async () => {
    const res = await opsCall('GET', '/store/demand?refresh=1');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const { items, queries, cities } = res.body;
    const bar = items.find((i) => i.barcode === BAR);
    const unknown = items.find((i) => i.barcode === UNKNOWN);
    const whey = items.find((i) => i.barcode === WHEY);
    assert.equal(bar.status, 'missing');
    assert.equal(unknown.status, 'missing');
    assert.equal(unknown.found, false);
    assert.equal(whey.status, 'shop_only', 'only the dark store lists it, not the central catalogue');
    assert.equal(whey.gyms, 2);
    assert.deepEqual(whey.cities, ['Mumbai']);
    assert.ok(items.indexOf(whey) > items.indexOf(bar), 'unlisted packs first');

    const pintola = queries.find((q) => q.query === 'pintola peanut butter');
    assert.equal(pintola.members, 3);
    assert.ok(!queries.some((q) => q.query === 'boiled egg'), 'counted as eggs, the stock item');
    assert.equal(queries.find((q) => q.query === 'eggs')?.members, 1);
    assert.ok(!queries.some((q) => q.query === 'pin' || q.query === 'pinto'), 'typing is one search');
    assert.equal(cities[0].city, 'Mumbai');

    // Not for gyms or shops.
    assert.equal((await call('GET', '/api/platform/admin/store/demand', null, { token: gyms.ironworks.staff })).status, 403);
    assert.equal((await call('GET', '/api/platform/admin/store/demand', null, { token: shop, tenant: null })).status, 403);
  });
});
