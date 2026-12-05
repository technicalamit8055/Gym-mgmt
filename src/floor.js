import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { gymOffsetMinutes } from './clock.js';
import { all, get, run } from './db.js';
import { badRequest, notFound } from './errors.js';
import { catalogByNames, listCatalog } from './exerciseCatalog.js';
import { IMAGE_MIMES, parseUploadDataUrl } from './photo.js';
import { gymSessionTables } from './leaderboard.js';
import { alertEquipmentIssue } from './staffAlerts.js';
import { addDays, today } from './validate.js';

/**
 * The gym floor, as the kit on it sees it: QR stickers on each machine, what a
 * member gets by scanning one, their "this is broken" reports, and how busy
 * each piece of kit is by hour — worked out from the sets members log.
 *
 * Everything here runs against the current gym's database.
 */

/* ── Stickers ─────────────────────────────────────────────────────────── */

/** The plain-text form, for a desk scanner or typing in; the sticker itself
 * carries a link (stickerUrl) so a phone's own camera offers to open it. */
export const STICKER_PREFIX = 'GBE';

/**
 * Where a sticker's QR points: the member app, straight onto the machine.
 * `g` names the gym so the app can tell a sticker from another gym (same id,
 * different machine) apart from its own. Machine ids are not secrets — all a
 * scan does is open a page the member must already be signed in to see.
 */
export function stickerUrl(base, equipmentId, slug) {
  const gym = slug ? `?g=${encodeURIComponent(slug)}` : '';
  return `${base}/#/portal/machine/${equipmentId}${gym}`;
}

/** The machine id in a scanned or typed value, or null if it isn't one of ours. */
export function parseSticker(raw) {
  const text = String(raw ?? '').trim();
  const plain = new RegExp(`^${STICKER_PREFIX}:(\\d{1,9})$`, 'i').exec(text);
  if (plain) return Number(plain[1]);
  const link = /#\/portal\/machine\/(\d{1,9})(?:[/?]|$)/.exec(text);
  return link ? Number(link[1]) : null;
}

/** 'Q' error correction, as on the desk poster: a sticker on a cable stack
 * gets sweat, chalk and scuffs, and the link is short enough to afford it. */
export const stickerQrSvg = (url) => QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'Q', margin: 1, width: 280 });

/* ── Which exercises are done on which kit ────────────────────────────── */

