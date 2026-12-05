import { DEFAULT_TENANT_SLUG } from './config.js';
import { all, get, run, tenantStorage, tx } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { barcodeVariants, INDIAN_BRANDS, normaliseBarcode, packGrams } from './foodBarcode.js';
import {
  catalogFor,
  expressFor,
  listStoreProducts,
  storeRegistry,
  storeSettings,
  storeVerticalOfType,
} from './monetization.js';
import { gramsPerUnit, groupMatches, isHousehold, stockGroupOf } from './foodStock.js';
import { guessGymCategory, lookupGymBarcode } from './productBarcode.js';
import { isRazorpayOrdersConfigured } from './razorpay.js';
import { findTenantBySlug, listTenants, tenantDbPath } from './tenants.js';
import { addDays, parse, today } from './validate.js';

/**
 * The diet tracker and the store, joined up.
 *
 * Members already tell the app exactly which packs they eat: every logged
 * food carries its library row (with brand and barcode for packaged ones),
 * every scan a barcode, every search what they were looking for. This module
 * turns that into demand, and puts it in front of whoever can act on it:
 *
 *  - the gym owner: which tracked packs their own desk shelf does not carry
 *    yet, with what stocking them is worth, and when what it does carry runs
 *    out (gymShelfRecommendations, gymReplenishment);
 *  - a partner shop or dark store: what members at each of its gyms eat, as a
 *    heatmap against its own shelf (sellerDemandMap);
 *  - the operator: which packs and searches nobody on the platform sells yet,
 *    across every gym and city (platformDemandPriorities);
 *  - the member, inside the Diet tab: "this is at the front desk" or "⚡ in 10
 *    minutes from the gym's shop" when what they just searched, scanned or
 *    logged is on a shelf near them, and when their tub is about to run out
 *    (memberShopMatch, memberGapPicks).
 *
 * Privacy: members never leave their gym's file. What reaches the registry is
 * one row per pack per gym with counts in it (refreshDemandRollup), and a
 * partner shop is only shown packs at least PRIVACY_MIN_MEMBERS people log,
 * with any one gym's figure blanked below that.
 */

export const DEMAND_WINDOW_DAYS = 30;
/** Scans and searches are kept this long, then pruned. */
const EVENT_RETENTION_DAYS = 120;
/** Below this many members a count is not shown to a partner shop. */
export const PRIVACY_MIN_MEMBERS = 3;
/** How old a gym's copy in the registry may be before a reader refreshes it. */
const ROLLUP_STALE_MINUTES = 60;

/**
 * The guesses behind "stock these for ~₹X a month". Stated, not hidden: the
 * store hub prints them under the figure. Half of the packs members already
 * get through is what a desk next to the squat rack can expect to sell, and a
 * fifth of MRP is a typical retail margin on supplements and packaged snacks.
 */
export const DESK_CAPTURE = 0.5;
export const DESK_MARGIN = 0.2;
/** Restock: a delivery takes this long to arrive, and should cover this long. */
export const RESTOCK_LEAD_DAYS = 3;
export const RESTOCK_COVER_DAYS = 14;
/** How long the desk keeps a pack a member asked it to hold. */
export const HOLD_HOURS = 24;

const round1 = (n) => Math.round(Number(n) * 10) / 10;
const round2 = (n) => Math.round(Number(n) * 100) / 100;

/* ── Text ─────────────────────────────────────────────────────────────── */

const STOP = new Set([
  'the', 'and', 'with', 'of', 'for', 'in', 'an', 'by', 'per', 'to', 'pack', 'packet', 'new', 'original', 'classic',
  'flavour', 'flavor', 'flavoured', 'flavored', 'serving', 'kg', 'gm', 'gms', 'ml', 'ltr', 'mg', 'lb', 'lbs', 'oz', 'pcs',
]);
const UNIT = /^\d+(?:\.\d+)?(?:kg|g|gm|gms|ml|l|ltr|mg|lbs?|oz|pcs?|x)?$/;

/** The words that name a product, lowercased: no units, sizes or filler. */
export function tokens(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9.]+/g, ' ')
    .split(' ')
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t) && !UNIT.test(t));
}

/**
 * How alike two product names are, 0–1: the share of the shorter name's words
 * the longer one also has. Two words in common at least (one, if either name
 * is a single word), so "Whey" alone never makes two tubs the same.
 */
export function similarity(aText, bText) {
  const a = new Set(tokens(aText));
  const b = new Set(tokens(bText));
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared += 1;
  if (shared < Math.min(2, a.size, b.size)) return 0;
  return shared / Math.min(a.size, b.size);
}

/** Unknown on either side counts as agreeing; two different brands never do. */
function sameBrand(brandA, textB, brandB) {
  const a = tokens(brandA);
  if (!a.length) return true;
  const b = new Set(tokens(brandB ? `${brandB} ${textB}` : textB));
  if (!brandB && !a.some((t) => b.has(t))) return null;
  return a.some((t) => b.has(t));
}

const MATCH_AT = 0.6;

/** One form for a barcode that scanners report two ways (UPC-A / EAN-13). */
export function canonicalBarcode(code) {
  if (!code) return null;
  const s = String(code);
  return s.length === 12 ? `0${s}` : s;
}

const sameCode = (a, b) => Boolean(a && b) && barcodeVariants(String(a)).includes(String(b));

/** What a pack is called, without the brand twice ("MuscleBlaze MuscleBlaze…"). */
export function displayName(name, brand) {
  if (!name) return brand || null;
  if (!brand || name.toLowerCase().includes(brand.toLowerCase())) return name;
  return `${brand} ${name}`;
}

/** "1 kg", "500 g", "250 ml" from a weight in grams. */
export function packLabel(grams) {
  if (!grams) return null;
  return grams >= 1000 ? `${round1(grams / 1000)} kg` : `${Math.round(grams)} g`;
}

const SEARCH_BRANDS = [
  ...INDIAN_BRANDS, 'Yoga Bar', 'Optimum Nutrition', 'Gold Standard', 'MyProtein', 'Dymatize', 'MuscleTech', 'GNC', 'Isopure',
  'Labrada', 'Ultimate Nutrition', 'Nakpro', 'Wellcore', 'OZiva', 'Fast&Up', 'Gatorade', 'Red Bull', 'Monster', 'Sting', 'Super You',
  'Biozyme', 'Atom', 'Fuel One', 'HealthKart', 'Steadfast', 'Scitron', 'Kapiva', 'Plix', 'Origin', 'Pintola',
];
const BRAND_PATTERN = new RegExp(
  `(^|[^a-z])(${SEARCH_BRANDS.map((b) => b.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})([^a-z]|$)`,
  'i',
);
const PACKAGED_WORDS =
  /\b(whey|protein|isolate|casein|gainer|creatine|pre ?workout|bcaa|eaa|glutamine|electrolytes?|multivit\w*|omega|fish oil|peanut butter|almond butter|muesli|granola|bars?|cookies?|shakes?|energy drink|oats|ors)\b/i;

