/**
 * One food search for the member app and the staff diet builder, in two tiers:
 *
 *   1. The gym's own food_library — which already holds the platform
 *      catalogue (syncFoodCatalog() copies it in), the gym's own foods, its
 *      saved meals and every pack scanned there. Instant, and verified foods
 *      come first.
 *   2. Online, when the library has little to offer (or the person asks):
 *      USDA FoodData Central for whole foods and Open Food Facts for packs,
 *      side by side, each behind a cache and its own rate limit, so a slow or
 *      missing upstream costs a search its online half, never the local one.
 *
 * The library tier understands how people type food (src/foodAliases.js):
 * "dahi" finds "Curd", "chapathi" finds "Roti / Chapati", "2 katori dal"
 * is a search for dal, and a slip — "chiken", "panner" — still finds the
 * food, just ranked below exact matches.
 *
 * Online results are shown, not stored. The one a person picks is copied into
 * the gym's library (importFood()), so it is logged by food_id like any other
 * and found locally next time — the same "first lookup leaves the building,
 * the second doesn't" rule as barcode scanning.
 */

import { config } from './config.js';
import { all, get } from './db.js';
import { badRequest, notFound } from './errors.js';
import { closeEnough, parseQuery, RAW_WORDS, remoteQuery, wordsOf } from './foodAliases.js';
import {
  insertSourcedFood,
  libraryFoodByBarcode,
  normaliseBarcode,
  openFoodFactsProduct,
  plausibleNutrition,
  searchOpenFoodFacts,
} from './foodBarcode.js';
import { syncFoodCatalog } from './foodCatalog.js';
import { INDIAN_STAPLE_NAMES } from './foodCoreSeed.js';
import { enrichFood, prepState } from './foodPortions.js';
import { visibility } from './foodRecipes.js';
import { getUsdaFood, searchUsdaFoods } from './foodUsda.js';

export const FOOD_SOURCES = ['usda', 'openfoodfacts'];

/** Fewer good local matches than this and the search goes online by itself. */
const LOCAL_ENOUGH = 8;
/** Fewer exact matches than this and close spellings are looked for too. */
const FUZZY_BELOW = 8;
/** "eg" is not worth spending an upstream request on. */
const MIN_REMOTE_QUERY = 3;
const MAX_REMOTE_RESULTS = 30;

/** USDA's tables change a few times a year; pack listings more often. */
const FRESH_MS = { usda: 7 * 24 * 3600_000, openfoodfacts: 24 * 3600_000 };
/** How old an answer may be and still stand in when an upstream is down or
 * rate-limiting this server — better last week's list than none. */
const STALE_MS = 7 * 24 * 3600_000;
const CACHE_MAX = 2000;
const PICKS_MAX = 5000;

/** `${source}:${query}` → { at, foods }. Shared by every gym on the server:
 * USDA's answer for "oats" is the same for all of them. Oldest out first. */
const cache = new Map();
/** Searches already on their way upstream, so ten members typing "whey" at
 * once cost one request, not ten. */
const inflight = new Map();
/** `${source}:${external_id}` → { at, food }: every result recently shown, so
 * picking one needs no second request — and so the numbers stored are the
 * ones the server fetched, never ones a client sent back. */
const picks = new Map();

/* ── Input ────────────────────────────────────────────────────────────── */

/** What gets searched for: control characters out, whitespace collapsed,
 * capped. Every use downstream is a bound parameter or URL-encoded. */
