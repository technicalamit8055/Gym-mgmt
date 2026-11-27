import { Router } from 'express';
import { MANAGES_BILLING, requireAuth, requireRole } from '../auth.js';
import { config, DEFAULT_TENANT_SLUG } from '../config.js';
import { all, get, run, tx } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { listCatalog } from '../exerciseCatalog.js';
import {
  ISSUE_KINDS,
  ISSUE_SELECT,
  STICKER_PREFIX,
  cleanExerciseList,
  floorUtilization,
  presentEquipment,
  presentIssue,
  reportIssue,
  stickerQrSvg,
  stickerUrl,
  suggestExercises,
} from '../floor.js';
import { tenantUrl } from '../tenant.js';
import { parse, today } from '../validate.js';
import { tenantLogoUrl } from './platform.js';

export const equipmentRoutes = Router();
equipmentRoutes.use(requireAuth);

const EQUIPMENT_FIELDS = {
  name: { type: 'string', required: true, min: 2, max: 80 },
  category: { type: 'string', max: 60 },
  serial_no: { type: 'string', max: 60 },
  quantity: { type: 'int', min: 1, max: 999, default: 1 },
  purchased_on: { type: 'date' },
  cost: { type: 'number', min: 0 },
  status: { type: 'enum', values: ['operational', 'maintenance', 'retired'], default: 'operational' },
  last_service_on: { type: 'date' },
  next_service_on: { type: 'date' },
  notes: { type: 'string', max: 500 },
};

const prefixOf = (req) => req.tenantPathPrefix ?? '';

/** The scalar fields plus the exercise list, which parse() has no type for. */
function equipmentBody(req, schema) {
  const body = parse(req.body, schema);
  if (Object.hasOwn(req.body ?? {}, 'exercises')) body.exercises = JSON.stringify(cleanExerciseList(req.body.exercises));
  return body;
}

const OPEN_ISSUES = "(SELECT COUNT(*) FROM equipment_issues i WHERE i.equipment_id = equipment.id AND i.status != 'resolved') AS open_issues";

equipmentRoutes.get('/', (req, res) => {
  const where = [];
  const params = [];
  if (req.query.status) {
    where.push('status = ?');
    params.push(String(req.query.status));
  }
  if (req.query.category) {
    where.push('category = ?');
    params.push(String(req.query.category));
  }
  if (req.query.due === 'true') where.push("next_service_on IS NOT NULL AND next_service_on <= date('now', '+14 day')");

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  res.json({
    items: all(`SELECT *, ${OPEN_ISSUES} FROM equipment ${clause} ORDER BY status, category, name`, params).map(presentEquipment),
    categories: all('SELECT DISTINCT category FROM equipment WHERE category IS NOT NULL ORDER BY category').map(
      (r) => r.category,
    ),
    open_issues: get("SELECT COUNT(*) AS n FROM equipment_issues WHERE status != 'resolved'").n,
  });
});

/** For the equipment form: a first guess from the name, and every exercise
 * name to pick from. */
equipmentRoutes.get('/exercise-options', (req, res) => {
  const catalog = listCatalog();
  const gymOwn = all('SELECT name FROM exercise_library WHERE is_custom = 1 ORDER BY name').map((r) => r.name);
  res.json({
    suggested: req.query.name ? suggestExercises({ name: String(req.query.name), category: String(req.query.category ?? '') }, catalog) : [],
    names: [...new Set([...catalog.map((e) => e.name), ...gymOwn])].sort((a, b) => a.localeCompare(b)),
  });
});

/**
 * Printable QR stickers. The link inside is built here, not by the browser,
 * for the same reason as the desk poster (routes/qr.js): it must be the
 * address members can always reach, not the LAN IP the owner is signed in on.
 */
equipmentRoutes.get('/stickers', async (req, res) => {
  const ids = String(req.query.ids ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0)
    .slice(0, 300);
  const rows = ids.length
    ? all(`SELECT * FROM equipment WHERE id IN (${ids.map(() => '?').join(', ')}) ORDER BY category, name`, ids)
    : all("SELECT * FROM equipment WHERE status != 'retired' ORDER BY category, name");
  const slug = req.tenant?.slug;
  const named = slug && slug !== DEFAULT_TENANT_SLUG;
  const base = named ? tenantUrl(req, slug) : `${req.protocol}://${req.get('host')}`;
  const items = await Promise.all(
    rows.map(async (row) => {
      const url = stickerUrl(base, row.id, named ? slug : null);
      return { id: row.id, name: row.name, category: row.category, quantity: row.quantity, code: `${STICKER_PREFIX}:${row.id}`, url, svg: await stickerQrSvg(url) };
    }),
  );
  const hasLogo = Boolean(req.tenant?.logo_bytes && req.tenant?.logo_mime);
  res.json({
    gym_name: req.tenant?.gym_name || config.gymName || 'GymBook',
    logo_url: hasLogo ? tenantLogoUrl(req.tenant.slug, req.tenant.logo_version || 1) : null,
    items,
  });
});

