/**
 * The words people type for food, and what they mean — for food search
 * (src/foodSearch.js).
 *
 * An Indian member types "dahi", "curd" or "yogurt" for the same bowl, and
 * "chapathi", "chapati", "roti" or "phulka" for the same bread. Each group
 * below is one food word; a search for any member of a group finds names
 * spelled with any other. The first word of a group is the English one USDA
 * FoodData Central understands, so an online search for "bhindi" asks USDA
 * for "okra".
 *
 * Spelling slips are handled separately (skeleton() and editDistance()), so
 * a group only needs the spellings that are genuinely different words.
 */

export const SYNONYM_GROUPS = [
  // Breads & grains
  ['chapati', 'roti', 'chapatti', 'chapathi', 'phulka', 'fulka'],
  ['paratha', 'parantha', 'parotta', 'prantha'],
  ['rice', 'chawal', 'chaawal'],
  ['flattened rice', 'poha', 'beaten rice', 'aval'],
  ['semolina', 'sooji', 'suji', 'rava', 'rawa'],
  ['wheat flour', 'atta', 'whole wheat flour'],
  ['all purpose flour', 'maida', 'refined flour', 'plain flour'],
  ['gram flour', 'besan', 'chickpea flour'],
  ['finger millet', 'ragi', 'nachni', 'nachani'],
  ['pearl millet', 'bajra', 'bajri'],
  ['sorghum', 'jowar', 'jowari'],
  ['tapioca', 'sabudana', 'sago'],
  ['oats', 'oat', 'oatmeal'],
  ['muesli', 'musli'],
  ['cornflakes', 'corn flakes'],
  ['corn', 'makka', 'makki', 'bhutta'],
  ['bread', 'pav', 'pao'],
  ['noodles', 'noodle'],

  // Pulses
  ['lentils', 'dal', 'daal', 'dhal', 'dhaal', 'lentil'],
  ['pigeon peas', 'toor', 'tur', 'arhar', 'tuvar', 'toovar', 'pigeon pea'],
  ['mung', 'moong', 'green gram'],
  ['red lentils', 'masoor', 'red lentil'],
  ['black gram', 'urad', 'urd'],
  ['chickpeas', 'chana', 'channa', 'chole', 'chhole', 'kabuli', 'chickpea'],
  ['kidney beans', 'rajma', 'kidney bean'],
  ['black eyed peas', 'lobia', 'chawli', 'black-eyed peas'],
  ['soy', 'soya', 'soyabean', 'soybean'],
  ['chaap', 'chap'],

  // Eggs, meat & fish
  ['egg', 'eggs', 'anda', 'ande'],
  ['omelette', 'omelet', 'amlet'],
  ['scrambled', 'bhurji'],
  ['chicken', 'murgh', 'murg'],
  ['mutton', 'goat', 'gosht', 'bakra'],
  ['fish', 'machli', 'machhli', 'macchi', 'meen'],
  ['shrimp', 'prawn', 'prawns', 'jhinga'],
  ['mince', 'keema', 'kheema', 'minced'],

  // Dairy & fats
  ['milk', 'doodh', 'dudh'],
  ['yogurt', 'curd', 'dahi', 'yoghurt'],
  ['buttermilk', 'chaas', 'chhaas', 'chhach', 'mattha', 'majjige'],
  ['paneer', 'panir'],
  ['butter', 'makhan', 'makkhan'],
  ['ghee', 'clarified butter'],
  ['whey', 'protein powder', 'protein shake'],

  // Vegetables
  ['potato', 'aloo', 'alu', 'batata'],
  ['sweet potato', 'shakarkandi', 'shakarkand'],
  ['cauliflower', 'gobi', 'gobhi', 'phool gobi'],
  ['cabbage', 'patta gobi', 'band gobhi'],
  ['spinach', 'palak'],
  ['fenugreek', 'methi'],
  ['okra', 'bhindi', 'bindi', 'lady finger', 'ladyfinger', 'ladies finger'],
  ['eggplant', 'brinjal', 'baingan', 'aubergine'],
  ['bottle gourd', 'lauki', 'doodhi', 'dudhi', 'ghiya'],
  ['bitter gourd', 'karela', 'bitter melon'],
  ['radish', 'mooli', 'muli'],
  ['peas', 'matar', 'mutter'],
  ['cucumber', 'kheera', 'khira'],
  ['tomato', 'tamatar'],
  ['onion', 'pyaz', 'pyaaz', 'kanda'],
  ['carrot', 'gajar'],
  ['beetroot', 'beet', 'chukandar'],
  ['bell pepper', 'capsicum', 'shimla mirch'],
  ['mushroom', 'mushrooms', 'khumb'],
  ['drumstick', 'moringa', 'sahjan'],
  ['coriander', 'dhania', 'cilantro'],

  // Fruit, nuts & sweeteners
  ['banana', 'kela'],
  ['apple', 'seb'],
  ['mango', 'aam'],
  ['papaya', 'papita'],
  ['guava', 'amrood', 'amrud'],
  ['pomegranate', 'anar', 'anaar'],
  ['watermelon', 'tarbooz', 'tarbuj'],
  ['muskmelon', 'cantaloupe', 'kharbuja', 'kharbooja'],
  ['custard apple', 'sitaphal', 'sharifa'],
  ['sapodilla', 'chikoo', 'chiku', 'sapota'],
  ['sweet lime', 'mosambi', 'musambi'],
  ['gooseberry', 'amla', 'awla'],
  ['jamun', 'java plum', 'black plum'],
  ['lychee', 'litchi'],
  ['jackfruit', 'kathal'],
  ['coconut', 'nariyal', 'naariyal'],
  ['fig', 'figs', 'anjeer', 'anjir'],
  ['dates', 'khajur', 'khajoor'],
  ['raisins', 'kishmish', 'raisin'],
  ['almonds', 'badam', 'badaam', 'almond'],
  ['cashews', 'kaju', 'cashew'],
  ['walnuts', 'akhrot', 'walnut'],
  ['peanuts', 'groundnut', 'groundnuts', 'moongphali', 'mungfali', 'peanut'],
  ['sesame', 'til', 'gingelly'],
  ['fox nuts', 'makhana', 'foxnut', 'fox nut', 'lotus seeds', 'lotus seed'],
  ['jaggery', 'gur'],
  ['sugar', 'cheeni', 'shakkar'],
  ['honey', 'shahad', 'shehad'],

  // Dishes
  ['biryani', 'biriyani', 'briyani'],
  ['sambar', 'sambhar'],
  ['khichdi', 'khichri', 'khichadi'],
  ['chilla', 'cheela', 'chila'],
  ['dosa', 'dosai'],
  ['idli', 'idly'],
  ['vada', 'wada', 'vadai'],
  ['pakora', 'pakoda', 'bhajji'],
  ['upma', 'uppittu'],
  ['kadhi', 'kadi'],
  ['raita', 'raitha'],
  ['tea', 'chai'],
  ['cola', 'coke', 'soft drink'],
];