/** Whether a search is for a pack someone could stock — a brand, or a
 * supplement or snack word — rather than "rice" or "boiled egg". */
export function packagedIntent(query) {
  const q = String(query ?? '');
  return BRAND_PATTERN.test(q) || PACKAGED_WORDS.test(q);
}

/** The stock item an unbranded search is for ("boiled egg" → Eggs); a
 * search naming a brand ("pintola peanut butter") stays that pack. */
function searchGroupOf(query) {
  return BRAND_PATTERN.test(String(query ?? '')) ? null : stockGroupOf(query);
}

/** A search as it is counted: lowercase, single spaces, no punctuation. */
export function normaliseQuery(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}&]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/* ── Running inside one gym's file ────────────────────────────────────── */

function inTenant(slug, fn) {
  if (slug === DEFAULT_TENANT_SLUG) return tenantStorage.run({ slug, dbFile: undefined, businessType: 'gym' }, fn);
  const tenant = findTenantBySlug(slug);
  if (!tenant) return undefined;
  return tenantStorage.run(
    { slug, dbFile: tenantDbPath(slug), timezone: tenant.timezone || undefined, businessType: tenant.business_type || 'gym' },
    fn,
  );
}

/* ── Recording what members look for ─────────────────────────────────── */

/** A scanned pack. Never throws: telemetry must not break the scan. */
export function recordFoodScan(memberId, { barcode, food = null }) {
  try {
    run('INSERT INTO food_demand_events (member_id, kind, barcode, food_id, found) VALUES (?, ?, ?, ?, ?)', [
      memberId,
      'scan',
      food?.barcode ?? barcode,
      food?.id ?? null,
      food ? 1 : 0,
    ]);
  } catch (err) {
    console.error('[demand] could not record a scan:', err.message);
  }
}

/**
 * A food search. The search box asks the server as the member types, so
 * "whe", "whey" and "whey prot" a few seconds apart are one search — kept at
 * its longest — not three.
 */
export function recordFoodSearch(memberId, rawQuery, { found }) {
  try {
    const query = normaliseQuery(rawQuery);
    if (query.length < 3) return;
    const last = get(
      `SELECT id, query FROM food_demand_events
       WHERE member_id = ? AND kind = 'search' AND created_at >= datetime('now', '-2 minutes')
       ORDER BY id DESC LIMIT 1`,
      [memberId],
    );
    if (last && (query.startsWith(last.query) || last.query.startsWith(query))) {
      if (query.length > last.query.length) {
        run("UPDATE food_demand_events SET query = ?, found = ?, created_at = datetime('now') WHERE id = ?", [query, found ? 1 : 0, last.id]);
      }
      return;
    }
    run("INSERT INTO food_demand_events (member_id, kind, query, found) VALUES (?, 'search', ?, ?)", [memberId, query, found ? 1 : 0]);
  } catch (err) {
    console.error('[demand] could not record a search:', err.message);
  }
}

/* ── One gym's demand ─────────────────────────────────────────────────── */

/**
 * The demand row a library food counts towards, or null for a household
 * staple. A pack with a barcode is that barcode; a branded food is itself;
 * a generic food folds into its stock item ("Boiled Egg" → Eggs) or, when it
 * has none, is itself ("Almonds").
 */
function demandItemOf(food) {
  if (isHousehold(food.name)) return null;
  if (food.barcode) return { key: canonicalBarcode(food.barcode), group: null };
  if (food.brand) return { key: `food:${food.id}`, group: null };
  const group = stockGroupOf(food.name);
  return group ? { key: `item:${group.key}`, group } : { key: `food:${food.id}`, group: null };
}

/**
 * Everything members of this gym logged or scanned over the last `days`,
 * except household staples (rice, atta, dal, spices, oil… see foodStock.js):
 * one row per pack or stock item, with how many members, how many logs and
 * scans, and roughly how many grams they got through. Packaged foods are one
 * row per pack; generic ones fold into a stock item, so boiled eggs, omelettes
 * and egg whites are all "Eggs"; a scanned barcode no database knew is a row
 * of its own.
 */