/* ── Floor demand ─────────────────────────────────────────────────────── */

equipmentRoutes.get('/utilization', (req, res) => {
  res.json(floorUtilization({ days: Number(req.query.days) || 28, scale: req.query.scale !== 'false' }));
});

/* ── Issue reports ────────────────────────────────────────────────────── */

equipmentRoutes.get('/issues', (req, res) => {
  const status = String(req.query.status ?? 'open');
  const where = status === 'all' ? '' : status === 'resolved' ? "WHERE i.status = 'resolved'" : "WHERE i.status != 'resolved'";
  res.json({
    kinds: ISSUE_KINDS,
    items: all(`${ISSUE_SELECT} ${where} ORDER BY i.status = 'resolved', i.created_at DESC, i.id DESC LIMIT 200`).map((row) =>
      presentIssue(row, prefixOf(req)),
    ),
  });
});

/**
 * Moves a report along. Taking the machine out of service (or putting it back)
 * is part of the same step, because that is when staff decide it.
 */
equipmentRoutes.patch('/issues/:id', (req, res) => {
  const id = Number(req.params.id);
  const issue = get('SELECT * FROM equipment_issues WHERE id = ?', [id]);
  if (!issue) throw notFound('Report not found');
  const body = parse(req.body, {
    status: { type: 'enum', values: ['open', 'in_progress', 'resolved'] },
    equipment_status: { type: 'enum', values: ['operational', 'maintenance'] },
  });
  if (!body.status && !body.equipment_status) throw badRequest('Nothing to update');

  tx(() => {
    if (body.status) {
      const resolved = body.status === 'resolved';
      run(
        `UPDATE equipment_issues SET status = ?, resolved_by = ?, resolved_at = ${resolved ? "datetime('now')" : 'NULL'}, updated_at = datetime('now') WHERE id = ?`,
        [body.status, resolved ? req.user.id : null, id],
      );
    }
    if (body.equipment_status === 'maintenance') {
      run("UPDATE equipment SET status = 'maintenance' WHERE id = ?", [issue.equipment_id]);
    } else if (body.equipment_status === 'operational') {
      run("UPDATE equipment SET status = 'operational', last_service_on = ? WHERE id = ? AND status = 'maintenance'", [today(), issue.equipment_id]);
    }
  });
  res.json(presentIssue(get(`${ISSUE_SELECT} WHERE i.id = ?`, [id]), prefixOf(req)));
});

/** Staff on the floor can file one too, from the same sheet. */
equipmentRoutes.post('/:id/issues', (req, res) => {
  const issue = reportIssue(req.params.id, req.body ?? {}, { userId: req.user.id }, { prefix: prefixOf(req) });
  res.status(201).json(issue);
});

/* ── The register ─────────────────────────────────────────────────────── */

equipmentRoutes.post('/', requireRole(...MANAGES_BILLING), (req, res) => {
  const body = equipmentBody(req, EQUIPMENT_FIELDS);
  const columns = Object.keys(body);
  const info = run(
    `INSERT INTO equipment (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    columns.map((c) => body[c]),
  );
  res.status(201).json(presentEquipment(get('SELECT * FROM equipment WHERE id = ?', [info.lastInsertRowid])));
});

equipmentRoutes.patch('/:id', requireRole(...MANAGES_BILLING), (req, res) => {
  const id = Number(req.params.id);
  if (!get('SELECT id FROM equipment WHERE id = ?', [id])) throw notFound('Equipment not found');

  const body = equipmentBody(
    req,
    Object.fromEntries(
      Object.entries(EQUIPMENT_FIELDS).map(([k, v]) => [k, { ...v, required: false, default: undefined }]),
    ),
  );
  const columns = Object.keys(body);
  if (!columns.length) throw badRequest('Nothing to update');

  run(`UPDATE equipment SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
    ...columns.map((c) => body[c]),
    id,
  ]);
  res.json(presentEquipment(get('SELECT * FROM equipment WHERE id = ?', [id])));
});

equipmentRoutes.delete('/:id', requireRole(...MANAGES_BILLING), (req, res) => {
  const info = run('DELETE FROM equipment WHERE id = ?', [Number(req.params.id)]);
  if (!info.changes) throw notFound('Equipment not found');
  res.json({ ok: true });
});
