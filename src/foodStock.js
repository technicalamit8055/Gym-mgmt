/**
 * Which foods in the diet tracker are something a gym could stock, and which
 * are kitchen staples nobody buys at the front desk.
 *
 * Everything members log counts as demand (milk, eggs, paneer, a banana, a
 * whey tub) except normal household things: rice, atta and rotis, dal,
 * spices, salt and sugar, cooking oil and ghee, everyday vegetables and home
 * cooked dishes. Variants of one thing are one stock item — a boiled egg, an
 * omelette and an egg white are all "Eggs" — so the owner sees what to order,
 * not how members cook it.
 */

/**
 * Stock items generic foods fold into, first match wins. `pack_g` is the
 * usual unit a desk would sell (a tray of 6 eggs, a 500 ml pouch), used to
 * turn grams logged into packs a month.
 */
export const STOCK_GROUPS = [
  { key: 'peanut-butter', label: 'Peanut Butter', match: /peanut butter/, pack_g: 1000 },
  { key: 'eggs', label: 'Eggs', match: /\beggs?\b|omelet|omlet|bhurji|anda\b/, not: /noodle|eggless|egg ?plant/, pack_g: 300 },
  { key: 'greek-yogurt', label: 'Greek Yogurt', match: /greek yog/, pack_g: 400 },
  { key: 'milk', label: 'Milk', match: /\bmilk\b|\bdoodh\b/, not: /powder|shake|coconut|almond|soy|oat milk|butter ?milk|chocolate|condensed/, pack_g: 500 },
  { key: 'buttermilk', label: 'Buttermilk / Lassi', match: /butter ?milk|\bchaa?ch\b|\bchaas\b|\blassi\b/, pack_g: 200 },
  { key: 'curd', label: 'Curd / Yogurt', match: /\bcurd\b|\bdahi\b|yogh?urt/, pack_g: 400 },
  { key: 'paneer', label: 'Paneer', match: /paneer|cottage cheese/, pack_g: 200 },
  { key: 'chicken', label: 'Chicken', match: /chicken/, pack_g: 500 },
  { key: 'soya-chunks', label: 'Soya Chunks', match: /soya? chunk|soya? bean nugget|meal maker/, pack_g: 200 },
  { key: 'oats', label: 'Oats', match: /\boats?\b|oatmeal|porridge/, not: /oat milk/, pack_g: 1000 },
  { key: 'bananas', label: 'Bananas', match: /banana/, not: /chips|shake/, pack_g: 1200 },
  { key: 'coconut-water', label: 'Coconut Water', match: /coconut water|nariyal pani/, pack_g: 250 },
];

/**
 * Kitchen staples and home-cooked dishes. Checked after STOCK_GROUPS, so
 * "egg curry" is still Eggs and "peanut butter" never reads as butter.
 */
const HOUSEHOLD = new RegExp(
  [
    // grains, flours and breads made at home
    'rice', 'chawal', 'pulao', 'biryani', 'khichdi', 'poha', 'upma', 'idli', 'dosa', 'uttapam',
    'roti', 'chapati', 'chapatti', 'phulka', 'paratha', 'parantha', 'naan', 'puri', 'poori', 'bhakri', 'thepla',
    'atta', 'flour', 'maida', 'besan', 'sooji', 'suji', 'semolina', 'rava', 'pasta', 'spaghetti', 'noodles?', 'vermicelli',
    'millet', 'ragi', 'bajra', 'jowar', 'barley', 'couscous', 'sabudana',
    // pulses and dal
    'dal', 'daal', 'dhal', 'lentils?', 'rajma', 'kidney beans?', 'chana', 'chole', 'chickpeas?', 'lobia', 'moong', 'urad', 'toor', 'masoor',
    'sambar', 'rasam', 'kadhi',
    // spices, condiments, sweeteners
    'spices?', 'masala', 'salt', 'sugar', 'jaggery', 'gur', 'haldi', 'turmeric', 'jeera', 'cumin', 'coriander', 'dhania',
    'chill?i', 'mirchi', 'black pepper', 'garam', 'hing', 'ajwain', 'methi seeds?', 'mustard seeds?', 'cardamom', 'elaichi', 'clove', 'cinnamon',
    'pickle', 'achar', 'papad', 'ketchup', 'sauce', 'chutney', 'vinegar', 'mayonnaise', 'mayo',
    // fats for cooking
    'oil', 'ghee', 'butter', 'vanaspati',
    // everyday vegetables and home dishes
    'vegetables?', 'veg', 'sabzi', 'sabji', 'subzi', 'curry', 'gravy', 'salad', 'raita',
    'onions?', 'tomato(?:es)?', 'potato(?:es)?', 'aloo', 'garlic', 'ginger', 'cauliflower', 'gobi', 'cabbage', 'okra', 'bhindi',
    'brinjal', 'baingan', 'eggplant', 'gourd', 'lauki', 'karela', 'tinda', 'spinach', 'palak', 'methi', 'saag', 'carrots?', 'gajar',
    'beans', 'peas', 'matar', 'capsicum', 'bell pepper', 'radish', 'mooli', 'beetroot', 'pumpkin', 'cucumber', 'kheera',
    'lettuce', 'kale', 'broccoli', 'zucchini', 'asparagus', 'mushrooms?', 'corn', 'lemon', 'lime',
    // drinks from the kitchen tap or kettle, and alcohol
    'water', 'tea', 'chai', 'beer', 'wine', 'whisky', 'whiskey', 'vodka', 'rum', 'gin',
  ]
    .map((w) => `\\b${w}\\b`)
    .join('|'),
  'i',
);
/** Not household even though a word above appears in the name. */
const NOT_HOUSEHOLD = /green tea|iced tea|protein|whey|(?:almond|nut|cashew|seed) butter|rice cakes?|roasted chana|corn ?flakes|sweet corn cup|bars?\b|muesli|granola|cereal/i;

const clean = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The stock item a generic food or a search folds into, or null. */
export function stockGroupOf(text) {
  const t = clean(text);
  if (!t) return null;
  return STOCK_GROUPS.find((g) => g.match.test(t) && !g.not?.test(t)) ?? null;
}

/** Whether a stock item's pattern names this product ("Eggs, tray of 6"). */
export function groupMatches(group, productName) {
  const t = clean(productName);
  return group.match.test(t) && !group.not?.test(t);
}

/** A kitchen staple or home-cooked dish: not something to stock. */
export function isHousehold(text) {
  const t = clean(text);
  if (!t) return false;
  if (stockGroupOf(t) || NOT_HOUSEHOLD.test(t)) return false;
  return HOUSEHOLD.test(t);
}

/** Grams (or ml) in one logged unit of a library food, 0 when unknown. */
export function gramsPerUnit(food) {
  if (!food) return 0;
  if (food.serving_unit === '100g' || food.serving_unit === '100ml') return 100;
  if (food.serving_size_g) return Number(food.serving_size_g);
  const m = /(\d+(?:\.\d+)?)\s*(?:g|gm|ml)\b/i.exec(String(food.serving_unit ?? ''));
  return m ? Number(m[1]) : 0;
}
