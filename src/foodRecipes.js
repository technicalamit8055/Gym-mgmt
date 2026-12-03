/**
 * Saved meals: a trainer's "post-workout shake" or a member's "mom's rajma
 * chawal", built from library foods, with the totals worked out from the
 * ingredients rather than typed in — MyFitnessPal's recipes, Yazio's meals.
 *
 * A saved meal is itself a food_library row (source 'recipe', category
 * 'meal'), so it is searched, favourited, logged by food_id and re-logged
 * from Recent exactly like any other food. Its figures are per serving
 * (serving_unit "1 serving (350g)" when every ingredient has a weight), and
 * its ingredients live in food_recipe_items, each holding its own figures as
 * last worked out — so a meal survives an ingredient leaving the library, and
 * follows a corrected ingredient (refreshRecipes(), run by the catalogue sync).
 *
 * Who sees one: a member's meal is theirs alone (owner_member_id); a meal
 * staff save (no owner) is the gym's, open to every member and to the diet
 * plan builder.
 */

import { all, get, run, tx } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { enrichFood, measureOf, portionText, portionsFor } from './foodPortions.js';
import { basisGrams } from './foodValidation.js';

const MAX_ITEMS = 40;
const MACROS = ['calories', 'protein_g', 'carbs_g', 'fats_g', 'fiber_g', 'sugar_g'];

const round1 = (n) => Math.round(n * 10) / 10;

/* ── Who sees what ────────────────────────────────────────────────────── */

/**
 * The SQL condition (and its parameters) for library foods visible to a
 * member — every shared food plus their own meals — or, with no member, to
 * staff: shared foods only.
 */
export function visibility(memberId, column = 'owner_member_id') {
  return memberId
    ? { sql: `(${column} IS NULL OR ${column} = ?)`, params: [memberId] }
    : { sql: `${column} IS NULL`, params: [] };
}

/** One library food, if this member (or staff) may see it. */
export function visibleFood(id, memberId = null) {
  const v = visibility(memberId);
  return get(`SELECT * FROM food_library WHERE id = ? AND ${v.sql}`, [Number(id), ...v.params]) ?? null;
}

/* ── Arithmetic ───────────────────────────────────────────────────────── */

const scaled = (food, qty) => Object.fromEntries(MACROS.map((key) => [key, round1((Number(food[key]) || 0) * qty)]));

/**
 * One ingredient line, from `{ food_id, quantity }` (a multiple of the food's
 * serving_unit, as the diary counts) or `{ food_id, portion, amount }` (a
 * portion key from portionsFor(), e.g. "1-katori", and how many).
 */
function ingredientRow(food, item, index) {
  let qty;
  let label = null;
  if (item.portion) {
    const portion = portionsFor(food).find((p) => p.key === item.portion);
    if (!portion) throw badRequest(`Ingredient ${index + 1}: ${food.name} has no "${item.portion}" portion`, { items: 'unknown portion' });
    const amount = Number(item.amount ?? 1);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100) {
      throw badRequest(`Ingredient ${index + 1}: how many of that portion?`, { items: 'amount out of range' });
    }
    qty = portion.qty * amount;
    label = portionText(portion, amount, measureOf(food));
  } else {
    qty = Number(item.quantity);
  }
  if (!Number.isFinite(qty) || qty < 0.01 || qty > 100) {
    throw badRequest(`Ingredient ${index + 1}: enter how much of ${food.name} goes in`, { items: 'quantity out of range' });
  }
  const base = basisGrams(food.serving_unit);
  return {
    food_id: food.id,
    food_name: food.name,
    quantity: Math.round(qty * 10000) / 10000,
    serving_unit: food.serving_unit,
    portion_label: label,
    grams: base ? round1(qty * base) : null,
    ...scaled(food, qty),
  };
}

/** A meal's figures per serving, and the weight of one when every
 * ingredient has a weight. */
