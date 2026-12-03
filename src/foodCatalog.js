import { getDb } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { CORE_FOODS, EXTENDED_FOODS, INDIAN_CORE_FOODS, SEED_ALIASES, SEED_PORTIONS } from './foodCoreSeed.js';
import { portionsText, storePortions } from './foodPortions.js';
import { refreshRecipes } from './foodRecipes.js';
import { checkNutrition } from './foodValidation.js';
import { FOOD_FIBER_SUGAR, FOODS, RETIRED_STARTER_NAMES, STARTER_CORRECTIONS } from './fitnessSeed.js';
import { getRegistryDb } from './tenants.js';

/**
 * The platform-wide food catalogue — one nutrition database for every gym,
 * managed from the operator console, with a Lifesum-style blue tick on the
 * foods the operator has checked.
 *
 * Unlike the exercise catalogue, which gyms read straight from the platform
 * DB, foods are copied into each gym's own `food_library`: a member's log
 * entries, favourites and scanned packs all point at library rows by id, and
 * those ids have to stay local. So the catalogue is the source and every
 * gym's library a synced copy, keyed by `catalog_id` — see syncFoodCatalog().
 * A gym's own foods (staff-added, scanned packs) live alongside, untouched.
 */

/** The categories gyms already file foods under (the staff food form uses
 * the same list), so a synced food never lands in one a gym can't filter by. */
export const FOOD_CATEGORIES = ['protein', 'carbs', 'fats', 'fruits', 'dairy', 'supplements', 'meal', 'general'];

/** What a spreadsheet or an AI tool tends to write instead. */
const CATEGORY_ALIASES = {
  meat: 'protein', fish: 'protein', seafood: 'protein', egg: 'protein', eggs: 'protein', poultry: 'protein',
  legume: 'protein', legumes: 'protein', pulses: 'protein', dal: 'protein',
  carb: 'carbs', carbohydrate: 'carbs', carbohydrates: 'carbs', grain: 'carbs', grains: 'carbs',
  cereal: 'carbs', cereals: 'carbs', bread: 'carbs', breads: 'carbs', starch: 'carbs',
  fat: 'fats', oils: 'fats', oil: 'fats', nut: 'fats', nuts: 'fats', seeds: 'fats', nuts_seeds: 'fats',
  fruit: 'fruits', vegetable: 'fruits', vegetables: 'fruits', veg: 'fruits', veggies: 'fruits',
  fruit_veg: 'fruits', fruits_vegetables: 'fruits', produce: 'fruits',
  milk: 'dairy', dairy_products: 'dairy',
  supplement: 'supplements', protein_powder: 'supplements',
  meals: 'meal', dish: 'meal', dishes: 'meal', full_meal: 'meal', recipe: 'meal', recipes: 'meal',
  beverage: 'general', beverages: 'general', drink: 'general', drinks: 'general',
  snack: 'general', snacks: 'general', sweets: 'general', dessert: 'general', other: 'general', misc: 'general',
};

const MAX_IMPORT_ROWS = 2000;

/* ── Storage ──────────────────────────────────────────────────────────── */

const initialised = new WeakSet();

/** The registry handle with the catalogue's table in place and the starter
 * foods seeded once — on a marker, not "the table is empty", so an operator
 * who clears the catalogue does not get the starter set back on restart. */
