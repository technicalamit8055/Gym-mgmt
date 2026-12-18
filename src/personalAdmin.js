import { all, get, run, tx } from './db.js';
import { badRequest, conflict, notFound } from './errors.js';
import { fitnessAccessFor } from './fitness.js';
import { deleteMemberAccount } from './memberDeletion.js';
import { generateTemporaryPassword, setMemberPassword } from './memberPasswords.js';
import {
  accountGymLinks,
  accountTrials,
  disconnectGym,
  emailKey,
  inPersonalSpace,
  phoneKey,
  unlinkGymMember,
} from './personal.js';
import { findTenantBySlug } from './tenants.js';

/**
 * The operator console's view of GymVym accounts: the people who use the app
 * for themselves, kept in the personal space (src/personal.js), apart from
 * any gym's own members. A gym manages its members from its own desk; this is
 * the only place the accounts themselves are looked after.
 *
 * Everything here runs inside the personal space. Actions that reach a gym
 * (disconnecting it, unlinking on delete) go through the same helpers the
 * member app uses, so an account removed or unlinked by the operator ends up
 * exactly as one that did it itself.
 */

export const USER_FILTERS = ['all', 'active', 'new', 'linked', 'blocked'];
export const USER_SORTS = ['newest', 'oldest', 'active', 'workouts', 'name'];
export const USERS_PAGE_SIZE = 50;

/** One row per live account, with the figures the list sorts and filters on.
 * `last_active_at` is the latest of a sign-in, a request from a signed-in
 * device, and use through a linked gym login (which never opens a personal
 * session). SQLite's many-argument MAX() is NULL if any argument is, hence
 * the empty-string stand-ins. */
const ACCOUNTS_SQL = `
  SELECT m.id, m.code, m.first_name, m.last_name, m.email, m.phone, m.joined_on, m.created_at,
         m.last_portal_login, a.blocked_at, a.blocked_reason,
         (SELECT COUNT(*) FROM personal_gym_links l WHERE l.member_id = m.id) AS gyms,
         (SELECT COUNT(*) FROM workout_logs w WHERE w.member_id = m.id) AS workouts,
         NULLIF(MAX(
           COALESCE(m.last_portal_login, ''),
           COALESCE((SELECT MAX(s.last_seen_at) FROM member_sessions s WHERE s.member_id = m.id), ''),
           COALESCE((SELECT MAX(l.last_used_at) FROM personal_gym_links l WHERE l.member_id = m.id), '')
         ), '') AS last_active_at
    FROM personal_accounts a
    JOIN members m ON m.id = a.member_id
   WHERE m.account_deleted_at IS NULL`;

const FILTER_SQL = {
  all: '1 = 1',
  active: "last_active_at >= datetime('now', '-7 days')",
  new: "created_at >= datetime('now', '-30 days')",
  linked: 'gyms > 0',
  blocked: 'blocked_at IS NOT NULL',
};

const SORT_SQL = {
  newest: 'created_at DESC, id DESC',
  oldest: 'created_at ASC, id ASC',
  active: "COALESCE(last_active_at, '') DESC, id DESC",
  workouts: 'workouts DESC, id DESC',
  name: 'first_name COLLATE NOCASE, last_name COLLATE NOCASE, id',
};

const likeEscape = (text) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The search box: a name, email, account number or phone (any punctuation). */
function searchClause(q) {
  const text = String(q ?? '').trim();
  if (!text) return { sql: '1 = 1', params: [] };
  const like = `%${likeEscape(text.toLowerCase())}%`;
  const clauses = [
    "LOWER(first_name || ' ' || last_name) LIKE ? ESCAPE '\\'",
    "LOWER(COALESCE(email, '')) LIKE ? ESCAPE '\\'",
    "LOWER(code) LIKE ? ESCAPE '\\'",
  ];
  const params = [like, like, like];
  const digits = text.replace(/\D/g, '');
  if (digits.length >= 4) {
    clauses.push(
      "REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(phone, ''), ' ', ''), '-', ''), '+', ''), '(', ''), ')', '') LIKE ?",
    );
    params.push(`%${digits}%`);
  }
  return { sql: `(${clauses.join(' OR ')})`, params };
}

const fullName = (row) => [row.first_name, row.last_name].filter(Boolean).join(' ');

function listRow(row) {
  return {
    id: row.id,
    code: row.code,
    name: fullName(row),
    email: row.email ?? null,
    phone: row.phone ?? null,
    joined_on: row.joined_on,
    created_at: row.created_at,
    last_active_at: row.last_active_at ?? null,
    gyms: row.gyms,
    workouts: row.workouts,
    blocked: Boolean(row.blocked_at),
    blocked_at: row.blocked_at ?? null,
    blocked_reason: row.blocked_reason ?? null,
  };
}

