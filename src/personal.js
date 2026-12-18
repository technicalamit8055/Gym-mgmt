import crypto from 'node:crypto';
import fs from 'node:fs';
import { config, DEFAULT_TENANT_SLUG } from './config.js';
import { getDb, tenantStorage } from './db.js';
import { conflict, forbidden } from './errors.js';
import { findTenantBySlug, tenantDbPath } from './tenants.js';

/**
 * GymVym personal accounts.
 *
 * Every gym has its own SQLite file, and a member used to exist only inside
 * one: no gym, no account, and leaving a gym left the workouts behind. A
 * personal account lives in one more database, the personal space
 * (config.personalDbFile), which has the same schema as a gym's. Each account
 * is a `members` row there, so the whole member app — workouts, diet, AI
 * coach, wearables, the add-on — runs against it unchanged. It is addressed
 * like a gym, at /g/personal, and resolveTenant (src/tenant.js) enters it.
 *
 * A gym member can link their gym login to an account (or upgrade into a new
 * one). Their fitness history then moves out of the gym's file into the
 * account, `members.account_id` in the gym's file points at it, and every
 * personal-data call they make through that gym is served from the account
 * (see enterAccountSpace below). What belongs to the gym — membership, check
 * ins, classes, payments, leaderboard settings — stays with the gym.
 *
 * Tables only the personal database has (personal_accounts, personal_gym_links)
 * are created by ensurePersonalSchema, not db.js, so gyms never carry them.
 */

export const PERSONAL_SLUG = 'personal';
export const PERSONAL_BRAND = 'GymVym';

/** The tenantStorage store for the personal space. */
export function personalContext(extra = {}) {
  return {
    slug: PERSONAL_SLUG,
    dbFile: config.personalDbFile,
    businessType: 'gym',
    personal: true,
    ...extra,
  };
}

export const isPersonalSpace = () => tenantStorage.getStore()?.personal === true;
export const isPersonalSlug = (slug) => slug === PERSONAL_SLUG;

const initialised = new WeakSet();

/** Creates the personal-only tables and applies the operator's tracker rules.
 * Must run with the personal space as the current store. */
export function ensurePersonalSchema() {
  const handle = getDb();
  if (initialised.has(handle)) return handle;
  handle.exec(`
    CREATE TABLE IF NOT EXISTS personal_accounts (
      member_id  INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      phone_key  TEXT UNIQUE,
      email_key  TEXT UNIQUE,
      timezone   TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    -- Which gyms an account is linked to, and the member it is at each.
    CREATE TABLE IF NOT EXISTS personal_gym_links (
      member_id     INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      tenant_slug   TEXT NOT NULL,
      gym_member_id INTEGER NOT NULL,
      gym_name      TEXT,
      linked_at     TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (member_id, tenant_slug)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_personal_gym_member ON personal_gym_links(tenant_slug, gym_member_id);
    -- Free trial passes an account booked at a gym from the app
    -- (src/routes/gymConnect.js). The pass itself lives in the gym; this is
    -- how the account finds it again.
    CREATE TABLE IF NOT EXISTS personal_gym_trials (
      member_id   INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      tenant_slug TEXT NOT NULL,
      gym_name    TEXT,
      pass_id     INTEGER NOT NULL,
      code        TEXT NOT NULL,
      valid_from  TEXT NOT NULL,
      valid_until TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (tenant_slug, pass_id)
    );
    CREATE INDEX IF NOT EXISTS idx_personal_trials_member ON personal_gym_trials(member_id, valid_until);
  `);
  // An account the operator has blocked (src/personalAdmin.js): it cannot
  // sign in, and its gym logins cannot reach its data, until unblocked.
  const accountColumns = handle.prepare('PRAGMA table_info(personal_accounts)').all().map((c) => c.name);
  if (!accountColumns.includes('blocked_at')) handle.exec('ALTER TABLE personal_accounts ADD COLUMN blocked_at TEXT');
  if (!accountColumns.includes('blocked_reason')) handle.exec('ALTER TABLE personal_accounts ADD COLUMN blocked_reason TEXT');
  // No gym runs the personal space: the tracker is free or a trial-then-add-on
  // by the operator's configuration, and there is no gym-wide leaderboard to
  // compare strangers on.
  handle
    .prepare(
      `UPDATE fitness_addon_settings SET enabled = ?, trial_days = ?, leaderboard_enabled = 0,
         description = 'Diet & Workout tracking that stays with you, with or without a gym.'
       WHERE id = 1`,
    )
    .run(config.personal.fitnessFree ? 0 : 1, config.personal.trialDays);
  initialised.add(handle);
  return handle;
}

/**
 * Runs `fn` against the personal space. Keeps the caller's timezone (a linked
 * member's gym) unless one is given, so "today" means the same day on both
 * sides of the redirect.
 */
export function inPersonalSpace(fn, extra = {}) {
  const outer = tenantStorage.getStore();
  return tenantStorage.run(personalContext({ timezone: outer?.timezone, pathPrefix: outer?.pathPrefix, ...extra }), () => {
    ensurePersonalSchema();
    return fn();
  });
}

/** Runs `fn` against a gym store captured earlier (a linked member's gym). */
export const inStore = (store, fn) => tenantStorage.run(store, fn);

const plain = (row) => (row === undefined ? undefined : { ...row });
const one = (handle, sql, ...params) => plain(handle.prepare(sql).get(...params));
const many = (handle, sql, ...params) => handle.prepare(sql).all(...params).map(plain);

/* ── Identity ─────────────────────────────────────────────────────────── */