function db() {
  const handle = getRegistryDb();
  if (initialised.has(handle)) return handle;

  handle.exec(`
    CREATE TABLE IF NOT EXISTS platform_meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS catalog_foods (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL UNIQUE COLLATE NOCASE,
      category       TEXT NOT NULL DEFAULT 'general',
      serving_unit   TEXT NOT NULL DEFAULT '100g',
      calories       INTEGER NOT NULL DEFAULT 0,
      protein_g      REAL NOT NULL DEFAULT 0,
      carbs_g        REAL NOT NULL DEFAULT 0,
      fats_g         REAL NOT NULL DEFAULT 0,
      fiber_g        REAL NOT NULL DEFAULT 0,
      sugar_g        REAL NOT NULL DEFAULT 0,
      serving_size_g REAL,
      serving_label  TEXT,
      brand          TEXT,
      verified       INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_foods_category ON catalog_foods(category);
    CREATE TABLE IF NOT EXISTS catalog_food_reports (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      catalog_id  INTEGER,
      food_name   TEXT NOT NULL,
      tenant_slug TEXT,
      reason      TEXT NOT NULL,
      note        TEXT,
      suggested   TEXT,
      status      TEXT NOT NULL DEFAULT 'open',
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_food_reports ON catalog_food_reports(status, catalog_id);
  `);
  // Columns added after the table first shipped.
  const columns = handle.prepare('PRAGMA table_info(catalog_foods)').all().map((c) => c.name);
  for (const [column, type] of [['portion_options', 'TEXT'], ['aliases', 'TEXT'], ['flag', 'TEXT']]) {
    if (!columns.includes(column)) handle.exec(`ALTER TABLE catalog_foods ADD COLUMN ${column} ${type}`);
  }

  const seeded = handle.prepare("SELECT value FROM platform_meta WHERE key = 'food_catalog_seeded'").get();
  if (!seeded) {
    const insert = handle.prepare(
      `INSERT OR IGNORE INTO catalog_foods
         (name, category, serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const [name, category, unit, kcal, protein, carbs, fats] of FOODS) {
      const [fiber, sugar] = FOOD_FIBER_SUGAR[name] ?? [0, 0];
      insert.run(name, category, unit, kcal, protein, carbs, fats, fiber, sugar);
    }
    handle.prepare("INSERT INTO platform_meta (key, value) VALUES ('food_catalog_seeded', '1')").run();
  }

  const coreAdded = seedCoreFoods(handle);
  const corrected = correctStarterFoods(handle);
  const enriched = enrichCatalog(handle);

  initialised.add(handle);
  if (!seeded || coreAdded || corrected || enriched) bumpVersion();
  return handle;
}

/** The verified batches (foodCoreSeed.js), each seeded once on its own marker,
 * so a catalogue seeded before a batch existed still gets it. */
const CORE_BATCHES = [
  { marker: 'food_catalog_core_seeded', foods: CORE_FOODS },
  { marker: 'food_catalog_core_india_seeded', foods: INDIAN_CORE_FOODS },
  { marker: 'food_catalog_core_extended_seeded', foods: EXTENDED_FOODS },
];

/** Runs `fn` once per catalogue, on `marker`, inside a transaction. */
function once(handle, marker, fn) {
  if (handle.prepare('SELECT value FROM platform_meta WHERE key = ?').get(marker)) return false;
  handle.exec('BEGIN');
  try {
    fn();
    handle.prepare('INSERT INTO platform_meta (key, value) VALUES (?, ?)').run(marker, '1');
    handle.exec('COMMIT');
  } catch (err) {
    handle.exec('ROLLBACK');
    throw err;
  }
  return true;
}

/**
 * Starter foods whose name never said raw or cooked, or whose numbers were
 * another food's (STARTER_CORRECTIONS in fitnessSeed.js). Only a row still
 * holding exactly the old numbers is changed — one the operator edited keeps
 * the operator's — and a rename never lands on a name already taken.
 */
function correctStarterFoods(handle) {
  return once(handle, 'food_catalog_starter_fixes_v1', () => {
    const find = handle.prepare(
      `SELECT id FROM catalog_foods
       WHERE name = ? AND serving_unit = ? AND calories = ? AND protein_g = ? AND carbs_g = ? AND fats_g = ?`,
    );
    const taken = handle.prepare('SELECT id FROM catalog_foods WHERE name = ?');
    for (const fix of STARTER_CORRECTIONS) {
      const row = find.get(fix.name, fix.unit, ...fix.was);
      if (!row) continue;
      const now = { ...fix.now };
      if (now.name && taken.get(now.name)) delete now.name;
      const columns = Object.keys(now);
      if (!columns.length) continue;
      handle
        .prepare(`UPDATE catalog_foods SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
        .run(...columns.map((c) => now[c]), row.id);
    }
  });
}

/** Portions and search names for the earlier batches' foods, where the row
 * has none yet — so an operator's own never get overwritten. */