/** Headline counts for the section, over every live account. */
function overview() {
  return get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN created_at >= datetime('now', '-30 days') THEN 1 ELSE 0 END), 0) AS new_30d,
            COALESCE(SUM(CASE WHEN last_active_at >= datetime('now', '-7 days') THEN 1 ELSE 0 END), 0) AS active_7d,
            COALESCE(SUM(CASE WHEN gyms > 0 THEN 1 ELSE 0 END), 0) AS linked,
            COALESCE(SUM(CASE WHEN blocked_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS blocked
       FROM (${ACCOUNTS_SQL})`,
  );
}

/** A page of accounts for the console list, plus the section's counts. */
export function listAccounts({ q = '', filter = 'all', sort = 'newest', offset = 0 } = {}) {
  const where = FILTER_SQL[filter] ?? FILTER_SQL.all;
  const order = SORT_SQL[sort] ?? SORT_SQL.newest;
  const search = searchClause(q);
  const start = Math.max(0, Number.parseInt(offset, 10) || 0);
  return inPersonalSpace(() => {
    const scoped = `SELECT * FROM (${ACCOUNTS_SQL}) WHERE ${where} AND ${search.sql}`;
    const total = get(`SELECT COUNT(*) AS n FROM (${scoped})`, search.params).n;
    const items = all(`${scoped} ORDER BY ${order} LIMIT ? OFFSET ?`, [...search.params, USERS_PAGE_SIZE, start]).map(listRow);
    return { items, total, offset: start, page_size: USERS_PAGE_SIZE, overview: overview() };
  });
}

/** The live account with this id, or a 404. Personal space only. */
function liveAccount(id) {
  const row = get(`SELECT * FROM (${ACCOUNTS_SQL}) WHERE id = ?`, [id]);
  if (!row) throw notFound('No GymVym account with that id');
  return row;
}

const countOf = (sql, params) => get(sql, params)?.n ?? 0;

/** Everything the console shows about one account. */
export function accountDetail(id) {
  return inPersonalSpace(() => {
    const row = liveAccount(id);
    const member = get(
      `SELECT gender, date_of_birth, portal_password_hash, portal_password_temp, portal_password_set_at
         FROM members WHERE id = ?`,
      [id],
    );
    const timezone = get('SELECT timezone FROM personal_accounts WHERE member_id = ?', [id])?.timezone ?? null;
    const access = fitnessAccessFor(id);
    const gyms = all(
      'SELECT tenant_slug, gym_member_id, gym_name, linked_at, last_used_at FROM personal_gym_links WHERE member_id = ? ORDER BY last_used_at DESC',
      [id],
    ).map((link) => {
      const tenant = findTenantBySlug(link.tenant_slug);
      return {
        ...link,
        gym_name: tenant?.gym_name ?? link.gym_name ?? link.tenant_slug,
        // A gym that has since been removed from the platform still shows,
        // so the operator can clear the link.
        gym_status: tenant?.status ?? 'removed',
      };
    });
    return {
      account: {
        ...listRow(row),
        first_name: row.first_name,
        last_name: row.last_name ?? '',
        gender: member.gender ?? null,
        date_of_birth: member.date_of_birth ?? null,
        timezone,
        last_sign_in_at: row.last_portal_login ?? null,
        has_password: Boolean(member.portal_password_hash),
        password_temporary: Boolean(member.portal_password_temp),
        password_set_at: member.portal_password_set_at ?? null,
      },
      access: { source: access.source, valid_until: access.valid_until, trial_ends_on: access.trial_ends_on },
      activity: {
        workouts: row.workouts,
        last_workout_on: get('SELECT MAX(log_date) AS d FROM workout_logs WHERE member_id = ?', [id])?.d ?? null,
        diet_days: countOf('SELECT COUNT(*) AS n FROM diet_logs WHERE member_id = ?', [id]),
        weigh_ins: countOf('SELECT COUNT(*) AS n FROM body_weight_logs WHERE member_id = ?', [id]),
        coach_chats: countOf('SELECT COUNT(*) AS n FROM ai_coach_chats WHERE member_id = ?', [id]),
      },
      gyms,
      trials: accountTrials(id).slice(0, 10),
      devices: all(
        `SELECT id, device_name, user_agent, created_at, last_seen_at FROM member_sessions
          WHERE member_id = ? AND expires_at >= datetime('now') ORDER BY last_seen_at DESC`,
        [id],
      ),
    };
  });
}

/** Signs out every device and drops its push subscriptions. Personal space only. */
function endSessions(id) {
  return tx(() => {
    run('DELETE FROM push_subscriptions WHERE member_id = ?', [id]);
    return run('DELETE FROM member_sessions WHERE member_id = ?', [id]).changes;
  });
}

/** Corrects an account's name, email or phone — the support case of a typo at
 * signup or a new number. Email and phone stay unique across GymVym, since
 * they are what the account signs in with. */
export function updateAccount(id, { first_name, last_name, email, phone }) {
  return inPersonalSpace(() => {
    const row = liveAccount(id);
    const fields = {};
    const errors = {};

    if (email !== undefined) {
      const key = emailKey(email);
      if (!key) errors.email = 'is not a valid email address';
      else if (get('SELECT 1 AS ok FROM personal_accounts WHERE email_key = ? AND member_id != ?', [key, id])) {
        errors.email = 'already has a GymVym account';
      } else fields.email = key;
    }
    if (phone !== undefined) {
      const key = phoneKey(phone);
      if (!key) errors.phone = 'must have at least 10 digits';
      else if (get('SELECT 1 AS ok FROM personal_accounts WHERE phone_key = ? AND member_id != ?', [key, id])) {
        errors.phone = 'already has a GymVym account';
      } else fields.phone = String(phone).trim();
    }
    if (Object.keys(errors).length) {
      const taken = Object.values(errors).includes('already has a GymVym account');
      throw (taken ? conflict : badRequest)('Some fields need attention', errors);
    }

    tx(() => {
      run(
        `UPDATE members SET first_name = ?, last_name = ?, email = ?, phone = ?, updated_at = datetime('now') WHERE id = ?`,
        [
          first_name?.trim() || row.first_name,
          last_name != null ? last_name.trim() : row.last_name,
          fields.email ?? row.email,
          fields.phone ?? row.phone,
          id,
        ],
      );
      if (fields.email) run('UPDATE personal_accounts SET email_key = ? WHERE member_id = ?', [fields.email, id]);
      if (fields.phone) run('UPDATE personal_accounts SET phone_key = ? WHERE member_id = ?', [phoneKey(fields.phone), id]);
    });
    return listRow(liveAccount(id));
  });
}

/** Blocks (or unblocks) an account. Blocking signs out every device at once.
 * Returns how many devices were signed out. */
export function setAccountBlocked(id, blocked, reason = null) {
  return inPersonalSpace(() => {
    liveAccount(id);
    if (!blocked) {
      // Unblocking needs nothing else: blocking only signed devices out, so
      // the person simply signs in again.
      run('UPDATE personal_accounts SET blocked_at = NULL, blocked_reason = NULL WHERE member_id = ?', [id]);
      return { blocked: false, signed_out: 0 };
    }
    run(
      "UPDATE personal_accounts SET blocked_at = COALESCE(blocked_at, datetime('now')), blocked_reason = ? WHERE member_id = ?",
      [reason?.trim() || null, id],
    );
    return { blocked: true, signed_out: endSessions(id) };
  });
}

/** Signs the account out of every device. Returns how many there were. */
export function signOutAccount(id) {
  return inPersonalSpace(() => {
    liveAccount(id);
    return endSessions(id);
  });
}

/**
 * Gives the account a temporary password for the operator to pass on: the
 * person signs in with it and the app has them choose their own straight
 * away. Every device is signed out with it, as with any password reset.
 */
export function issueTemporaryPassword(id) {
  return inPersonalSpace(() => {
    const row = liveAccount(id);
    const password = generateTemporaryPassword();
    setMemberPassword(id, password, { temporary: true });
    return { password, code: row.code, email: row.email ?? null, phone: row.phone ?? null };
  });
}

/** Disconnects the account from one gym (src/personal.js disconnectGym). */
export function disconnectAccountGym(id, slug) {
  inPersonalSpace(() => {
    liveAccount(id);
    if (!get('SELECT 1 AS ok FROM personal_gym_links WHERE member_id = ? AND tenant_slug = ?', [id, slug])) {
      throw notFound('This account is not linked to that gym');
    }
  });
  return disconnectGym({ accountId: id, slug });
}

/**
 * Deletes an account, exactly as Profile → Delete account does from the app:
 * its history goes, and each gym it was linked to keeps its own member, now
 * unlinked. The caller must echo the account number back.
 */
export function deleteAccount(id, confirmCode) {
  const code = inPersonalSpace(() => liveAccount(id).code);
  if (String(confirmCode ?? '').trim().toUpperCase() !== code.toUpperCase()) {
    throw badRequest('Type the account number exactly to confirm', { confirm_code: 'does not match' });
  }
  const links = accountGymLinks(id);
  inPersonalSpace(() => deleteMemberAccount(id));
  let unlinked = 0;
  for (const link of links) {
    try {
      if (unlinkGymMember(link.tenant_slug, link.gym_member_id, id)) unlinked += 1;
    } catch (err) {
      console.error(`deleteAccount: gym ${link.tenant_slug} could not unlink member ${link.gym_member_id}`, err);
    }
  }
  return { code, gyms_unlinked: unlinked };
}
