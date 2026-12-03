/**
 * How much of a food someone ate, in the words they think in: "1 katori",
 * "2 rotis", "1 tbsp", "1 scoop" — not only grams.
 *
 * A food's figures stay on one basis (per 100 g / 100 ml for most, or per
 * piece for a few older foods such as "1 egg (50g)"), and every portion is a
 * weight on that basis. So logging "1.5 katori of dal" is 1.5 × 150 g = 2.25
 * × the per-100 g figures, worked out here and nowhere else.
 *
 * Where a food's portions come from, in order:
 *   1. its own serving (serving_size_g / serving_label) — the label's serving
 *      for a pack, the catalogue's typical portion otherwise
 *   2. the portions stored with it (`portion_options`, set in the catalogue)
 *   3. failing those, sensible defaults for what it is — a katori for a dal,
 *      a teaspoon for an oil, a scoop for whey (DEFAULT_RULES)
 */

import { badRequest } from './errors.js';
import { basisGrams } from './foodValidation.js';

const MAX_PORTIONS = 8;
const PER_100 = /^100\s?(g|ml)$/i;

const round1 = (n) => Math.round(n * 10) / 10;

/* ── Stored portions ──────────────────────────────────────────────────── */

/**
 * Portions as the catalogue's import sheet or the console's form writes them
 * — "1 katori=150; 1 bowl=250", "katori:150 | bowl: 250 g" — or as an array
 * of { label, grams } → a clean array. Throws on anything unreadable, since
 * a portion with the wrong weight logs the wrong food.
 */
export function parsePortions(value) {
  if (value === undefined || value === null || value === '') return [];
  let items;
  if (Array.isArray(value)) {
    items = value.map((p) => ({ label: p?.label ?? p?.name, grams: p?.grams ?? p?.g }));
  } else if (typeof value === 'string' && value.trim().startsWith('[')) {
    try {
      return parsePortions(JSON.parse(value));
    } catch (err) {
      if (err.status) throw err;
      throw badRequest('Portions are not readable', { portion_options: 'use e.g. 1 katori=150; 1 bowl=250' });
    }
  } else {
    items = String(value)
      .split(/[;|\n]+/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const m = /^(.+?)\s*[=:]\s*(\d+(?:\.\d+)?)\s*(?:g|gm|grams?|ml)?$/i.exec(part);
        if (!m) throw badRequest(`"${part}" is not a portion`, { portion_options: 'use e.g. 1 katori=150; 1 bowl=250' });
        return { label: m[1], grams: Number(m[2]) };
      });
  }
  const out = [];
  for (const item of items) {
    let label = String(item.label ?? '').trim().replace(/\s+/g, ' ');
    const grams = Number(item.grams);
    if (!label || label.length > 40) throw badRequest('Each portion needs a name of up to 40 characters', { portion_options: 'name too long' });
    if (!Number.isFinite(grams) || grams < 0.5 || grams > 3000) {
      throw badRequest(`"${label}" needs a weight between 0.5 and 3000 g`, { portion_options: 'weight out of range' });
    }
    // "katori" reads as "1 katori".
    if (!/^\d/.test(label)) label = `1 ${label}`;
    if (!out.some((p) => p.label.toLowerCase() === label.toLowerCase())) out.push({ label, grams: round1(grams) });
  }
  if (out.length > MAX_PORTIONS) throw badRequest(`At most ${MAX_PORTIONS} portions per food`, { portion_options: `at most ${MAX_PORTIONS}` });
  return out;
}

/** For the database: JSON text, or null for none. */
export function storePortions(value) {
  const list = parsePortions(value);
  return list.length ? JSON.stringify(list) : null;
}

/** For a sheet or a form: "1 katori=150; 1 bowl=250". */
export function portionsText(stored) {
  try {
    return parsePortions(stored).map((p) => `${p.label}=${p.grams}`).join('; ');
  } catch {
    return '';
  }
}

/* ── Raw or cooked ────────────────────────────────────────────────────── */

const RAW = /\b(raw|uncooked)\b|\((?:[^)]*,\s*)?dry(?:,[^)]*)?\)/i;
const COOKED = /\b(cooked|boiled|steamed|grilled|roasted|baked|fried|pan-fried|scrambled|stewed|poached)\b/i;

/**
 * 'raw' for a food weighed before cooking ("Toor Dal (raw)", "Oats (dry)"),
 * 'cooked' for one weighed after, null when the name does not say. The single
 * most common logging slip is 100 g of cooked rice entered as raw rice —
 * three times the calories — so the app puts this next to every food.
 */
export function prepState(name) {
  const text = String(name ?? '');
  if (RAW.test(text)) return 'raw';
  if (COOKED.test(text)) return 'cooked';
  return null;
}

/* ── Defaults by kind of food ─────────────────────────────────────────── */

/** For foods with no portions of their own, by what the name says they are.
 * The first rule that matches wins; raw ingredients skip the dish rules. */