function enrichCatalog(handle) {
  return once(handle, 'food_catalog_portions_aliases_v1', () => {
    const portions = handle.prepare('UPDATE catalog_foods SET portion_options = ? WHERE name = ? AND portion_options IS NULL');
    for (const [name, text] of Object.entries(SEED_PORTIONS)) portions.run(storePortions(text), name);
    const aliases = handle.prepare('UPDATE catalog_foods SET aliases = ? WHERE name = ? AND aliases IS NULL');
    for (const [name, text] of Object.entries(SEED_ALIASES)) aliases.run(cleanAliases(text), name);
  });
}

/**
 * Adds any verified batch not seeded yet. A food the operator already has by
 * that name keeps the operator's numbers, and one they delete later stays
 * deleted — with one exception: a starter food (fitnessSeed.js) nobody has
 * touched since it was seeded, on the same serving basis, is upgraded to the
 * batch's numbers and tick instead of sitting beside it as a duplicate. The
 * basis check matters: turning "1 egg" into "100 g" would silently change
 * what every favourite and recent entry of it means.
 */
function seedCoreFoods(handle) {
  const seededMarker = handle.prepare('SELECT value FROM platform_meta WHERE key = ?');
  const pending = CORE_BATCHES.filter((batch) => !seededMarker.get(batch.marker));
  if (!pending.length) return false;

  const insert = handle.prepare(
    `INSERT OR IGNORE INTO catalog_foods
       (name, category, serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g,
        serving_size_g, serving_label, portion_options, aliases, verified)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  );
  const upgrade = handle.prepare(
    `UPDATE catalog_foods
     SET category = ?, calories = ?, protein_g = ?, carbs_g = ?, fats_g = ?, fiber_g = ?, sugar_g = ?,
         serving_size_g = ?, serving_label = ?, verified = 1, updated_at = datetime('now')
     WHERE name = ? AND serving_unit = ? AND verified = 0 AND updated_at = created_at`,
  );
  const starterNames = new Set(FOODS.map(([name]) => name.toLowerCase()));
  handle.exec('BEGIN');
  try {
    for (const batch of pending) {
      for (const row of batch.foods) {
        // Rows are 11 columns, plus portions and aliases on the later batches.
        const [name, category, unit, ...rest] = row.slice(0, 11);
        const [portions = null, aliases = null] = row.slice(11);
        if (starterNames.has(name.toLowerCase())) upgrade.run(category, ...rest, name, unit);
        insert.run(name, category, unit, ...rest, storePortions(portions), cleanAliases(aliases));
      }
      handle.prepare('INSERT INTO platform_meta (key, value) VALUES (?, ?)').run(batch.marker, '1');
    }
    handle.exec('COMMIT');
  } catch (err) {
    handle.exec('ROLLBACK');
    throw err;
  }
  return true;
}

/** Every write moves this on, and a gym re-syncs when its copy is older. */
function bumpVersion() {
  db()
    .prepare(
      `INSERT INTO platform_meta (key, value) VALUES ('food_catalog_version', '1')
       ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`,
    )
    .run();
}

const catalogVersion = () =>
  db().prepare("SELECT value FROM platform_meta WHERE key = 'food_catalog_version'").get()?.value ?? '0';

const present = (row) => (row ? { ...row, verified: Boolean(row.verified) } : row);

/* ── Validation ───────────────────────────────────────────────────────── */

/** "12.5", "12.5 g", "1,200" → a number; blank → undefined. */
function numberFrom(value, field, { min = 0, max, integer = false, required = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw badRequest(`${field} is required`, { [field]: 'is required' });
    return undefined;
  }
  // Units and stray words go ("7.5 g"), but a value with no digits at all
  // ("lots") is not a zero.
  const digits = String(value).replace(/,/g, '').replace(/[^\d.+-]/g, '');
  const n = typeof value === 'number' ? value : /\d/.test(digits) ? Number(digits) : NaN;
  if (!Number.isFinite(n)) throw badRequest(`${field} must be a number`, { [field]: 'must be a number' });
  if (n < min || n > max) throw badRequest(`${field} must be between ${min} and ${max}`, { [field]: `between ${min} and ${max}` });
  return integer ? Math.round(n) : Math.round(n * 10) / 10;
}

function textFrom(value, field, max) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim().replace(/\s+/g, ' ');
  if (text.length > max) throw badRequest(`${field} is limited to ${max} characters`, { [field]: 'too long' });
  return text;
}

function categoryFrom(value, { lenient }) {
  const key = String(value ?? '').trim().toLowerCase().replace(/[\s/&-]+/g, '_').replace(/_+/g, '_');
  if (!key) return 'general';
  if (FOOD_CATEGORIES.includes(key)) return key;
  if (CATEGORY_ALIASES[key]) return CATEGORY_ALIASES[key];
  if (lenient) return 'general';
  throw badRequest('That category is not one of the allowed values', { category: `use one of: ${FOOD_CATEGORIES.join(', ')}` });
}

/**
 * A category for a food described by an outside database — USDA's food
 * category, Open Food Facts' category tags, or failing those the name. Each
 * text is tried in turn; the first one that says something wins.
 */
const CATEGORY_HINTS = [
  ['supplements', /\b(protein[ -](powders?|bars?|shakes?)|whey|casein|creatine|bcaa|mass[ -]gainers?|dietary[ -]supplements?|sports[ -]nutrition)\b/],
  ['meal', /\b(meals?|entrees?|dishes|fast[ -]foods?|restaurant|sandwich(es)?|pizzas?|burgers?|soups?)\b/],
  ['dairy', /\b(dairy|dairies|milks?|cheeses?|yogh?urts?|curd|paneer|cream)\b/],
  ['protein', /\b(poultry|poultries|chicken|turkey|beef|pork|lamb|mutton|goat|veal|game|meats?|sausages?|fish(es)?|finfish|shellfish|seafoods?|eggs?|legumes?|beans?|lentils?|pulses?|tofu|soy|dal)\b/],
  ['fats', /\b(fats|oils?|nuts?|seeds?|butters?|ghee|almonds?|walnuts?|peanuts?|cashews?)\b/],
  ['fruits', /\b(fruits?|vegetables?|veg|berries|salads?|produce)\b/],
  ['carbs', /\b(cereals?|grains?|pastas?|breads?|baked|rice|oats?|potato(es)?|noodles?|tortillas?|crackers?|breakfasts?)\b/],
];

export function guessFoodCategory(...texts) {
  for (const text of texts) {
    const haystack = String(text ?? '').toLowerCase().replace(/\ben:/g, ' ');
    if (!haystack.trim()) continue;
    for (const [category, pattern] of CATEGORY_HINTS) if (pattern.test(haystack)) return category;
  }
  return 'general';
}

function booleanFrom(value) {
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'y', 'verified', '✓'].includes(String(value ?? '').trim().toLowerCase());
}

/** "Phulka, fulka ; Chapati" or ['phulka'] → "phulka, fulka, chapati", or null. */
export function cleanAliases(value) {
  if (value === undefined || value === null) return null;
  const list = (Array.isArray(value) ? value : String(value).split(/[,;|\n]+/))
    .map((a) => String(a).trim().toLowerCase().replace(/\s+/g, ' '))
    .filter((a) => a.length >= 2 && a.length <= 40);
  const text = [...new Set(list)].slice(0, 12).join(', ');
  return text || null;
}

/**
 * A create/update/import payload as column values. `partial` leaves out what
 * the payload does not mention, so a PATCH — or an import sheet without a
 * fibre column — never blanks what is already there.
 */
function cleanFields(body = {}, { partial = false, lenient = false } = {}) {
  const has = (key) => Object.hasOwn(body, key) && !(partial && String(body[key] ?? '').trim() === '');
  const out = {};

  if (!partial || has('name')) {
    const name = textFrom(body.name, 'name', 120) ?? '';
    if (name.length < 2) throw badRequest('Give the food a name of 2–120 characters', { name: 'is required' });
    out.name = name;
  }
  if (!partial || has('category')) out.category = categoryFrom(body.category, { lenient });
  if (!partial || has('serving_unit')) out.serving_unit = textFrom(body.serving_unit, 'serving_unit', 60) || '100g';
  if (!partial || has('calories')) out.calories = numberFrom(body.calories, 'calories', { max: 5000, integer: true, required: true });
  for (const [key, max] of [['protein_g', 1000], ['carbs_g', 1000], ['fats_g', 1000], ['fiber_g', 500], ['sugar_g', 1000]]) {
    if (!partial || has(key)) out[key] = numberFrom(body[key], key, { max }) ?? 0;
  }
  if (!partial || has('serving_size_g')) out.serving_size_g = numberFrom(body.serving_size_g, 'serving_size_g', { min: 1, max: 5000 }) ?? null;
  if (!partial || has('serving_label')) out.serving_label = textFrom(body.serving_label, 'serving_label', 60) || null;
  if (!partial || has('brand')) out.brand = textFrom(body.brand, 'brand', 80) || null;
  // Portions and search names are lists: an empty one clears them, even in a
  // patch, so both are "mentioned" when the key is there at all.
  if (!partial || Object.hasOwn(body, 'portion_options')) out.portion_options = storePortions(body.portion_options);
  if (!partial || Object.hasOwn(body, 'aliases')) out.aliases = cleanAliases(body.aliases);
  if (!partial || has('verified')) out.verified = booleanFrom(body.verified) ? 1 : 0;
  return out;
}

/** The serving label a member sees when the sheet gave a size but no words. */
function labelFor(fields) {
  if (!fields.serving_size_g || fields.serving_label) return fields.serving_label ?? null;
  const measure = /ml/i.test(fields.serving_unit ?? '') ? 'ml' : 'g';
  return `${fields.serving_size_g} ${measure}`;
}

/**
 * The nutrition check (src/foodValidation.js) on a whole row. Numbers no food
 * has are refused; macros that merely disagree with the calories — the usual
 * slip in a sheet an AI tool filled in — come back as a warning, because
 * alcohol, polyols and rounding all move the sum and a person decides. The
 * warning is kept on the row as its `flag` until the numbers agree.
 */
function nutritionFlag(row) {
  const check = checkNutrition(row);
  if (check.level === 'reject') throw badRequest(check.message, { calories: check.message });
  return check.level === 'warn' ? check.message : null;
}

/* ── Reads ────────────────────────────────────────────────────────────── */

export function getCatalogFood(id) {
  return present(db().prepare('SELECT * FROM catalog_foods WHERE id = ?').get(Number(id)));
}

/** Open reports per catalogue food, for the console's list. */
const REPORT_COUNT = `(SELECT COUNT(*) FROM catalog_food_reports r WHERE r.catalog_id = catalog_foods.id AND r.status = 'open')`;

export function listFoodCatalog({ q, category, verified, flagged, reported } = {}) {
  const where = [];
  const params = [];
  if (q) {
    where.push('(name LIKE ? OR brand LIKE ? OR aliases LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) { where.push('category = ?'); params.push(String(category)); }
  if (verified === 'yes') where.push('verified = 1');
  if (verified === 'no') where.push('verified = 0');
  if (flagged === 'yes') where.push('flag IS NOT NULL');
  if (reported === 'yes') where.push(`${REPORT_COUNT} > 0`);
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const items = db()
    .prepare(`SELECT *, ${REPORT_COUNT} AS open_reports FROM catalog_foods ${clause} ORDER BY category, name`)
    .all(...params)
    .map((row) => ({ ...present(row), portions_text: portionsText(row.portion_options) }));
  const totals = db()
    .prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(verified), 0) AS verified,
              COALESCE(SUM(flag IS NOT NULL), 0) AS flagged FROM catalog_foods`,
    )
    .get();
  const reports = db().prepare("SELECT COUNT(*) AS n FROM catalog_food_reports WHERE status = 'open'").get().n;
  return { items, total: totals.total, verified_total: totals.verified, flagged_total: totals.flagged, open_reports: reports };
}

