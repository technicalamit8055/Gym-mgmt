/**
 * "These numbers look wrong": a member or trainer flagging a food whose
 * calories, macros, portion or name do not match the pack or the plate.
 *
 * Every report lands in the gym's own list, where staff can fix a food the
 * gym owns. A report on a catalogue food — the numbers every gym copies — is
 * also passed to the platform operator's inbox (addCatalogReport() in
 * foodCatalog.js), since only they can correct it for everyone.
 *
 * One open report per person per food: reporting again updates it rather
 * than piling up, and a daily cap keeps one bored member from flooding staff.
 */

import { all, get, run, tenantStorage } from './db.js';
import { badRequest, notFound, tooManyRequests } from './errors.js';
import { addCatalogReport } from './foodCatalog.js';
import { visibleFood } from './foodRecipes.js';

export const REPORT_REASONS = ['calories', 'macros', 'serving', 'name', 'duplicate', 'other'];
export const REPORT_STATUSES = ['open', 'resolved', 'dismissed'];
const DAILY_LIMIT = 20;
const SUGGESTED_KEYS = ['calories', 'protein_g', 'carbs_g', 'fats_g'];

function cleanSuggested(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('Suggested numbers must be an object', { suggested: 'must be an object' });
  const out = {};
  for (const key of SUGGESTED_KEYS) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    const n = Number(raw[key]);
    if (!Number.isFinite(n) || n < 0 || n > 5000) throw badRequest(`${key} must be between 0 and 5000`, { [`suggested.${key}`]: 'out of range' });
    out[key] = Math.round(n * 10) / 10;
  }
  return Object.keys(out).length ? out : null;
}

const present = (row) => (row ? { ...row, suggested: row.suggested ? JSON.parse(row.suggested) : null } : row);

/**
 * Files a report on library food `foodId` from a member (`memberId`) or a
 * staff user (`userId`). Returns { report, updated }.
 */
export function reportFood(foodId, body = {}, { memberId = null, userId = null } = {}) {
  const reason = String(body.reason ?? '').trim().toLowerCase();
  if (!REPORT_REASONS.includes(reason)) {
    throw badRequest('Say what looks wrong', { reason: `use one of: ${REPORT_REASONS.join(', ')}` });
  }
  const note = body.note === undefined || body.note === null ? null : String(body.note).trim().slice(0, 500) || null;
  const suggested = cleanSuggested(body.suggested);

  const food = visibleFood(foodId, memberId);
  if (!food) throw notFound('That food is not in the library');

  const reporter = memberId ? ['member_id = ?', memberId] : ['user_id = ?', userId];
  const open = get(`SELECT id FROM food_reports WHERE food_id = ? AND status = 'open' AND ${reporter[0]}`, [food.id, reporter[1]]);
  if (open) {
    run('UPDATE food_reports SET reason = ?, note = ?, suggested = ? WHERE id = ?', [
      reason, note, suggested ? JSON.stringify(suggested) : null, open.id,
    ]);
    return { report: present(get('SELECT * FROM food_reports WHERE id = ?', [open.id])), updated: true };
  }

  const today = get(
    `SELECT COUNT(*) AS n FROM food_reports WHERE ${reporter[0]} AND created_at >= datetime('now', '-1 day')`,
    [reporter[1]],
  ).n;
  if (today >= DAILY_LIMIT) throw tooManyRequests('That is a lot of reports for one day — thank you! Try again tomorrow.');

  let catalogReportId = null;
  if (food.catalog_id) {
    try {
      catalogReportId = addCatalogReport({
        catalogId: food.catalog_id,
        foodName: food.name,
        tenantSlug: tenantStorage.getStore()?.slug ?? null,
        reason,
        note,
        suggested,
      });
    } catch (err) {
      // The gym's copy still records it; the operator's inbox is a courtesy.
      console.error('[food reports] could not pass a report to the catalogue:', err.message);
    }
  }

  const info = run(
    `INSERT INTO food_reports (food_id, catalog_id, food_name, member_id, user_id, reason, note, suggested, catalog_report_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      food.id, food.catalog_id ?? null, food.name, memberId, memberId ? null : userId, reason, note,
      suggested ? JSON.stringify(suggested) : null, catalogReportId,
    ],
  );
  return { report: present(get('SELECT * FROM food_reports WHERE id = ?', [info.lastInsertRowid])), updated: false };
}

/** Staff's list, newest first, with the food as it is now and who reported it. */
export function listFoodReports({ status = 'open' } = {}) {
  const filtered = REPORT_STATUSES.includes(status);
  return all(
    `SELECT r.*, f.calories, f.protein_g, f.carbs_g, f.fats_g, f.serving_unit, f.is_custom, f.source,
            TRIM(COALESCE(m.first_name, '') || ' ' || COALESCE(m.last_name, '')) AS member_name
     FROM food_reports r
     LEFT JOIN food_library f ON f.id = r.food_id
     LEFT JOIN members m ON m.id = r.member_id
     ${filtered ? 'WHERE r.status = ?' : ''}
     ORDER BY r.created_at DESC, r.id DESC LIMIT 300`,
    filtered ? [status] : [],
  ).map((row) => ({ ...present(row), catalog_food: Boolean(row.catalog_id) }));
}

export function resolveFoodReport(id, status) {
  if (!['resolved', 'dismissed', 'open'].includes(status)) {
    throw badRequest('Mark it resolved, dismissed or open', { status: 'use resolved, dismissed or open' });
  }
  const info = run(
    `UPDATE food_reports SET status = ?, resolved_at = CASE WHEN ? = 'open' THEN NULL ELSE datetime('now') END WHERE id = ?`,
    [status, status, Number(id)],
  );
  if (!info.changes) throw notFound('Report not found');
  return present(get('SELECT * FROM food_reports WHERE id = ?', [Number(id)]));
}
