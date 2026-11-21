import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './config.js';

/**
 * The product changelog served at /api/changelog: changelog.json (written by
 * the git hook, see scripts/changelog.js) plus the date each entry went live.
 *
 * changelog.json only reaches a server through a deploy's `git pull`, so the
 * first time this process sees an entry is when it was released. That date is
 * kept in changelog-released.json beside the platform database, which every
 * deploy leaves alone. On the very first run there is no such file yet, and
 * everything already in changelog.json takes its commit date instead — it was
 * released at some point before, not all today.
 */

export const ALL_PRODUCTS = ['gym', 'library', 'coaching'];

const defaults = () => ({
  file: path.join(ROOT, 'changelog.json'),
  releasedFile: path.join(path.dirname(path.resolve(config.platformDbFile)), 'changelog-released.json'),
});

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

const caches = new Map();

/**
 * Visible entries, newest release first, each with `released` (ISO time).
 * Re-read only when changelog.json changes; `now` is for tests.
 */
export function changelogEntries({ file, releasedFile, now = () => new Date() } = {}) {
  ({ file = defaults().file, releasedFile = defaults().releasedFile } = { file, releasedFile });
  const cacheKey = `${file}\n${releasedFile}`;
  const cached = caches.get(cacheKey) || { mtimeMs: -1, entries: [] };

  let mtimeMs;
  try {
    ({ mtimeMs } = fs.statSync(file));
  } catch {
    return cached.entries;
  }
  if (mtimeMs === cached.mtimeMs) return cached.entries;

  const data = readJson(file);
  // Half-edited or broken file: keep serving what was last read.
  if (!data || !Array.isArray(data.entries)) return cached.entries;

  const stored = readJson(releasedFile);
  const firstRun = !stored || typeof stored !== 'object';
  const released = firstRun ? {} : stored;
  let changed = false;

  const entries = data.entries
    .filter((entry) => entry && !entry.hidden && entry.key && entry.title)
    .map(({ key, date, type, title, details, products }) => {
      if (!released[key]) {
        released[key] = firstRun ? date : now().toISOString();
        changed = true;
      }
      return {
        key,
        date,
        released: released[key],
        type,
        title,
        details,
        // Untagged = everyone's: gym (GymBook), library (SeatBook), coaching (CoachBook).
        products: Array.isArray(products) && products.length ? products : ALL_PRODUCTS,
      };
    })
    .sort((a, b) => Date.parse(b.released) - Date.parse(a.released) || Date.parse(b.date) - Date.parse(a.date));

  if (changed) {
    try {
      fs.mkdirSync(path.dirname(releasedFile), { recursive: true });
      fs.writeFileSync(releasedFile, `${JSON.stringify(released, null, 2)}\n`);
    } catch {
      // Read-only disk: release dates fall back to "first seen by this process".
    }
  }

  caches.set(cacheKey, { mtimeMs, entries });
  return entries;
}
