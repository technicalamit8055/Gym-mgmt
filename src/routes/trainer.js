import { Router } from 'express';
import { MANAGES_BILLING, requireAuth } from '../auth.js';
import { gymDateOf, gymDatetimeOf } from '../clock.js';
import { all, get, run } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { autoCloseFinishedVisits, expireOverdueSubscriptions } from '../maintenance.js';
import { effectiveDietTargets } from '../nutrition.js';
import { withMemberData } from '../personal.js';
import { PHOTO_JOIN, PHOTO_PRESENT_COL, withPhotoUrl } from '../photo.js';
import { addDays, parse, today } from '../validate.js';
import { requireModule } from '../verticals.js';

/**
 * The trainer app: one trainer's own clients and their day, shaped for a phone
 * on the gym floor rather than the front desk's roster.
 *
 * "My clients" are the members whose `trainer_id` is the signed-in account.
 * Any staff role can have clients (an owner who also coaches), and every staff
 * role can already read every member, so nothing here widens what a trainer
 * sees — it only picks out and ranks the people they look after.
 *
 * Every date is the gym's local calendar date (validate.js's today()), and
 * stored UTC instants are converted with gymDateOf() at the point of use, as
 * on the dashboard.
 */
export const trainerRoutes = Router();
trainerRoutes.use(requireAuth, requireModule('fitness'));

/** Days without a visit or a workout before a client is "slipping". */
const SLIPPING_DAYS = 7;
const GONE_DAYS = 14;

/** One row per member, with everything the list and the attention rules need.
 * Aggregates are pre-grouped subqueries so a member with hundreds of visits
 * still costs one row. */
const clientSelect = (now) => {
  const day = gymDateOf('check_in');
  return {
    sql: `
    SELECT m.id, m.code, m.first_name, m.last_name, m.phone, m.gender, m.date_of_birth,
           m.status, m.joined_on, m.health_notes, m.trainer_id, m.photo_version, m.account_id, ${PHOTO_PRESENT_COL},
           trainer.name AS trainer_name,
           sub.end_date AS membership_end, sub.plan_name AS membership_plan,
           visits.last_visit_on, COALESCE(visits.visits_30d, 0) AS visits_30d,
           open_visit.id IS NOT NULL AS in_gym,
           logs.last_workout_on, COALESCE(logs.workouts_7d, 0) AS workouts_7d,
           COALESCE(logs.workouts_30d, 0) AS workouts_30d, COALESCE(logs.workouts_total, 0) AS workouts_total,
           wp.name AS workout_plan_name, wa.plan_id AS workout_plan_id,
           own.name AS own_plan_name,
           dp.name AS diet_plan_name,
           live.workout_name AS training_now, live.started_at AS training_since,
           COALESCE(prs.recent, 0) AS recent_prs
    FROM members m
    ${PHOTO_JOIN}
    LEFT JOIN users trainer ON trainer.id = m.trainer_id
    LEFT JOIN (
      SELECT s.member_id, s.end_date, p.name AS plan_name,
             ROW_NUMBER() OVER (PARTITION BY s.member_id ORDER BY s.end_date DESC, s.id DESC) AS rn
      FROM subscriptions s JOIN plans p ON p.id = s.plan_id
      WHERE s.status = 'active'
    ) sub ON sub.member_id = m.id AND sub.rn = 1
    LEFT JOIN (
      SELECT member_id, MAX(${day}) AS last_visit_on,
             SUM(CASE WHEN ${day} >= ? THEN 1 ELSE 0 END) AS visits_30d
      FROM attendance GROUP BY member_id
    ) visits ON visits.member_id = m.id
    LEFT JOIN (
      SELECT member_id, MAX(id) AS id FROM attendance
      WHERE check_out IS NULL AND ${day} = ? GROUP BY member_id
    ) open_visit ON open_visit.member_id = m.id
    LEFT JOIN (
      SELECT member_id, MAX(log_date) AS last_workout_on,
             SUM(CASE WHEN log_date >= ? THEN 1 ELSE 0 END) AS workouts_7d,
             SUM(CASE WHEN log_date >= ? THEN 1 ELSE 0 END) AS workouts_30d,
             COUNT(*) AS workouts_total
      FROM workout_logs GROUP BY member_id
    ) logs ON logs.member_id = m.id
    LEFT JOIN member_workout_assignments wa ON wa.member_id = m.id AND wa.status = 'active'
    LEFT JOIN workout_plans wp ON wp.id = wa.plan_id
    LEFT JOIN workout_plans own ON own.id = m.own_workout_plan_id AND own.member_id = m.id AND own.member_created = 1
    LEFT JOIN member_diet_assignments da ON da.member_id = m.id AND da.status = 'active'
    LEFT JOIN diet_plans dp ON dp.id = da.plan_id
    LEFT JOIN active_workouts live ON live.member_id = m.id
    LEFT JOIN (
      SELECT member_id, COUNT(*) AS recent FROM exercise_prs
      WHERE achieved_at >= ? GROUP BY member_id
    ) prs ON prs.member_id = m.id
    WHERE m.account_deleted_at IS NULL`,
    params: [addDays(now, -29), now, addDays(now, -6), addDays(now, -29), `${addDays(now, -6)} 00:00:00`],
  };
};