/** Words that never narrow a food search — "2 katori dal" is a search for dal. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'with', 'and', 'or', 'in', 'on', 'for', 'to', 'my', 'some', 'x',
  'g', 'gm', 'gms', 'gram', 'grams', 'kg', 'ml', 'l', 'ltr', 'litre', 'liter',
  'katori', 'katoris', 'bowl', 'bowls', 'plate', 'plates', 'cup', 'cups', 'glass', 'glasses',
  'piece', 'pieces', 'pc', 'pcs', 'tbsp', 'tsp', 'tablespoon', 'tablespoons', 'teaspoon', 'teaspoons',
  'scoop', 'scoops', 'serving', 'servings', 'handful', 'portion', 'portions',
]);
const QUANTITY = /^\d+(?:[.,]\d+)?(?:g|gm|gms|kg|ml|l|x|pcs?)?$/;

/** How a food was prepared, as a word in the query — these rank, they do not
 * filter: "boiled rice" still finds "White Rice (cooked)", just like
 * "rice" does, while "raw rice" floats the uncooked grain to the top. */
export const RAW_WORDS = new Set(['raw', 'uncooked']);
export const COOKED_WORDS = new Set(['cooked', 'boiled', 'steamed', 'homemade', 'home', 'style']);

const strip = (text) =>
  String(text ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');

/** Lower-case words, accents and punctuation gone. */
export const wordsOf = (text) => strip(text).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

const GROUP_OF = new Map();
const PHRASES = [];
SYNONYM_GROUPS.forEach((group, index) => {
  for (const word of group) {
    const key = wordsOf(word).join(' ');
    if (!GROUP_OF.has(key)) GROUP_OF.set(key, index);
    if (key.includes(' ')) PHRASES.push(key.split(' '));
  }
});
// Longest first, so "sweet potato" wins over "potato".
PHRASES.sort((a, b) => b.length - a.length);

/** Singular forms worth searching for too: "eggs" → "egg", "potatoes" → "potato". */
function singulars(word) {
  if (word.length <= 3 || !word.endsWith('s') || word.endsWith('ss')) return [];
  const out = [word.slice(0, -1)];
  if (word.endsWith('es') && word.length > 4) out.push(word.slice(0, -2));
  return out;
}

/**
 * The query as search terms: each { text, alts, soft }, where `alts` are the
 * spellings to look for (the word itself first, then its synonyms) and `soft`
 * marks a preparation word that only ranks. Quantities and portion words
 * ("2", "150g", "katori") go, unless nothing else is left.
 */
export function parseQuery(raw) {
  const words = wordsOf(raw);
  const meaningful = words.filter((w) => !STOP_WORDS.has(w) && !QUANTITY.test(w));
  // Raw tokens — punctuation and all — for a query that is nothing but
  // quantities and stop words, so it matches literally rather than everything.
  const tokens = meaningful.length
    ? meaningful
    : String(raw ?? '').toLowerCase().trim().split(/\s+/).filter((w) => /[a-z0-9]/.test(w));

  const terms = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const phrase = PHRASES.find((p) => p.every((w, j) => tokens[i + j] === w));
    const text = phrase ? phrase.join(' ') : tokens[i];
    if (phrase) i += phrase.length - 1;
    const group = GROUP_OF.get(text);
    const own = [text, ...singulars(text)];
    const alts = [...own];
    if (group !== undefined) for (const word of SYNONYM_GROUPS[group]) alts.push(wordsOf(word).join(' '));
    terms.push({
      text,
      own,
      alts: [...new Set(alts)],
      group: group ?? null,
      soft: RAW_WORDS.has(text) || COOKED_WORDS.has(text),
    });
  }
  // A query of nothing but "boiled" still has to find something.
  if (terms.length && terms.every((t) => t.soft)) for (const t of terms) t.soft = false;
  return terms.slice(0, 6);
}