/** A phone as it is compared: its last ten digits, the way gym sign-in has
 * always matched phones ("+91 98765 00011" is "9876500011"). */
export function phoneKey(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? digits.slice(-10) : null;
}

export function emailKey(email) {
  const value = String(email ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

/** The personal account an identifier names — email, phone or account
 * number. Personal space only. */
export function findAccountMember(identifier) {
  const handle = ensurePersonalSchema();
  const text = String(identifier ?? '').trim();
  let row;
  if (text.includes('@')) {
    const key = emailKey(text);
    row = key && one(handle, 'SELECT m.* FROM personal_accounts a JOIN members m ON m.id = a.member_id WHERE a.email_key = ?', key);
  } else if (/^[\d\s()+-]+$/.test(text)) {
    const key = phoneKey(text);
    row = key && one(handle, 'SELECT m.* FROM personal_accounts a JOIN members m ON m.id = a.member_id WHERE a.phone_key = ?', key);
  } else {
    row = one(handle, 'SELECT m.* FROM members m JOIN personal_accounts a ON a.member_id = m.id WHERE m.code = ? COLLATE NOCASE', text);
  }
  return row && !row.account_deleted_at ? row : null;
}

/** Which of `phone` and `email` another account already holds. */
export function takenIdentities({ phone, email }) {
  const handle = ensurePersonalSchema();
  const taken = {};
  const pk = phoneKey(phone);
  const ek = emailKey(email);
  if (pk && one(handle, 'SELECT 1 AS ok FROM personal_accounts WHERE phone_key = ?', pk)) taken.phone = 'already has a GymVym account';
  if (ek && one(handle, 'SELECT 1 AS ok FROM personal_accounts WHERE email_key = ?', ek)) taken.email = 'already has a GymVym account';
  return taken;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** GV-prefixed account numbers, from the same easy-to-read alphabet as gym codes. */
function newAccountCode(handle) {
  for (;;) {
    const code = `GV${Array.from({ length: 7 }, () => CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]).join('')}`;
    if (!one(handle, 'SELECT 1 AS ok FROM members WHERE code = ?', code)) return code;
  }
}

/**
 * Creates the members row and identity of a new account. Personal space only;
 * the caller sets the password (memberPasswords.setMemberPassword) so the
 * same rules apply as for every other member login.
 */
export function insertAccount({ firstName, lastName = '', phone, email, gender = null, dateOfBirth = null, timezone = null, joinedOn }) {
  const handle = ensurePersonalSchema();
  const pk = phoneKey(phone);
  const ek = emailKey(email);
  const taken = takenIdentities({ phone, email });
  if (Object.keys(taken).length) {
    throw conflict('There is already a GymVym account with that phone number or email — sign in instead', {
      ...taken,
      code: 'account_exists',
    });
  }
  handle.exec('BEGIN');
  try {
    const info = handle
      .prepare(
        `INSERT INTO members (code, first_name, last_name, email, phone, gender, date_of_birth, joined_on)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(newAccountCode(handle), firstName, lastName || '', ek, String(phone).trim(), gender || null, dateOfBirth || null, joinedOn);
    const memberId = Number(info.lastInsertRowid);
    handle
      .prepare('INSERT INTO personal_accounts (member_id, phone_key, email_key, timezone) VALUES (?, ?, ?, ?)')
      .run(memberId, pk, ek, validTimezone(timezone));
    handle.exec('COMMIT');
    return one(handle, 'SELECT * FROM members WHERE id = ?', memberId);
  } catch (err) {
    handle.exec('ROLLBACK');
    throw err;
  }
}

export function validTimezone(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** What a blocked account is told when it tries to sign in or use the app. */
export const BLOCKED_ACCOUNT_MESSAGE = 'This GymVym account has been blocked. Contact GymVym support for help.';

/** The operator's block on an account ({ blocked_at, blocked_reason }), or
 * null when it is not blocked. Personal space only. */
export function accountBlock(memberId) {
  const row = one(ensurePersonalSchema(), 'SELECT blocked_at, blocked_reason FROM personal_accounts WHERE member_id = ?', memberId);
  return row?.blocked_at ? row : null;
}

/** The account's own timezone (personal space), used when no gym gives one. */
export function accountTimezone(memberId) {
  return one(ensurePersonalSchema(), 'SELECT timezone FROM personal_accounts WHERE member_id = ?', memberId)?.timezone ?? null;
}

/** Keeps the account's email identity in step with an edit to its email. */
export function updateAccountEmail(memberId, email) {
  const handle = ensurePersonalSchema();
  const ek = emailKey(email);
  if (ek && one(handle, 'SELECT 1 AS ok FROM personal_accounts WHERE email_key = ? AND member_id != ?', ek, memberId)) {
    throw conflict('Another GymVym account already uses that email', { email: 'already has a GymVym account' });
  }
  handle.prepare('UPDATE personal_accounts SET email_key = ? WHERE member_id = ?').run(ek, memberId);
}

export function accountGyms(memberId) {
  return many(
    ensurePersonalSchema(),
    'SELECT tenant_slug, gym_name, linked_at, last_used_at FROM personal_gym_links WHERE member_id = ? ORDER BY last_used_at DESC',
    memberId,
  );
}

/** What the app shows about an account. */
export function accountSummary(member) {
  return {
    code: member.code,
    name: [member.first_name, member.last_name].filter(Boolean).join(' '),
    phone: member.phone ?? null,
    email: member.email ?? null,
  };
}

/* ── Serving a linked member from their account ───────────────────────── */

/**
 * The member-app calls whose data is the person's rather than the gym's, by
 * path under /api/portal. Plan sharing stays at the gym (it is between that
 * gym's members), and so do the store's desk holds and gym-shelf matches.
 */
const ACCOUNT_PATHS = [
  /^\/state\//,
  /^\/fitness\//,
  /^\/workouts\/(?!routines\/\d+\/share$|shared(\/|$))/,
  /^\/coach(\/|$)/,
  /^\/diets\/(?!shop-match$|gap-picks$)/,
  /^\/nutrition(\/|$)/,
  /^\/weight(\/|$)/,
  /^\/activities(\/|$)/,
  /^\/wearables(\/|$)/,
];

export function isAccountDataPath(req) {
  const full = `${req.baseUrl ?? ''}${req.path ?? ''}`;
  if (!full.startsWith('/api/portal/')) return false;
  const rest = full.slice('/api/portal'.length);
  return ACCOUNT_PATHS.some((re) => re.test(rest));
}

/**
 * Called by requireMemberAuth once a gym member is signed in: a member linked
 * to an account has the rest of a personal-data call served from the account.
 * `req.member` becomes the account's row; the gym's own row stays on
 * `req.gymMember`, and `req.gymLink` says how to get back to the gym.
 * Returns false when nothing changes.
 */
export function enterAccountSpace(req, member, next) {
  if (!member?.account_id || isPersonalSpace() || !isAccountDataPath(req)) return false;
  const gymStore = tenantStorage.getStore();
  return inPersonalSpace(() => {
    const account = one(getDb(), 'SELECT * FROM members WHERE id = ?', member.account_id);
    // An account deleted from the personal side leaves the gym login working
    // on the gym's own (now empty) data rather than locked out.
    if (!account || account.account_deleted_at) return false;
    // A blocked account keeps its data out of reach from its gym logins too.
    // The gym's own screens (membership, check-ins) are not account paths and
    // carry on.
    if (accountBlock(account.id)) {
      next(forbidden(BLOCKED_ACCOUNT_MESSAGE));
      return true;
    }
    syncGymProgram(gymStore, member.id, account.id);
    req.gymMember = member;
    req.gymLink = { store: gymStore, slug: gymStore?.slug, memberId: member.id };
    req.member = account;
    next();
    return true;
  });
}

/**
 * Runs `fn(memberId)` where `gymMemberId`'s fitness data lives: in the gym for
 * an unlinked member, in their account for a linked one. For staff screens
 * and sweeps that read one member's history from inside a gym.
 */
export function withMemberData(gymMemberId, fn) {
  if (isPersonalSpace()) return fn(gymMemberId);
  const row = one(getDb(), 'SELECT account_id FROM members WHERE id = ?', gymMemberId);
  if (!row?.account_id) return fn(gymMemberId);
  const live = inPersonalSpace(() => {
    const account = one(getDb(), 'SELECT id, account_deleted_at FROM members WHERE id = ?', row.account_id);
    return Boolean(account && !account.account_deleted_at);
  });
  // A deleted account: what is left is the gym's own (empty) history.
  if (!live) return fn(gymMemberId);
  return inPersonalSpace(() => fn(row.account_id));
}

/** True when `gymMemberId` keeps their fitness data in a personal account. */
export function hasLinkedAccount(gymMemberId) {
  if (isPersonalSpace()) return false;
  return Boolean(one(getDb(), 'SELECT account_id FROM members WHERE id = ?', gymMemberId)?.account_id);
}

/* ── Copying a gym's assigned plans into the account ──────────────────── */

const digest = (value) => crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex');
const tableColumns = (handle, table) => handle.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

function gymProgram(gymHandle, gymMemberId) {
  const workout = one(
    gymHandle,
    `SELECT a.*, u.name AS trainer_name FROM member_workout_assignments a
     LEFT JOIN users u ON u.id = a.assigned_by WHERE a.member_id = ? AND a.status = 'active'`,
    gymMemberId,
  );
  const diet = one(
    gymHandle,
    `SELECT a.*, u.name AS trainer_name FROM member_diet_assignments a
     LEFT JOIN users u ON u.id = a.assigned_by WHERE a.member_id = ? AND a.status = 'active'`,
    gymMemberId,
  );
  const workoutTree = workout && {
    plan: one(gymHandle, 'SELECT * FROM workout_plans WHERE id = ?', workout.plan_id),
    days: many(gymHandle, 'SELECT * FROM workout_plan_days WHERE plan_id = ? ORDER BY sort_order, day_number, id', workout.plan_id).map(
      (day) => ({
        ...day,
        exercises: many(gymHandle, 'SELECT * FROM workout_plan_exercises WHERE day_id = ? ORDER BY sort_order, id', day.id),
      }),
    ),
  };
  const dietTree = diet && {
    plan: one(gymHandle, 'SELECT * FROM diet_plans WHERE id = ?', diet.plan_id),
    meals: many(gymHandle, 'SELECT * FROM diet_plan_meals WHERE plan_id = ? ORDER BY sort_order, id', diet.plan_id).map((meal) => ({
      ...meal,
      items: many(gymHandle, 'SELECT * FROM diet_plan_items WHERE meal_id = ? ORDER BY sort_order, id', meal.id),
    })),
  };
  return { workout, workoutTree, diet, dietTree };
}

/** Copies `row` into `table` without its id, with `overrides` applied and every
 * column the target lacks dropped. Returns the new id. */
function insertCopy(handle, table, row, overrides = {}, { orIgnore = false } = {}) {
  const target = new Set(tableColumns(handle, table));
  const values = { ...row, ...overrides };
  delete values.id;
  const columns = Object.keys(values).filter((c) => target.has(c));
  const info = handle
    .prepare(
      `INSERT ${orIgnore ? 'OR IGNORE ' : ''}INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    )
    .run(...columns.map((c) => values[c] ?? null));
  return info.changes ? Number(info.lastInsertRowid) : null;
}

const PLAN_OWNER = (accountId, sourceKey, hash) => ({
  member_id: accountId,
  member_created: 0,
  is_template: 0,
  created_by: null,
  source_key: sourceKey,
  source_hash: hash,
});

/** The account's copy of one gym workout plan, created or brought up to date.
 * Days are matched by day number and updated in place, so logs keep pointing
 * at the right day of the rotation. Returns { planId, dayMap }. */
function mirrorWorkoutPlan(handle, slug, tree, accountId) {
  const sourceKey = `${slug}:${tree.plan.id}`;
  const hash = digest(tree);
  const existing = one(handle, 'SELECT id, source_hash FROM workout_plans WHERE member_id = ? AND source_key = ?', accountId, sourceKey);
  let planId = existing?.id;
  if (!existing) {
    planId = insertCopy(handle, 'workout_plans', tree.plan, PLAN_OWNER(accountId, sourceKey, hash));
  }
  const days = many(handle, 'SELECT id, day_number FROM workout_plan_days WHERE plan_id = ?', planId);
  const byNumber = new Map(days.map((d) => [d.day_number, d.id]));
  const dayMap = new Map();
  if (existing && existing.source_hash === hash) {
    for (const day of tree.days) if (byNumber.has(day.day_number)) dayMap.set(day.id, byNumber.get(day.day_number));
    return { planId, dayMap };
  }
  const p = tree.plan;
  handle
    .prepare(
      `UPDATE workout_plans SET name = ?, description = ?, goal = ?, level = ?, days_per_week = ?, source_hash = ?,
         updated_at = datetime('now') WHERE id = ?`,
    )
    .run(p.name, p.description ?? null, p.goal, p.level, p.days_per_week, hash, planId);
  const kept = new Set();
  for (const day of tree.days) {
    let dayId = byNumber.get(day.day_number);
    if (dayId && !kept.has(dayId)) {
      handle
        .prepare('UPDATE workout_plan_days SET day_name = ?, notes = ?, sort_order = ? WHERE id = ?')
        .run(day.day_name, day.notes ?? null, day.sort_order ?? 0, dayId);
      handle.prepare('DELETE FROM workout_plan_exercises WHERE day_id = ?').run(dayId);
    } else {
      const { exercises, ...dayRow } = day;
      dayId = insertCopy(handle, 'workout_plan_days', dayRow, { plan_id: planId });
    }
    kept.add(dayId);
    dayMap.set(day.id, dayId);
    for (const ex of day.exercises) insertCopy(handle, 'workout_plan_exercises', ex, { day_id: dayId });
  }
  for (const d of days) if (!kept.has(d.id)) handle.prepare('DELETE FROM workout_plan_days WHERE id = ?').run(d.id);
  return { planId, dayMap };
}

function mirrorDietPlan(handle, slug, tree, accountId) {
  const sourceKey = `${slug}:${tree.plan.id}`;
  const hash = digest(tree);
  const existing = one(handle, 'SELECT id, source_hash FROM diet_plans WHERE member_id = ? AND source_key = ?', accountId, sourceKey);
  if (existing && existing.source_hash === hash) return existing.id;
  let planId = existing?.id;
  if (existing) {
    const p = tree.plan;
    handle
      .prepare(
        `UPDATE diet_plans SET name = ?, description = ?, goal = ?, target_calories = ?, target_protein_g = ?,
           target_carbs_g = ?, target_fats_g = ?, target_water_ml = ?, source_hash = ?, updated_at = datetime('now') WHERE id = ?`,
      )
      .run(p.name, p.description ?? null, p.goal, p.target_calories, p.target_protein_g, p.target_carbs_g, p.target_fats_g, p.target_water_ml, hash, planId);
    handle.prepare('DELETE FROM diet_plan_meals WHERE plan_id = ?').run(planId);
  } else {
    planId = insertCopy(handle, 'diet_plans', tree.plan, PLAN_OWNER(accountId, sourceKey, hash));
  }
  for (const meal of tree.meals) {
    const { items, ...mealRow } = meal;
    const mealId = insertCopy(handle, 'diet_plan_meals', mealRow, { plan_id: planId });
    for (const item of items) insertCopy(handle, 'diet_plan_items', item, { meal_id: mealId });
  }
  return planId;
}

/** Points the account's live assignment of `kind` at `planId` (or retires a
 * copied one when the gym has none any more). The member's own routines and
 * targets are pointers elsewhere, so they are never touched here. */
function syncAssignment(handle, kind, accountId, slug, gymAssignment, planId) {
  const table = kind === 'workout' ? 'member_workout_assignments' : 'member_diet_assignments';
  const plans = kind === 'workout' ? 'workout_plans' : 'diet_plans';
  const live = one(
    handle,
    `SELECT a.id, a.plan_id, p.source_key FROM ${table} a JOIN ${plans} p ON p.id = a.plan_id
     WHERE a.member_id = ? AND a.status = 'active'`,
    accountId,
  );
  if (!gymAssignment) {
    // Only a plan copied from this same gym is retired: leaving one gym must
    // not take away the programme another gym (or the member) set.
    if (live?.source_key?.startsWith(`${slug}:`)) {
      handle.prepare(`UPDATE ${table} SET status = 'archived' WHERE id = ?`).run(live.id);
    }
    return;
  }
  if (live?.plan_id === planId) {
    // Written only when it changed: this runs on every call a linked member makes.
    handle
      .prepare(`UPDATE ${table} SET assigned_by_name = ?, notes = ? WHERE id = ? AND (assigned_by_name IS NOT ? OR notes IS NOT ?)`)
      .run(gymAssignment.trainer_name ?? null, gymAssignment.notes ?? null, live.id, gymAssignment.trainer_name ?? null, gymAssignment.notes ?? null);
    return;
  }
  if (live) handle.prepare(`UPDATE ${table} SET status = 'archived' WHERE id = ?`).run(live.id);
  handle
    .prepare(
      `INSERT INTO ${table} (member_id, plan_id, start_date, end_date, status, notes, assigned_by_name)
       VALUES (?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(accountId, planId, gymAssignment.start_date, gymAssignment.end_date ?? null, gymAssignment.notes ?? null, gymAssignment.trainer_name ?? null);
}

/**
 * Brings the trainer's current workout and diet plan from the gym into the
 * account, so the member app — which reads only the account for a linked
 * member — still shows what the trainer assigned. Cheap when nothing changed:
 * the copied tree's digest is compared before anything is written.
 * Runs with the personal space as the current store.
 */
export function syncGymProgram(gymStore, gymMemberId, accountId) {
  if (!gymStore) return { workoutPlanMap: new Map(), workoutDayMap: new Map() };
  const program = inStore(gymStore, () => gymProgram(getDb(), gymMemberId));
  const handle = getDb();
  const slug = gymStore.slug;
  handle.exec('SAVEPOINT gym_program');
  try {
    const workoutPlanMap = new Map();
    let workoutDayMap = new Map();
    let workoutPlanId = null;
    if (program.workoutTree?.plan) {
      const mirrored = mirrorWorkoutPlan(handle, slug, program.workoutTree, accountId);
      workoutPlanId = mirrored.planId;
      workoutDayMap = mirrored.dayMap;
      workoutPlanMap.set(program.workoutTree.plan.id, workoutPlanId);
    }
    syncAssignment(handle, 'workout', accountId, slug, program.workoutTree?.plan ? program.workout : null, workoutPlanId);
    const dietPlanId = program.dietTree?.plan ? mirrorDietPlan(handle, slug, program.dietTree, accountId) : null;
    syncAssignment(handle, 'diet', accountId, slug, program.dietTree?.plan ? program.diet : null, dietPlanId);
    handle.exec('RELEASE gym_program');
    return { workoutPlanMap, workoutDayMap };
  } catch (err) {
    handle.exec('ROLLBACK TO gym_program');
    handle.exec('RELEASE gym_program');
    throw err;
  }
}

/* ── Moving a gym member's history into their account ─────────────────── */

/**
 * The member-owned tables moved by linkGymMember, beyond the ones it handles
 * by hand (routines, workout logs and sets, PRs, diet logs, foods, favourites,
 * coach chats and add-ons). Tables whose rows are unique per member and day
 * (or per member) keep whatever the account already has.
 */
const SIMPLE_TABLES = [
  ['active_workouts', { orIgnore: true }],
  ['member_meal_plans', {}],
  ['member_nutrition_profiles', { orIgnore: true }],
  ['body_weight_logs', { orIgnore: true }],
  ['body_measurements', { orIgnore: true }],
  ['activity_logs', {}],
  ['member_wearable_connections', { orIgnore: true }],
  ['member_daily_activity', { orIgnore: true }],
  ['ai_coach_messages', {}],
  ['ai_plan_generations', {}],
  ['ai_voice_transcriptions', {}],
  ['ai_plan_reviews', {}],
  ['ai_coach_usage', {}],
  ['ai_coach_memories', {}],
  ['ai_coach_settings', { orIgnore: true }],
  ['member_app_state', { orIgnore: true }],
];

/** Gym-wide food rows a moved log or favourite points at, found in the
 * personal space by the same identity (catalogue id, barcode, online id,
 * name) or copied across. */
function foodMapper(src, dst, ownedMap) {
  const cache = new Map(ownedMap);
  return (foodId) => {
    if (foodId == null) return null;
    if (cache.has(foodId)) return cache.get(foodId);
    const food = one(src, 'SELECT * FROM food_library WHERE id = ?', foodId);
    let id = null;
    if (food) {
      const match =
        (food.catalog_id != null && one(dst, 'SELECT id FROM food_library WHERE catalog_id = ?', food.catalog_id)) ||
        (food.barcode && one(dst, 'SELECT id FROM food_library WHERE barcode = ?', food.barcode)) ||
        (food.external_id && one(dst, 'SELECT id FROM food_library WHERE source IS ? AND external_id = ?', food.source, food.external_id)) ||
        one(dst, 'SELECT id FROM food_library WHERE name = ?', food.name);
      id = match?.id ?? insertCopy(dst, 'food_library', food, { owner_member_id: null, catalog_id: null }, { orIgnore: true });
    }
    cache.set(foodId, id);
    return id;
  };
}

/** A name free in the personal space's food library, which every account shares. */
function freeFoodName(dst, name) {
  if (!one(dst, 'SELECT 1 AS ok FROM food_library WHERE name = ?', name)) return name;
  for (let n = 2; ; n += 1) {
    const candidate = `${name} (${n})`;
    if (!one(dst, 'SELECT 1 AS ok FROM food_library WHERE name = ?', candidate)) return candidate;
  }
}

function copyHistory(src, dst, gymMemberId, accountId, program) {
  const counts = {};
  const bump = (key, n = 1) => {
    counts[key] = (counts[key] ?? 0) + n;
  };

  // The member's own routines, with their days and exercises.
  const planMap = new Map(program.workoutPlanMap);
  const dayMap = new Map(program.workoutDayMap);
  for (const plan of many(src, 'SELECT * FROM workout_plans WHERE member_id = ? AND member_created = 1', gymMemberId)) {
    const planId = insertCopy(dst, 'workout_plans', plan, { member_id: accountId, created_by: null });
    planMap.set(plan.id, planId);
    bump('routines');
    for (const day of many(src, 'SELECT * FROM workout_plan_days WHERE plan_id = ?', plan.id)) {
      const dayId = insertCopy(dst, 'workout_plan_days', day, { plan_id: planId });
      dayMap.set(day.id, dayId);
      for (const ex of many(src, 'SELECT * FROM workout_plan_exercises WHERE day_id = ?', day.id)) {
        insertCopy(dst, 'workout_plan_exercises', ex, { day_id: dayId });
      }
    }
  }
  const ownPlan = one(src, 'SELECT own_workout_plan_id FROM members WHERE id = ?', gymMemberId)?.own_workout_plan_id;
  if (ownPlan && planMap.has(ownPlan)) {
    dst.prepare('UPDATE members SET own_workout_plan_id = COALESCE(own_workout_plan_id, ?) WHERE id = ?').run(planMap.get(ownPlan), accountId);
  }

  // Workouts and their sets.
  const setMap = new Map();
  for (const log of many(src, 'SELECT * FROM workout_logs WHERE member_id = ? ORDER BY id', gymMemberId)) {
    const logId = insertCopy(
      dst,
      'workout_logs',
      log,
      { member_id: accountId, plan_id: planMap.get(log.plan_id) ?? null, day_id: dayMap.get(log.day_id) ?? null },
      { orIgnore: true },
    );
    if (!logId) continue;
    bump('workouts');
    for (const set of many(src, 'SELECT * FROM workout_log_sets WHERE log_id = ? ORDER BY id', log.id)) {
      setMap.set(set.id, insertCopy(dst, 'workout_log_sets', set, { log_id: logId }));
    }
  }
  // Personal records: the better of the two when the account has one already.
  for (const pr of many(src, 'SELECT * FROM exercise_prs WHERE member_id = ?', gymMemberId)) {
    dst
      .prepare(
        `INSERT INTO exercise_prs (member_id, exercise_name, max_weight_kg, max_reps, est_1rm_kg, achieved_at, log_set_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (member_id, exercise_name) DO UPDATE SET
           max_weight_kg = MAX(max_weight_kg, excluded.max_weight_kg), max_reps = MAX(max_reps, excluded.max_reps),
           est_1rm_kg = excluded.est_1rm_kg, achieved_at = excluded.achieved_at, log_set_id = excluded.log_set_id
         WHERE excluded.est_1rm_kg > exercise_prs.est_1rm_kg`,
      )
      .run(accountId, pr.exercise_name, pr.max_weight_kg, pr.max_reps, pr.est_1rm_kg, pr.achieved_at, setMap.get(pr.log_set_id) ?? null);
    bump('records');
  }

  // Foods the member made (recipes and their own entries), then everything
  // that points at a food.
  const ownedFoods = new Map();
  for (const food of many(src, 'SELECT * FROM food_library WHERE owner_member_id = ?', gymMemberId)) {
    const id = insertCopy(dst, 'food_library', food, {
      owner_member_id: accountId,
      name: freeFoodName(dst, food.name),
      catalog_id: null,
      barcode: null,
      external_id: null,
    });
    ownedFoods.set(food.id, id);
  }
  const mapFood = foodMapper(src, dst, ownedFoods);
  for (const [oldId, newId] of ownedFoods) {
    for (const item of many(src, 'SELECT * FROM food_recipe_items WHERE recipe_id = ?', oldId)) {
      insertCopy(dst, 'food_recipe_items', item, { recipe_id: newId, food_id: mapFood(item.food_id) });
    }
  }
  for (const log of many(src, 'SELECT * FROM diet_logs WHERE member_id = ? ORDER BY log_date', gymMemberId)) {
    const existing = one(dst, 'SELECT id, water_ml FROM diet_logs WHERE member_id = ? AND log_date = ?', accountId, log.log_date);
    let logId = existing?.id;
    if (existing) {
      dst.prepare('UPDATE diet_logs SET water_ml = MAX(water_ml, ?) WHERE id = ?').run(log.water_ml, logId);
    } else {
      logId = insertCopy(dst, 'diet_logs', log, { member_id: accountId });
    }
    bump('diet_days');
    for (const entry of many(src, 'SELECT * FROM diet_log_entries WHERE diet_log_id = ? ORDER BY id', log.id)) {
      insertCopy(dst, 'diet_log_entries', entry, { diet_log_id: logId, food_id: mapFood(entry.food_id) });
    }
  }
  for (const fav of many(src, 'SELECT * FROM member_food_favorites WHERE member_id = ?', gymMemberId)) {
    insertCopy(dst, 'member_food_favorites', fav, { member_id: accountId, food_id: mapFood(fav.food_id) }, { orIgnore: true });
  }

  // AI coach chats and their turns.
  for (const chat of many(src, 'SELECT * FROM ai_coach_chats WHERE member_id = ?', gymMemberId)) {
    const chatId = insertCopy(dst, 'ai_coach_chats', chat, { member_id: accountId });
    bump('coach_chats');
    for (const turn of many(src, 'SELECT * FROM ai_coach_turns WHERE chat_id = ?', chat.id)) {
      insertCopy(dst, 'ai_coach_turns', turn, { chat_id: chatId });
    }
  }

  for (const [table, options] of SIMPLE_TABLES) {
    const rows = many(src, `SELECT * FROM ${table} WHERE member_id = ?`, gymMemberId);
    for (const row of rows) insertCopy(dst, table, row, { member_id: accountId, user_id: null }, options);
    if (table === 'body_weight_logs') bump('weigh_ins', rows.length);
  }

  // An add-on paid for in the app is the person's, not the gym's: it moves,
  // and extends one the account already has. One sold at the desk stays a
  // gym benefit.
  const addon = one(src, "SELECT * FROM member_fitness_addons WHERE member_id = ? AND status = 'active' AND channel = 'online'", gymMemberId);
  if (addon) {
    const live = one(dst, "SELECT id, end_date FROM member_fitness_addons WHERE member_id = ? AND status = 'active'", accountId);
    if (live) {
      dst.prepare('UPDATE member_fitness_addons SET end_date = MAX(end_date, ?) WHERE id = ?').run(addon.end_date, live.id);
    } else {
      insertCopy(dst, 'member_fitness_addons', addon, { member_id: accountId, payment_id: null, assigned_by: null });
    }
    bump('addon');
  }
  return { counts, addonId: addon?.id ?? null };
}

/** Deletes from the gym what copyHistory moved. Child rows go with their
 * parents through the schema's own ON DELETE CASCADE. */
function deleteMovedHistory(src, gymMemberId, addonId) {
  const del = (sql) => src.prepare(sql).run(gymMemberId);
  del('DELETE FROM workout_logs WHERE member_id = ?');
  del('DELETE FROM exercise_prs WHERE member_id = ?');
  del('DELETE FROM workout_plans WHERE member_id = ? AND member_created = 1');
  del('DELETE FROM diet_logs WHERE member_id = ?');
  del('DELETE FROM member_food_favorites WHERE member_id = ?');
  del('DELETE FROM food_library WHERE owner_member_id = ?');
  del('DELETE FROM ai_coach_chats WHERE member_id = ?');
  for (const [table] of SIMPLE_TABLES) del(`DELETE FROM ${table} WHERE member_id = ?`);
  if (addonId) src.prepare('DELETE FROM member_fitness_addons WHERE id = ?').run(addonId);
}

/**
 * Links a gym member to a personal account and moves their fitness history
 * into it. Called from inside the gym's request. The copy into the account and
 * the gym's "linked, rows removed" run in one transaction per database, and
 * the account commits first, so a failure can at worst leave a duplicate,
 * never lose a workout. Returns how much moved, by kind.
 */
export function linkGymMember({ gymMemberId, accountId, gymName }) {
  const gymStore = tenantStorage.getStore();
  if (isPersonalSpace() || !gymStore) throw new Error('linkGymMember must run inside a gym');
  const src = getDb();
  const gymMember = one(src, 'SELECT id, account_id FROM members WHERE id = ?', gymMemberId);
  if (!gymMember) throw new Error(`No member ${gymMemberId}`);
  if (gymMember.account_id) throw conflict('This login is already linked to a GymVym account', { code: 'already_linked' });

  return inPersonalSpace(() => {
    const dst = getDb();
    const otherLink = one(dst, 'SELECT gym_member_id FROM personal_gym_links WHERE member_id = ? AND tenant_slug = ?', accountId, gymStore.slug);
    if (otherLink && otherLink.gym_member_id !== gymMemberId) {
      throw conflict('That GymVym account is already linked to another member at this gym', { code: 'account_linked_elsewhere' });
    }

    // Both sides in one open transaction each: any failure before the commits
    // rolls both back and leaves the gym exactly as it was.
    dst.exec('BEGIN');
    src.exec('BEGIN');
    let result;
    try {
      const program = syncGymProgram(gymStore, gymMemberId, accountId);
      result = copyHistory(src, dst, gymMemberId, accountId, program);
      dst
        .prepare(
          `INSERT INTO personal_gym_links (member_id, tenant_slug, gym_member_id, gym_name) VALUES (?, ?, ?, ?)
           ON CONFLICT (member_id, tenant_slug) DO UPDATE SET gym_member_id = excluded.gym_member_id,
             gym_name = excluded.gym_name, last_used_at = datetime('now')`,
        )
        .run(accountId, gymStore.slug, gymMemberId, gymName ?? null);
      src.prepare("UPDATE members SET account_id = ?, account_linked_at = datetime('now') WHERE id = ?").run(accountId, gymMemberId);
      deleteMovedHistory(src, gymMemberId, result.addonId);
      dst.exec('COMMIT');
    } catch (err) {
      dst.exec('ROLLBACK');
      src.exec('ROLLBACK');
      throw err;
    }
    // The account's copy is committed. Should the gym's commit then fail (a
    // disk error), the gym keeps its rows unlinked and the account a copy:
    // duplicated, never lost.
    try {
      src.exec('COMMIT');
    } catch (err) {
      src.exec('ROLLBACK');
      console.error(`linkGymMember: gym ${gymStore.slug} could not commit the link of member ${gymMemberId}`, err);
      throw err;
    }
    return result.counts;
  });
}

/** Notes that the account was just used at a gym, for its "your gyms" list. */
export function touchGymLink(accountId, slug) {
  inPersonalSpace(() => {
    getDb().prepare("UPDATE personal_gym_links SET last_used_at = datetime('now') WHERE member_id = ? AND tenant_slug = ?").run(accountId, slug);
  });
}

/** Every gym link of an account, with the member it is at each gym. */
export function accountGymLinks(accountId) {
  return inPersonalSpace(() =>
    many(getDb(), 'SELECT tenant_slug, gym_member_id FROM personal_gym_links WHERE member_id = ?', accountId),
  );
}

/** The tenantStorage store for a gym, from outside any request for it. */
export function gymStoreFor(slug) {
  if (slug === DEFAULT_TENANT_SLUG) return { slug, dbFile: undefined, businessType: 'gym' };
  const tenant = findTenantBySlug(slug);
  if (!tenant) return null;
  return {
    slug,
    dbFile: tenantDbPath(slug),
    timezone: tenant.timezone || undefined,
    businessType: tenant.business_type || 'gym',
  };
}

/** A gym's store, only when its database is really there: opening a store
 * whose file was removed would create an empty gym in its place. */
export function existingGymStore(slug) {
  const store = gymStoreFor(slug);
  if (!store) return null;
  if (store.dbFile && !fs.existsSync(store.dbFile)) return null;
  return store;
}

/** Clears a gym member's link to an account (the account was deleted, or
 * the member disconnected), so that gym login goes back to keeping its own
 * (fresh) history. True when the gym's row was changed. */
export function unlinkGymMember(slug, gymMemberId, accountId) {
  const store = existingGymStore(slug);
  if (!store) return false;
  return inStore(store, () =>
    getDb()
      .prepare('UPDATE members SET account_id = NULL, account_linked_at = NULL WHERE id = ? AND account_id = ?')
      .run(gymMemberId, accountId).changes > 0,
  );
}

/**
 * Disconnects an account from one gym, from either side (the account's
 * "Your gyms", or the gym login's Profile). Nothing is moved or deleted: since
 * linking, every workout, food log, weigh-in, wearable sync and coach chat has
 * been written to the account, and orders carry the account's id. What ends:
 *
 * - the gym's member row stops pointing at the account, so the gym (its
 *   trainers, its sweeps) no longer reads the account's history;
 * - the workout and diet plan copied from that gym are archived, kept for the
 *   logs that point at them, no longer the active plan;
 * - the link is forgotten, so the gym drops off "Your gyms".
 *
 * The gym's side is best effort: a gym that has lapsed, closed or been
 * removed must never keep a member from leaving it. Returns
 * { linked, gym_side } — whether there was a link, and whether the gym's
 * row was cleared.
 */
export function disconnectGym({ accountId, slug, gymMemberId = null }) {
  const link = inPersonalSpace(() =>
    one(getDb(), 'SELECT gym_member_id FROM personal_gym_links WHERE member_id = ? AND tenant_slug = ?', accountId, slug),
  );
  const memberAtGym = gymMemberId ?? link?.gym_member_id ?? null;
  let gymSide = false;
  if (memberAtGym != null) {
    try {
      gymSide = unlinkGymMember(slug, memberAtGym, accountId);
    } catch (err) {
      console.error(`disconnectGym: gym ${slug} could not clear member ${memberAtGym}`, err);
    }
  }
  inPersonalSpace(() => {
    const handle = getDb();
    handle.exec('BEGIN');
    try {
      syncAssignment(handle, 'workout', accountId, slug, null, null);
      syncAssignment(handle, 'diet', accountId, slug, null, null);
      handle.prepare('DELETE FROM personal_gym_links WHERE member_id = ? AND tenant_slug = ?').run(accountId, slug);
      handle.exec('COMMIT');
    } catch (err) {
      handle.exec('ROLLBACK');
      throw err;
    }
  });
  return { linked: Boolean(link), gym_side: gymSide };
}

/** The gym link of an account at one gym, or null. Personal space only. */
export function gymLinkOf(accountId, slug) {
  return (
    one(ensurePersonalSchema(), 'SELECT * FROM personal_gym_links WHERE member_id = ? AND tenant_slug = ?', accountId, slug) ?? null
  );
}

/** Records a trial pass the account booked at a gym. Personal space only. */
export function recordGymTrial(accountId, { slug, gymName, pass }) {
  ensurePersonalSchema()
    .prepare(
      `INSERT INTO personal_gym_trials (member_id, tenant_slug, gym_name, pass_id, code, valid_from, valid_until)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_slug, pass_id) DO UPDATE SET valid_from = excluded.valid_from, valid_until = excluded.valid_until`,
    )
    .run(accountId, slug, gymName ?? null, pass.id, pass.code, pass.valid_from, pass.valid_until);
}

/** The account's newest trial pass at a gym (or at every gym, newest first). */
export function accountTrials(accountId, slug = null) {
  const handle = ensurePersonalSchema();
  return slug
    ? many(handle, 'SELECT * FROM personal_gym_trials WHERE member_id = ? AND tenant_slug = ? ORDER BY valid_from DESC, pass_id DESC', accountId, slug)
    : many(handle, 'SELECT * FROM personal_gym_trials WHERE member_id = ? ORDER BY valid_from DESC, pass_id DESC', accountId);
}

/** Forgets a gym's link from the account's side (the gym member was deleted
 * or the member deleted their gym login). */
export function dropGymLink(slug, gymMemberId) {
  inPersonalSpace(() => {
    getDb().prepare('DELETE FROM personal_gym_links WHERE tenant_slug = ? AND gym_member_id = ?').run(slug, gymMemberId);
  });
}