function perServing(items, servings) {
  const totals = Object.fromEntries(MACROS.map((key) => [key, items.reduce((sum, i) => sum + (Number(i[key]) || 0), 0)]));
  const weighed = items.every((i) => i.grams);
  const totalGrams = weighed ? items.reduce((sum, i) => sum + i.grams, 0) : null;
  const servingGrams = totalGrams ? totalGrams / servings : null;
  const per = Object.fromEntries(MACROS.map((key) => [key, round1(totals[key] / servings)]));
  per.calories = Math.round(totals.calories / servings);
  return {
    ...per,
    serving_unit: servingGrams ? `1 serving (${Math.round(servingGrams)}g)` : '1 serving',
    // "1 whole recipe" for a meal made in several servings — only countable
    // when the weight is known, since portions are weights.
    portion_options: servingGrams && servings > 1 ? JSON.stringify([{ label: '1 whole recipe', grams: round1(totalGrams) }]) : null,
    total_grams: totalGrams,
  };
}

/* ── Reads ────────────────────────────────────────────────────────────── */

const itemsOf = (recipeId) =>
  all('SELECT * FROM food_recipe_items WHERE recipe_id = ? ORDER BY sort_order, id', [recipeId]);

function present(row) {
  if (!row) return null;
  return { ...enrichFood(row), servings: row.recipe_servings ?? 1, mine: Boolean(row.owner_member_id), items: itemsOf(row.id) };
}

export function getRecipe(id, { memberId = null } = {}) {
  const v = visibility(memberId);
  const row = get(`SELECT * FROM food_library WHERE id = ? AND source = 'recipe' AND ${v.sql}`, [Number(id), ...v.params]);
  if (!row) throw notFound('That meal is not saved here');
  return present(row);
}

/** A member's own meals first, then the gym's; staff see the gym's. */
export function listRecipes({ memberId = null } = {}) {
  const v = visibility(memberId);
  return all(
    `SELECT * FROM food_library WHERE source = 'recipe' AND ${v.sql}
     ORDER BY owner_member_id IS NULL, name COLLATE NOCASE`,
    v.params,
  ).map(present);
}

/* ── Writes ───────────────────────────────────────────────────────────── */

/** A name for a member's meal that no other library row holds — the library
 * keeps names unique, and the clash may be with a meal they cannot see. */
function freeName(name, exceptId, memberId) {
  const taken = (candidate) =>
    get('SELECT id FROM food_library WHERE name = ? COLLATE NOCASE AND id IS NOT ?', [candidate, exceptId ?? null]);
  const clash = taken(name);
  if (!clash) return name;
  // Their own meal of that name: say so, rather than save "Lunch (mine)" beside it.
  if (memberId && get('SELECT 1 FROM food_library WHERE id = ? AND owner_member_id = ?', [clash.id, memberId])) {
    throw conflict(`You already have a meal called "${name}" — give this one another name`);
  }
  if (!memberId) throw conflict(`There is already a food called "${name}" — give the meal another name`);
  for (let n = 1; n < 50; n += 1) {
    const candidate = `${name.slice(0, 100)} (mine${n > 1 ? ` ${n}` : ''})`;
    if (!taken(candidate)) return candidate;
  }
  throw conflict('Give the meal another name');
}

/**
 * Creates (no `id`) or replaces a saved meal from
 * { name, servings, items: [{ food_id, quantity } | { food_id, portion, amount }] }.
 * With `memberId` it is that member's own meal; without, the gym's.
 */