export function gymFoodDemand({ days = DEMAND_WINDOW_DAYS } = {}) {
  const from = addDays(today(), -(days - 1));
  const logRows = all(
    `SELECT e.food_id AS food_id, dl.member_id AS member_id, COUNT(*) AS logs, SUM(e.quantity) AS qty
     FROM diet_log_entries e JOIN diet_logs dl ON dl.id = e.diet_log_id
     WHERE dl.log_date >= ? AND e.food_id IS NOT NULL
     GROUP BY e.food_id, dl.member_id`,
    [from],
  );
  const scanRows = all(
    `SELECT food_id, barcode, member_id, COUNT(*) AS scans FROM food_demand_events
     WHERE kind = 'scan' AND barcode IS NOT NULL AND created_at >= datetime('now', ?)
     GROUP BY food_id, barcode, member_id`,
    [`-${days} days`],
  );
  const foods = new Map();
  const ids = [...new Set([...logRows, ...scanRows].map((r) => r.food_id).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const f of all(`SELECT * FROM food_library WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk)) foods.set(f.id, f);
  }
  // A scan of a pack the library knows by its other barcode form still names it.
  const byCode = new Map();
  const foodByCode = (code) => {
    if (!byCode.has(code)) {
      const forms = barcodeVariants(String(code));
      byCode.set(code, get(`SELECT * FROM food_library WHERE barcode IN (${forms.map(() => '?').join(',')}) LIMIT 1`, forms) ?? null);
    }
    return byCode.get(code);
  };

  const merged = new Map();
  const add = (food, barcode, row) => {
    let target;
    if (food) {
      target = demandItemOf(food);
      if (!target) return;
    } else {
      target = { key: canonicalBarcode(barcode), group: null };
    }
    let item = merged.get(target.key);
    if (!item) {
      const { group } = target;
      item = {
        key: target.key,
        barcode: group ? null : canonicalBarcode(food?.barcode ?? barcode),
        food_id: food?.id ?? null,
        food_ids: new Set(),
        group: group?.key ?? null,
        name: group ? group.label : food ? displayName(food.name, food.brand) : null,
        brand: group ? null : food?.brand ?? null,
        category: food?.category ?? null,
        serving_unit: group ? null : food?.serving_unit ?? null,
        serving_size_g: group ? null : food?.serving_size_g ?? null,
        pack_size_g: group ? group.pack_g : food?.pack_size_g ?? null,
        protein_g: group ? null : food?.protein_g ?? null,
        found: food ? 1 : 0,
        memberIds: new Set(),
        logs: 0,
        scans: 0,
        grams: 0,
      };
      merged.set(target.key, item);
    }
    if (food) item.food_ids.add(food.id);
    item.memberIds.add(row.member_id);
    item.logs += row.logs ?? 0;
    item.scans += row.scans ?? 0;
    if (row.qty) item.grams += row.qty * gramsPerUnit(food);
  };

  for (const r of logRows) {
    const food = foods.get(r.food_id);
    if (food) add(food, null, r);
  }
  for (const r of scanRows) add(foods.get(r.food_id) ?? foodByCode(r.barcode), r.barcode, r);

  return [...merged.values()]
    .map(({ memberIds, food_ids: foodIds, ...item }) => ({
      ...item,
      food_ids: [...foodIds],
      members: memberIds.size,
      grams: Math.round(item.grams),
    }))
    .sort((a, b) => b.members - a.members || b.logs - a.logs || b.scans - a.scans);
}

/**
 * What members of this gym searched for, most-asked first — anything but a
 * household staple. A search for a stock item counts as that item ("boiled
 * egg" and "eggs" are one row, "eggs"), so it meets the desk's own label.
 */
export function gymSearchDemand({ days = DEMAND_WINDOW_DAYS, limit = 200 } = {}) {
  const rows = all(
    `SELECT query, member_id, COUNT(*) AS searches, SUM(found = 0) AS misses
     FROM food_demand_events
     WHERE kind = 'search' AND query IS NOT NULL AND created_at >= datetime('now', ?)
     GROUP BY query, member_id`,
    [`-${days} days`],
  );
  const queries = new Map();
  for (const r of rows) {
    if (isHousehold(r.query)) continue;
    const group = searchGroupOf(r.query);
    const query = group ? normaliseQuery(group.label) : r.query;
    const q = queries.get(query) ?? { query, memberIds: new Set(), searches: 0, misses: 0 };
    q.memberIds.add(r.member_id);
    q.searches += r.searches;
    q.misses += r.misses;
    queries.set(query, q);
  }
  return [...queries.values()]
    .map(({ memberIds, ...q }) => ({ ...q, members: memberIds.size }))
    .sort((a, b) => b.members - a.members || b.searches - a.searches)
    .slice(0, limit);
}

/* ── Matching a pack to a shelf ───────────────────────────────────────── */

/** The stock item an unbranded row or a search stands for ("Eggs"), or null. */
function groupOf(item) {
  if (item.query) return searchGroupOf(item.query);
  if (item.barcode || item.brand || !item.name) return null;
  return stockGroupOf(item.name);
}

/** The gym's own product that is this pack: its barcode, or its name. */
function onDesk(item, products) {
  if (item.barcode) {
    const hit = products.find((p) => sameCode(p.barcode, item.barcode));
    if (hit) return hit;
  }
  const group = groupOf(item);
  if (group) return products.find((p) => groupMatches(group, p.name)) ?? null;
  if (item.query) {
    const terms = tokens(item.query);
    return terms.length ? products.find((p) => terms.every((t) => tokens(p.name).includes(t))) ?? null : null;
  }
  if (!item.name) return null;
  let best = null;
  for (const p of products) {
    const brand = sameBrand(item.brand, p.name, null);
    if (brand === false) continue;
    // The desk often drops the brand from its own label ("Biozyme 1kg"):
    // allowed, but it has to look more alike to count.
    const score = similarity(item.name, p.name) * (brand === null ? 0.85 : 1);
    if (score >= MATCH_AT && (!best || score > best.score)) best = { p, score };
  }
  return best?.p ?? null;
}

/** A store listing (and the flavour × size) that is this pack. */
function onShelf(item, products) {
  if (item.barcode) {
    for (const p of products) {
      if (sameCode(p.barcode, item.barcode)) return { product: p, variant: null, exact: true };
      const variant = p.variants.find((v) => sameCode(v.barcode, item.barcode));
      if (variant) return { product: p, variant, exact: true };
    }
  }
  const group = groupOf(item);
  if (group) {
    const hit = products.find((p) => groupMatches(group, `${p.brand ?? ''} ${p.title}`));
    return hit ? { product: hit, variant: null, exact: false } : null;
  }
  if (item.query) {
    const terms = normaliseQuery(item.query).split(' ').filter(Boolean);
    if (!terms.length) return null;
    const hit = products.find((p) => {
      const hay = [p.title, p.brand, ...p.flavors, ...p.weights].join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
    return hit ? { product: hit, variant: null, exact: false } : null;
  }
  if (!item.name) return null;
  let best = null;
  for (const p of products) {
    if (sameBrand(item.brand, p.title, p.brand) === false) continue;
    const score = similarity(item.name, `${p.brand} ${p.title}`);
    if (score >= MATCH_AT && (!best || score > best.score)) best = { product: p, variant: null, exact: false, score };
  }
  return best;
}

/** The flavour × size to offer: the scanned one, else the cheapest in stock. */
function offerVariant(product, variant) {
  if (!product.variants.length) return { variant: null, in_stock: true };
  if (variant?.in_stock) return { variant, in_stock: true };
  const pool = product.variants.filter((v) => v.in_stock);
  if (!pool.length) return { variant: variant ?? product.variants[0], in_stock: false };
  return { variant: pool.reduce((a, b) => (b.effective_price < a.effective_price ? b : a)), in_stock: true };
}

/** The pack's weight: the label's, the variant's size, or the listing's title. */
function packOf(item, product, variant) {
  return item?.pack_size_g || packGrams(variant?.weight) || packGrams(product?.title) || null;
}

/* ── For the gym owner ────────────────────────────────────────────────── */

/** Every listing in the gym store, any shop's — the reference for MRP. */
const gymStoreCatalogue = () => listStoreProducts({ vertical: 'gym' });

/**
 * Packs per month members already get through: by weight when the tub's size
 * is known, one per log for a single-serve bar or drink, otherwise one each.
 */
function monthlyPacks(item, packG) {
  const scale = 30 / DEMAND_WINDOW_DAYS;
  if (packG && packG <= 120) return item.logs * scale;
  if (packG && item.grams > 0) return (item.grams / packG) * scale;
  return item.members * scale;
}

/**
 * "High demand at your gym": the packs members track most that the desk shelf
 * does not carry, best first, each with what stocking it should be worth.
 */
export function gymShelfRecommendations({ limit = 8 } = {}) {
  const demand = gymFoodDemand();
  const desk = all('SELECT * FROM gym_products WHERE active = 1');
  const catalogue = gymStoreCatalogue();
  const missing = demand.filter((item) => (item.members >= 2 || item.logs >= 3) && !onDesk(item, desk));

  const items = missing.slice(0, limit).map((item) => {
    const ref = onShelf(item, catalogue);
    const variant = ref?.variant ?? (ref ? offerVariant(ref.product, null).variant : null);
    const mrp = ref ? variant?.effective_mrp ?? ref.product.mrp : null;
    const packG = packOf(item, ref?.product, variant);
    const units = Math.max(1, Math.ceil(monthlyPacks(item, packG) * DESK_CAPTURE));
    return {
      key: item.key,
      barcode: item.barcode,
      food_id: item.food_id,
      name: item.name ?? (ref ? displayName(ref.product.title, ref.product.brand) : null),
      brand: item.brand ?? ref?.product.brand ?? null,
      members: item.members,
      logs: item.logs,
      scans: item.scans,
      pack_label: packLabel(packG),
      est_units_month: units,
      mrp: mrp ?? null,
      reference: ref ? { title: ref.product.title, brand: ref.product.brand, variant: variant?.label || null } : null,
      est_margin_month: mrp ? Math.round(units * mrp * DESK_MARGIN) : null,
      suggested_category: guessGymCategory(`${item.name ?? ''} ${ref?.product.category ?? ''} ${item.category ?? ''}`),
    };
  });

  // The headline counts people once, however many of the packs they log.
  const top = items.slice(0, 5);
  let headline = null;
  if (top.length) {
    const foodIds = [...new Set(top.flatMap((i) => i.food_ids ?? []))];
    const codes = top.flatMap((i) => (i.barcode ? barcodeVariants(i.barcode) : []));
    const from = addDays(today(), -(DEMAND_WINDOW_DAYS - 1));
    const parts = [];
    const params = [];
    if (foodIds.length) {
      parts.push(`SELECT dl.member_id AS m FROM diet_log_entries e JOIN diet_logs dl ON dl.id = e.diet_log_id
                  WHERE dl.log_date >= ? AND e.food_id IN (${foodIds.map(() => '?').join(',')})`);
      params.push(from, ...foodIds);
    }
    if (codes.length) {
      parts.push(`SELECT member_id AS m FROM food_demand_events WHERE kind = 'scan' AND created_at >= datetime('now', ?)
                  AND barcode IN (${codes.map(() => '?').join(',')})`);
      params.push(`-${DEMAND_WINDOW_DAYS} days`, ...codes);
    }
    const members = parts.length ? get(`SELECT COUNT(DISTINCT m) AS n FROM (${parts.join(' UNION ALL ')})`, params).n : 0;
    const margins = top.map((i) => i.est_margin_month).filter((n) => n !== null);
    headline = {
      members,
      logs: top.reduce((sum, i) => sum + i.logs, 0),
      names: top.map((i) => i.name).filter(Boolean).slice(0, 3),
      count: top.length,
      // How many of them a listing priced: the rest add margin nobody can size yet.
      priced: margins.length,
      est_margin_month: margins.length ? margins.reduce((a, b) => a + b, 0) : null,
    };
  }

  return {
    window_days: DEMAND_WINDOW_DAYS,
    headline,
    items,
    assumptions: { capture_pct: Math.round(DESK_CAPTURE * 100), margin_pct: Math.round(DESK_MARGIN * 100) },
  };
}

/**
 * Puts a recommended pack on the desk shelf in one step: its details from a
 * listing or Open Food Facts (src/productBarcode.js) when it has a barcode,
 * from the tracked food otherwise; the price from the request, or the MRP a
 * listing carries.
 */
export async function stockFromDemand(payload) {
  const body = parse(payload, {
    key: { type: 'string', required: true, max: 40 },
    name: { type: 'string', min: 2, max: 120 },
    price: { type: 'number', min: 0, max: 1000000 },
    cost_price: { type: 'number', min: 0, max: 1000000 },
    stock_quantity: { type: 'int', min: 0, max: 100000, default: 0 },
    low_stock_at: { type: 'int', min: 0, max: 100000, default: 3 },
  });
  const recommended = gymShelfRecommendations({ limit: 50 }).items.find((i) => i.key === body.key);
  const item = recommended ?? gymFoodDemand().find((i) => i.key === body.key);
  if (!item) throw notFound('That pack is no longer in your members’ demand');

  let suggestion = null;
  if (item.barcode) {
    const res = await lookupGymBarcode(item.barcode);
    if (res.existing) throw conflict(`“${res.existing.name}” already has this barcode on your shelf`);
    suggestion = res.suggestion;
  }
  const name = (body.name || suggestion?.name || item.name || '').slice(0, 120);
  if (name.length < 2) throw badRequest('Give the product a name', { name: 'is required' });
  const price = body.price ?? suggestion?.price ?? item.mrp ?? null;
  if (price === null || price === undefined) throw badRequest('Set the price you will sell it at', { price: 'is required' });

  const info = run(
    `INSERT INTO gym_products (name, category, description, barcode, price, cost_price, stock_quantity, low_stock_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      name,
      suggestion?.category ?? item.suggested_category ?? guessGymCategory(name),
      suggestion?.description ?? null,
      item.barcode ?? null,
      price,
      body.cost_price ?? null,
      body.stock_quantity,
      body.low_stock_at,
    ],
  );
  return get('SELECT * FROM gym_products WHERE id = ?', [info.lastInsertRowid]);
}

/** Live holds per product, members' expired ones let go first. */
function expireHolds() {
  run("UPDATE gym_product_holds SET status = 'released', closed_at = datetime('now') WHERE status = 'held' AND hold_until <= datetime('now')");
}

/**
 * When the desk shelf runs out, and what to order: the faster of the last 7
 * and 30 days' sales, against what is on the shelf less what members asked
 * the desk to hold. A pack members log but nobody has bought here yet still
 * shows, so a sold-out tub with demand behind it is not mistaken for dead stock.
 */
export function gymReplenishment() {
  expireHolds();
  const d30 = addDays(today(), -29);
  const d7 = addDays(today(), -6);
  const products = all(
    `SELECT p.*,
            COALESCE((SELECT SUM(s.quantity) FROM gym_product_sales s WHERE s.product_id = p.id AND s.sold_on >= ?), 0) AS sold_30d,
            COALESCE((SELECT SUM(s.quantity) FROM gym_product_sales s WHERE s.product_id = p.id AND s.sold_on >= ?), 0) AS sold_7d,
            COALESCE((SELECT SUM(h.quantity) FROM gym_product_holds h WHERE h.product_id = p.id AND h.status = 'held'), 0) AS held
     FROM gym_products p WHERE p.active = 1`,
    [d30, d7],
  );
  const demand = gymFoodDemand();
  const STATUS_ORDER = { out: 0, soon: 1, low: 2, ok: 3 };
  return products
    .map((p) => {
      const demandRow = demand.find((item) => onDesk(item, [p]));
      const rate = Math.max(p.sold_30d / 30, p.sold_7d / 7);
      const available = p.stock_quantity - p.held;
      const daysLeft = rate > 0 ? Math.max(0, Math.floor(available / rate)) : null;
      const target = Math.ceil(rate * (RESTOCK_LEAD_DAYS + RESTOCK_COVER_DAYS));
      let reorder = Math.max(0, target - available);
      const wanted = rate > 0 || (demandRow?.members ?? 0) > 0;
      // No sales yet but members are logging it: a first order sized to them.
      if (!rate && wanted && available <= p.low_stock_at) reorder = Math.max(reorder, Math.ceil(demandRow.members * DESK_CAPTURE));
      let status = 'ok';
      if (available <= 0 && wanted) status = 'out';
      else if (daysLeft !== null && daysLeft <= RESTOCK_LEAD_DAYS + 2) status = 'soon';
      else if (p.stock_quantity <= p.low_stock_at) status = 'low';
      return {
        product_id: p.id,
        name: p.name,
        price: p.price,
        stock_quantity: p.stock_quantity,
        held: p.held,
        available,
        sold_30d: p.sold_30d,
        sold_7d: p.sold_7d,
        per_week: round1(rate * 7),
        days_left: daysLeft,
        reorder_qty: status === 'ok' ? 0 : reorder,
        demand_members: demandRow?.members ?? 0,
        status,
      };
    })
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (a.days_left ?? 1e9) - (b.days_left ?? 1e9) || a.name.localeCompare(b.name));
}

/* ── Desk holds ───────────────────────────────────────────────────────── */

const liveHoldWhere = "h.status = 'held' AND h.hold_until > datetime('now')";

/** What the desk is keeping for members right now, oldest first. */
export function listDeskHolds() {
  expireHolds();
  return all(
    `SELECT h.*, p.name AS product_name, p.price, p.stock_quantity, m.code AS member_code, m.first_name, m.last_name, m.phone
     FROM gym_product_holds h JOIN gym_products p ON p.id = h.product_id JOIN members m ON m.id = h.member_id
     WHERE ${liveHoldWhere} ORDER BY h.created_at, h.id`,
  );
}

export function memberDeskHolds(memberId) {
  return all(
    `SELECT h.id, h.product_id, h.quantity, h.hold_until, h.created_at, p.name AS product_name, p.price
     FROM gym_product_holds h JOIN gym_products p ON p.id = h.product_id
     WHERE h.member_id = ? AND ${liveHoldWhere} ORDER BY h.created_at`,
    [memberId],
  );
}

/**
 * "Keep one for me": reserves desk stock for a member for HOLD_HOURS. Asking
 * again for the same product is the same hold. Others' holds count against
 * what is left, so two members cannot both be promised the last bar.
 */
export function createDeskHold(memberId, payload) {
  const body = parse(payload, {
    product_id: { type: 'int', required: true, min: 1 },
    quantity: { type: 'int', min: 1, max: 5, default: 1 },
  });
  expireHolds();
  return tx(() => {
    const product = get('SELECT * FROM gym_products WHERE id = ? AND active = 1', [body.product_id]);
    if (!product) throw notFound('That product is not at the desk any more');
    const mine = get(`SELECT * FROM gym_product_holds h WHERE h.member_id = ? AND h.product_id = ? AND ${liveHoldWhere}`, [memberId, product.id]);
    if (mine) return { hold: mine, product, created: false };
    const { n: held } = get(`SELECT COALESCE(SUM(quantity), 0) AS n FROM gym_product_holds h WHERE h.product_id = ? AND ${liveHoldWhere}`, [product.id]);
    if (product.stock_quantity - held < body.quantity) throw conflict(`${product.name} just ran out at the desk`);
    const info = run(
      `INSERT INTO gym_product_holds (product_id, member_id, quantity, hold_until) VALUES (?, ?, ?, datetime('now', ?))`,
      [product.id, memberId, body.quantity, `+${HOLD_HOURS} hours`],
    );
    return { hold: get('SELECT * FROM gym_product_holds WHERE id = ?', [info.lastInsertRowid]), product, created: true };
  });
}

/** Lets a hold go — the member changed their mind, or the desk gave up. */
export function releaseDeskHold(id, { memberId } = {}) {
  const hold = get(
    `SELECT * FROM gym_product_holds h WHERE h.id = ? AND h.status = 'held'${memberId ? ' AND h.member_id = ?' : ''}`,
    memberId ? [id, memberId] : [id],
  );
  if (!hold) throw notFound('That hold has already ended');
  run("UPDATE gym_product_holds SET status = 'released', closed_at = datetime('now') WHERE id = ?", [hold.id]);
  return { released: true };
}

export function liveDeskHold(id) {
  expireHolds();
  const hold = get(`SELECT * FROM gym_product_holds h WHERE h.id = ? AND ${liveHoldWhere}`, [id]);
  if (!hold) throw notFound('That hold has already ended');
  return hold;
}

export function markHoldCollected(id, saleId) {
  run("UPDATE gym_product_holds SET status = 'collected', sale_id = ?, closed_at = datetime('now') WHERE id = ?", [saleId, id]);
}

/* ── Across gyms: the registry's copy ─────────────────────────────────── */

const { one: regOne, many: regMany, exec: regExec, tx: regTx } = storeRegistry;

/**
 * Copies this gym's demand into the registry, as counts — run inside the
 * gym's own tenant context (server.js's hourly sweep, or a reader finding the
 * copy stale). Also prunes scans and searches past their retention.
 */
export function refreshDemandRollup(slug) {
  const items = gymFoodDemand();
  const queries = gymSearchDemand();
  const activeMembers = get("SELECT COUNT(*) AS n FROM members WHERE status = 'active'")?.n ?? 0;
  run('DELETE FROM food_demand_events WHERE created_at < datetime(\'now\', ?)', [`-${EVENT_RETENTION_DAYS} days`]);
  regTx(() => {
    regExec('DELETE FROM food_demand_rollup WHERE tenant_slug = ?', slug);
    regExec('DELETE FROM food_demand_queries WHERE tenant_slug = ?', slug);
    for (const i of items.slice(0, 500)) {
      regExec(
        `INSERT INTO food_demand_rollup
           (tenant_slug, item_key, barcode, name, brand, category, pack_size_g, serving_size_g, members, logs, scans, grams, found)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        slug,
        i.barcode ?? `name:${tokens(i.name).join(' ')}`,
        i.barcode,
        i.name,
        i.brand,
        i.category,
        i.pack_size_g,
        i.serving_size_g,
        i.members,
        i.logs,
        i.scans,
        i.grams,
        i.found,
      );
    }
    for (const q of queries) {
      regExec(
        'INSERT INTO food_demand_queries (tenant_slug, query, members, searches, misses) VALUES (?, ?, ?, ?, ?)',
        slug,
        q.query,
        q.members,
        q.searches,
        q.misses,
      );
    }
    regExec(
      `INSERT INTO food_demand_refreshes (tenant_slug, refreshed_at, window_days, active_members) VALUES (?, datetime('now'), ?, ?)
       ON CONFLICT (tenant_slug) DO UPDATE SET refreshed_at = excluded.refreshed_at, window_days = excluded.window_days,
         active_members = excluded.active_members`,
      slug,
      DEMAND_WINDOW_DAYS,
      activeMembers,
    );
  });
  return { items: items.length, queries: queries.length };
}

/** Refreshes each gym whose registry copy is missing or older than the limit
 * (`force`: every one). A gym that fails is skipped, not fatal. */
export function refreshStaleRollups(slugs, { force = false } = {}) {
  if (!slugs.length) return;
  const fresh = new Set(
    force
      ? []
      : regMany(
          `SELECT tenant_slug FROM food_demand_refreshes WHERE refreshed_at >= datetime('now', ?)
           AND tenant_slug IN (${slugs.map(() => '?').join(',')})`,
          `-${ROLLUP_STALE_MINUTES} minutes`,
          ...slugs,
        ).map((r) => r.tenant_slug),
  );
  for (const slug of slugs) {
    if (fresh.has(slug)) continue;
    try {
      inTenant(slug, () => refreshDemandRollup(slug));
    } catch (err) {
      console.error(`[demand:${slug}] could not refresh:`, err.message);
    }
  }
}

function tenantMeta(slug) {
  const tenant = slug === DEFAULT_TENANT_SLUG ? null : findTenantBySlug(slug);
  return { slug, gym_name: tenant?.gym_name || tenant?.display_name || slug, city: tenant?.city || null };
}

/** Rollup rows of many gyms folded into one row per pack. */
function foldRollup(rows) {
  const items = new Map();
  for (const r of rows) {
    const key = r.barcode ? canonicalBarcode(r.barcode) : r.item_key;
    let item = items.get(key);
    if (!item) {
      item = { key, barcode: r.barcode ? canonicalBarcode(r.barcode) : null, name: r.name, brand: r.brand, category: r.category,
        pack_size_g: r.pack_size_g, found: r.found, members: 0, logs: 0, scans: 0, grams: 0, gyms: new Map() };
      items.set(key, item);
    }
    item.name ??= r.name;
    item.brand ??= r.brand;
    item.pack_size_g ??= r.pack_size_g;
    item.found = Math.max(item.found, r.found);
    item.members += r.members;
    item.logs += r.logs;
    item.scans += r.scans;
    item.grams += r.grams;
    const cell = item.gyms.get(r.tenant_slug) ?? { members: 0, logs: 0, scans: 0 };
    cell.members += r.members;
    cell.logs += r.logs;
    cell.scans += r.scans;
    item.gyms.set(r.tenant_slug, cell);
  }
  return [...items.values()];
}

/** On this shelf, and buyable? 'stocked', 'out_of_stock', 'hidden' or 'missing'. */
function shelfStatus(item, products) {
  const hit = onShelf(item, products);
  if (!hit) return { status: 'missing', product_id: null, title: null };
  const { in_stock: inStock } = offerVariant(hit.product, hit.variant);
  return {
    status: !hit.product.active ? 'hidden' : inStock ? 'stocked' : 'out_of_stock',
    product_id: hit.product.id,
    title: hit.product.title,
  };
}

/**
 * A partner shop's (or dark store's) demand heatmap: each pack its gyms'
 * members log or scan, one column per gym, against the shop's own shelf. A
 * pack shows once PRIVACY_MIN_MEMBERS members log it across the shop's gyms,
 * and one gym's figure only when that many log it there.
 */
export function sellerDemandMap(sellerId, { limit = 60 } = {}) {
  const seller = regOne('SELECT * FROM store_sellers WHERE id = ?', sellerId);
  if (!seller) throw notFound('Shop not found');
  const slugs = regMany('SELECT tenant_slug FROM store_seller_gyms WHERE seller_id = ? ORDER BY tenant_slug', sellerId).map((r) => r.tenant_slug);
  const vertical = seller.vertical ?? 'gym';
  if (vertical !== 'gym' || !slugs.length) {
    return { window_days: DEMAND_WINDOW_DAYS, min_members: PRIVACY_MIN_MEMBERS, gyms: slugs.map(tenantMeta), items: [], supported: vertical === 'gym' };
  }
  refreshStaleRollups(slugs);
  const marks = slugs.map(() => '?').join(',');
  const rows = regMany(`SELECT * FROM food_demand_rollup WHERE tenant_slug IN (${marks})`, ...slugs);
  const refreshed = new Map(regMany(`SELECT * FROM food_demand_refreshes WHERE tenant_slug IN (${marks})`, ...slugs).map((r) => [r.tenant_slug, r]));
  const shelf = listStoreProducts({ sellerId });

  const items = foldRollup(rows)
    .filter((item) => item.members >= PRIVACY_MIN_MEMBERS && (item.name || item.barcode))
    .sort((a, b) => b.members - a.members || b.logs - a.logs)
    .slice(0, limit);
  const peak = Math.max(1, ...items.flatMap((item) => [...item.gyms.values()].map((c) => c.members)));

  return {
    window_days: DEMAND_WINDOW_DAYS,
    min_members: PRIVACY_MIN_MEMBERS,
    supported: true,
    gyms: slugs.map((slug) => ({ ...tenantMeta(slug), active_members: refreshed.get(slug)?.active_members ?? null, refreshed_at: refreshed.get(slug)?.refreshed_at ?? null })),
    items: items.map((item) => ({
      key: item.key,
      barcode: item.barcode,
      name: item.name,
      brand: item.brand,
      pack_label: packLabel(item.pack_size_g),
      members: item.members,
      logs: item.logs,
      scans: item.scans,
      shelf: shelfStatus(item, shelf),
      cells: Object.fromEntries(
        slugs.map((slug) => {
          const cell = item.gyms.get(slug);
          if (!cell) return [slug, null];
          if (cell.members < PRIVACY_MIN_MEMBERS) return [slug, { few: true, heat: round2(cell.members / peak) }];
          return [slug, { members: cell.members, logs: cell.logs, heat: round2(cell.members / peak) }];
        }),
      ),
    })),
  };
}

/**
 * The operator's onboarding queue: packs members across the platform log and
 * scan that no shelf sells ('missing') or only a partner shop does
 * ('shop_only'), ranked by how many members at how many gyms; the searches
 * for packs nothing in the store answers; and where the demand is, by city.
 */
export function platformDemandPriorities({ limit = 40, force = false } = {}) {
  const tenants = listTenants().filter((t) => t.status !== 'cancelled' && storeVerticalOfType(t.business_type) === 'gym');
  const slugs = tenants.map((t) => t.slug);
  refreshStaleRollups(slugs, { force });
  const city = new Map(tenants.map((t) => [t.slug, t.city || null]));
  const marks = slugs.map(() => '?').join(',');
  const rows = slugs.length ? regMany(`SELECT * FROM food_demand_rollup WHERE tenant_slug IN (${marks})`, ...slugs) : [];
  const queryRows = slugs.length ? regMany(`SELECT * FROM food_demand_queries WHERE tenant_slug IN (${marks})`, ...slugs) : [];

  const catalogue = gymStoreCatalogue();
  const central = catalogue.filter((p) => p.seller_id === null);
  const shops = catalogue.filter((p) => p.seller_id !== null);

  const items = foldRollup(rows).map((item) => {
    const listed = onShelf(item, central);
    const shop = listed ? null : onShelf(item, shops);
    const status = listed ? 'listed' : shop ? 'shop_only' : 'missing';
    const cities = [...new Set([...item.gyms.keys()].map((s) => city.get(s)).filter(Boolean))];
    return {
      key: item.key,
      barcode: item.barcode,
      name: item.name,
      brand: item.brand,
      pack_label: packLabel(item.pack_size_g),
      found: Boolean(item.found),
      members: item.members,
      logs: item.logs,
      scans: item.scans,
      gyms: item.gyms.size,
      cities,
      status,
      // Breadth beats depth: five gyms with three members each is a SKU, one
      // gym with fifteen may be one trainer's favourite.
      score: item.members + item.gyms.size * 3 + item.scans * 0.5,
    };
  });
  const STATUS_RANK = { missing: 0, shop_only: 1, listed: 2 };
  items.sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.score - a.score);

  const queries = new Map();
  for (const q of queryRows) {
    const row = queries.get(q.query) ?? { query: q.query, members: 0, searches: 0, misses: 0, gyms: 0 };
    row.members += q.members;
    row.searches += q.searches;
    row.misses += q.misses;
    row.gyms += 1;
    queries.set(q.query, row);
  }
  const unanswered = [...queries.values()]
    .filter((q) => !onShelf({ query: q.query }, catalogue))
    .sort((a, b) => b.members - a.members || b.gyms - a.gyms || b.searches - a.searches)
    .slice(0, 25);

  const byCity = new Map();
  for (const r of rows) {
    const c = city.get(r.tenant_slug) || 'Unknown city';
    const row = byCity.get(c) ?? { city: c, gyms: new Set(), members: 0, missing: 0 };
    row.gyms.add(r.tenant_slug);
    row.members += r.members;
    byCity.set(c, row);
  }
  const missingKeys = new Set(items.filter((i) => i.status !== 'listed').map((i) => i.key));
  for (const r of rows) {
    const key = r.barcode ? canonicalBarcode(r.barcode) : r.item_key;
    if (missingKeys.has(key)) byCity.get(city.get(r.tenant_slug) || 'Unknown city').missing += r.members;
  }

  const refreshed = slugs.length
    ? regOne(`SELECT MIN(refreshed_at) AS oldest, MAX(refreshed_at) AS newest FROM food_demand_refreshes WHERE tenant_slug IN (${marks})`, ...slugs)
    : null;
  return {
    window_days: DEMAND_WINDOW_DAYS,
    gyms: slugs.length,
    refreshed,
    summary: {
      packs: items.length,
      missing: items.filter((i) => i.status === 'missing').length,
      shop_only: items.filter((i) => i.status === 'shop_only').length,
      unanswered_searches: unanswered.length,
    },
    items: items.slice(0, limit),
    queries: unanswered,
    cities: [...byCity.values()]
      .map((c) => ({ city: c.city, gyms: c.gyms.size, members: c.members, unmet: c.missing }))
      .sort((a, b) => b.unmet - a.unmet || b.members - a.members),
  };
}

/* ── For the member, inside the Diet tab ─────────────────────────────── */

/** The gym's shelf to buy from right now, or null when the store is shut. */
function memberShelf(tenantSlug) {
  const { seller, sellerId, vertical } = catalogFor(tenantSlug);
  const settings = storeSettings(vertical);
  if (vertical !== 'gym' || settings.store_status !== 'live') return null;
  return {
    seller,
    products: listStoreProducts({ activeOnly: true, sellerId, vertical }),
    express: expressFor(seller),
    delivery_eta: seller?.delivery_eta || settings.delivery_eta,
    payments_ready: isRazorpayOrdersConfigured(),
  };
}

/** Desk stock with what other members hold taken off, and this member's own hold. */
function deskProducts(memberId) {
  expireHolds();
  return all(
    `SELECT p.*,
            COALESCE((SELECT SUM(h.quantity) FROM gym_product_holds h WHERE h.product_id = p.id AND ${liveHoldWhere} AND h.member_id != ?), 0) AS held_by_others,
            (SELECT h.id FROM gym_product_holds h WHERE h.product_id = p.id AND ${liveHoldWhere} AND h.member_id = ?) AS my_hold_id
     FROM gym_products p WHERE p.active = 1`,
    [memberId, memberId],
  );
}

function deskOffer(item, memberId) {
  const hit = onDesk(item, deskProducts(memberId));
  if (!hit) return null;
  const available = hit.stock_quantity - hit.held_by_others;
  if (available <= 0 && !hit.my_hold_id) return null;
  return { product_id: hit.id, name: hit.name, price: hit.price, available: Math.max(0, available), hold_id: hit.my_hold_id ?? null };
}

function storeOffer(item, shelf) {
  if (!shelf) return null;
  const hit = onShelf(item, shelf.products);
  if (!hit) return null;
  const { variant, in_stock: inStock } = offerVariant(hit.product, hit.variant);
  if (!inStock) return null;
  return {
    product_id: hit.product.id,
    variant_id: variant?.id ?? null,
    title: hit.product.title,
    brand: hit.product.brand,
    variant_label: variant?.label || null,
    image_url: hit.product.image_url,
    price: variant ? variant.effective_price : hit.product.price,
    mrp: variant ? variant.effective_mrp : hit.product.mrp,
    exact: hit.exact,
    pack_g: packOf(item, hit.product, variant),
    seller_name: shelf.seller?.name ?? null,
    express: shelf.express,
    delivery_eta: shelf.delivery_eta,
    payments_ready: shelf.payments_ready,
  };
}

/**
 * How fast this member gets through a pack, and — when the app knows the
 * pack they bought — how much of it is left. A purchase is a paid store order
 * of the same listing (or one alike by name), or a desk sale of the same
 * product, whichever is newer.
 */
function memberSupply(tenantSlug, memberId, food, store, desk, inLog = (fn) => fn(memberId)) {
  if (!food) return null;
  const since14 = addDays(today(), -13);
  const recent = inLog((logId) => get(
    `SELECT COUNT(*) AS logs, COUNT(DISTINCT dl.log_date) AS days,
            COALESCE(SUM(CASE WHEN f.serving_unit IN ('100g', '100ml') THEN e.quantity * 100
                              WHEN f.serving_size_g IS NOT NULL THEN e.quantity * f.serving_size_g ELSE 0 END), 0) AS grams
     FROM diet_log_entries e JOIN diet_logs dl ON dl.id = e.diet_log_id JOIN food_library f ON f.id = e.food_id
     WHERE dl.member_id = ? AND e.food_id = ? AND dl.log_date >= ?`,
    [logId, food.id, since14],
  ));
  const dailyGrams = recent.grams / 14;

  // The newest purchase this app saw.
  let bought = null;
  const orders = regMany(
    `SELECT o.paid_at, i.product_id, i.title, i.brand, i.variant_label, i.quantity FROM store_orders o
     JOIN store_order_items i ON i.order_id = o.id
     WHERE o.tenant_slug = ? AND o.member_id = ? AND o.payment_status = 'paid' AND o.fulfillment_status != 'cancelled'
     ORDER BY o.paid_at DESC LIMIT 40`,
    tenantSlug,
    memberId,
  );
  const item = { name: displayName(food.name, food.brand), brand: food.brand, barcode: food.barcode };
  const order = orders.find(
    (o) => (store && o.product_id === store.product_id) || (sameBrand(food.brand, o.title, o.brand) !== false && similarity(item.name, `${o.brand ?? ''} ${o.title}`) >= MATCH_AT),
  );
  if (order) {
    const grams = food.pack_size_g || packGrams(order.variant_label) || packGrams(order.title) || store?.pack_g || null;
    bought = { on: String(order.paid_at).slice(0, 10), source: 'store', grams: grams ? grams * order.quantity : null };
  }
  if (desk) {
    const sale = get(
      'SELECT sold_on, quantity FROM gym_product_sales WHERE member_id = ? AND product_id = ? ORDER BY sold_on DESC, id DESC LIMIT 1',
      [memberId, desk.product_id],
    );
    if (sale && (!bought || sale.sold_on > bought.on)) {
      const grams = food.pack_size_g || packGrams(desk.name) || null;
      bought = { on: sale.sold_on, source: 'desk', grams: grams ? grams * sale.quantity : null };
    }
  }

  let pctUsed = null;
  let daysLeft = null;
  if (bought?.grams) {
    const { grams: used } = get(
      `SELECT COALESCE(SUM(CASE WHEN f.serving_unit IN ('100g', '100ml') THEN e.quantity * 100
                                WHEN f.serving_size_g IS NOT NULL THEN e.quantity * f.serving_size_g ELSE 0 END), 0) AS grams
       FROM diet_log_entries e JOIN diet_logs dl ON dl.id = e.diet_log_id JOIN food_library f ON f.id = e.food_id
       WHERE dl.member_id = ? AND e.food_id = ? AND dl.log_date >= ?`,
      [memberId, food.id, bought.on],
    );
    pctUsed = Math.min(100, Math.round((used / bought.grams) * 100));
    daysLeft = dailyGrams > 0 ? Math.max(0, Math.round((bought.grams - used) / dailyGrams)) : null;
  }
  const packG = food.pack_size_g || store?.pack_g || null;
  return {
    logs_14d: recent.logs,
    days_14d: recent.days,
    per_week: round1((recent.logs / 14) * 7),
    recurring: recent.days >= 3,
    bought_on: bought?.on ?? null,
    bought_from: bought?.source ?? null,
    pct_used: pctUsed,
    days_left: daysLeft,
    // No purchase on record: how long a whole pack lasts at this pace.
    lasts_days: !bought && packG && dailyGrams > 0 ? Math.round(packG / dailyGrams) : null,
    pack_label: packLabel(packG),
  };
}

const MATCH_CONTEXTS = ['search', 'scan', 'detail', 'log'];

/**
 * The Diet tab's "available near you" card for one food, scan or search:
 * the gym's front desk if its shelf has it, and the gym's store — in 10
 * minutes when its shop does express — if that does. Null when neither has
 * it, and for a food that is not a pack at all.
 *
 * After a log (`context: 'log'`) the card only comes back for something the
 * member logs regularly or is about to run out of, so logging a bar once
 * does not turn every meal into an advert.
 */
export function memberShopMatch({ tenantSlug, memberId, foodId, barcode, q, context = 'detail', inLog = (fn) => fn(memberId) }) {
  if (!MATCH_CONTEXTS.includes(context)) throw badRequest(`Context must be one of: ${MATCH_CONTEXTS.join(', ')}`, { context: 'is invalid' });
  // Foods come from the library the member logs against (their GymVym account
  // when linked), so food ids and the supply estimate line up with their log.
  let food = foodId ? inLog(() => get('SELECT * FROM food_library WHERE id = ?', [foodId])) : null;
  let code = null;
  if (!food && barcode) {
    code = normaliseBarcode(barcode);
    const forms = barcodeVariants(code);
    food = inLog(() => get(`SELECT * FROM food_library WHERE barcode IN (${forms.map(() => '?').join(',')}) LIMIT 1`, forms));
  }
  let item;
  if (food) {
    // Rice or dal is nobody's product; milk or eggs may well be at the desk.
    if (isHousehold(food.name)) return { match: null };
    const group = food.barcode || food.brand ? null : stockGroupOf(food.name);
    item = group
      ? { barcode: null, name: group.label, brand: null, pack_size_g: group.pack_g }
      : { barcode: food.barcode, name: displayName(food.name, food.brand), brand: food.brand, pack_size_g: food.pack_size_g };
  } else if (code) {
    item = { barcode: code, name: null };
  } else if (q && normaliseQuery(q).length >= 3) {
    item = { query: q };
  } else {
    return { match: null };
  }

  const desk = deskOffer(item, memberId);
  const store = storeOffer(item, memberShelf(tenantSlug));
  if (!desk && !store) return { match: null };
  const supply = food ? memberSupply(tenantSlug, memberId, food, store, desk, inLog) : null;
  if (context === 'log' && !(supply?.recurring || (supply?.days_left !== null && supply?.days_left !== undefined && supply.days_left <= 7))) {
    return { match: null };
  }
  return {
    match: {
      context,
      title: item.name ?? store?.title ?? desk?.name,
      food_id: food?.id ?? null,
      desk,
      store,
      supply,
    },
  };
}

/** Protein per unit of a desk product, from the library food with its barcode. */
function deskProtein(food) {
  if (!food || !['100g', '100ml'].includes(food.serving_unit)) return null;
  const single = food.pack_size_g && food.pack_size_g <= 120;
  const grams = single ? food.pack_size_g : food.serving_size_g;
  if (!grams) return null;
  return { protein_g: round1((food.protein_g * grams) / 100), per: single ? 'per pack' : 'per serving' };
}

/**
 * "You're 40 g short on protein today": up to three packs near the member
 * that close the gap — the front desk's first (it is in the building), then
 * the store's express shelf, then its regular one.
 */
export function memberGapPicks({ tenantSlug, memberId, proteinLeft }) {
  const gap = Number(proteinLeft);
  if (!(gap >= 15)) return { picks: [] };
  const picks = [];

  for (const p of deskProducts(memberId)) {
    if (!p.barcode || p.stock_quantity - p.held_by_others <= 0) continue;
    const forms = barcodeVariants(String(p.barcode));
    const food = get(`SELECT * FROM food_library WHERE barcode IN (${forms.map(() => '?').join(',')}) LIMIT 1`, forms);
    const protein = deskProtein(food);
    if (!protein || protein.protein_g < 8) continue;
    picks.push({ channel: 'desk', title: p.name, ...protein, price: p.price, desk_product_id: p.id, hold_id: p.my_hold_id ?? null });
  }

  const shelf = memberShelf(tenantSlug);
  for (const p of shelf?.products ?? []) {
    const protein = Number(p.nutrition_facts?.protein_g);
    if (!(protein >= 8)) continue;
    const { variant, in_stock: inStock } = offerVariant(p, null);
    if (!inStock) continue;
    picks.push({
      channel: shelf.express ? 'express' : 'delivery',
      title: displayName(p.title, p.brand),
      protein_g: round1(protein),
      per: 'per serving',
      price: variant ? variant.effective_price : p.price,
      product_id: p.id,
      variant_id: variant?.id ?? null,
      variant_label: variant?.label || null,
      image_url: p.image_url,
      eta: shelf.express ? shelf.express.eta : shelf.delivery_eta,
      payments_ready: shelf.payments_ready,
    });
  }

  const RANK = { desk: 0, express: 1, delivery: 2 };
  const want = Math.min(gap, 30);
  picks.sort((a, b) => RANK[a.channel] - RANK[b.channel] || Math.abs(a.protein_g - want) - Math.abs(b.protein_g - want));
  return { protein_left: round1(gap), picks: picks.slice(0, 3) };
}
