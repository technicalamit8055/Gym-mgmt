/**
 * Drives the real GymBook app for agents: a throwaway server with seeded
 * data, then API calls and headless-Edge screenshots as any of the roles.
 *
 *   node .claude/skills/run-gymbook/driver.mjs serve            # keep running (background it)
 *   node .claude/skills/run-gymbook/driver.mjs shot <role> <route> <out.png> [--wait <text|css>] [--mobile] [--full]
 *   node .claude/skills/run-gymbook/driver.mjs api <role> <METHOD> <url> [json]
 *   node .claude/skills/run-gymbook/driver.mjs stop
 *
 * Roles: owner (gym staff admin), trainer (Dinesh, trainer app), member (Asha, member app), seller
 * (QuickFit dark store), operator (platform admin), anon (no session).
 * Everything lives in <os tmp>/gymbook-run: databases, session.json, server.log.
 * Run from the repo root.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const repo = process.cwd();
const work = path.join(os.tmpdir(), 'gymbook-run');
const sessionFile = path.join(work, 'session.json');
const PORT = Number(process.env.RUN_PORT || 3199);
let base = `http://localhost:${PORT}`; // later commands take it from session.json
// Git Bash (MSYS) rewrites any argument starting with "/" into a Windows path
// ("/api/x" → "C:/Program Files/Git/api/x"). Undo that, and accept routes
// written without the leading slash too.
const unmangle = (a) => {
  const m = /^[A-Za-z]:\/.*?\/Git(\/.*)$/.exec(a);
  return m ? m[1] : a;
};
// MSYS also turns "/g/ironworks/#/x" into "G:/ironworks/#/x" (a one-letter
// first segment reads as a drive). Routes are never Windows paths: map back.
const asRoute = (a) => {
  const drive = /^([A-Za-z]):\/(.*)$/.exec(a);
  if (drive) return `/${drive[1].toLowerCase()}/${drive[2]}`;
  return /^(https?:|\/)/.test(a) ? a : `/${a}`;
};
const [cmd, ...args] = process.argv.slice(2).map(unmangle);

const readSession = () => {
  try { return JSON.parse(fs.readFileSync(sessionFile, 'utf8')); } catch { return null; }
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/* GTINs the Open Food Facts stub knows; anything else is "not found". */
const gtin = (digits) => {
  const sum = digits.split('').map(Number).reverse().reduce((acc, d, i) => acc + d * (i % 2 === 0 ? 3 : 1), 0);
  return `${digits}${(10 - (sum % 10)) % 10}`;
};
const WHEY = gtin('890123456789');
const BAR = gtin('890555000111');
const PB = gtin('890777000222');
const OFF = {
  [WHEY]: { product_name: 'Biozyme Performance Whey', brands: 'MuscleBlaze', quantity: '1 kg', serving_size: '33 g', serving_quantity: 33,
    categories_tags: ['en:protein-powders'], nutriments: { proteins_100g: 75.8, 'energy-kcal_100g': 393.9, carbohydrates_100g: 9.1, fat_100g: 6 } },
  [BAR]: { product_name: 'Protein Bar Chocolate Brownie', brands: 'Yogabar', quantity: '60 g', serving_size: '1 bar (60 g)', serving_quantity: 60,
    categories_tags: ['en:protein-bars'], nutriments: { proteins_100g: 33.3, 'energy-kcal_100g': 400, carbohydrates_100g: 40, fat_100g: 15 } },
  [PB]: { product_name: 'Peanut Butter Crunchy', brands: 'Pintola', quantity: '1 kg', serving_size: '32 g', serving_quantity: 32,
    categories_tags: ['en:peanut-butters'], nutriments: { proteins_100g: 30, 'energy-kcal_100g': 620, carbohydrates_100g: 20, fat_100g: 50 } },
};

async function call(method, url, body, { token, tenant = 'ironworks', loose = false } = {}) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch {}
  if (res.status >= 400 && !loose) throw new Error(`${method} ${url} → ${res.status} ${text.slice(0, 300)}`);
  return { status: res.status, body: parsed };
}