const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * What the trainer should know about a client at a glance, most urgent first.
 * `tone` is the colour the app gives it: red and amber are things to act on
 * (they make up "Needs attention"), green and blue are good news.
 */
export function clientFlags(row, now = today()) {
  const flags = [];
  if (row.status === 'frozen') flags.push({ code: 'frozen', tone: 'blue', label: 'Membership frozen' });

  const lastSeen = [row.last_visit_on, row.last_workout_on].filter(Boolean).sort().pop() ?? null;
  const away = lastSeen ? daysBetween(lastSeen, now) : null;
  if (row.status === 'active') {
    if (away === null) {
      const since = daysBetween(row.joined_on || now, now);
      if (since >= 3) flags.push({ code: 'never', tone: 'amber', label: 'Not trained yet' });
    } else if (away >= GONE_DAYS) {
      flags.push({ code: 'away', tone: 'red', label: `Not seen in ${away} days` });
    } else if (away >= SLIPPING_DAYS) {
      flags.push({ code: 'away', tone: 'amber', label: `Not seen in ${away} days` });
    }
  }

  if (!row.membership_end) {
    if (row.status === 'active') flags.push({ code: 'no_membership', tone: 'red', label: 'No active membership' });
  } else {
    const left = daysBetween(now, row.membership_end);
    if (left <= 7) flags.push({ code: 'expiring', tone: 'amber', label: left <= 0 ? 'Membership ends today' : `Membership ends in ${left}d` });
  }

  if (!row.workout_plan_name && !row.own_plan_name) flags.push({ code: 'no_plan', tone: 'amber', label: 'No workout plan' });
  if (row.recent_prs > 0) flags.push({ code: 'pr', tone: 'green', label: row.recent_prs === 1 ? 'New PR this week' : `${row.recent_prs} PRs this week` });
  if (row.joined_on && daysBetween(row.joined_on, now) <= 14) flags.push({ code: 'new', tone: 'blue', label: 'New member' });
  return flags;
}

const ACT_ON = new Set(['red', 'amber']);

/**
 * A client who keeps their fitness history in a GymVym account (src/personal.js)
 * has none of it in this gym's tables: read the same aggregates from there.
 */