/* ── Writes ───────────────────────────────────────────────────────────── */

function assertNameFree(name, exceptId) {
  const clash = db().prepare('SELECT id FROM catalog_foods WHERE name = ?').get(name);
  if (clash && clash.id !== exceptId) throw conflict(`There is already a food called "${name}"`);
}

function insertFood(fields) {
  const info = db()
    .prepare(
      `INSERT INTO catalog_foods
         (name, category, serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g,
          serving_size_g, serving_label, brand, portion_options, aliases, flag, verified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      fields.name, fields.category, fields.serving_unit, fields.calories, fields.protein_g, fields.carbs_g,
      fields.fats_g, fields.fiber_g, fields.sugar_g, fields.serving_size_g, labelFor(fields), fields.brand,
      fields.portion_options ?? null, fields.aliases ?? null, fields.flag ?? null, fields.verified,
    );
  return Number(info.lastInsertRowid);
}

function patchFood(id, fields) {
  const columns = Object.keys(fields);
  if (!columns.length) return;
  if (Object.hasOwn(fields, 'serving_size_g') && !Object.hasOwn(fields, 'serving_label')) {
    const current = db().prepare('SELECT serving_unit, serving_label FROM catalog_foods WHERE id = ?').get(id);
    if (!current.serving_label) {
      fields.serving_label = labelFor({ ...fields, serving_unit: fields.serving_unit ?? current.serving_unit });
      columns.push('serving_label');
    }
  }
  db()
    .prepare(`UPDATE catalog_foods SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
    .run(...columns.map((c) => fields[c]), id);
}

/** Whether a patch touches the numbers the nutrition check looks at. */
const NUTRITION_KEYS = ['calories', 'protein_g', 'carbs_g', 'fats_g', 'fiber_g', 'sugar_g', 'serving_unit', 'name'];

export function createCatalogFood(body) {
  const fields = cleanFields(body);
  fields.flag = nutritionFlag(fields);
  assertNameFree(fields.name);
  const id = insertFood(fields);
  bumpVersion();
  return getCatalogFood(id);
}

export function updateCatalogFood(id, body) {
  const current = db().prepare('SELECT * FROM catalog_foods WHERE id = ?').get(Number(id));
  if (!current) throw notFound('Food not found');
  const fields = cleanFields(body, { partial: true });
  if (fields.name) assertNameFree(fields.name, current.id);
  if (NUTRITION_KEYS.some((key) => Object.hasOwn(fields, key))) fields.flag = nutritionFlag({ ...current, ...fields });
  patchFood(current.id, fields);
  bumpVersion();
  return getCatalogFood(current.id);
}

export function deleteCatalogFood(id) {
  const info = db().prepare('DELETE FROM catalog_foods WHERE id = ?').run(Number(id));
  if (!info.changes) throw notFound('Food not found');
  bumpVersion();
}

/** Ticks, unticks or deletes many foods at once — the console's selection bar. */
export function bulkUpdateCatalog({ ids, action }) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!list.length) throw badRequest('Pick at least one food', { ids: 'is required' });
  if (list.length > 5000) throw badRequest('At most 5000 foods at a time', { ids: 'at most 5000' });
  const marks = list.map(() => '?').join(', ');
  let info;
  if (action === 'verify' || action === 'unverify') {
    info = db()
      .prepare(`UPDATE catalog_foods SET verified = ?, updated_at = datetime('now') WHERE id IN (${marks})`)
      .run(action === 'verify' ? 1 : 0, ...list);
  } else if (action === 'delete') {
    info = db().prepare(`DELETE FROM catalog_foods WHERE id IN (${marks})`).run(...list);
  } else {
    throw badRequest('Unknown action', { action: 'use verify, unverify or delete' });
  }
  if (info.changes) bumpVersion();
  return { changed: Number(info.changes) };
}

