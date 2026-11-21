#!/usr/bin/env node
/**
 * Keeps changelog.json (the "What's new" page and the public #/changelog)
 * in step with git history.
 *
 *   npm run changelog          add any commits not in the file yet
 *
 * The post-commit hook in .githooks/ runs this after every commit and folds
 * the updated file into that same commit, so nothing needs doing by hand.
 *
 * Entries are only ever added, never rewritten: edit a title, add `details`,
 * change `type` or `products`, or set `"hidden": true` in changelog.json and
 * it stays that way.
 *
 * `products` says which app an entry belongs to — "gym" (GymBook), "library"
 * (SeatBook), "coaching" (CoachBook). It comes from the commit's subject when
 * that names a product, else from the files the commit touched; a commit that
 * only touched shared code (billing, members, WhatsApp…) belongs to all three. Each entry's `key` is built from the commit's author date and subject
 * rather than its hash, because the hook amends the commit (which changes its
 * hash) and the entry must still be recognised as the same commit next time.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'changelog.json');
const quiet = process.argv.includes('--quiet');

/** Subjects made only of these words ("Fixed minor bugs", "A lot of changes
 * in UI") say nothing to a reader — added, but hidden until edited. */
const GENERIC = new Set(
  `a an the and of in on to for with lot lots many some more new few all every things thing stuff
  change changes changed chages happens done made make making minor little small big
  fix fixed fixes fixing bug bugs issue issues error errors improve improved improvement improvemnt improvements
  add added adding update updated updates upadated implement implemented feature features
  ui ux ui/ux design system code misc wip push pushed main both member app panel`.split(/\s+/),
);
const isVague = (subject) => {
  const words = subject.toLowerCase().replace(/[^a-z/ ]+/g, ' ').split(/\s+/).filter(Boolean);
  return words.length <= 8 && words.every((word) => GENERIC.has(word));
};
/** Developer-only commits — docs, CI, deploy config — mean nothing to users. */
const INTERNAL_FILE = /^(README|HOW_TO_RUN|docs\/|\.github\/|Dockerfile|fly\.toml|\.env|\.gitignore|\.githooks\/|tests\/)/i;
const hideOf = (subject, files) =>
  isVague(subject) || /^initial commit\b/i.test(subject) || (files.length > 0 && files.every((file) => INTERNAL_FILE.test(file)));
/** Commits about the changelog itself never become entries. */
const SELF = /\bchangelog\b/i;

export const PRODUCTS = ['gym', 'library', 'coaching'];

/** Words in a subject that name one product. A bare "gym" is not one — the
 * codebase calls every tenant a gym, libraries and institutes included. */
const SUBJECT_HINTS = {
  coaching: /coachbook|coaching|institute|student|lecture|smartboard|\bomr\b|\bdpp\b|question paper|faculty|admission|timetable|studio|\bbatch(es)?\b/i,
  library: /seatbook|librar(y|ies)|libary|study hall|\bseats?\b|seamap|locker/i,
  gym: /gymbook|gymvym|workout|diet|exercise|fitness|nutrition|trainer|leaderboard|health connect|wearable|weigh-in|muscle|gym trial|free trial pass|supplement|member statistics/i,
};

/** Files that only one product uses. Anything else is shared code. */
const FILE_HINTS = {
  coaching: /coaching|^studio\/|omr|liveStream|classPlayer|recording|privateStream|selfHostedStream|liveHls|youtube|smartboard|katex|(^|\/)math\.js$|vendor-hls/i,
  library: /seat|locker|landingLibrary|icons\/library|expenses/i,
  gym: /fitness|workout|diet|exercise|food|nutrition|muscle|bodyMap|(^|\/)coach(Text)?\.js$|aiCoach|planCoach|healthConnect|wearables|liveWorkout|nextSet|trial|gymReceptionist|leaderboard|equipment|views\/classes|routes\/classes|views\/portal(Store)?\.js|storeHub|storeAdmin|seller|shopsAdmin|productScanner|Barcode|findGym|directory|(^|\/)mcp|gym_nutrition_asset_pack|muscle-pictures/i,
};