function withAccountActivity(row, now) {
  if (!row.account_id) return row;
  const from7 = addDays(now, -6);
  const activity = withMemberData(row.id, (id) =>
    id === row.id
      ? null
      : get(
          `SELECT (SELECT MAX(log_date) FROM workout_logs WHERE member_id = :id) AS last_workout_on,
                  (SELECT COUNT(*) FROM workout_logs WHERE member_id = :id AND log_date >= :from7) AS workouts_7d,
                  (SELECT COUNT(*) FROM workout_logs WHERE member_id = :id AND log_date >= :from30) AS workouts_30d,
                  (SELECT COUNT(*) FROM workout_logs WHERE member_id = :id) AS workouts_total,
                  (SELECT wp.name FROM members mm JOIN workout_plans wp ON wp.id = mm.own_workout_plan_id
                     AND wp.member_id = mm.id AND wp.member_created = 1 WHERE mm.id = :id) AS own_plan_name,
                  (SELECT workout_name FROM active_workouts WHERE member_id = :id) AS training_now,
                  (SELECT started_at FROM active_workouts WHERE member_id = :id) AS training_since,
                  (SELECT COUNT(*) FROM exercise_prs WHERE member_id = :id AND achieved_at >= :prsSince) AS recent_prs`,
          [{ id, from7, from30: addDays(now, -29), prsSince: `${from7} 00:00:00` }],
        ),
  );
  return activity ? { ...row, ...activity } : row;
}

function shapeClient(raw, now) {
  const row = withAccountActivity(raw, now);
  const flags = clientFlags(row, now);
  const { health_notes: notes, account_id: _accountId, ...rest } = withPhotoUrl(row);
  return {
    ...rest,
    in_gym: Boolean(row.in_gym),
    has_health_notes: Boolean(notes && notes.trim()),
    health_notes: notes || null,
    flags,
    needs_attention: flags.some((f) => ACT_ON.has(f.tone)),
    // Lower sorts first: red, then amber, then everyone else by name.
    urgency: flags.some((f) => f.tone === 'red') ? 0 : flags.some((f) => f.tone === 'amber') ? 1 : 2,
  };
}

function myClients(userId, now) {
  const { sql, params } = clientSelect(now);
  return all(`${sql} AND m.trainer_id = ? ORDER BY m.first_name, m.last_name`, [...params, userId]).map((row) =>
    shapeClient(row, now),
  );
}

function clientRow(memberId, now) {
  const { sql, params } = clientSelect(now);
  const row = get(`${sql} AND m.id = ?`, [...params, memberId]);
  return row ? shapeClient(row, now) : null;
}

/** Recent workouts by `memberIds`, newest first, with the PRs each one set. */
function workoutFeed(memberIds, { since, limit = 20 }) {
  if (!memberIds.length) return [];
  const inGym = all(
    `SELECT l.id, l.member_id, l.workout_name, l.log_date, l.started_at, l.duration_seconds,
            l.total_sets, l.total_volume_kg, m.first_name, m.last_name, m.photo_version, ${PHOTO_PRESENT_COL},
            (SELECT COUNT(*) FROM workout_log_sets s WHERE s.log_id = l.id AND s.is_pr = 1) AS prs
     FROM workout_logs l JOIN members m ON m.id = l.member_id ${PHOTO_JOIN}
     WHERE l.member_id IN (${memberIds.map(() => '?').join(',')}) AND l.log_date >= ?
     ORDER BY l.log_date DESC, l.id DESC LIMIT ?`,
    [...memberIds, since, limit],
  ).map((row) => withPhotoUrl(row, 'member_id'));

  // Clients with a GymVym account log into it (src/personal.js).
  const linked = all(
    `SELECT m.id, m.first_name, m.last_name, m.photo_version, ${PHOTO_PRESENT_COL}
     FROM members m ${PHOTO_JOIN}
     WHERE m.account_id IS NOT NULL AND m.id IN (${memberIds.map(() => '?').join(',')})`,
    memberIds,
  );
  const fromAccounts = linked.flatMap((member) =>
    withMemberData(member.id, (id) =>
      id === member.id
        ? []
        : all(
            `SELECT l.id, l.workout_name, l.log_date, l.started_at, l.duration_seconds, l.total_sets, l.total_volume_kg,
                    (SELECT COUNT(*) FROM workout_log_sets s WHERE s.log_id = l.id AND s.is_pr = 1) AS prs
             FROM workout_logs l WHERE l.member_id = ? AND l.log_date >= ? ORDER BY l.log_date DESC, l.id DESC LIMIT ?`,
            [id, since, limit],
          ),
    ).map((log) =>
      withPhotoUrl(
        { ...log, member_id: member.id, first_name: member.first_name, last_name: member.last_name, photo_version: member.photo_version, has_photo: member.has_photo },
        'member_id',
      ),
    ),
  );
  if (!fromAccounts.length) return inGym;
  return [...inGym, ...fromAccounts]
    .sort((a, b) => b.log_date.localeCompare(a.log_date) || String(b.started_at).localeCompare(String(a.started_at)))
    .slice(0, limit);
}