const DEFAULT_RULES = [
  { test: /\b(peanut|almond|nut|cashew)\s+butter\b/, portions: [['1 tbsp', 16], ['1 tsp', 5]] },
  { test: /\b(oil|ghee|butter|mayonnaise|mayo|margarine)\b/, portions: [['1 tsp', 5], ['1 tbsp', 14]] },
  { test: /\b(whey|casein|protein powder|plant protein|mass gainer|gainer)\b/, portions: [['1 scoop', 30]] },
  { test: /\b(sugar|jaggery|gur)\b/, portions: [['1 tsp', 4], ['1 tbsp', 12]] },
  { test: /\bhoney\b/, portions: [['1 tsp', 7], ['1 tbsp', 21]] },
  { test: /\b(flour|atta|maida|besan|sooji|semolina|sattu)\b/, portions: [['1 tbsp', 8], ['1 cup', 120]] },
  { test: /\b(curd|dahi|yogh?urt|raita)\b/, portions: [['1 katori', 100], ['1 bowl', 200]] },
  { liquid: true, test: /./, portions: [['1 glass', 250], ['1 cup', 150]] },
  { cooked: true, test: /\b(dal|daal|curry|sabzi|sambar|rasam|kadhi|chole|rajma|bharta|korma|makhani|saag|keema|khichdi|stew|soup)\b/, portions: [['1 katori', 150], ['1 bowl', 250]] },
  { cooked: true, test: /\b(rice|biryani|pulao|pulav|poha|upma|pongal|noodles|pasta|spaghetti|couscous|quinoa)\b/, portions: [['1 katori', 150], ['1 plate', 250]] },
  { test: /\b(almonds?|cashews?|walnuts?|pistachios?|peanuts?|hazelnuts?|nuts?|seeds?|raisins?|makhana|chana)\b/, portions: [['1 handful', 30], ['1 tbsp', 10]] },
];

function defaultPortions(food, measure) {
  const name = String(food.name ?? '').toLowerCase();
  const raw = prepState(food.name) === 'raw';
  for (const rule of DEFAULT_RULES) {
    if (rule.liquid && measure !== 'ml') continue;
    if (rule.cooked && raw) continue;
    if (rule.test.test(name)) return rule.portions.map(([label, grams]) => ({ label, grams }));
  }
  return [];
}

/* ── A food's portions ────────────────────────────────────────────────── */

const withWeight = (label, grams, measure) =>
  /\(\s*\d/.test(label) ? label : `${label} (${round1(grams)}${measure})`;

const keyOf = (label) => label.toLowerCase().replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'portion';

/**
 * Every way to count `food`, as { key, label, grams, qty }: `qty` is how many
 * of the food's serving_unit one of this portion is — what the diary
 * multiplies the figures by. A per-100 g food's 150 g katori is qty 1.5.
 *
 * A food counted in servings ("1 egg (50g)") offers that serving (qty 1),
 * plus any stored portions when the serving's weight is known.
 */
export function portionsFor(food) {
  if (!food) return [];
  const unit = String(food.serving_unit ?? '100g');
  const per100 = PER_100.exec(unit);
  const measure = per100 ? per100[1].toLowerCase() : /ml/i.test(unit) ? 'ml' : 'g';
  const base = per100 ? 100 : basisGrams(unit);
  const out = [];
  const add = (label, grams, qty) => {
    const key = keyOf(label);
    if (out.some((p) => p.key === key || (grams && p.grams === grams && p.label.toLowerCase() === label.toLowerCase()))) return;
    out.push({ key, label, grams: grams ? round1(grams) : null, qty: Math.round(qty * 10000) / 10000 });
  };

  if (!per100) add(unit, base, 1);
  if (!base) return out;

  if (per100 && food.serving_size_g) {
    add(withWeight(food.serving_label || '1 serving', food.serving_size_g, measure), food.serving_size_g, food.serving_size_g / base);
  }
  let stored = [];
  try {
    stored = parsePortions(food.portion_options);
  } catch {
    stored = [];
  }
  for (const p of stored) add(withWeight(p.label, p.grams, measure), p.grams, p.grams / base);
  if (per100 && out.length < 2) {
    for (const p of defaultPortions(food, measure)) add(withWeight(p.label, p.grams, measure), p.grams, p.grams / base);
  }
  return out.slice(0, MAX_PORTIONS + 1);
}

const PLURAL = /^(egg|slice|piece|cup|glass|bowl|plate|scoop|fillet|wing|drumstick|date|fig|cake|bar|roti|paratha|dosa|idli|vada|poori|samosa|cube|handful|katori|tbsp|tsp|chilla|thepla|naan|pav|papad)$/;
const formatAmount = (n) => String(Math.round(n * 100) / 100);

/**
 * What the diary shows for `amount` of `portion`: "1 katori (150 g)",
 * "2 rotis (80 g)", "1.5 × 3 oz (128 g)".
 */
export function portionText(portion, amount, measure = 'g') {
  if (amount === 1) return portion.label;
  const bare = portion.label.replace(/\s*\([^)]*\)\s*$/, '');
  const weight = portion.grams ? ` (${Math.round(portion.grams * amount)}${measure})` : '';
  const one = /^1\s+(.+)$/.exec(bare);
  if (!one) return `${formatAmount(amount)} × ${bare}${weight}`;
  const [first, ...rest] = one[1].split(' ');
  const noun = amount > 1 && PLURAL.test(first.toLowerCase()) ? `${first}s` : first;
  return `${formatAmount(amount)} ${[noun, ...rest].join(' ')}${weight}`;
}

/** The weight unit a food's portions are in. */
export const measureOf = (food) => (/ml/i.test(String(food?.serving_unit ?? '')) ? 'ml' : 'g');

/**
 * A library row as the apps want it: its portions worked out and whether it
 * is weighed raw or cooked. Stored portion text stays on the row for editing.
 */
export function enrichFood(food) {
  if (!food) return food;
  return { ...food, portions: portionsFor(food), prep: prepState(food.name) };
}