/** Files that say nothing about which product a change is for. */
const NEUTRAL = /^(changelog\.json|package(-lock)?\.json|tests\/|docs\/|README|HOW_TO_RUN|\.githooks\/)/i;

function productsOf(subject, files) {
  const fromSubject = PRODUCTS.filter((product) => SUBJECT_HINTS[product].test(subject));
  if (fromSubject.length) return fromSubject;
  const relevant = files.filter((file) => !NEUTRAL.test(file));
  if (!relevant.length) return [...PRODUCTS];
  const specific = relevant.filter((file) => PRODUCTS.some((product) => FILE_HINTS[product].test(file)));
  // Mostly shared code (members, billing, WhatsApp, the app shell…) reaches
  // every product; a few shared files alongside specific ones are just wiring.
  if (specific.length < relevant.length / 3) return [...PRODUCTS];
  return PRODUCTS.filter((product) => specific.some((file) => FILE_HINTS[product].test(file)));
}

function typeOf(subject) {
  if (/^(fix|stop|prevent|repair|correct)/i.test(subject)) return 'fixed';
  if (/^(add|added|introduce|new|let|allow|launch|support)/i.test(subject)) return 'new';
  return 'improved';
}

const tidy = (subject) => {
  const s = subject.trim().replace(/\s+/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const keyOf = (date, subject) => createHash('sha1').update(`${date}\n${subject}`).digest('hex').slice(0, 12);

function readFile() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(data.entries) ? data : { entries: [] };
  } catch (err) {
    if (err.code === 'ENOENT') return { entries: [] };
    throw new Error(`changelog.json is not valid JSON — fix it before committing (${err.message})`);
  }
}

function gitCommits() {
  // %x1e starts each record and %x1f separates date, subject and the file
  // list --name-only prints after them; neither appears in a subject.
  const out = execFileSync('git', ['log', '--no-merges', '--name-only', '--format=%x1e%aI%x1f%s%x1f'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split('\x1e')
    .filter((record) => record.trim())
    .map((record) => {
      const [authored, subject, names = ''] = record.split('\x1f');
      const files = names.split('\n').map((line) => line.trim()).filter(Boolean);
      return { authored: authored.trim(), subject: subject || '', files };
    });
}

const data = readFile();
const known = new Set(data.entries.map((entry) => entry.key));
const byKey = new Map(data.entries.map((entry) => [entry.key, entry]));
let added = 0;
let tagged = 0;

for (const { authored, subject, files } of gitCommits()) {
  if (!subject || SELF.test(subject)) continue;
  const key = keyOf(authored, subject);
  const existing = byKey.get(key);
  // Entries from before products existed get theirs (and a vague-title check)
  // once; after that they are never touched.
  if (existing && !Array.isArray(existing.products)) {
    existing.products = productsOf(subject, files);
    if (existing.hidden === undefined && hideOf(subject, files)) existing.hidden = true;
    tagged += 1;
  }
  if (known.has(key)) continue;
  known.add(key);
  const title = tidy(subject);
  data.entries.push({
    key,
    date: authored,
    type: typeOf(title),
    products: productsOf(subject, files),
    title,
    ...(hideOf(subject, files) ? { hidden: true } : {}),
  });
  added += 1;
}

if (added || tagged) {
  // Newest first. `date` is the full author timestamp, so commits made on the
  // same day keep the order they were made in.
  data.entries.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  fs.writeFileSync(FILE, `${JSON.stringify({ entries: data.entries }, null, 2)}\n`);
}
if (!quiet) {
  const parts = [];
  if (added) parts.push(`added ${added} entr${added === 1 ? 'y' : 'ies'}`);
  if (tagged) parts.push(`tagged ${tagged} with products`);
  console.log(`changelog.json: ${parts.join(', ') || 'up to date'}`);
}
