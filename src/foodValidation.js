/**
 * One check for every food that enters a library — the operator's catalogue,
 * a staff food, a label a member typed in, a pack from Open Food Facts, a
 * USDA record: can these numbers describe a real food?
 *
 * Three answers:
 *   ok      the calories and the macros agree
 *   warn    they disagree more than rounding explains — usually a macro left
 *           out. Kept, but never with the blue tick until a person looks.
 *   reject  no food has these numbers: more than 900 kcal per 100 g, macros
 *           that weigh more than the food, kilojoules typed as kcal, calories
 *           far below what the macros alone make.
 *
 * Energy is checked against Atwater's general factors (protein and carbs 4
 * kcal/g, fat 9), allowing for both ways labels count fibre — inside the
 * carbohydrate figure (US, India) or beside it (EU) — and for alcohol (7
 * kcal/g, never listed as a macro), which is why beer reads as "too many
 * calories" and is let through.
 */

const ALCOHOL = /\b(beers?|lagers?|ales?|stouts?|wines?|whisk(e)?y|vodka|rum|gin|brandy|tequila|liqueurs?|cocktails?|sake|ciders?|champagne|alcohol(ic)?|toddy|feni)\b/i;

const PER_100 = /^100\s?(g|ml)$/i;

/**
 * How many grams (or ml) the food's figures are for: 100 for a per-100 g
 * food, 50 for "1 egg (50g)", 250 for "250 ml", null when the unit names no
 * weight at all ("1 serving").
 */
export function basisGrams(unit) {
  const text = String(unit ?? '100g').trim().toLowerCase();
  if (PER_100.test(text)) return 100;
  const inBrackets = /\((\d+(?:\.\d+)?)\s*(g|gm|gms|grams?|ml)\)/.exec(text);
  if (inBrackets) return Number(inBrackets[1]);
  const bare = /^(\d+(?:\.\d+)?)\s*(g|gm|gms|grams?|ml)$/.exec(text);
  if (bare) return Number(bare[1]);
  return null;
}

const round = (n) => Math.round(n);

/**
 * `food` carries calories, protein_g, carbs_g, fats_g and optionally fiber_g,
 * sugar_g, serving_unit (default 100g) and name. Returns
 * { level: 'ok' | 'warn' | 'reject', expected, message }.
 */
export function checkNutrition(food = {}) {
  const value = (key) => (food[key] === undefined || food[key] === null || food[key] === '' ? 0 : Number(food[key]));
  const kcal = value('calories');
  const p = value('protein_g');
  const c = value('carbs_g');
  const f = value('fats_g');
  const fibre = value('fiber_g');
  const sugar = value('sugar_g');
  const reject = (message, expected = null) => ({ level: 'reject', expected, message });

  if ([kcal, p, c, f, fibre, sugar].some((v) => !Number.isFinite(v) || v < 0)) {
    return reject('Nutrition figures must be numbers of zero or more');
  }

  // Densities, on the weight the figures are for. Without a weight (a food
  // counted in servings) only the energy balance below can be checked.
  const grams = basisGrams(food.serving_unit);
  if (grams) {
    const per100 = (n) => (n * 100) / grams;
    if (per100(kcal) > 902) {
      return reject('That is more than 900 kcal per 100 g — even pure fat is 900. Were kilojoules or a whole pack entered?');
    }
    if ([p, c, f, fibre, sugar].some((n) => per100(n) > 100.5)) {
      return reject('One of the figures is more than 100 g per 100 g of food');
    }
    if (per100(p + c + f) > 101) {
      return reject('Protein, carbs and fat add up to more than the food weighs — is one of them per pack?');
    }
  }
  if (sugar > c + 1) return reject('There is more sugar than carbohydrate — sugar is part of the carbs');

  // The macros' energy, three ways: plain Atwater, fibre counted inside carbs
  // at 2 kcal/g, and fibre listed beside carbs (EU labels).
  const atwater = 4 * p + 4 * c + 9 * f;
  const fibreIn = 4 * p + 4 * Math.max(0, c - fibre) + 2 * Math.min(fibre, c) + 9 * f;
  const fibreBeside = atwater + 2 * fibre;
  const expected = [atwater, fibreIn, fibreBeside].reduce((best, e) => (Math.abs(e - kcal) < Math.abs(best - kcal) ? e : best));
  const shown = round(expected);

  if (ALCOHOL.test(String(food.name ?? '')) && kcal >= expected) return { level: 'ok', expected: shown, message: null };

  const macrosGiven = [p, c, f].filter((n) => n > 0).length;
  // kJ typed into the kcal box: about 4.2 × what complete macros make.
  if (macrosGiven >= 2 && expected >= 25 && kcal >= 3.7 * expected && kcal <= 4.7 * expected) {
    return reject(`The calories look like kilojoules — ${kcal} kJ is about ${round(kcal / 4.184)} kcal`, shown);
  }
  // Macros cannot carry more energy than the food has.
  if (expected >= 80 && kcal < 0.4 * expected) {
    return reject(`The macros alone make about ${shown} kcal, far more than the ${kcal} kcal entered`, shown);
  }

  const gap = kcal - expected;
  if (Math.abs(gap) > Math.max(25, 0.2 * Math.max(kcal, expected))) {
    return {
      level: 'warn',
      expected: shown,
      message:
        gap > 0
          ? `Macros add up to about ${shown} kcal, but calories says ${kcal} — is a macro missing?`
          : `Macros add up to about ${shown} kcal, more than the ${kcal} kcal entered`,
    };
  }
  return { level: 'ok', expected: shown, message: null };
}

/** The message for a rejected food, or null — for routes that refuse one. */
export function nutritionError(food) {
  const check = checkNutrition(food);
  return check.level === 'reject' ? check.message : null;
}