/* ── serve: stubs + server in this process, seed, write session.json ── */
async function serve() {
  const old = readSession();
  if (old?.pid && old.pid !== process.pid && alive(old.pid)) {
    console.log(`already running (pid ${old.pid}) at ${old.base} — run "stop" first`);
    process.exit(1);
  }
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(path.join(work, 'data'), { recursive: true });

  const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(s)); });
  const off = await listen((req, res) => {
    const code = /\/api\/v2\/product\/(\d+)\.json/.exec(req.url)?.[1];
    const product = OFF[code];
    res.writeHead(product ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(product ? { status: 1, code, product: { code, ...product } } : { status: 0, code }));
  });
  const rzp = await listen((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: `order_${crypto.randomBytes(4).toString('hex')}`, amount: JSON.parse(raw || '{}').amount, currency: 'INR' }));
    });
  });

  const data = path.join(work, 'data');
  Object.assign(process.env, {
    PORT: String(PORT),
    NODE_ENV: 'development',
    DB_FILE: path.join(data, 'default.db'),
    PLATFORM_DB_FILE: path.join(data, 'platform.db'),
    TENANTS_DIR: path.join(data, 'tenants'),
    BACKUP_INTERVAL_HOURS: '0',
    AUTH_SECRET: 'run-secret',
    PLATFORM_ADMIN_EMAIL: 'ops@gymbook.test',
    PLATFORM_ADMIN_PASSWORD: 'operator-pass-123',
    FOOD_DB_URL: `http://127.0.0.1:${off.address().port}`,
    FOOD_SEARCH_ONLINE: 'false',
    RAZORPAY_KEY_ID: 'rzp_test_key',
    RAZORPAY_KEY_SECRET: 'rzp-test-secret',
    RAZORPAY_API_BASE: `http://127.0.0.1:${rzp.address().port}`,
    MAIL_TRANSPORT: 'memory',
  });
  // Importing server.js starts listening on PORT. Same process, so killing
  // this one process stops the stubs and the server together.
  const log = fs.createWriteStream(path.join(work, 'server.log'));
  for (const stream of ['log', 'warn', 'error']) {
    const orig = console[stream].bind(console);
    console[stream] = (...a) => { log.write(`${a.join(' ')}\n`); if (stream !== 'log') orig(...a); };
  }
  await import(pathToFileURL(path.join(repo, 'src', 'server.js')).href);
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(base)).status < 500) break; } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  const say = (...a) => process.stdout.write(`${a.join(' ')}\n`);

  const ops = (await call('POST', '/api/platform/admin/login', { email: 'ops@gymbook.test', password: 'operator-pass-123' }, { tenant: null })).body.token;
  const opsCall = (m, u, b) => call(m, `/api/platform/admin${u}`, b, { token: ops, tenant: null });
  await call('POST', '/api/platform/signup', { slug: 'ironworks', gym_name: 'Iron Works', admin_name: 'Owner', admin_email: 'owner@iron.test', admin_password: 'ownerpass123' }, { tenant: null });
  const staffLogin = (await call('POST', '/api/auth/login', { email: 'owner@iron.test', password: 'ownerpass123' })).body;
  const staff = staffLogin.token;
  await call('PATCH', '/api/platform/tenant', { city: 'Mumbai', pincode: '400050' }, { token: staff });
  // The fitness add-on paywall (402) otherwise blocks the member Diet routes.
  await call('PUT', '/api/fitness-addons/settings', { enabled: false }, { token: staff });

  const members = [];
  for (const [i, first] of ['Asha', 'Bilal', 'Chitra', 'Dev', 'Esha'].entries()) {
    const m = (await call('POST', '/api/members', { first_name: first, last_name: 'K', phone: `99900011${10 + i}`, address: '12 Linking Road, Bandra' }, { token: staff })).body;
    const issued = (await call('POST', `/api/members/${m.id}/app-login`, { deliver: 'show' }, { token: staff })).body;
    // First login is with a temporary password that must be changed.
    const temp = (await call('POST', '/api/portal/login', { identifier: issued.member.code, password: issued.password })).body;
    await call('POST', '/api/portal/password', { current_password: issued.password, new_password: 'member-pass-123' }, { token: temp.token });
    members.push({ ...(await call('POST', '/api/portal/login', { identifier: issued.member.code, password: 'member-pass-123' })).body, code: issued.member.code });
  }
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  // Asha has been through the guided diet setup, so it does not cover her
  // screens; Bilal (role 'fresh') has not, for shooting the setup itself.
  await call('PUT', '/api/portal/nutrition', { sex: 'female', birth_date: '1996-05-14', height_cm: 163, weight_kg: 61, goal: 'lose', goal_weight_kg: 56, target_calories: 1750, target_protein_g: 120, target_carbs_g: 190, target_fats_g: 55, target_water_ml: 2500 }, { token: members[0].token });
  for (const [i, m] of members.entries()) {
    const as = (meth, u, b) => call(meth, `/api/portal${u}`, b, { token: m.token });
    const whey = (await as('GET', `/diets/barcode/${WHEY}`)).body.food;
    for (const d of [0, 1, 2, 3]) await as('POST', '/diets/entries', { meal_type: 'post_workout', food_id: whey.id, quantity: 0.33, log_date: daysAgo(d) });
    if (i < 4) {
      const bar = (await as('GET', `/diets/barcode/${BAR}`)).body.food;
      await as('POST', '/diets/entries', { meal_type: 'snack', food_id: bar.id, quantity: 0.6 });
    }
    if (i < 3) {
      const pb = (await as('GET', `/diets/barcode/${PB}`)).body.food;
      await as('POST', '/diets/entries', { meal_type: 'breakfast', food_id: pb.id, quantity: 0.32 });
      await as('GET', '/diets/food-search?q=optimum%20nutrition%20gold%20whey');
    }
  }

  // A trainer (Dinesh) with four clients, for the trainer app (#/trainer):
  // memberships for three, Asha and Dev checked in, Asha mid-workout, a
  // logged session with PRs, weigh-ins, a class today with bookings, and
  // Esha left without a plan or membership so "Needs attention" has rows.
  await call('POST', '/api/staff', { name: 'Dinesh Rao', email: 'dinesh@iron.test', password: 'trainerpass123', role: 'trainer' }, { token: staff });
  const trainerLogin = (await call('POST', '/api/auth/login', { email: 'dinesh@iron.test', password: 'trainerpass123' })).body;
  const trainer = trainerLogin.token;
  const monthly = (await call('POST', '/api/plans', { name: 'Monthly Unlimited', price: 1500, duration_days: 30 }, { token: staff })).body;
  const ids = [];
  for (const m of members) ids.push((await call('GET', `/api/members?q=${m.code}`, null, { token: staff })).body.items[0].id);
  for (const id of [ids[0], ids[2], ids[3]]) await call('POST', '/api/subscriptions', { member_id: id, plan_id: monthly.id }, { token: staff });
  await call('POST', '/api/subscriptions', { member_id: ids[1], plan_id: monthly.id, start_date: daysAgo(26) }, { token: staff });
  const routine = (await call('GET', '/api/workouts/templates', null, { token: trainer })).body.items[0];
  for (const id of [ids[0], ids[2], ids[3]]) await call('POST', '/api/workouts/assign', { member_id: id, plan_id: routine.id, customise: true }, { token: trainer });
  await call('POST', `/api/trainer/clients/${ids[4]}`, {}, { token: trainer });
  await call('PATCH', `/api/members/${ids[0]}`, { health_notes: 'Mild lower-back pain — no heavy conventional deadlifts. Uses an inhaler (asthma).', date_of_birth: '1996-05-14', gender: 'female' }, { token: staff });
  for (const id of [ids[0], ids[3], ids[1]]) await call('POST', '/api/attendance/check-in', { member_id: id }, { token: staff });
  const asAsha = (meth, u, b) => call(meth, `/api/portal${u}`, b, { token: members[0].token });
  await asAsha('POST', '/workouts/logs', {
    workout_name: 'Push Day', duration_seconds: 3120,
    sets: [
      ...[40, 45, 47.5].map((w) => ({ exercise_name: 'Bench Press', muscle_group: 'chest', weight_kg: w, reps: 8 })),
      ...[20, 22.5, 22.5].map((w) => ({ exercise_name: 'Overhead Press', muscle_group: 'shoulders', weight_kg: w, reps: 10 })),
      ...[12, 12, 14].map((w) => ({ exercise_name: 'Incline Dumbbell Press', muscle_group: 'chest', weight_kg: w, reps: 12 })),
    ],
  });
  for (const [d, kg] of [[27, 62.4], [20, 61.9], [13, 61.5], [6, 61.0], [0, 60.6]]) await asAsha('POST', '/weight', { weight_kg: kg, log_date: daysAgo(d) });
  await asAsha('PUT', '/notifications/active-workout', { workout_name: 'Leg Day', started_at: Date.now() - 18 * 60000 });
  // The gym's own date, not this machine's or UTC's — near midnight they differ.
  const gymDay = (await call('GET', '/api/trainer/today', null, { token: trainer })).body.date;
  const spin = (await call('POST', '/api/classes', { name: 'Morning HIIT', weekday: new Date(`${gymDay}T00:00:00Z`).getUTCDay(), start_time: '07:00', duration_min: 45, capacity: 12, room: 'Studio A', trainer_id: trainerLogin.user.id }, { token: staff })).body;
  for (const id of ids.slice(0, 4)) await call('POST', '/api/bookings', { class_id: spin.id, member_id: id, class_date: gymDay }, { token: staff });

  const created = (await opsCall('POST', '/sellers', {
    name: 'QuickFit Dark Store', owner_name: 'Ravi', email: 'ravi@quickfit.test', phone: '9820011111', city: 'Mumbai', area: 'Bandra',
    owned: true, express_enabled: true, express_eta_minutes: 10, express_fee: 20, express_pincodes: '400050', gyms: ['ironworks'],
  })).body;
  const shop = (await call('POST', '/api/seller/login', { email: 'ravi@quickfit.test', password: created.password }, { tenant: null })).body.token;
  await call('POST', '/api/seller/products', {
    title: 'Biozyme Performance Whey', brand: 'MuscleBlaze', category: 'protein', mrp: 2600, price: 2099,
    nutrition_facts: { serving_size: '33 g', protein_g: 25 }, variants: [{ flavor: 'Rich Chocolate', weight: '1 kg', barcode: WHEY }],
  }, { token: shop, tenant: null });
  await opsCall('PUT', '/monetization', { store_status: 'live' });

  const shelf = (await call('GET', '/api/store-hub/demand', null, { token: staff })).body.shelf;
  const barKey = shelf.items.find((x) => x.barcode === BAR)?.key;
  if (barKey) {
    const product = (await call('POST', '/api/store-hub/demand/stock', { key: barKey, price: 120, stock_quantity: 4 }, { token: staff })).body;
    await call('POST', '/api/store-hub/sales', { product_id: product.id, quantity: 2 }, { token: staff });
  }

  const session = {
    pid: process.pid, base, work, tenant: 'ironworks', barcodes: { WHEY, BAR, PB },
    logins: {
      owner: 'owner@iron.test / ownerpass123 at /g/ironworks/',
      member: `${members[0].code} / member-pass-123 at /g/ironworks/#/portal`,
      seller: 'ravi@quickfit.test / (generated; use the token)',
      operator: 'ops@gymbook.test / operator-pass-123 at /#/platform',
    },
    roles: {
      owner: { token: staff, tenant: 'ironworks', storage: { 'gymbook.token.ironworks': staff, 'gymbook.user.ironworks': JSON.stringify(staffLogin.user) } },
      trainer: { token: trainer, tenant: 'ironworks', storage: { 'gymbook.token.ironworks': trainer, 'gymbook.user.ironworks': JSON.stringify(trainerLogin.user) } },
      member: { token: members[0].token, tenant: 'ironworks', storage: { 'gymbook.member.token.ironworks': members[0].token, 'gymbook.member.user.ironworks': JSON.stringify(members[0].member) } },
      fresh: { token: members[1].token, tenant: 'ironworks', storage: { 'gymbook.member.token.ironworks': members[1].token, 'gymbook.member.user.ironworks': JSON.stringify(members[1].member) } },
      seller: { token: shop, tenant: null, storage: { 'gymbook.seller.token': shop } },
      operator: { token: ops, tenant: null, storage: { 'gymbook.platform.token': ops } },
      anon: { token: null, tenant: null, storage: {} },
    },
    members: members.map((m) => ({ code: m.code, token: m.token, name: m.member?.first_name })),
  };
  fs.writeFileSync(sessionFile, JSON.stringify(session, null, 2));
  say(`ready ${base}  (session: ${sessionFile})`);
  const quit = () => { try { fs.rmSync(sessionFile, { force: true }); } catch {} process.exit(0); };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
}

