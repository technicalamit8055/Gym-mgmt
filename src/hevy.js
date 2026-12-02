/**
 * Moving a member's training history between GymBook and Hevy.
 *
 * Hevy's Settings → Export & Import Data writes two CSV files, and this module
 * reads and writes both in Hevy's own column layout, so a file exported here
 * opens in Hevy (or in any tool that reads Hevy's files) and a Hevy export
 * comes in here unchanged:
 *
 *   workout_data.csv     one row per set: title, start_time, end_time,
 *                        description, exercise_title, superset_id,
 *                        exercise_notes, set_index, set_type, weight_kg, reps,
 *                        distance_km, duration_seconds, rpe
 *   measurement_data.csv one row per day: date, weight_kg, fat_percent and
 *                        fourteen tape measurements in cm
 *
 * Hevy's times are the member's wall clock ("20 Nov 2026, 21:55"). They are
 * read as the gym's local time and stored as UTC like every other instant (see
 * the header of src/db.js), with today's offset — exact for a zone without
 * DST, an hour out either side of a DST change elsewhere, the trade-off
 * gymDateOf() documents.
 *
 * Importing twice does not duplicate: a session with the same name that
 * started in the same minute is skipped, and a measurement day is merged into
 * the one already stored, a value in the file replacing the stored one and a
 * blank leaving it alone.
 */
import { gymOffsetMinutes } from './clock.js';
import { all, get, run, tx } from './db.js';
import { badRequest } from './errors.js';
import { catalogByNames } from './exerciseCatalog.js';
import { estimate1rm, recordPersonalRecords, summariseSets } from './fitness.js';
import { MUSCLE_GROUPS } from './muscles.js';
import { nutritionProfile, weightOn, workoutCalories } from './nutrition.js';
import { today } from './validate.js';

/** Hevy's own header row for each export, in its order. */
export const WORKOUT_COLUMNS = [
  'title',
  'start_time',
  'end_time',
  'description',
  'exercise_title',
  'superset_id',
  'exercise_notes',
  'set_index',
  'set_type',
  'weight_kg',
  'reps',
  'distance_km',
  'duration_seconds',
  'rpe',
];

/** The tape measurements, in Hevy's column order. */
export const MEASUREMENT_FIELDS = [
  'neck_cm',
  'shoulder_cm',
  'chest_cm',
  'left_bicep_cm',
  'right_bicep_cm',
  'left_forearm_cm',
  'right_forearm_cm',
  'abdomen_cm',
  'waist_cm',
  'hips_cm',
  'left_thigh_cm',
  'right_thigh_cm',
  'left_calf_cm',
  'right_calf_cm',
];

export const MEASUREMENT_COLUMNS = ['date', 'weight_kg', 'fat_percent', ...MEASUREMENT_FIELDS];

/** A file bigger than this is not a phone's training log. */
export const MAX_CSV_CHARS = 4 * 1024 * 1024;
const MAX_ROWS = 50_000;

/* ── CSV ──────────────────────────────────────────────────────────────── */

/**
 * RFC 4180 rows: quoted fields may hold commas, doubled quotes and line
 * breaks. A leading byte-order mark (Excel adds one) is dropped, and blank
 * lines are skipped.
 */
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.length > 1 || row[0] !== '') rows.push(row);
      if (rows.length > MAX_ROWS) throw badRequest(`That file has more than ${MAX_ROWS} rows`);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

/** Rows as objects keyed by the lower-cased header. */
function csvRecords(text) {
  const [header, ...rows] = parseCsv(text);
  if (!header) return { columns: [], records: [] };
  const columns = header.map((name) => name.trim().toLowerCase());
  const records = rows.map((cells) => Object.fromEntries(columns.map((name, i) => [name, (cells[i] ?? '').trim()])));
  return { columns, records };
}

const csvCell = (value) => {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') return String(value);
  return `"${String(value).replace(/"/g, '""')}"`;
};

const csvLine = (cells) => cells.map(csvCell).join(',');