/**
 * Creates or updates by name, for the CSV / JSON import. One bad row never
 * sinks the rest: each is reported with its line, the good ones land, and
 * rows whose macros don't add up land with a warning to look at — and without
 * the blue tick, whatever the sheet said, until someone has. Numbers no food
 * has (more than 900 kcal per 100 g, kJ in the kcal column) are refused.
 *
 * `verified` ticks every row the sheet does not say otherwise about — off by
 * default, because numbers an AI tool wrote deserve a look before a member
 * sees them with a tick.
 */
export function importFoodCatalog(rows, { verified = false } = {}) {
  if (!Array.isArray(rows)) throw badRequest('Send the rows as an array', { rows: 'is required' });
  if (rows.length > MAX_IMPORT_ROWS) {
    throw badRequest(`Import at most ${MAX_IMPORT_ROWS} foods at a time`, { rows: `at most ${MAX_IMPORT_ROWS}` });
  }
  const result = { created: 0, updated: 0, errors: [], warnings: [] };
  const handle = db();
  handle.exec('BEGIN');
  try {
    rows.forEach((raw, index) => {
      const line = index + 1;
      const row = raw && typeof raw === 'object' ? { ...raw } : {};
      if (verified && (row.verified === undefined || row.verified === '')) row.verified = true;
      const name = String(row.name ?? '').trim().replace(/\s+/g, ' ');
      try {
        const existing = handle.prepare('SELECT * FROM catalog_foods WHERE name = ?').get(name);
        const fields = existing ? cleanFields(row, { partial: true, lenient: true }) : cleanFields(row, { lenient: true });
        if (existing) delete fields.name; // matched on it; keep the catalogue's own spelling
        fields.flag = nutritionFlag(existing ? { ...existing, ...fields } : fields);
        if (fields.flag) {
          fields.verified = 0;
          result.warnings.push({ line, name, warning: `${fields.flag} — left unverified` });
        }
        if (existing) {
          patchFood(existing.id, fields);
          result.updated += 1;
        } else {
          insertFood(fields);
          result.created += 1;
        }
      } catch (err) {
        result.errors.push({ line, name, error: err.message });
      }
    });
    handle.exec('COMMIT');
  } catch (err) {
    handle.exec('ROLLBACK');
    throw err;
  }
  if (result.created || result.updated) bumpVersion();
  return result;
}