function needSession() {
  const s = readSession();
  if (!s || !alive(s.pid)) {
    console.error('not running — start it with: node .claude/skills/run-gymbook/driver.mjs serve (in the background)');
    process.exit(2);
  }
  base = s.base;
  return s;
}

/* ── shot: open a route as a role in headless Edge and screenshot it ── */
async function shot() {
  const s = needSession();
  const [role, route, out, ...rest] = args;
  const roleInfo = s.roles[role];
  if (!roleInfo || !route || !out) {
    console.error('usage: shot <owner|member|fresh|seller|operator|anon> <route> <out.png> [--wait <text|css>] [--mobile] [--full] [--click <text>]');
    process.exit(2);
  }
  const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : null; };
  const require = createRequire(path.join(repo, 'package.json'));
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const mobile = rest.includes('--mobile');
  const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 } });
  await ctx.addInitScript((entries) => { for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v); }, roleInfo.storage);
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  let ok = true;
  try {
    await page.goto(route.startsWith("http") ? route : `${s.base}${asRoute(route)}`);
    const wait = flag('--wait');
    if (wait) {
      if (/^[.#[]/.test(wait)) await page.waitForSelector(wait, { timeout: 20000 });
      else await page.getByText(wait).first().waitFor({ timeout: 20000 });
    } else {
      await page.waitForLoadState('networkidle');
    }
    const click = flag('--click');
    if (click) { await page.getByText(click).first().click(); await page.waitForLoadState('networkidle'); }
    await page.waitForTimeout(600);
  } catch (err) {
    ok = false;
    problems.push(`DRIVER: ${err.message.split('\n')[0]}`);
  }
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  await page.screenshot({ path: out, fullPage: rest.includes('--full') });
  await browser.close();
  console.log(`${ok ? 'shot' : 'shot (after failure)'} ${path.resolve(out)}`);
  if (problems.length) console.log(problems.join('\n'));
  process.exit(ok ? 0 : 1);
}

/* ── api: call the API with a role's token and tenant ── */
async function api() {
  const s = needSession();
  const [role, method, url, json] = args;
  const r = s.roles[role];
  if (!r || !method || !url) { console.error('usage: api <role> <METHOD> <url> [json]'); process.exit(2); }
  const res = await call(method.toUpperCase(), asRoute(url), json ? JSON.parse(json) : undefined, { token: r.token, tenant: r.tenant, loose: true });
  console.log(res.status);
  console.log(typeof res.body === 'string' ? res.body.slice(0, 4000) : JSON.stringify(res.body, null, 2).slice(0, 4000));
}

function stop() {
  const s = readSession();
  if (s?.pid && alive(s.pid)) { process.kill(s.pid); console.log(`stopped pid ${s.pid}`); }
  else console.log('not running');
  fs.rmSync(sessionFile, { force: true });
}

const commands = { serve, shot, api, stop };
if (!commands[cmd]) {
  console.error('commands: serve | shot | api | stop');
  process.exit(2);
}
await commands[cmd]();
