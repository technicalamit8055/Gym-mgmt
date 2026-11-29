import { config } from './config.js';
import { all, get, run, tx } from './db.js';
import { emailEnabled, sendEmail } from './mailer.js';
import { findTenantByGymCode, findTenantBySlug, getRegistryDb, normalizeGymCode } from './tenants.js';

/**
 * A member deleting their own account (Profile → Delete account in the member
 * app, and the public /delete-account page for anyone who can no longer sign
 * in). Google Play requires both for an app with accounts.
 *
 * Everything the member made or that describes them goes: workouts, diet and
 * weight logs, Health Connect totals, AI coach chats and voice transcripts,
 * photos, ID documents, push tokens, passkeys, sessions, bookings, check-ins.
 * Deleting mirrors the schema's own foreign keys, read live, so a table added
 * later is covered without being listed here.
 *
 * What stays is the gym's bookkeeping: the payments it received and the
 * memberships (or course fees) they paid for. A gym is required to keep those
 * for its accounts and tax, so those rows stay, attached to a members row
 * stripped of name, phone, email, birthday, address, health notes and
 * password: "Deleted member" and the member number, nothing a person can be
 * found by. The privacy policy (src/legalPages.js) says so.
 */

/** Kept, for the gym's accounts: see above. */
export const RETAINED_TABLES = new Set(['subscriptions', 'payments', 'student_fee_plans']);

/** members columns the anonymised row keeps: its key, the member number on
 * the gym's receipts, and dates that say nothing about the person. */
const KEPT_MEMBER_COLUMNS = new Set(['id', 'code', 'joined_on', 'created_at', 'updated_at', 'status', 'account_deleted_at']);

export const DELETED_MEMBER_NAME = { first_name: 'Deleted', last_name: 'member' };

const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** Every column elsewhere that points at members: [table, column, onDelete, notNull]. */
function memberReferences() {
  const refs = [];
  const tables = all(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'members'",
  ).map((t) => t.name);
  for (const table of tables) {
    const columns = all(`PRAGMA table_info(${quote(table)})`);
    const fks = all(`PRAGMA foreign_key_list(${quote(table)})`);
    for (const fk of fks) {
      if (fk.table !== 'members') continue;
      const notNull = Boolean(columns.find((c) => c.name === fk.from)?.notnull);
      refs.push([table, fk.from, fk.on_delete, notNull]);
    }
    // A member_id kept without a foreign key (a log written by staff tools).
    const loose = columns.find((c) => c.name === 'member_id');
    if (loose && !fks.some((fk) => fk.from === 'member_id')) refs.push([table, 'member_id', 'SET NULL', Boolean(loose.notnull)]);
  }
  return refs;
}

/**
 * Deletes one member's personal data in the current gym's database, keeping
 * only the anonymised bookkeeping described above. Returns false if there is
 * no such member (or they were already deleted).
 */
export function deleteMemberAccount(memberId) {
  const member = get('SELECT id, account_deleted_at FROM members WHERE id = ?', [memberId]);
  if (!member || member.account_deleted_at) return false;

  tx(() => {
    for (const [table, column, onDelete, notNull] of memberReferences()) {
      if (RETAINED_TABLES.has(table)) continue;
      if (onDelete === 'SET NULL' && !notNull) {
        run(`UPDATE ${quote(table)} SET ${quote(column)} = NULL WHERE ${quote(column)} = ?`, [memberId]);
      } else {
        // CASCADE, and anything that would have blocked deleting the member.
        run(`DELETE FROM ${quote(table)} WHERE ${quote(column)} = ?`, [memberId]);
      }
    }

    const assignments = [];
    for (const col of all('PRAGMA table_info(members)')) {
      if (KEPT_MEMBER_COLUMNS.has(col.name) || col.name in DELETED_MEMBER_NAME) continue;
      if (!col.notnull) assignments.push(`${quote(col.name)} = NULL`);
      // NOT NULL columns go back to their schema default (counters, flags).
      else if (col.dflt_value != null) assignments.push(`${quote(col.name)} = ${col.dflt_value}`);
    }
    run(
      `UPDATE members SET ${assignments.join(', ')}${assignments.length ? ', ' : ''}
         first_name = ?, last_name = ?, status = 'inactive',
         account_deleted_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ?`,
      [DELETED_MEMBER_NAME.first_name, DELETED_MEMBER_NAME.last_name, memberId],
    );
  });
  return true;
}

/* ── Requests from the public page ─────────────────────────────────────── */

/** The gym a request names, from its gym code or web address slug, if either matches. */
function tenantFor(gym) {
  const code = normalizeGymCode(gym);
  const byCode = code ? findTenantByGymCode(code) : null;
  if (byCode) return byCode;
  const slug = String(gym).trim().toLowerCase();
  return /^[a-z0-9-]{3,40}$/.test(slug) ? findTenantBySlug(slug) : null;
}

/**
 * Records a deletion request from /delete-account and emails the operator.
 * Nothing is deleted from it directly: the page asks for no password, so the
 * operator first confirms with the member through the phone or email already
 * on their account (the policy promises completion within 30 days).
 */
export async function recordDeletionRequest({ gym, identifier, contact, details }) {
  const tenant = tenantFor(gym);
  const info = getRegistryDb()
    .prepare(
      'INSERT INTO account_deletion_requests (gym, tenant_slug, identifier, contact, details) VALUES (?, ?, ?, ?, ?)',
    )
    .run(gym, tenant?.slug ?? null, identifier, contact, details || null);
  const id = Number(info.lastInsertRowid);

  if (emailEnabled() && config.platformAdminEmail) {
    await sendEmail({
      to: config.platformAdminEmail,
      subject: `Account deletion request #${id}`,
      text: [
        `A member asked for their account to be deleted (request #${id}).`,
        '',
        `Gym: ${gym}${tenant ? ` (matched: ${tenant.gym_name} / ${tenant.slug})` : ' (no gym matched)'}`,
        `Member ID or phone: ${identifier}`,
        `Contact: ${contact}`,
        details ? `Details: ${details}` : null,
        '',
        'Confirm it with the member through the phone or email on their account,',
        'then delete it from the gym (the member app does the same from Profile → Delete account).',
      ]
        .filter((line) => line !== null)
        .join('\n'),
    }).catch((err) => console.error('[account-deletion] notify failed:', err.message));
  }
  return { id, matchedGym: Boolean(tenant) };
}

export function listDeletionRequests({ status } = {}) {
  const db = getRegistryDb();
  return status
    ? db.prepare('SELECT * FROM account_deletion_requests WHERE status = ? ORDER BY id DESC').all(status)
    : db.prepare('SELECT * FROM account_deletion_requests ORDER BY id DESC').all();
}