/* ── Today ─────────────────────────────────────────────────────────────── */

trainerRoutes.get('/today', (req, res) => {
  expireOverdueSubscriptions();
  autoCloseFinishedVisits();
  const now = today();
  const clients = myClients(req.user.id, now);
  const clientIds = new Set(clients.map((c) => c.id));

  // Everyone on the floor right now, the trainer's own clients first — a
  // trainer walking in wants to know who of theirs is here, and who else is.
  const inGym = all(
    `SELECT a.id AS attendance_id, ${gymDatetimeOf('a.check_in')} AS check_in,
            m.id AS member_id, m.code, m.first_name, m.last_name, m.trainer_id,
            m.photo_version, ${PHOTO_PRESENT_COL},
            live.workout_name AS training_now, live.started_at AS training_since
     FROM attendance a
     JOIN members m ON m.id = a.member_id
     ${PHOTO_JOIN}
     LEFT JOIN active_workouts live ON live.member_id = m.id
     WHERE a.check_out IS NULL AND ${gymDateOf('a.check_in')} = ?
     ORDER BY a.check_in DESC LIMIT 60`,
    [now],
  )
    .map((row) => ({ ...withPhotoUrl(row, 'member_id'), is_client: clientIds.has(row.member_id) }))
    .sort((a, b) => Number(b.is_client) - Number(a.is_client));

  // This trainer's classes today, with how full each is and how many have
  // been marked present.
  const weekday = new Date(`${now}T00:00:00Z`).getUTCDay();
  const classes = all(
    `SELECT c.id, c.name, c.start_time, c.duration_min, c.capacity, c.room,
            COALESCE(SUM(CASE WHEN b.status != 'cancelled' THEN 1 ELSE 0 END), 0) AS booked,
            COALESCE(SUM(CASE WHEN b.status = 'attended' THEN 1 ELSE 0 END), 0) AS attended,
            COALESCE(SUM(CASE WHEN b.status = 'no_show' THEN 1 ELSE 0 END), 0) AS no_show
     FROM classes c
     LEFT JOIN bookings b ON b.class_id = c.id AND b.class_date = ?
     WHERE c.active = 1 AND c.weekday = ? AND c.trainer_id = ?
     GROUP BY c.id ORDER BY c.start_time`,
    [now, weekday, req.user.id],
  );

  const attention = clients
    .filter((c) => c.needs_attention)
    .sort((a, b) => a.urgency - b.urgency || a.first_name.localeCompare(b.first_name));

  res.json({
    date: now,
    me: { id: req.user.id, name: req.user.name, role: req.user.role },
    counts: {
      clients: clients.length,
      in_gym: inGym.filter((p) => p.is_client).length,
      in_gym_total: inGym.length,
      trained_today: clients.filter((c) => c.last_workout_on === now).length,
      attention: attention.length,
      active_week: clients.filter((c) => c.workouts_7d > 0 || (c.last_visit_on && c.last_visit_on >= addDays(now, -6))).length,
    },
    in_gym: inGym,
    classes,
    attention: attention.slice(0, 12),
    feed: workoutFeed([...clientIds], { since: addDays(now, -3), limit: 15 }),
  });
});

/* ── Clients ───────────────────────────────────────────────────────────── */