export function cleanQuery(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/** ?external=1 always goes online, =0 never does; anything else lets the
 * number of local matches decide. */
export function externalMode(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return 'always';
  if (['0', 'false', 'no', 'off'].includes(v)) return 'never';
  return 'auto';
}

/** { ref: 'usda:171477' } or { source, external_id } → a checked pair. */
export function parseFoodRef(body = {}) {
  let { source, external_id: externalId } = body;
  if (body.ref !== undefined) [source, externalId] = String(body.ref).split(':', 2);
  source = String(source ?? '').trim().toLowerCase();
  externalId = String(externalId ?? '').trim();
  if (!FOOD_SOURCES.includes(source)) {
    throw badRequest('That is not one of the online food databases', { source: `use ${FOOD_SOURCES.join(' or ')}` });
  }
  if (!/^\d{1,20}$/.test(externalId)) {
    throw badRequest('That is not a food id from that database', { external_id: 'must be digits' });
  }
  return { source, externalId };
}

const normalisedName = (name) => wordsOf(name).join(' ');

/* ── Tier 1: the gym's library ────────────────────────────────────────── */

/** A search term as literal text inside a LIKE pattern. */
const escapeLike = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `word` as a whole word (a plural allowed), or at the start of one. */
const wholeWord = (word) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(word)}(s|es)?([^a-z0-9]|$)`);
const wordStart = (word) => new RegExp(`(^|[^a-z0-9])${escapeRegExp(word)}`);

/**
 * How one search term matches a food, best first:
 *   literal  its own spelling in the name or brand — "egg" in "Egg Bhurji",
 *            or inside a word ("egg" in "Eggplant", ranked lower)
 *   synonym  another word for it, as a whole word — "curd" for "dahi"
 *   alias    either of those, but only among the food's other names
 * Returns { kind, whole, start } or null.
 */
function matchTerm(term, text) {
  let best = null;
  const consider = (kind, whole, start) => {
    const rank = { literal: 3, synonym: 2, alias: 1 }[kind] * 4 + (whole ? 2 : 0) + (start ? 1 : 0);
    if (!best || rank > best.rank) best = { kind, whole, start, rank };
  };
  for (const alt of term.own) {
    if (text.name.includes(alt) || text.brand.includes(alt)) {
      consider('literal', wholeWord(alt).test(text.name), wordStart(alt).test(text.name));
    } else if (text.aliases.includes(alt)) {
      consider('alias', wholeWord(alt).test(text.aliases), wordStart(alt).test(text.aliases));
    }
  }
  for (const alt of term.alts) {
    if (term.own.includes(alt)) continue;
    if (wholeWord(alt).test(text.name)) consider('synonym', true, true);
    else if (wholeWord(alt).test(text.aliases)) consider('alias', true, true);
  }
  return best;
}

/** A food's name split into the names it goes by: "Roti / Chapati (plain)"
 * is "roti" and "chapati" too. */
const primaryNames = (name) =>
  name
    .replace(/\([^)]*\)/g, ' ')
    .split('/')
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

const textOf = (food) => ({
  name: String(food.name ?? '').toLowerCase(),
  brand: String(food.brand ?? '').toLowerCase(),
  aliases: String(food.aliases ?? '').toLowerCase(),
});

/**
 * How well a library food answers the query. The order an Indian gym expects:
 * an exact name first; then the everyday staples (INDIAN_STAPLE_NAMES — "egg"
 * is boiled egg and bhurji), then other ticked foods, then the rest; within
 * those, foods that have the words as words ("egg", not "eggplant"), then
 * names that start with the query. The spelling the person typed beats a
 * synonym of it; packs rank below whole foods, so a scanned egg-noodle pack
 * never sits above eggs; what this gym logs most gets a nudge; and a
 * preparation word ("raw", "boiled") lifts foods weighed that way.
 */
function libraryScore(food, ctx, matches, { fuzzy = false } = {}) {
  const text = textOf(food);
  const name = text.name;
  let score = 0;

  if (name === ctx.query || name === ctx.phrase) score += 100;
  else if (primaryNames(name).includes(ctx.phrase)) score += 90;
  else if (text.aliases.split(',').map((a) => a.trim()).includes(ctx.phrase)) score += 80;

  // A staple only counts as one for what its name says: Rajma Curry is not
  // a staple answer to "rice" because a meal of it comes with rice.
  const byAlias = matches.some((m) => m?.kind === 'alias');
  if (INDIAN_STAPLE_NAMES.has(name) && !byAlias) score += 40;
  if (food.verified) score += 25;

  if (matches.length && matches.every((m) => m?.whole)) score += 15;
  else if (matches.length && matches.every((m) => m?.start)) score += 5;
  for (const m of matches) {
    if (m?.kind === 'synonym') score -= 6;
    if (m?.kind === 'alias') score -= 10;
  }
  if (name.startsWith(ctx.query) || name.startsWith(ctx.phrase)) score += 10;

  if (food.barcode || food.source === 'openfoodfacts' || food.source === 'member') score -= 20;
  if (food.source === 'recipe') score += food.owner_member_id ? 20 : 5;

  const prep = prepState(food.name);
  // Asked for in so many words, it outranks even a staple: "toor dal raw".
  if (ctx.wantsRaw) score += prep === 'raw' ? 30 : prep === 'cooked' ? -20 : 0;
  else if (ctx.wantsCooked) score += prep === 'cooked' ? 30 : prep === 'raw' ? -20 : 0;
  else if (prep === 'raw') score -= 3; // what people log is usually what's on the plate
  for (const word of ctx.softWords) if (wholeWord(word).test(name)) score += 4;

  const uses = ctx.popularity.get(food.id) ?? 0;
  if (uses) score += Math.min(12, Math.round(3 * Math.log2(1 + uses)));
  if (fuzzy) score -= 30;
  return score;
}

/** How often each food was logged at this gym lately — "popular here". */
function popularity(ids) {
  if (!ids.length) return new Map();
  return new Map(
    all(
      `SELECT food_id, COUNT(*) AS n FROM diet_log_entries
       WHERE food_id IN (${ids.map(() => '?').join(', ')}) AND logged_at >= datetime('now', '-90 days')
       GROUP BY food_id`,
      ids,
    ).map((r) => [r.food_id, r.n]),
  );
}

/**
 * Library foods matching every word (in any order, by any of its spellings),
 * as { food, fuzzy }, best first. When exact matches are few, foods whose
 * words are close misspellings of the query are added below them.
 */
function searchLibrary(query, limit, memberId) {
  const terms = parseQuery(query);
  if (!terms.length) return { results: [], strong: 0 };
  const hard = terms.filter((t) => !t.soft);
  const soft = terms.filter((t) => t.soft);
  const ctx = {
    query: query.toLowerCase(),
    phrase: hard.map((t) => t.text).join(' '),
    softWords: soft.map((t) => t.text),
    wantsRaw: soft.some((t) => RAW_WORDS.has(t.text)),
    wantsCooked: soft.some((t) => !RAW_WORDS.has(t.text)),
    popularity: new Map(),
  };
  const seen = visibility(memberId);

  // SQL narrows to anything containing a spelling of every word; matchTerm()
  // then holds synonyms to whole words, so "anda" (egg) never matches inside
  // "Tandoori".
  const where = hard
    .map((t) => `(${t.alts.map(() => "(name LIKE ? ESCAPE '\\' OR COALESCE(brand, '') LIKE ? ESCAPE '\\' OR COALESCE(aliases, '') LIKE ? ESCAPE '\\')").join(' OR ')})`)
    .join(' AND ');
  const params = hard.flatMap((t) => t.alts.flatMap((alt) => [`%${escapeLike(alt)}%`, `%${escapeLike(alt)}%`, `%${escapeLike(alt)}%`]));
  const candidates = all(
    `SELECT * FROM food_library WHERE ${where} AND ${seen.sql} ORDER BY verified DESC, length(name) LIMIT 500`,
    [...params, ...seen.params],
  );

  const exact = [];
  for (const food of candidates) {
    const text = textOf(food);
    const matches = hard.map((t) => matchTerm(t, text));
    if (matches.every(Boolean)) exact.push({ food, matches, fuzzy: false });
  }

  // Close spellings, when the exact words found little.
  let fuzzy = [];
  if (exact.length < FUZZY_BELOW && hard.some((t) => t.text.length >= 3)) {
    const have = new Set(exact.map((r) => r.food.id));
    const rows = all(`SELECT id, name, brand, aliases FROM food_library WHERE ${seen.sql} LIMIT 6000`, seen.params);
    const ids = [];
    for (const row of rows) {
      if (have.has(row.id)) continue;
      const words = wordsOf(`${row.name} ${row.aliases ?? ''} ${row.brand ?? ''}`);
      const text = textOf(row);
      const ok = hard.every((term, i) => {
        if (matchTerm(term, text)) return true;
        const prefix = i === hard.length - 1;
        return term.alts.some((alt) => /^[a-z][a-z0-9]*$/.test(alt) && words.some((w) => closeEnough(alt, w, { prefix })));
      });
      if (ok) ids.push(row.id);
      if (ids.length >= 100) break;
    }
    if (ids.length) {
      fuzzy = all(`SELECT * FROM food_library WHERE id IN (${ids.map(() => '?').join(', ')})`, ids).map((food) => ({
        food,
        matches: hard.map(() => ({ kind: 'literal', whole: true, start: true })),
        fuzzy: true,
      }));
    }
  }

  const found = [...exact, ...fuzzy];
  ctx.popularity = popularity(found.map((r) => r.food.id));
  const results = found
    .map((r) => ({ ...r, score: libraryScore(r.food, ctx, r.matches, { fuzzy: r.fuzzy }) }))
    // Close spellings always below real matches, whatever their bonuses.
    .sort((a, b) => Number(a.fuzzy) - Number(b.fuzzy) || b.score - a.score || a.food.name.length - b.food.name.length || a.food.name.localeCompare(b.food.name))
    .slice(0, limit);
  // A "good" match has every word as typed, as a word or the start of one.
  // Foods found only through another spelling ("egg" for "eggs", "curd" for
  // "dahi") are shown, but don't count: the library may know the food under
  // one name only, so an online search is worth the call.
  const typed = hard.map((t) => wordStart(t.text));
  const strong = exact.filter(({ food }) => {
    const text = textOf(food);
    return typed.every((re) => re.test(text.name) || re.test(text.brand) || re.test(text.aliases));
  }).length;
  return { results, strong };
}

/* ── Tier 2: online ───────────────────────────────────────────────────── */

function remember(source, foods) {
  const at = Date.now();
  for (const food of foods) {
    const key = `${source}:${food.external_id}`;
    picks.delete(key);
    picks.set(key, { at, food });
  }
  while (picks.size > PICKS_MAX) picks.delete(picks.keys().next().value);
}

/** { fresh, stale } for a cached answer: `fresh` within the source's TTL,
 * `stale` up to STALE_MS, for when the upstream cannot be asked. */
function cached(key, source) {
  const hit = cache.get(key);
  if (!hit) return {};
  const age = Date.now() - hit.at;
  if (age > STALE_MS) {
    cache.delete(key);
    return {};
  }
  if (age > FRESH_MS[source]) return { stale: hit.foods };
  // Re-inserted so a popular query is the last to be evicted.
  cache.delete(key);
  cache.set(key, hit);
  return { fresh: hit.foods };
}

/** One source's results for `query`, and how they were got: 'ok', 'cached',
 * 'stale' (an older answer, because the upstream is rate-limiting or down),
 * 'rate_limited' or 'unavailable'. Never throws — a dead upstream is a status.
 *
 * USDA is asked in English ("bhindi" → "okra"), Open Food Facts in the
 * words on Indian labels; both without portion words, which also means "2
 * katori dal" and "dal" share one cache entry. */
async function remoteSearch(source, query) {
  const asked = remoteQuery(query, { english: source === 'usda' });
  const key = `${source}:${asked}`;
  const { fresh, stale } = cached(key, source);
  if (fresh) return { foods: fresh, status: 'cached' };

  if (!inflight.has(key)) {
    const request = (source === 'usda' ? searchUsdaFoods(asked) : searchOpenFoodFacts(asked))
      .then((foods) => {
        // Empty answers are cached too: asking again within the day would
        // spend the rate limit to hear "nothing" a second time.
        cache.delete(key);
        cache.set(key, { at: Date.now(), foods });
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
        remember(source, foods);
        return foods;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, request);
  }
  try {
    return { foods: await inflight.get(key), status: 'ok' };
  } catch (err) {
    if (err?.status !== 429 && err?.status !== 502) console.error(`[food search] ${source} failed:`, err?.message);
    if (stale) return { foods: stale, status: 'stale' };
    return { foods: [], status: err?.status === 429 ? 'rate_limited' : 'unavailable' };
  }
}

/** USDA and Open Food Facts alternated, so neither buries the other, then
 * Indian packs lifted to the top and ticked foods next (a stable sort keeps
 * the alternation within each). */
function interleave(lists) {
  const out = [];
  for (let i = 0; lists.some((list) => i < list.length); i += 1) {
    for (const list of lists) if (i < list.length) out.push(list[i]);
  }
  return out.sort((a, b) => (b.india ?? 0) - (a.india ?? 0) || b.verified - a.verified);
}

/**
 * The search: { query, items, remote, online, spelling }.
 *   items    — food_library rows, ready to log by id, each with its
 *              `portions` and `prep` ('raw' | 'cooked' | null); a row found
 *              only by a close spelling carries `match: 'spelling'`
 *   remote   — online results not yet in the library, each with a `ref`
 *              ('usda:171477') to hand to importFood() when picked
 *   online   — { searched, usda, openfoodfacts }: whether the online tier ran
 *              and each source's status ('ok', 'cached', 'stale',
 *              'rate_limited', 'unavailable', 'skipped')
 *   spelling — true when close spellings were needed to find anything
 *
 * `memberId` is the member searching (their own saved meals are found too);
 * staff search without one.
 */
export async function searchFoods({ q, external = 'auto', limit = 30, memberId = null } = {}) {
  const query = cleanQuery(q);
  if (query.length < 2) throw badRequest('Type at least 2 letters to search', { q: 'at least 2 characters' });
  const max = Math.min(Math.max(Number(limit) || 30, 1), 100);

  syncFoodCatalog();
  const { results, strong } = searchLibrary(query, max, memberId);
  const items = results.map((r) => (r.fuzzy ? { ...r.food, match: 'spelling' } : r.food));
  const spelling = results.length > 0 && results.every((r) => r.fuzzy);

  const searched =
    config.foodSearchOnline &&
    query.length >= MIN_REMOTE_QUERY &&
    (external === 'always' || (external === 'auto' && strong < LOCAL_ENOUGH));
  const online = { searched, usda: 'skipped', openfoodfacts: 'skipped' };
  if (!searched) return { query, items: items.map(enrichFood), remote: [], online, spelling };

  const responses = await Promise.all(FOOD_SOURCES.map((source) => remoteSearch(source, query)));
  FOOD_SOURCES.forEach((source, i) => { online[source] = responses[i].status; });

  // An online food this gym already picked once is a library food now: show
  // that row (it may have been renamed on a clash) instead of a second copy.
  const lists = responses.map((r, i) => r.foods.map((food) => ({ ...food, source: FOOD_SOURCES[i] })));
  const refs = lists.flat().map((f) => [f.source, f.external_id]);
  const imported = refs.length
    ? all(
        `SELECT * FROM food_library WHERE external_id IS NOT NULL AND (${refs.map(() => '(source = ? AND external_id = ?)').join(' OR ')})`,
        refs.flat(),
      )
    : [];
  const shownIds = new Set(items.map((f) => f.id));
  for (const row of imported) {
    if (!shownIds.has(row.id)) {
      items.push(row);
      shownIds.add(row.id);
    }
  }

  // The same food twice — across sources, or already in the library under
  // the same name — is shown once, the library's copy winning.
  const importedRefs = new Set(imported.map((row) => `${row.source}:${row.external_id}`));
  const seenNames = new Set(items.map((f) => normalisedName(f.name)));
  const remote = [];
  for (const food of interleave(lists)) {
    const ref = `${food.source}:${food.external_id}`;
    const name = normalisedName(food.name);
    if (importedRefs.has(ref) || seenNames.has(name)) continue;
    seenNames.add(name);
    remote.push({ ...enrichFood(food), id: null, ref });
    if (remote.length >= MAX_REMOTE_RESULTS) break;
  }

  return { query, items: items.map(enrichFood), remote, online, spelling };
}

/* ── Picking an online food ───────────────────────────────────────────── */

function validBarcode(code) {
  try {
    return normaliseBarcode(code);
  } catch {
    return null;
  }
}

const libraryRowFor = (source, externalId) =>
  get('SELECT * FROM food_library WHERE source = ? AND external_id = ?', [source, externalId]);

/**
 * Copies an online food into this gym's library and returns the row:
 * { food, created }. Picking it again — or a pack someone already scanned —
 * returns the existing row. The numbers come from the server's own fetch
 * (cached from the search, or asked for again), never from the client.
 */
export async function importFood({ source, externalId }) {
  const existing = libraryRowFor(source, externalId);
  if (existing) return { food: enrichFood(existing), created: false };

  const barcode = source === 'openfoodfacts' ? validBarcode(externalId) : null;
  const scanned = barcode ? libraryFoodByBarcode(barcode) : null;
  if (scanned) return { food: enrichFood(scanned), created: false };

  const seen = picks.get(`${source}:${externalId}`);
  let food = seen && Date.now() - seen.at <= STALE_MS ? seen.food : null;
  if (food && source === 'usda' && !food.serving_size_g) {
    // FDC's search leaves household measures off SR Legacy foods; the full
    // record has them ("3 oz (85g)"). Worth one request, once per gym — and
    // if it fails, the food still goes in, logged by weight.
    food = (await getUsdaFood(externalId).catch(() => null)) ?? food;
  }
  if (!food) food = source === 'usda' ? await getUsdaFood(externalId) : await openFoodFactsProduct(externalId);
  if (!food) throw notFound('That food is no longer in the online database');
  if (!plausibleNutrition(food)) throw badRequest('That food’s nutrition figures do not add up, so it was not added');

  // Someone else picked it while the request above was out.
  const raced = libraryRowFor(source, externalId) ?? (barcode ? libraryFoodByBarcode(barcode) : null);
  if (raced) return { food: enrichFood(raced), created: false };
  try {
    return { food: enrichFood(insertSourcedFood(food, { source, barcode, externalId })), created: true };
  } catch (err) {
    const row = libraryRowFor(source, externalId);
    if (row) return { food: enrichFood(row), created: false };
    throw err;
  }
}

/** Test hook: forget cached searches and remembered results. */
export function resetFoodSearchCaches() {
  cache.clear();
  inflight.clear();
  picks.clear();
}

/** Test hook: age every cached answer by `ms`, as if that much time passed. */
export function ageFoodSearchCache(ms) {
  for (const hit of cache.values()) hit.at -= ms;
  for (const pick of picks.values()) pick.at -= ms;
}