/* ── Dates ────────────────────────────────────────────────────────────── */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');

/**
 * A wall-clock time from a Hevy file as { date: 'YYYY-MM-DD', time: 'HH:MM' },
 * or null. Takes Hevy's "20 Nov 2026, 21:55", the US layout older exports and
 * some locales use ("Nov 20, 2026, 9:55 PM"), and ISO. A date alone is
 * midnight.
 */
export function parseHevyDateTime(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let year;
  let month;
  let day;
  let rest = '';

  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](.*))?$/);
  if (m) {
    [, year, month, day] = m.map(Number);
    rest = m[4] ?? '';
  } else if ((m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{4}),?\s*(.*)$/))) {
    day = Number(m[1]);
    month = MONTHS.indexOf(m[2].toLowerCase()) + 1;
    year = Number(m[3]);
    rest = m[4];
  } else if ((m = s.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4}),?\s*(.*)$/))) {
    month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
    day = Number(m[2]);
    year = Number(m[3]);
    rest = m[4];
  } else {
    return null;
  }
  if (!month || month > 12 || !day || day > 31 || year < 1990 || year > 2200) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCDate() !== day) return null; // 31 Feb

  let hour = 0;
  let minute = 0;
  if (rest) {
    const t = rest.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*([AaPp][Mm])?/);
    if (!t) return null;
    hour = Number(t[1]);
    minute = Number(t[2]);
    const meridiem = t[3]?.toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour > 23 || minute > 59) return null;
  }
  return { date: `${year}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}` };
}