/* ── Reports from gyms ────────────────────────────────────────────────── */

/**
 * A member's or trainer's "these numbers look wrong" about a catalogue food,
 * passed up from their gym (src/foodReports.js) so the operator — who owns
 * the numbers every gym copies — sees it. Returns the report's id.
 */
export function addCatalogReport({ catalogId, foodName, tenantSlug, reason, note, suggested }) {
  const info = db()
    .prepare(
      `INSERT INTO catalog_food_reports (catalog_id, food_name, tenant_slug, reason, note, suggested)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(catalogId, foodName, tenantSlug ?? null, reason, note ?? null, suggested ? JSON.stringify(suggested) : null);
  return Number(info.lastInsertRowid);
}

/** The operator's inbox, newest first, each with the food as it is now. */
export function listCatalogReports({ status = 'open' } = {}) {
  const filtered = ['open', 'resolved', 'dismissed'].includes(status);
  const rows = db()
    .prepare(
      `SELECT r.*, f.name AS current_name, f.serving_unit, f.calories, f.protein_g, f.carbs_g, f.fats_g, f.verified, f.flag
       FROM catalog_food_reports r LEFT JOIN catalog_foods f ON f.id = r.catalog_id
       ${filtered ? 'WHERE r.status = ?' : ''} ORDER BY r.created_at DESC, r.id DESC LIMIT 500`,
    )
    .all(...(filtered ? [status] : []));
  return rows.map((r) => ({
    ...r,
    verified: r.verified === null ? null : Boolean(r.verified),
    suggested: r.suggested ? JSON.parse(r.suggested) : null,
  }));
}

/** Closes one report, or every open one on a food (`catalogId`). */
export function resolveCatalogReports({ id, catalogId, status }) {
  if (!['resolved', 'dismissed'].includes(status)) {
    throw badRequest('Mark it resolved or dismissed', { status: 'use resolved or dismissed' });
  }
  const info = id
    ? db().prepare("UPDATE catalog_food_reports SET status = ?, resolved_at = datetime('now') WHERE id = ?").run(status, Number(id))
    : db()
        .prepare("UPDATE catalog_food_reports SET status = ?, resolved_at = datetime('now') WHERE catalog_id = ? AND status = 'open'")
        .run(status, Number(catalogId));
  if (id && !info.changes) throw notFound('Report not found');
  return { changed: Number(info.changes) };
}

/* ── Sync into a gym's library ────────────────────────────────────────── */

/** Which catalogue version each open gym database last copied. In memory:
 * after a restart every gym re-syncs once, which is cheap and idempotent. */
const syncedVersion = new WeakMap();

/**
 * Brings the current gym's `food_library` up to the catalogue: new foods in,
 * changed ones updated, deleted ones out. Called by the routes that list
 * foods, so a gym catches up the first time anyone there opens a food list
 * after the operator changes something — and costs one lookup otherwise.
 *
 * A gym row with the same name as a catalogue food is adopted rather than
 * duplicated (the starter set every gym was seeded with, or a trainer's own
 * "Paneer"): the catalogue's numbers win, and it stops being a custom food.
 * A scanned pack is never adopted — its numbers are the label's.
 */
export function syncFoodCatalog() {
  let version;
  let foods;
  try {
    version = catalogVersion();
    const tenant = getDb();
    if (syncedVersion.get(tenant) === version) return;
    foods = db().prepare('SELECT * FROM catalog_foods').all();
    tenant.exec('BEGIN');
    try {
      applyCatalog(tenant, foods);
      // A saved meal is worked out from its ingredients: a corrected number
      // in the catalogue corrects every meal made with it.
      refreshRecipes();
      tenant.exec('COMMIT');
    } catch (err) {
      tenant.exec('ROLLBACK');
      throw err;
    }
    syncedVersion.set(tenant, version);
  } catch (err) {
    // The gym's own library still works without the catalogue's latest.
    console.error('[food catalogue] sync failed:', err.message);
  }
}

function applyCatalog(tenant, foods) {
  const linked = new Map(
    tenant.prepare('SELECT id, catalog_id FROM food_library WHERE catalog_id IS NOT NULL').all().map((r) => [r.catalog_id, r.id]),
  );
  const byName = tenant.prepare(
    'SELECT id, barcode, catalog_id, source, owner_member_id FROM food_library WHERE name = ? COLLATE NOCASE',
  );
  const columns = `catalog_id = ?, name = ?, category = ?, serving_unit = ?, calories = ?, protein_g = ?, carbs_g = ?,
                   fats_g = ?, fiber_g = ?, sugar_g = ?, serving_size_g = ?, serving_label = ?, brand = ?,
                   portion_options = ?, aliases = ?, verified = ?, is_custom = 0`;
  const update = tenant.prepare(`UPDATE food_library SET ${columns} WHERE id = ?`);
  const insert = tenant.prepare(
    `INSERT INTO food_library
       (catalog_id, name, category, serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g,
        serving_size_g, serving_label, brand, portion_options, aliases, verified, is_custom)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  );

  for (const food of foods) {
    const values = [
      food.id, food.name, food.category, food.serving_unit, food.calories, food.protein_g, food.carbs_g,
      food.fats_g, food.fiber_g, food.sugar_g, food.serving_size_g, food.serving_label, food.brand,
      food.portion_options ?? null, food.aliases ?? null, food.verified,
    ];
    let id = linked.get(food.id);
    if (!id) {
      const match = byName.get(food.name);
      // A scanned pack keeps its label's numbers, and someone's saved meal
      // is theirs — neither is ever turned into the catalogue's food.
      if (match && (match.barcode || match.catalog_id || match.source === 'recipe' || match.owner_member_id)) continue;
      id = match?.id;
    }
    try {
      if (id) update.run(...values, id);
      else insert.run(...values);
    } catch {
      // Renamed onto a name one of the gym's own foods already holds: this
      // gym keeps the old copy until the clash is gone.
    }
  }

  // Gone from the catalogue: gone from the gym. Entries logged with it keep
  // their own copy of the numbers; favourites of it go with it.
  const live = new Set(foods.map((f) => f.id));
  const remove = tenant.prepare('DELETE FROM food_library WHERE id = ?');
  for (const [catalogId, id] of linked) if (!live.has(catalogId)) remove.run(id);

  // Starter foods the operator removed before this gym first synced — a gym
  // created later is still seeded with them, and nothing else would retire
  // them — and starter foods since renamed, still under their old name.
  const catalogNames = new Set(foods.map((f) => f.name.toLowerCase()));
  const retire = tenant.prepare(
    'DELETE FROM food_library WHERE name = ? AND catalog_id IS NULL AND is_custom = 0 AND barcode IS NULL',
  );
  for (const name of [...FOODS.map(([n]) => n), ...RETIRED_STARTER_NAMES]) {
    if (!catalogNames.has(name.toLowerCase())) retire.run(name);
  }
}