const asList = (text) => {
  try {
    const value = JSON.parse(text ?? '[]');
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

/** Cleans what staff typed into the "exercises done on this" box. */
export function cleanExerciseList(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[,\n]/);
  const names = [];
  const seen = new Set();
  for (const raw of list) {
    const name = String(raw).trim().replace(/\s+/g, ' ');
    if (!name) continue;
    if (name.length > 120) throw badRequest('Exercise names are limited to 120 characters', { exercises: 'too long' });
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  if (names.length > 40) throw badRequest('Link at most 40 exercises to one piece of equipment', { exercises: 'too many' });
  return names;
}

/** Words that say nothing about what is done on the kit. */
const STOP_WORDS = new Set([
  'machine', 'machines', 'station', 'stand', 'set', 'pair', 'pairs', 'unit', 'the', 'and', 'of', 'with', 'for',
  'commercial', 'pro', 'multi', 'olympic', 'heavy', 'light', 'new', 'old', 'gym', 'area', 'zone', 'plate', 'loaded',
  'selectorized', 'pin', 'adjustable', 'bar', 'weights', 'weight', 'kg', 'lb',
]);
/** Words that only narrow a match down: "press" alone would pull in every press. */
const NARROWING_WORDS = new Set([
  'press', 'curl', 'raise', 'row', 'leg', 'legs', 'arm', 'arms', 'chest', 'back', 'flat', 'incline', 'decline',
  'extension', 'fly', 'seated', 'standing', 'lying', 'squat', 'crunch',
]);
/** Kit whose name says what it is rather than what is done on it. */
const BY_EQUIPMENT_TYPE = [
  [/\bdumb-?bells?\b/, 'dumbbell'],
  [/\bkettle-?bells?\b/, 'kettlebell'],
  [/\bsmith\b/, 'smith_machine'],
  [/\b(cable|crossover|cross-over|functional trainer)\b/, 'cable'],
];
const ALIASES = { rower: 'rowing', cycle: 'bike', cycles: 'bike', spin: 'bike', treadmills: 'treadmill', benches: 'bench', crosstrainer: 'elliptical' };
/** Racks and cages carry the barbell lifts that start from the hooks. */
const RACK_LIFTS = ['Back Squat', 'Front Squat', 'Overhead Press', 'Rack Pull'];

const words = (text) =>
  String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * A first guess at what is done on a piece of kit, from its name, against the
 * exercise catalogue — so a freshly typed "Flat Bench" or "Lat Pulldown"
 * shows up on the floor report before anyone links it by hand.
 */
export function suggestExercises({ name, category } = {}, catalog = listCatalog()) {
  const label = `${name ?? ''}`.toLowerCase();
  const found = new Set();

  for (const [pattern, type] of BY_EQUIPMENT_TYPE) {
    if (pattern.test(label)) for (const e of catalog) if (e.equipment === type) found.add(e.name);
  }
  if (/\b(rack|cage)\b/.test(label)) {
    const known = new Set(catalog.map((e) => e.name));
    for (const lift of RACK_LIFTS) if (known.has(lift)) found.add(lift);
  }
  if (/\bcross ?trainer\b/.test(label)) for (const e of catalog) if (/elliptical/i.test(e.name)) found.add(e.name);

  const tokens = words(label)
    .map((w) => ALIASES[w] ?? w)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));
  if (tokens.length) {
    const named = catalog.map((e) => ({ name: e.name, words: new Set(words(e.name).map((w) => ALIASES[w] ?? w)) }));
    const everyWord = named.filter((e) => tokens.every((t) => e.words.has(t)));
    const pool = everyWord.length
      ? everyWord
      : named.filter((e) => tokens.some((t) => !NARROWING_WORDS.has(t) && e.words.has(t)));
    for (const e of pool) found.add(e.name);
  }
  // A category is a last resort: "Cardio" on a line with no clearer name.
  if (!found.size && /cardio/i.test(category ?? '') && /\b(run|walk)\b/.test(label)) {
    for (const e of catalog) if (/treadmill/i.test(e.name)) found.add(e.name);
  }
  return [...found].slice(0, 40);
}

/** What is done on each piece of kit: what staff linked, else the guess. */
export function exercisesFor(equipment, catalog) {
  const linked = asList(equipment.exercises);
  if (linked.length) return { names: linked, auto: false };
  return { names: suggestExercises(equipment, catalog), auto: true };
}

/** An equipment row as the API shows it. */
export function presentEquipment(row) {
  if (!row) return row;
  return { ...row, exercises: asList(row.exercises) };
}

/* ── Issue reports ────────────────────────────────────────────────────── */

export const ISSUE_KINDS = {
  broken: 'Not working',
  cable: 'Frayed or broken cable',
  loose: 'Loose part or seat',
  noise: 'Strange noise',
  dirty: 'Needs cleaning',
  missing: 'Missing pin, clip or attachment',
  other: 'Something else',
};

const MAX_ISSUE_PHOTO_BYTES = 1024 * 1024;

export function equipmentOr404(id) {
  const row = get('SELECT * FROM equipment WHERE id = ?', [Number(id)]);
  if (!row) throw notFound('That machine is not on this gym’s equipment list');
  return row;
}

/** The URL an issue's photo is served at, relative to the gym. */
export const issuePhotoPath = (prefix, token) => (token ? `${prefix ?? ''}/api/equipment-photos/${token}` : null);

/** An issue as the API shows it — never the photo bytes. */
export function presentIssue(row, prefix = '') {
  if (!row) return row;
  const { photo: _photo, photo_token: token, photo_mime: _mime, ...rest } = row;
  return { ...rest, kind_label: ISSUE_KINDS[row.kind] ?? row.kind, photo_url: issuePhotoPath(prefix, token) };
}

export const ISSUE_SELECT = `
  SELECT i.*, e.name AS equipment_name, e.category AS equipment_category, e.status AS equipment_status,
         m.first_name AS member_first_name, m.last_name AS member_last_name, m.code AS member_code,
         u.name AS reported_by_name, r.name AS resolved_by_name
  FROM equipment_issues i
  JOIN equipment e ON e.id = i.equipment_id
  LEFT JOIN members m ON m.id = i.member_id
  LEFT JOIN users u ON u.id = i.user_id
  LEFT JOIN users r ON r.id = i.resolved_by`;