/** The query in the words an online database expects: portion words gone,
 * and for USDA (`english`) each Indian word swapped for its English one. */
export function remoteQuery(raw, { english = false } = {}) {
  const terms = parseQuery(raw);
  if (!terms.length) return String(raw ?? '').trim().toLowerCase();
  return terms
    .map((t) => (english && t.group !== null ? wordsOf(SYNONYM_GROUPS[t.group][0]).join(' ') : t.text))
    .join(' ');
}

/* ── Spelling slips ───────────────────────────────────────────────────── */

/**
 * A spelling-insensitive key for transliterated words: "chapathi" and
 * "chapati", "paneer" and "panir", "daal" and "dal", "bhindi" and "bindi"
 * all come out the same.
 */
export function skeleton(word) {
  return strip(word)
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/([bdgjkt])h/g, '$1')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'c')
    .replace(/ck/g, 'k')
    .replace(/q/g, 'k')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/y$/, 'i')
    .replace(/(.)\1+/g, '$1');
}

/** Damerau–Levenshtein distance (adjacent swaps count as one), giving up
 * past `max` — only "close enough or not" is ever asked. */
export function editDistance(a, b, max = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prevPrev = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prevPrev && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prevPrev[j - 2] + 1);
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prevPrev = prev;
    prev = row;
  }
  return prev[b.length];
}

/** How many slips a word of this length may carry and still count. */
const allowedSlips = (length) => (length >= 7 ? 2 : length >= 4 ? 1 : 0);

/**
 * Whether a query word is a misspelling of a word in a food's name: the same
 * skeleton, or within one or two edits, or — for the word still being typed —
 * the start of one ("chiken" finds "Chicken", "panir" finds "Paneer").
 */
export function closeEnough(queryWord, nameWord, { prefix = false } = {}) {
  if (queryWord.length < 3 || nameWord.length < 3) return false;
  const qs = skeleton(queryWord);
  const ns = skeleton(nameWord);
  if (qs === ns) return true;
  // A slip in the first letter of a short word is rarely a typo: "mice" is not "rice".
  if (queryWord.length <= 5 && queryWord[0] !== nameWord[0]) return false;
  const slips = allowedSlips(queryWord.length);
  if (slips && editDistance(qs, ns, slips) <= slips) return true;
  if (prefix && queryWord.length >= 4 && ns.length > qs.length) {
    const head = ns.slice(0, qs.length);
    if (head === qs || (slips && editDistance(qs, head, 1) <= 1)) return true;
  }
  return false;
}
