/**
 * A food's quality at a glance: a grade from A (nutrient-dense) to E (heavily
 * processed or energy-dense with little to show for it), worked out from its
 * figures per 100 g, or per 100 ml for drinks.
 *
 * Modelled on Nutri-Score's points, with what this app actually stores:
 *
 *   bad points   energy density (kJ), sugar, and fat — total fat ÷ 3 stands
 *                in for saturated fat, which no food here carries
 *   good points  protein and fibre
 *
 * score = bad − good, then cut into grades. Drinks get their own, stricter
 * scale (as in Nutri-Score 2023): a cola's sugar per 100 ml looks mild on the
 * food scale but is most of what it is. There is no salt figure, so salty
 * snacks grade a step kinder than Nutri-Score would put them.
 *
 * Shared by the phone (badges on search results and the diary) and the server
 * (tests): one module, so both always agree. Pure — no DOM, no database.
 */

export const GRADES = ['A', 'B', 'C', 'D', 'E'];

/** What each grade says, for a badge's title / screen readers. */
export const GRADE_LABELS = {
  A: 'Excellent nutritional quality',
  B: 'Good nutritional quality',
  C: 'Average nutritional quality',
  D: 'Poor nutritional quality',
  E: 'Low nutritional quality',
};

/** Points for `value`: one per threshold it is strictly above. */
const pointsFor = (value, thresholds) => thresholds.filter((t) => value > t).length;

const SOLID = {
  // kJ per 100 g, every 335 kJ (≈ 80 kcal) up to 10 points.
  energy: [335, 670, 1005, 1340, 1675, 2010, 2345, 2680, 3015, 3350],
  sugar: [4.5, 9, 13.5, 18, 22.5, 27, 31, 36, 40, 45],
  satFat: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  fiber: [0.9, 1.9, 2.8, 3.7, 4.7],
  protein: [1.6, 3.2, 4.8, 6.4, 8.0],
  // Upper bound of each grade's score, A first; anything above is E.
  cuts: [-1, 2, 10, 18],
};

const DRINK = {
  energy: [30, 90, 150, 210, 240, 270, 300, 330, 360, 390],
  sugar: [0.5, 2, 3.5, 5, 6, 7, 8, 9, 10, 11],
  satFat: SOLID.satFat,
  fiber: SOLID.fiber,
  protein: [1.2, 1.5, 1.8, 2.1, 2.4, 2.7, 3.0],
  cuts: [0, 2, 6, 9],
};

/**
 * How many grams (or ml) one `serving_unit` is, read off the unit itself:
 * "100g", "250 ml", "1 egg (50g)", "1 glass (200ml)". Null when the unit does
 * not say ("1 serving", "1 piece") — such a food cannot be graded.
 */
export function servingGrams(servingUnit) {
  let unit = String(servingUnit ?? '').trim().toLowerCase();
  // "2 × 1 egg (50g)" — how the app labels a portion of several servings.
  let times = 1;
  const multiple = /^(\d+(?:\.\d+)?)\s*[×x]\s+/.exec(unit);
  if (multiple) {
    times = Number(multiple[1]);
    unit = unit.slice(multiple[0].length);
  }
  // "(50g)" anywhere wins: "1 egg (50g)" is 50 g, not one gram of egg.
  const inParens = /\((\d+(?:\.\d+)?)\s*(g|gm|grams?|ml)\)/.exec(unit);
  const bare = /^(\d+(?:\.\d+)?)\s*(g|gm|grams?|ml)$/.exec(unit);
  const found = inParens ?? bare;
  if (!found || !(times > 0)) return null;
  return { grams: Number(found[1]) * times, liquid: found[2] === 'ml' };
}

/**
 * The grade for figures that describe `grams` of a food (`liquid` when that
 * is millilitres): { grade, score } or null when there is too little to go on.
 */
export function gradeFor({ calories, protein_g, fats_g, fiber_g, sugar_g }, grams, liquid = false) {
  if (!(grams > 0)) return null;
  const per100 = (v) => ((Number(v) || 0) * 100) / grams;
  const kcal = per100(calories);
  const protein = per100(protein_g);
  const fat = per100(fats_g);
  const fiber = per100(fiber_g);
  const sugar = per100(sugar_g);
  // Figures that cannot describe a real food (more than 100 g of something in
  // 100 g, or 1,000 kcal in it) are a typo, not a grade.
  if (kcal > 950 || protein + fat + sugar > 105 || (kcal === 0 && protein + fat + sugar + fiber > 0)) return null;

  const scale = liquid ? DRINK : SOLID;
  const bad =
    pointsFor(kcal * 4.184, scale.energy) + pointsFor(sugar, scale.sugar) + pointsFor(fat / 3, scale.satFat);
  const good = pointsFor(protein, scale.protein) + pointsFor(fiber, scale.fiber);
  const score = bad - good;
  const index = scale.cuts.findIndex((cut) => score <= cut);
  return { grade: GRADES[index === -1 ? 4 : index], score };
}

/** The grade of a library food (figures per one serving_unit), or null. */
export function foodQuality(food) {
  if (!food) return null;
  const serving = servingGrams(food.serving_unit);
  if (!serving) return null;
  return gradeFor(food, serving.grams, serving.liquid);
}

/** The grade of a diary entry (figures for `quantity` × serving_unit), or
 * null — hand-typed entries in "servings" carry no weight to grade by. */
export function entryQuality(entry) {
  if (!entry) return null;
  const serving = servingGrams(entry.serving_unit);
  if (!serving) return null;
  return gradeFor(entry, serving.grams * (Number(entry.quantity) || 1), serving.liquid);
}