/**
 * Files a report against a machine and alerts the floor staff, photo and all.
 * `who` is { memberId } from the member app or { userId } from staff.
 */
export function reportIssue(equipmentId, { kind = 'broken', note, photo } = {}, who = {}, { prefix = '' } = {}) {
  const equipment = equipmentOr404(equipmentId);
  if (!Object.hasOwn(ISSUE_KINDS, kind)) throw badRequest('Choose what is wrong', { kind: `use one of: ${Object.keys(ISSUE_KINDS).join(', ')}` });
  const text = note == null ? '' : String(note).trim();
  if (text.length > 500) throw badRequest('Keep the note under 500 characters', { note: 'too long' });
  if (kind === 'other' && !text) throw badRequest('Say what is wrong', { note: 'required for "something else"' });

  const upload = parseUploadDataUrl(photo, { allowed: IMAGE_MIMES, maxBytes: MAX_ISSUE_PHOTO_BYTES, field: 'photo' });
  const bytes = upload?.bytes ?? null;
  const mime = upload?.mime ?? null;
  const token = bytes ? crypto.randomBytes(18).toString('base64url') : null;

  const id = Number(
    run(
      `INSERT INTO equipment_issues (equipment_id, member_id, user_id, kind, note, photo, photo_mime, photo_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [equipment.id, who.memberId ?? null, who.userId ?? null, kind, text || null, bytes, mime, token],
    ).lastInsertRowid,
  );
  const issue = get(`${ISSUE_SELECT} WHERE i.id = ?`, [id]);
  const reporter = who.memberId
    ? [issue.member_first_name, issue.member_last_name].filter(Boolean).join(' ') || 'A member'
    : issue.reported_by_name || 'Staff';
  alertEquipmentIssue({
    id,
    equipment: equipment.name,
    kind: ISSUE_KINDS[kind],
    note: text,
    reporter,
    photoToken: token,
    exceptUserId: who.userId ?? null,
  });
  return presentIssue(issue, prefix);
}

/** The open reports on one machine, newest first, for its member page. */
export function openIssuesFor(equipmentId) {
  return all(
    `SELECT id, kind, status, created_at FROM equipment_issues
     WHERE equipment_id = ? AND status != 'resolved' ORDER BY created_at DESC, id DESC LIMIT 5`,
    [equipmentId],
  ).map((row) => ({ ...row, kind_label: ISSUE_KINDS[row.kind] ?? row.kind }));
}

export function recordScan(equipmentId, memberId) {
  // One per member per machine per ten minutes: reopening the page between
  // sets is the same visit, not ten of them.
  const recent = get(
    `SELECT id FROM equipment_scans WHERE equipment_id = ? AND member_id = ? AND created_at > datetime('now', '-10 minutes')`,
    [equipmentId, memberId],
  );
  if (!recent) run('INSERT INTO equipment_scans (equipment_id, member_id) VALUES (?, ?)', [equipmentId, memberId]);
}

/* ── Floor demand ─────────────────────────────────────────────────────── */

/** Above this share of a station's hour, members are queueing for it. */
export const BOTTLENECK_AT = 0.85;
/** Below this at its own busiest time, a piece of kit is mostly floor space. */
export const UNDERUSED_BELOW = 0.15;
/** What "enough stations" aims for when sizing a recommendation: busy, with
 * a free one most of the time. */
const TARGET_UTILISATION = 0.7;
/** A logged set holds its station for its share of the session, within reason:
 * a 90-minute session of five sets did not hog the bench for 18 minutes each. */
const MIN_SET_MINUTES = 1.5;
const MAX_SET_MINUTES = 6;
/** For a session logged with no duration: a set plus its rest. */
const DEFAULT_SET_MINUTES = 3;
/** Scaling the loggers up to everyone who came in stops here: with one member
 * in fifty logging, the result would be one person's habits times fifty. */
const MAX_SCALE = 8;

const PEAK_HOURS = 2;

/** "18:00–20:00" → "6–8 PM", as an owner says it. */
export function hourRange(start, length = PEAK_HOURS) {
  const end = (start + length) % 24;
  const suffix = (h) => (h < 12 ? 'AM' : 'PM');
  const twelve = (h) => (h % 12 === 0 ? 12 : h % 12);
  return suffix(start) === suffix(end)
    ? `${twelve(start)}–${twelve(end)} ${suffix(end)}`
    : `${twelve(start)} ${suffix(start)}–${twelve(end)} ${suffix(end)}`;
}

const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

/** A UTC "YYYY-MM-DD HH:MM:SS" as epoch ms. */
const utcMs = (text) => Date.parse(`${String(text).replace(' ', 'T')}Z`);

/**
 * How busy each piece of kit is, hour by hour, over the last `days` days.
 *
 * The only record of who used what is the workout log, so each logged set is
 * placed in time (spread across its session from started_at) and charged to
 * the kit its exercise is done on, holding the station for its share of the
 * session. A station-hour's demand is those minutes over the minutes the gym's
 * stations of that kind were there to give, on days the gym was open.
 *
 * Not everybody logs. When check-ins show more members on the floor than
 * logged a workout, demand is scaled up by that ratio (capped), and the report
 * says how much of it was measured — `coverage` — so nobody mistakes an
 * estimate for a head count.
 */
export function floorUtilization({ days = 28, scale = true } = {}) {
  const window = Math.min(Math.max(Math.round(Number(days)) || 28, 7), 180);
  const end = today();
  const since = addDays(end, -(window - 1));
  const offsetMs = gymOffsetMinutes() * 60_000;
  const catalog = listCatalog();

  const kit = all("SELECT * FROM equipment WHERE status != 'retired' ORDER BY category, name");
  const byExercise = new Map();
  const kitInfo = kit.map((row) => {
    const { names, auto } = exercisesFor(row, catalog);
    const info = {
      id: row.id,
      name: row.name,
      category: row.category,
      status: row.status,
      quantity: row.quantity,
      exercises: names,
      auto_matched: auto,
      minutes: new Array(24).fill(0),
      weekdayMinutes: Array.from({ length: 7 }, () => new Array(24).fill(0)),
      sets: 0,
      members: new Set(),
    };
    for (const name of names) {
      const key = name.toLowerCase();
      if (!byExercise.has(key)) byExercise.set(key, []);
      byExercise.get(key).push(info);
    }
    return info;
  });

  // Members with a GymVym account log into it; these tables include them.
  const tables = gymSessionTables();
  const logs = all(
    `SELECT id, member_id, started_at, duration_seconds, log_date FROM ${tables.logs} WHERE log_date BETWEEN ? AND ?`,
    [since, end],
  );
  const sets = logs.length
    ? all(
        `SELECT s.log_id, s.exercise_name FROM ${tables.sets} s
         JOIN ${tables.logs} l ON l.id = s.log_id
         WHERE l.log_date BETWEEN ? AND ? AND s.completed = 1
         ORDER BY s.log_id, s.sort_order, s.id`,
        [since, end],
      )
    : [];
  const setsByLog = new Map();
  for (const s of sets) {
    if (!setsByLog.has(s.log_id)) setsByLog.set(s.log_id, []);
    setsByLog.get(s.log_id).push(s.exercise_name);
  }

  const unlinked = new Map();
  const openDates = new Set();
  const loggers = new Set();
  let placedSets = 0;

  for (const log of logs) {
    const names = setsByLog.get(log.id);
    if (!names?.length) continue;
    openDates.add(log.log_date);
    loggers.add(log.member_id);
    const n = names.length;
    const durationMs = log.duration_seconds > 0 ? log.duration_seconds * 1000 : n * DEFAULT_SET_MINUTES * 60_000;
    const perSet = Math.min(Math.max(durationMs / 60_000 / n, MIN_SET_MINUTES), MAX_SET_MINUTES);
    const start = utcMs(log.started_at);
    if (!Number.isFinite(start)) continue;

    names.forEach((exercise, i) => {
      const stations = byExercise.get(exercise.toLowerCase());
      if (!stations) {
        const entry = unlinked.get(exercise) ?? { name: exercise, sets: 0, members: new Set() };
        entry.sets += 1;
        entry.members.add(log.member_id);
        unlinked.set(exercise, entry);
        return;
      }
      placedSets += 1;
      const local = new Date(start + (durationMs * (i + 0.5)) / n + offsetMs);
      const hour = local.getUTCHours();
      const weekday = local.getUTCDay();
      // An exercise done on two kinds of kit (bench press on a bench or in
      // the Smith machine) splits between them by how many of each there are.
      const total = stations.reduce((sum, s) => sum + s.quantity, 0);
      for (const station of stations) {
        const share = (perSet * station.quantity) / total;
        station.minutes[hour] += share;
        station.weekdayMinutes[weekday][hour] += share;
        station.sets += station.quantity / total;
        station.members.add(log.member_id);
      }
    });
  }

  // Days the doors were open: anyone logged a workout or checked in.
  const visitors = new Set();
  for (const row of all(
    `SELECT member_id, date(check_in, ?) AS day FROM attendance WHERE date(check_in, ?) BETWEEN ? AND ?`,
    [`${offsetMs / 60_000} minutes`, `${offsetMs / 60_000} minutes`, since, end],
  )) {
    visitors.add(row.member_id);
    openDates.add(row.day);
  }
  const openDays = Math.max(openDates.size, 1);
  const weekdayDays = new Array(7).fill(0);
  for (const day of openDates) weekdayDays[new Date(`${day}T00:00:00Z`).getUTCDay()] += 1;

  const everyone = new Set([...visitors, ...loggers]);
  const coverage = everyone.size ? loggers.size / everyone.size : 0;
  const factor = scale && loggers.size && coverage < 1 ? Math.min(1 / coverage, MAX_SCALE) : 1;

  const scans = new Map(
    all(
      `SELECT equipment_id, COUNT(*) AS n FROM equipment_scans WHERE date(created_at, ?) BETWEEN ? AND ? GROUP BY equipment_id`,
      [`${offsetMs / 60_000} minutes`, since, end],
    ).map((r) => [r.equipment_id, r.n]),
  );

  const machines = kitInfo.map((m) => {
    const capacityPerHour = m.quantity * 60 * openDays;
    const hourly = m.minutes.map((min) => (min * factor) / capacityPerHour);
    // The busiest two hours, anchored on the single busiest hour and its
    // busier neighbour — a lone 6 PM spike reads "6–8 PM", not "5–7 PM".
    let top = 0;
    for (let h = 1; h < 24; h++) if (hourly[h] > hourly[top]) top = h;
    const before = hourly[(top + 23) % 24];
    const after = hourly[(top + 1) % 24];
    const peakStart = before > after ? (top + 23) % 24 : top;
    const peak = (hourly[peakStart] + hourly[(peakStart + 1) % 24]) / PEAK_HOURS;
    // The single worst weekday-hour, which a 4-week average can hide.
    let worst = { weekday: null, hour: null, utilization: 0 };
    for (let d = 0; d < 7; d++) {
      if (!weekdayDays[d]) continue;
      for (let h = 0; h < 24; h++) {
        const u = (m.weekdayMinutes[d][h] * factor) / (m.quantity * 60 * weekdayDays[d]);
        if (u > worst.utilization) worst = { weekday: d, hour: h, utilization: u };
      }
    }
    const busyHours = m.minutes.reduce((sum, min) => sum + min, 0) * factor;
    const verdict =
      m.status === 'maintenance'
        ? 'out_of_service'
        : !m.exercises.length
          ? 'unlinked'
          : m.sets === 0
            ? 'idle'
            : peak >= BOTTLENECK_AT
              ? 'bottleneck'
              : peak < UNDERUSED_BELOW
                ? 'underused'
                : peak >= 0.6
                  ? 'busy'
                  : 'healthy';
    const needed = verdict === 'bottleneck' ? Math.max(1, Math.ceil((m.quantity * peak) / TARGET_UTILISATION) - m.quantity) : 0;
    return {
      id: m.id,
      name: m.name,
      category: m.category,
      status: m.status,
      quantity: m.quantity,
      exercises: m.exercises,
      auto_matched: m.auto_matched,
      sets: Math.round(m.sets),
      members: m.members.size,
      scans: scans.get(m.id) ?? 0,
      hours_in_use: Math.round((busyHours / 60) * 10) / 10,
      hourly: hourly.map((u) => Math.round(u * 1000) / 1000),
      peak: { start: peakStart, label: hourRange(peakStart), utilization: Math.round(peak * 1000) / 1000 },
      worst_slot:
        worst.weekday === null
          ? null
          : {
              weekday: worst.weekday,
              hour: worst.hour,
              label: `${WEEKDAYS[worst.weekday]} ${hourRange(worst.hour, 1)}`,
              utilization: Math.round(worst.utilization * 1000) / 1000,
            },
      verdict,
      add_units: needed,
    };
  });

  const catalogEquipment = catalogByNames([...unlinked.keys()]);
  const unlinkedList = [...unlinked.values()]
    // Push-ups and planks need floor, not kit.
    .filter((e) => !['bodyweight', 'band'].includes(catalogEquipment.get(e.name.toLowerCase())?.equipment))
    .map((e) => ({ name: e.name, sets: e.sets, members: e.members.size, equipment: catalogEquipment.get(e.name.toLowerCase())?.equipment ?? null }))
    .sort((a, b) => b.sets - a.sets)
    .slice(0, 12);

  return {
    window: { days: window, since, until: end, open_days: openDates.size },
    coverage: {
      logging_members: loggers.size,
      visiting_members: everyone.size,
      share: Math.round(coverage * 1000) / 1000,
      scale_factor: Math.round(factor * 100) / 100,
      scaled: factor > 1,
      sets_placed: placedSets,
      sets_logged: sets.length,
    },
    thresholds: { bottleneck: BOTTLENECK_AT, underused: UNDERUSED_BELOW },
    machines,
    unlinked_exercises: unlinkedList,
    insights: insightsFor(machines, unlinkedList),
  };
}

const pct = (u) => `${Math.round(u * 100)}%`;
const unitWord = (n) => (n === 1 ? 'another' : `${n} more`);

/** The report's headline sentences, most pressing first. */
function insightsFor(machines, unlinked) {
  const out = [];
  const bottlenecks = machines.filter((m) => m.verdict === 'bottleneck').sort((a, b) => b.peak.utilization - a.peak.utilization);
  for (const m of bottlenecks) {
    out.push({
      tone: 'red',
      kind: 'bottleneck',
      equipment_id: m.id,
      title: `${m.name} hits ${pct(m.peak.utilization)} demand ${m.peak.label}`,
      body: `Add ${unitWord(m.add_units)} ${m.add_units === 1 ? 'station' : 'stations'} — at ${m.quantity} ${m.quantity === 1 ? 'unit' : 'units'} members are waiting for it${
        m.worst_slot && m.worst_slot.utilization > m.peak.utilization ? `, worst on ${m.worst_slot.label} (${pct(m.worst_slot.utilization)})` : ''
      }.`,
    });
  }
  for (const m of machines.filter((x) => x.verdict === 'out_of_service' && x.sets > 0)) {
    out.push({
      tone: 'amber',
      kind: 'out_of_service',
      equipment_id: m.id,
      title: `${m.name} is out of service`,
      body: `Members logged ${m.sets} sets on it in this period — fixing it takes load off the rest of the floor.`,
    });
  }
  const idle = machines.filter((m) => m.verdict === 'idle' || m.verdict === 'underused').sort((a, b) => a.peak.utilization - b.peak.utilization);
  for (const m of idle.slice(0, 6)) {
    out.push({
      tone: 'blue',
      kind: m.verdict,
      equipment_id: m.id,
      title: m.verdict === 'idle' ? `${m.name} wasn’t used in this period` : `${m.name} peaks at only ${pct(m.peak.utilization)}`,
      body:
        m.verdict === 'idle'
          ? `No logged sets on ${m.quantity > 1 ? `any of its ${m.quantity} units` : 'it'}. If members do use it, link the right exercises to it; if not, its floor space could go to busier kit.`
          : m.quantity > 1
            ? `${m.quantity} units for this demand — ${m.quantity - 1 > 1 ? 'some' : 'one'} could go, freeing floor space for busier kit.`
            : 'Its floor space could go to busier kit, or move it somewhere members will see it.',
    });
  }
  for (const e of unlinked.slice(0, 3)) {
    out.push({
      tone: 'gray',
      kind: 'unlinked',
      title: `${e.name}: ${e.sets} sets logged, no equipment linked`,
      body: 'Link it to the kit it’s done on so it counts toward that kit’s demand.',
    });
  }
  return out;
}