trainerRoutes.get('/clients', (req, res) => {
  expireOverdueSubscriptions();
  autoCloseFinishedVisits();
  const now = today();
  // ?trainer_id lets an owner or manager look at another trainer's list.
  let trainerId = req.user.id;
  if (req.query.trainer_id) {
    if (!MANAGES_BILLING.includes(req.user.role)) throw forbidden('Only an owner or manager can see another trainer’s clients');
    trainerId = Number(req.query.trainer_id);
  }
  const items = myClients(trainerId, now);
  res.json({ items, total: items.length });
});

/**
 * Members to add as clients: a search across the whole gym, marking who
 * already has a trainer. Capped — this feeds a phone sheet, not a roster.
 */
trainerRoutes.get('/members', (req, res) => {
  const q = String(req.query.q || '').trim();
  const where = ['m.account_deleted_at IS NULL'];
  const params = [];
  if (q) {
    where.push("(m.first_name LIKE ? OR m.last_name LIKE ? OR m.code LIKE ? OR m.phone LIKE ? OR (m.first_name || ' ' || m.last_name) LIKE ?)");
    params.push(...Array(5).fill(`%${q}%`));
  } else {
    where.push("m.status = 'active'");
  }
  const items = all(
    `SELECT m.id, m.code, m.first_name, m.last_name, m.phone, m.status, m.trainer_id, u.name AS trainer_name,
            m.photo_version, ${PHOTO_PRESENT_COL}
     FROM members m ${PHOTO_JOIN} LEFT JOIN users u ON u.id = m.trainer_id
     WHERE ${where.join(' AND ')}
     ORDER BY (m.trainer_id IS NULL) DESC, m.first_name, m.last_name LIMIT 40`,
    params,
  ).map((row) => withPhotoUrl(row));
  res.json({ items });
});

/**
 * Takes a member on as a client (or, for an owner or manager, hands them to
 * `trainer_id`). A trainer may take on someone with no trainer, or move them
 * from another trainer — gyms reshuffle clients all the time and the trainer
 * on the floor is the one who knows.
 */
trainerRoutes.post('/clients/:id', (req, res) => {
  const memberId = Number(req.params.id);
  if (!get('SELECT id FROM members WHERE id = ? AND account_deleted_at IS NULL', [memberId])) throw notFound('Member not found');
  const body = parse(req.body ?? {}, { trainer_id: { type: 'int', min: 1 } });
  let trainerId = req.user.id;
  if (body.trainer_id && body.trainer_id !== req.user.id) {
    if (!MANAGES_BILLING.includes(req.user.role)) throw forbidden('Only an owner or manager can assign another trainer');
    const trainer = get('SELECT id, active FROM users WHERE id = ?', [body.trainer_id]);
    if (!trainer || !trainer.active) throw badRequest('That staff account is not active', { trainer_id: 'not an active staff account' });
    trainerId = trainer.id;
  }
  run("UPDATE members SET trainer_id = ?, updated_at = datetime('now') WHERE id = ?", [trainerId, memberId]);
  res.json(clientRow(memberId, today()));
});

/** Lets a client go. A trainer can only let go of their own; an owner or
 * manager of anyone's. */
trainerRoutes.delete('/clients/:id', (req, res) => {
  const memberId = Number(req.params.id);
  const member = get('SELECT id, trainer_id FROM members WHERE id = ?', [memberId]);
  if (!member) throw notFound('Member not found');
  if (member.trainer_id !== req.user.id && !MANAGES_BILLING.includes(req.user.role)) {
    throw forbidden('This member is another trainer’s client');
  }
  run("UPDATE members SET trainer_id = NULL, updated_at = datetime('now') WHERE id = ?", [memberId]);
  res.json({ ok: true });
});

/**
 * Everything about one client a trainer checks between sets: how often they
 * come, what they trained, what they eat against their targets, their weight,
 * and anything medical — in one call, so the phone paints it at once.
 */