/** Gym wall clock → stored UTC, `YYYY-MM-DD HH:MM:SS`. */
function wallToUtc({ date, time }) {
  const ms = Date.parse(`${date}T${time}:00Z`) - gymOffsetMinutes() * 60_000;
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

/** Stored UTC → Hevy's "20 Nov 2026, 21:55" on the gym's wall clock. */
export function formatHevyDateTime(utc) {
  if (!utc) return '';
  const ms = Date.parse(`${String(utc).replace(' ', 'T').slice(0, 19)}Z`);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + gymOffsetMinutes() * 60_000);
  const month = MONTHS[d.getUTCMonth()];
  return `${d.getUTCDate()} ${month[0].toUpperCase()}${month.slice(1)} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** A calendar date as Hevy writes a measurement day. */
function formatHevyDate(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const month = MONTHS[m - 1];
  return `${d} ${month[0].toUpperCase()}${month.slice(1)} ${y}, 00:00`;
}

/* ── What a file is ───────────────────────────────────────────────────── */

/** 'workouts', 'measurements', or null for a file this cannot read. */
export function detectHevyFile(columns) {
  const has = (name) => columns.includes(name);
  if (has('exercise_title') && has('start_time') && has('title')) return 'workouts';
  if (has('date') && (has('weight_kg') || has('weight_lbs') || has('fat_percent') || columns.some((c) => /_(cm|in)$/.test(c)))) {
    return 'measurements';
  }
  return null;
}

/* ── Muscle groups ────────────────────────────────────────────────────── */

/** Read off a name when neither the catalogue nor the gym's library knows the
 * exercise. Order matters: "Upright Row" is a shoulder move before it is a
 * row, "Leg Curl" a hamstring move before it is a curl. */
const NAME_RULES = [
  [/treadmill|running|\brun\b|cycling|bike|elliptical|stair|jump rope|rowing machine|walk/, 'cardio'],
  [/crunch|sit[ -]?up|leg raise|knee raise|ab wheel|plank|russian twist|hollow|v[ -]?up|toes to bar/, 'abdominals'],
  [/abduct/, 'abductors'],
  [/adduct/, 'adductors'],
  [/calf|calves/, 'calves'],
  [/leg curl|hamstring|romanian|\brdl\b|stiff leg|good morning|nordic/, 'hamstrings'],
  [/hip thrust|glute|bridge|kickback/, 'glutes'],
  [/squat|leg press|leg extension|lunge|step up|hack/, 'quadriceps'],
  [/shrug/, 'traps'],
  [/upright row|shoulder press|overhead press|military|lateral raise|front raise|arnold|face pull|rear delt|reverse fly/, 'shoulders'],
  [/deadlift|rack pull|hyperextension|back extension/, 'lower_back'],
  [/pull-?down|pull[ -]?up|chin[ -]?up|straight arm|\blats?\b/, 'lats'],
  [/row/, 'upper_back'],
  [/wrist|forearm|farmer|reverse curl/, 'forearms'],
  [/tricep|push[ -]?down|skull|dip|close grip|kick ?back/, 'triceps'],
  [/curl/, 'biceps'],
  [/bench|chest|fly|flye|pec|butterfly|push[ -]?up|crossover|pullover/, 'chest'],
];

function guessMuscleGroup(name) {
  const lower = name.toLowerCase();
  return NAME_RULES.find(([pattern]) => pattern.test(lower))?.[1] ?? 'other';
}

/** Muscle group for each distinct exercise name: the platform catalogue
 * first, then this gym's own library, then the name. */
function muscleGroupsFor(names) {
  const catalog = catalogByNames(names);
  const out = new Map();
  for (const name of names) {
    const key = name.toLowerCase();
    const known = catalog.get(key)?.muscle_group
      ?? get('SELECT muscle_group FROM exercise_library WHERE lower(name) = ?', [key])?.muscle_group;
    out.set(name, MUSCLE_GROUPS.includes(known) ? known : guessMuscleGroup(name));
  }
  return out;
}

/* ── Workouts ─────────────────────────────────────────────────────────── */

const HEVY_SET_TYPES = { normal: 'normal', warmup: 'warmup', dropset: 'drop', drop: 'drop', failure: 'failure' };
const EXPORT_SET_TYPES = { normal: 'normal', warmup: 'warmup', drop: 'dropset', failure: 'failure' };

/** A number cell, or `fallback` when blank or not a number. */
const num = (raw, fallback = null) => {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(String(raw).replace(',', '.'));
  return Number.isFinite(n) ? n : fallback;
};

const LB_PER_KG = 2.20462262;
const CM_PER_IN = 2.54;

/**
 * Groups a Hevy workout file into sessions — one per (title, start, end) —
 * with their sets in file order. Rows that cannot be read are counted, not
 * fatal: one bad line should not cost the member two years of history.
 */
function readWorkouts(records) {
  const sessions = new Map();
  let badRows = 0;
  for (const r of records) {
    const start = parseHevyDateTime(r.start_time);
    const exercise = String(r.exercise_title ?? '').trim().slice(0, 120);
    if (!start || !exercise) {
      badRows += 1;
      continue;
    }
    const key = `${r.title}\u0000${r.start_time}\u0000${r.end_time}`;
    let session = sessions.get(key);
    if (!session) {
      session = {
        title: String(r.title ?? '').trim().slice(0, 120) || 'Workout',
        start,
        end: parseHevyDateTime(r.end_time),
        notes: String(r.description ?? '').trim().slice(0, 1000) || null,
        sets: [],
      };
      sessions.set(key, session);
    }

    // A file in pounds (Hevy writes weight_lbs when the account is set to lb).
    const weightKg = r.weight_kg !== undefined ? num(r.weight_kg, 0) : num(r.weight_lbs, 0) / LB_PER_KG;
    const distanceKm = r.distance_km !== undefined ? num(r.distance_km, 0) : num(r.distance_miles, 0) * 1.609344;
    const reps = Math.round(num(r.reps, 0));
    const seconds = Math.round(num(r.duration_seconds, 0));
    const rpe = num(r.rpe);
    if (weightKg < 0 || weightKg > 1000 || reps < 0 || reps > 1000 || seconds < 0 || seconds > 86400 || distanceKm < 0 || distanceKm > 1000) {
      badRows += 1;
      continue;
    }
    session.sets.push({
      exercise_name: exercise,
      set_index: Math.max(0, Math.round(num(r.set_index, 0))),
      set_type: HEVY_SET_TYPES[String(r.set_type ?? '').toLowerCase()] ?? 'normal',
      weight_kg: Math.round(weightKg * 100) / 100,
      reps,
      duration_seconds: seconds,
      distance_km: Math.round(distanceKm * 1000) / 1000,
      rpe: rpe !== null && rpe >= 1 && rpe <= 10 ? rpe : null,
      completed: 1,
      exercise_notes: String(r.exercise_notes ?? '').trim().slice(0, 300) || null,
    });
  }
  return { sessions: [...sessions.values()], badRows };
}

function importWorkouts(memberId, records) {
  const { sessions, badRows } = readWorkouts(records);
  const groups = muscleGroupsFor([...new Set(sessions.flatMap((s) => s.sets.map((set) => set.exercise_name)))]);
  const lastDay = today();
  const intensity = nutritionProfile(memberId).training_intensity;

  // Oldest first, so each PR is judged against what came before it.
  sessions.sort((a, b) => `${a.start.date} ${a.start.time}`.localeCompare(`${b.start.date} ${b.start.time}`));

  const result = { kind: 'workouts', imported: 0, duplicates: 0, skipped_rows: badRows, future: 0, sets: 0, prs: 0, from: null, to: null };
  tx(() => {
    for (const session of sessions) {
      if (!session.sets.length) continue;
      if (session.start.date > lastDay) {
        result.future += 1;
        continue;
      }
      const startedAt = wallToUtc(session.start);
      const duplicate = get(
        'SELECT 1 FROM workout_logs WHERE member_id = ? AND workout_name = ? AND substr(started_at, 1, 16) = ?',
        [memberId, session.title, startedAt.slice(0, 16)],
      );
      if (duplicate) {
        result.duplicates += 1;
        continue;
      }

      const endedAt = session.end ? wallToUtc(session.end) : null;
      const duration = endedAt ? Math.min(86400, Math.max(0, (Date.parse(`${endedAt.replace(' ', 'T')}Z`) - Date.parse(`${startedAt.replace(' ', 'T')}Z`)) / 1000)) : 0;

      // Hevy repeats an exercise's notes on each of its rows; keep them once,
      // on the first set of that run of the exercise.
      const sets = session.sets.slice(0, 500).map((set, index, list) => ({
        ...set,
        muscle_group: groups.get(set.exercise_name),
        set_number: set.set_index + 1,
        notes: index === 0 || list[index - 1].exercise_name !== set.exercise_name ? set.exercise_notes : null,
      }));
      const totals = summariseSets(sets);
      const rpes = sets.filter((s) => s.rpe !== null).map((s) => s.rpe);
      const calories = workoutCalories({
        duration_seconds: duration,
        total_sets: totals.total_sets,
        avg_rpe: rpes.length ? rpes.reduce((a, b) => a + b, 0) / rpes.length : null,
        weight_kg: weightOn(memberId, session.start.date),
        intensity,
      });

      const logId = run(
        `INSERT INTO workout_logs
           (member_id, workout_name, log_date, started_at, ended_at, duration_seconds,
            total_volume_kg, total_sets, total_reps, notes, calories_burned)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [memberId, session.title, session.start.date, startedAt, endedAt ?? startedAt, Math.round(duration),
          totals.total_volume_kg, totals.total_sets, totals.total_reps, session.notes, calories],
      ).lastInsertRowid;

      const stored = sets.map((set, index) => {
        const est1rm = estimate1rm(set.weight_kg, set.reps);
        const id = run(
          `INSERT INTO workout_log_sets
             (log_id, exercise_name, muscle_group, set_number, set_type, weight_kg, reps,
              duration_seconds, distance_km, rpe, est_1rm_kg, completed, notes, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [logId, set.exercise_name, set.muscle_group, set.set_number, set.set_type, set.weight_kg, set.reps,
            set.duration_seconds, set.distance_km, set.rpe, est1rm, set.notes, index],
        ).lastInsertRowid;
        return { ...set, id, est_1rm_kg: est1rm };
      });

      result.prs += recordPersonalRecords(memberId, stored).length;
      // A record set by an old session was set then, not today.
      run(
        `UPDATE exercise_prs SET achieved_at = ?
         WHERE member_id = ? AND log_set_id IN (SELECT id FROM workout_log_sets WHERE log_id = ?)`,
        [startedAt, memberId, logId],
      );

      result.imported += 1;
      result.sets += stored.length;
      result.from = result.from && result.from < session.start.date ? result.from : session.start.date;
      result.to = result.to && result.to > session.start.date ? result.to : session.start.date;
    }
  });
  return result;
}

/** Every session the member logged, newest first as Hevy writes it. */
export function exportWorkoutsCsv(memberId) {
  const lines = [csvLine(WORKOUT_COLUMNS)];
  const logs = all(
    'SELECT * FROM workout_logs WHERE member_id = ? ORDER BY log_date DESC, started_at DESC, id DESC',
    [memberId],
  );
  for (const log of logs) {
    const sets = all('SELECT * FROM workout_log_sets WHERE log_id = ? AND completed = 1 ORDER BY sort_order, id', [log.id]);
    let blockNotes = null;
    let setIndex = 0;
    sets.forEach((set, i) => {
      // set_index counts from 0 within each run of one exercise, as Hevy's does.
      if (i === 0 || sets[i - 1].exercise_name !== set.exercise_name) {
        blockNotes = set.notes ?? null;
        setIndex = 0;
      } else {
        setIndex += 1;
      }
      lines.push(
        csvLine([
          log.workout_name,
          formatHevyDateTime(log.started_at),
          formatHevyDateTime(log.ended_at ?? log.started_at),
          log.notes ?? '',
          set.exercise_name,
          null,
          blockNotes ?? '',
          setIndex,
          EXPORT_SET_TYPES[set.set_type] ?? 'normal',
          set.weight_kg > 0 ? set.weight_kg : null,
          set.reps > 0 ? set.reps : null,
          set.distance_km > 0 ? set.distance_km : null,
          set.duration_seconds > 0 ? set.duration_seconds : null,
          set.rpe ?? null,
        ]),
      );
    });
  }
  return `${lines.join('\n')}\n`;
}

/* ── Measurements ─────────────────────────────────────────────────────── */

const MEASUREMENT_RANGE = { min: 5, max: 300 };

function importMeasurements(memberId, records) {
  const lastDay = today();
  const result = { kind: 'measurements', imported: 0, weigh_ins: 0, skipped_rows: 0, future: 0, from: null, to: null };

  // The last row for a day wins, as a second weigh-in that day would.
  const days = new Map();
  for (const r of records) {
    const when = parseHevyDateTime(r.date);
    if (!when) {
      result.skipped_rows += 1;
      continue;
    }
    if (when.date > lastDay) {
      result.future += 1;
      continue;
    }
    let weight = r.weight_kg !== undefined ? num(r.weight_kg) : num(r.weight_lbs);
    if (weight !== null && r.weight_kg === undefined) weight /= LB_PER_KG;
    if (weight !== null && (weight < 25 || weight > 350)) weight = null;

    const fat = num(r.fat_percent);
    const values = { fat_percent: fat !== null && fat >= 1 && fat <= 75 ? fat : null };
    for (const field of MEASUREMENT_FIELDS) {
      let v = num(r[field]);
      if (v === null) {
        const inches = num(r[field.replace(/_cm$/, '_in')]);
        v = inches === null ? null : inches * CM_PER_IN;
      }
      values[field] = v !== null && v >= MEASUREMENT_RANGE.min && v <= MEASUREMENT_RANGE.max ? Math.round(v * 10) / 10 : null;
    }
    const hasTape = Object.values(values).some((v) => v !== null);
    if (weight === null && !hasTape) {
      result.skipped_rows += 1;
      continue;
    }
    days.set(when.date, { weight, values, hasTape });
  }

  tx(() => {
    for (const [date, day] of days) {
      if (day.weight !== null) {
        run(
          `INSERT INTO body_weight_logs (member_id, log_date, weight_kg) VALUES (?, ?, ?)
           ON CONFLICT (member_id, log_date) DO UPDATE SET weight_kg = excluded.weight_kg`,
          [memberId, date, Math.round(day.weight * 10) / 10],
        );
        result.weigh_ins += 1;
      }
      if (day.hasTape) {
        const cols = ['fat_percent', ...MEASUREMENT_FIELDS];
        run(
          `INSERT INTO body_measurements (member_id, log_date, ${cols.join(', ')})
           VALUES (?, ?, ${cols.map(() => '?').join(', ')})
           ON CONFLICT (member_id, log_date) DO UPDATE SET
           ${cols.map((c) => `${c} = COALESCE(excluded.${c}, ${c})`).join(', ')}`,
          [memberId, date, ...cols.map((c) => day.values[c])],
        );
      }
      result.imported += 1;
      result.from = result.from && result.from < date ? result.from : date;
      result.to = result.to && result.to > date ? result.to : date;
    }
  });
  return result;
}

/** Weigh-ins and measurements, one row per day, newest first. */
export function exportMeasurementsCsv(memberId) {
  const byDay = new Map();
  for (const row of all('SELECT log_date, weight_kg FROM body_weight_logs WHERE member_id = ?', [memberId])) {
    byDay.set(row.log_date, { weight_kg: row.weight_kg });
  }
  for (const row of all('SELECT * FROM body_measurements WHERE member_id = ?', [memberId])) {
    byDay.set(row.log_date, { ...(byDay.get(row.log_date) ?? {}), ...row });
  }
  const lines = [csvLine(MEASUREMENT_COLUMNS)];
  for (const date of [...byDay.keys()].sort().reverse()) {
    const day = byDay.get(date);
    lines.push(
      csvLine([formatHevyDate(date), day.weight_kg ?? null, day.fat_percent ?? null, ...MEASUREMENT_FIELDS.map((f) => day[f] ?? null)]),
    );
  }
  return `${lines.join('\n')}\n`;
}

/* ── Entry points ─────────────────────────────────────────────────────── */

/** Reads either Hevy export, telling them apart by their header row. */
export function importHevyCsv(memberId, csv) {
  const text = String(csv ?? '');
  if (!text.trim()) throw badRequest('Choose a CSV file exported from Hevy', { csv: 'is required' });
  if (text.length > MAX_CSV_CHARS) throw badRequest('That file is too large to import', { csv: 'is too large' });
  const { columns, records } = csvRecords(text);
  const kind = detectHevyFile(columns);
  if (!kind) {
    throw badRequest(
      'This does not look like a Hevy export. In Hevy, go to Settings → Export & Import Data and export workouts or measurements.',
      { csv: 'is not a Hevy workout or measurement export' },
    );
  }
  if (!records.length) throw badRequest('That file has a header but no rows', { csv: 'is empty' });
  return kind === 'workouts' ? importWorkouts(memberId, records) : importMeasurements(memberId, records);
}

/** What the member has stored, for the import & export screen. */
export function transferSummary(memberId) {
  const workouts = get(
    'SELECT COUNT(*) AS count, MIN(log_date) AS first, MAX(log_date) AS last FROM workout_logs WHERE member_id = ?',
    [memberId],
  );
  const weighIns = get('SELECT COUNT(*) AS count FROM body_weight_logs WHERE member_id = ?', [memberId]).count;
  const measurements = get('SELECT COUNT(*) AS count FROM body_measurements WHERE member_id = ?', [memberId]).count;
  return {
    workouts: workouts.count,
    first_workout: workouts.first,
    last_workout: workouts.last,
    weigh_ins: weighIns,
    measurement_days: measurements,
  };
}