export function saveRecipe(body = {}, { memberId = null, id = null } = {}) {
  const name = String(body.name ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw badRequest('Name the meal (2–80 characters)', { name: 'is required' });
  const servings = body.servings === undefined || body.servings === null || body.servings === '' ? 1 : Number(body.servings);
  if (!Number.isFinite(servings) || servings < 0.5 || servings > 50) {
    throw badRequest('Servings must be between 0.5 and 50', { servings: 'between 0.5 and 50' });
  }
  const list = Array.isArray(body.items) ? body.items : [];
  if (!list.length) throw badRequest('Add at least one ingredient', { items: 'is required' });
  if (list.length > MAX_ITEMS) throw badRequest(`A meal holds up to ${MAX_ITEMS} ingredients`, { items: `at most ${MAX_ITEMS}` });

  return tx(() => {
    const owner = visibility(memberId).params[0] ?? null;
    let existing = null;
    if (id) {
      existing = get(
        `SELECT * FROM food_library WHERE id = ? AND source = 'recipe' AND owner_member_id IS ?`,
        [Number(id), owner],
      );
      if (!existing) throw notFound('That meal is not one you can change');
    }

    const items = list.map((item, index) => {
      const food = Number.isInteger(Number(item?.food_id)) ? visibleFood(item.food_id, memberId) : null;
      if (!food) throw badRequest(`Ingredient ${index + 1} is not in the food library`, { items: 'unknown food' });
      if (food.source === 'recipe') throw badRequest('A saved meal cannot go inside another meal — add its foods instead', { items: 'nested meal' });
      return ingredientRow(food, item, index);
    });
    const figures = perServing(items, servings);
    const finalName = freeName(name, existing?.id, memberId);

    const values = [
      finalName, figures.serving_unit, figures.calories, figures.protein_g, figures.carbs_g, figures.fats_g,
      figures.fiber_g, figures.sugar_g, figures.portion_options, servings,
    ];
    let recipeId = existing?.id;
    if (existing) {
      run(
        `UPDATE food_library SET name = ?, serving_unit = ?, calories = ?, protein_g = ?, carbs_g = ?, fats_g = ?,
                fiber_g = ?, sugar_g = ?, portion_options = ?, recipe_servings = ? WHERE id = ?`,
        [...values, recipeId],
      );
      run('DELETE FROM food_recipe_items WHERE recipe_id = ?', [recipeId]);
    } else {
      const info = run(
        `INSERT INTO food_library
           (name, serving_unit, calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g, portion_options, recipe_servings,
            category, is_custom, source, owner_member_id, verified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'meal', 1, 'recipe', ?, 0)`,
        [...values, owner],
      );
      recipeId = Number(info.lastInsertRowid);
    }
    items.forEach((item, index) => {
      run(
        `INSERT INTO food_recipe_items
           (recipe_id, food_id, food_name, quantity, serving_unit, portion_label, grams,
            calories, protein_g, carbs_g, fats_g, fiber_g, sugar_g, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          recipeId, item.food_id, item.food_name, item.quantity, item.serving_unit, item.portion_label, item.grams,
          ...MACROS.map((key) => item[key]), index,
        ],
      );
    });
    return getRecipe(recipeId, { memberId });
  });
}

/** Members delete their own meals; staff delete the gym's. What was already
 * logged keeps its numbers; favourites of it go with it. */
export function deleteRecipe(id, { memberId = null } = {}) {
  const info = run(`DELETE FROM food_library WHERE id = ? AND source = 'recipe' AND owner_member_id IS ?`, [
    Number(id),
    memberId ?? null,
  ]);
  if (!info.changes) throw notFound('That meal is not one you can delete');
}

/**
 * Re-works every saved meal in this gym from its ingredients as they stand —
 * after the catalogue corrects a number, the meals made with it follow. An
 * ingredient no longer in the library keeps the figures it last had.
 */
export function refreshRecipes() {
  const recipes = all("SELECT id, recipe_servings FROM food_library WHERE source = 'recipe'");
  for (const recipe of recipes) {
    const items = itemsOf(recipe.id);
    if (!items.length) continue;
    const current = items.map((item) => {
      const food = item.food_id ? get('SELECT * FROM food_library WHERE id = ?', [item.food_id]) : null;
      if (!food || food.source === 'recipe' || food.serving_unit !== item.serving_unit) return item;
      const fresh = { ...item, food_name: food.name, ...scaled(food, item.quantity) };
      if (MACROS.some((key) => fresh[key] !== item[key]) || fresh.food_name !== item.food_name) {
        run(
          `UPDATE food_recipe_items SET food_name = ?, ${MACROS.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`,
          [fresh.food_name, ...MACROS.map((key) => fresh[key]), item.id],
        );
      }
      return fresh;
    });
    const figures = perServing(current, recipe.recipe_servings || 1);
    run(
      `UPDATE food_library SET calories = ?, protein_g = ?, carbs_g = ?, fats_g = ?, fiber_g = ?, sugar_g = ? WHERE id = ?`,
      [...MACROS.map((key) => figures[key]), recipe.id],
    );
  }
}