trainerRoutes.get('/clients/:id', (req, res) => {
  expireOverdueSubscriptions();
  autoCloseFinishedVisits();
  const now = today();
  const memberId = Number(req.params.id);
  const client = clientRow(memberId, now);
  if (!client) throw notFound('Member not found');

  const from14 = addDays(now, -13);
  const day = gymDateOf('check_in');
  const visitDays = new Set(
    all(`SELECT DISTINCT ${day} AS d FROM attendance WHERE member_id = ? AND ${day} >= ?`, [memberId, from14]).map((r) => r.d),
  );
  // A member with a GymVym account keeps their fitness history there
  // (src/personal.js); everything read from `history` comes from wherever it is.
  const from7 = addDays(now, -6);
  const history = withMemberData(memberId, (id) => ({
    workoutDays: all('SELECT DISTINCT log_date AS d FROM workout_logs WHERE member_id = ? AND log_date >= ?', [id, from14]).map((r) => r.d),
    logs: all(
      `SELECT l.id, l.workout_name, l.log_date, l.started_at, l.duration_seconds, l.total_sets, l.total_volume_kg,
              (SELECT COUNT(*) FROM workout_log_sets s WHERE s.log_id = l.id AND s.is_pr = 1) AS prs
       FROM workout_logs l WHERE l.member_id = ? ORDER BY l.log_date DESC, l.id DESC LIMIT 8`,
      [id],
    ),
    prs: all(
      'SELECT exercise_name, max_weight_kg, max_reps, est_1rm_kg, achieved_at FROM exercise_prs WHERE member_id = ? ORDER BY achieved_at DESC LIMIT 6',
      [id],
    ),
    weights: all('SELECT log_date, weight_kg FROM body_weight_logs WHERE member_id = ? ORDER BY log_date DESC LIMIT 12', [id]).reverse(),
    eaten: all(
      `SELECT d.log_date, COALESCE(SUM(e.calories), 0) AS calories, COALESCE(SUM(e.protein_g), 0) AS protein_g,
              COUNT(e.id) AS entries
       FROM diet_logs d LEFT JOIN diet_log_entries e ON e.diet_log_id = d.id
       WHERE d.member_id = ? AND d.log_date >= ? GROUP BY d.log_date`,
      [id, from7],
    ),
    targets: effectiveDietTargets(id),
  }));
  const workoutDays = new Set(history.workoutDays);
  const fortnight = Array.from({ length: 14 }, (_, i) => {
    const date = addDays(from14, i);
    return { date, visited: visitDays.has(date), trained: workoutDays.has(date) };
  });

  const { logs, prs, weights } = history;

  const workoutPlan = get(
    `SELECT a.plan_id, a.start_date, a.notes, wp.name, wp.days_per_week, wp.goal, wp.level, wp.is_template, u.name AS assigned_by_name
     FROM member_workout_assignments a JOIN workout_plans wp ON wp.id = a.plan_id
     LEFT JOIN users u ON u.id = a.assigned_by
     WHERE a.member_id = ? AND a.status = 'active'`,
    [memberId],
  );
  const dietPlan = get(
    `SELECT a.plan_id, a.start_date, dp.name, dp.target_calories, u.name AS assigned_by_name
     FROM member_diet_assignments a JOIN diet_plans dp ON dp.id = a.plan_id
     LEFT JOIN users u ON u.id = a.assigned_by
     WHERE a.member_id = ? AND a.status = 'active'`,
    [memberId],
  );

  // The last seven days of eating against whatever targets are in force.
  const eaten = new Map(history.eaten.map((r) => [r.log_date, r]));
  const { source: targetSource, targets } = history.targets;
  const dietWeek = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(from7, i);
    const row = eaten.get(date);
    return {
      date,
      logged: Boolean(row?.entries),
      calories: Math.round(row?.calories ?? 0),
      protein_g: Math.round(row?.protein_g ?? 0),
    };
  });

  const age = client.date_of_birth ? Math.floor(daysBetween(client.date_of_birth, now) / 365.25) : null;

  res.json({
    client: { ...client, age, is_mine: client.trainer_id === req.user.id },
    fortnight,
    logs,
    prs,
    weights,
    workout_plan: workoutPlan ?? null,
    diet_plan: dietPlan ?? null,
    diet: { source: targetSource, targets, week: dietWeek, logged_days: dietWeek.filter((d) => d.logged).length },
  });
});
