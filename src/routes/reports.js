import { Router } from 'express';
import { requireAuth, requirePermission, userCan } from '../auth.js';
import { gymDateOf, gymDatetimeOf } from '../clock.js';
import { all, get } from '../db.js';
import { badRequest, forbidden } from '../errors.js';
import { addDays, startOfMonth, today } from '../validate.js';

export const reportRoutes = Router();
reportRoutes.use(requireAuth);

function range(req, defaultDays = 30) {
  return {
    from: String(req.query.from || addDays(today(), -defaultDays)),
    to: String(req.query.to || today()),
  };
}

/** Takings, P&L and per-shift revenue are the owner's to share (src/auth.js). */
const finance = requirePermission('finance');

reportRoutes.get('/revenue', finance, (req, res) => {
  const { from, to } = range(req, 180);
  const bucket = req.query.group === 'day' ? '%Y-%m-%d' : '%Y-%m';

  res.json({
    from,
    to,
    series: all(
      `SELECT strftime('${bucket}', paid_on) AS period,
              SUM(amount) AS amount, COUNT(*) AS payments
       FROM payments WHERE paid_on BETWEEN ? AND ?
       GROUP BY period ORDER BY period`,
      [from, to],
    ),
    by_method: all(
      `SELECT method, SUM(amount) AS amount, COUNT(*) AS payments
       FROM payments WHERE paid_on BETWEEN ? AND ?
       GROUP BY method ORDER BY amount DESC`,
      [from, to],
    ),
    by_plan: all(
      `SELECT COALESCE(p.name, 'Unlinked') AS plan, SUM(pay.amount) AS amount
       FROM payments pay
       LEFT JOIN subscriptions s ON s.id = pay.subscription_id
       LEFT JOIN plans p ON p.id = s.plan_id
       WHERE pay.paid_on BETWEEN ? AND ?
       GROUP BY plan ORDER BY amount DESC`,
      [from, to],
    ),
    totals: get(
      'SELECT COALESCE(SUM(amount), 0) AS amount, COUNT(*) AS payments FROM payments WHERE paid_on BETWEEN ? AND ?',
      [from, to],
    ),
  });
});

reportRoutes.get('/attendance', (req, res) => {
  const { from, to } = range(req, 30);
  // check_in is a stored UTC instant, so every bucket it feeds — day, hour,
  // weekday — has to be read in the gym's wall clock. The hour histogram is
  // the one that made this obvious: under UTC an IST gym's 6am rush showed up
  // in the 00:00 bar, which is the exact opposite of useful for staffing.
  const day = gymDateOf('check_in');
  const localTs = gymDatetimeOf('check_in');

  res.json({
    from,
    to,
    per_day: all(
      `SELECT ${day} AS day, COUNT(*) AS visits, COUNT(DISTINCT member_id) AS unique_members
       FROM attendance WHERE ${day} BETWEEN ? AND ?
       GROUP BY day ORDER BY day`,
      [from, to],
    ),
    per_hour: all(
      `SELECT CAST(strftime('%H', ${localTs}) AS INTEGER) AS hour, COUNT(*) AS visits
       FROM attendance WHERE ${day} BETWEEN ? AND ?
       GROUP BY hour ORDER BY hour`,
      [from, to],
    ),
    per_weekday: all(
      `SELECT CAST(strftime('%w', ${localTs}) AS INTEGER) AS weekday, COUNT(*) AS visits
       FROM attendance WHERE ${day} BETWEEN ? AND ?
       GROUP BY weekday ORDER BY weekday`,
      [from, to],
    ),
    top_members: all(
      `SELECT m.id, m.code, m.first_name, m.last_name, COUNT(*) AS visits
       FROM attendance a JOIN members m ON m.id = a.member_id
       WHERE ${gymDateOf('a.check_in')} BETWEEN ? AND ?
       GROUP BY m.id ORDER BY visits DESC LIMIT 10`,
      [from, to],
    ),
    inactive_members: all(
      `SELECT m.id, m.code, m.first_name, m.last_name, MAX(a.check_in) AS last_visit
       FROM members m LEFT JOIN attendance a ON a.member_id = m.id
       WHERE m.status = 'active'
       GROUP BY m.id
       HAVING last_visit IS NULL OR ${gymDateOf('last_visit')} < ?
       ORDER BY last_visit LIMIT 20`,
      [addDays(today(), -14)],
    ),
  });
});

/**
 * Revenue by shift, and occupied-seats-per-day over the range — the two
 * numbers a hall owner actually wants that a gym has no equivalent of.
 * `daily` is capped at 400 days regardless of the requested range: it is
 * built with a recursive day-series CTE, and an unbounded one is the one way
 * a client-supplied from/to could turn this into an expensive query.
 */
reportRoutes.get('/occupancy', finance, (req, res) => {
  const { from, to: rawTo } = range(req, 30);
  const to = addDays(from, Math.min(400, Math.round((Date.parse(rawTo) - Date.parse(from)) / 86_400_000)));

  const byShift = all(
    `SELECT sess.id AS session_id, sess.name AS shift_name,
            COALESCE(SUM(pay.amount), 0) AS revenue
     FROM sessions sess
     LEFT JOIN subscriptions s ON s.session_id = sess.id
     LEFT JOIN payments pay ON pay.subscription_id = s.id AND pay.paid_on BETWEEN ? AND ?
     GROUP BY sess.id ORDER BY sess.sort_order, sess.start_time`,
    [from, to],
  );

  const daily = all(
    `WITH RECURSIVE days(d) AS (
       SELECT ?
       UNION ALL
       SELECT date(d, '+1 day') FROM days WHERE d < ?
     )
     SELECT days.d AS day, COUNT(sa.id) AS occupied
     FROM days
     LEFT JOIN seat_allocations sa ON sa.start_date <= days.d AND sa.end_date >= days.d
     GROUP BY days.d ORDER BY days.d`,
    [from, to],
  );

  res.json({ from, to, by_shift: byShift, daily });
});

/** Collected vs. spent over time, plus a per-category breakdown — the chart
 * expenses.js's own /summary condenses into today's single number. */
reportRoutes.get('/pnl', finance, (req, res) => {
  const { from, to } = range(req, 180);
  const bucket = req.query.group === 'day' ? '%Y-%m-%d' : '%Y-%m';

  const revenue = all(
    `SELECT strftime('${bucket}', paid_on) AS period, SUM(amount) AS amount
     FROM payments WHERE paid_on BETWEEN ? AND ? GROUP BY period ORDER BY period`,
    [from, to],
  );
  const spend = all(
    `SELECT strftime('${bucket}', spent_on) AS period, SUM(amount) AS amount
     FROM expenses WHERE spent_on BETWEEN ? AND ? GROUP BY period ORDER BY period`,
    [from, to],
  );
  const byCategory = all(
    `SELECT category, SUM(amount) AS amount FROM expenses WHERE spent_on BETWEEN ? AND ? GROUP BY category ORDER BY amount DESC`,
    [from, to],
  );

  const periods = [...new Set([...revenue.map((r) => r.period), ...spend.map((s) => s.period)])].sort();
  const series = periods.map((period) => {
    const collected = revenue.find((r) => r.period === period)?.amount || 0;
    const spent = spend.find((s) => s.period === period)?.amount || 0;
    return { period, collected, spent, net: collected - spent };
  });

  res.json({ from, to, series, by_category: byCategory });
});

reportRoutes.get('/growth', (req, res) => {
  // joined_on/start_date/end_date are already gym-local calendar dates; only
  // the window they are measured against needed rescuing from UTC.
  const since = startOfMonth(today(), 11);

  res.json({
    joins: all(
      `
      SELECT strftime('%Y-%m', joined_on) AS month, COUNT(*) AS members
      FROM members WHERE joined_on >= ?
      GROUP BY month ORDER BY month
    `,
      [since],
    ),
    renewals: all(
      `
      SELECT strftime('%Y-%m', start_date) AS month,
             COUNT(*) AS memberships,
             ${userCan(req.user, 'finance') ? 'SUM(price - discount + addon_total)' : 'NULL'} AS value
      FROM subscriptions
      WHERE status != 'cancelled' AND start_date >= ?
      GROUP BY month ORDER BY month
    `,
      [since],
    ),
    churn: all(
      `
      SELECT strftime('%Y-%m', end_date) AS month, COUNT(*) AS expired
      FROM subscriptions
      WHERE status = 'expired' AND end_date >= ?
        AND NOT EXISTS (
          SELECT 1 FROM subscriptions later
          WHERE later.member_id = subscriptions.member_id AND later.start_date > subscriptions.end_date
        )
      GROUP BY month ORDER BY month
    `,
      [since],
    ),
  });
});

/**
 * Built per request rather than once at module load: the attendance export has
 * to render check_in/check_out in the gym's own wall clock, and that offset is
 * only known once a request has resolved its tenant. A CSV of UTC timestamps
 * would have a 6am visit reading "00:30" to the gym owner opening it in Excel.
 */
const exportSpecs = () => ({
  members: {
    filename: 'members.csv',
    sql: `SELECT m.code, m.first_name, m.last_name, m.email, m.phone, m.gender, m.date_of_birth,
                 m.joined_on, m.status,
                 (SELECT p.name FROM subscriptions s JOIN plans p ON p.id = s.plan_id
                  WHERE s.member_id = m.id AND s.status = 'active'
                  ORDER BY s.end_date DESC LIMIT 1) AS current_plan,
                 (SELECT MAX(s.end_date) FROM subscriptions s
                  WHERE s.member_id = m.id AND s.status = 'active') AS membership_end
          FROM members m ORDER BY m.code`,
  },
  payments: {
    filename: 'payments.csv',
    sql: `SELECT pay.paid_on, m.code AS member_code, m.first_name, m.last_name,
                 pay.amount, pay.method, pay.reference, pay.note
          FROM payments pay JOIN members m ON m.id = pay.member_id
          ORDER BY pay.paid_on DESC`,
  },
  attendance: {
    filename: 'attendance.csv',
    sql: `SELECT ${gymDatetimeOf('a.check_in')} AS check_in,
                 ${gymDatetimeOf('a.check_out')} AS check_out,
                 m.code AS member_code, m.first_name, m.last_name, a.source
          FROM attendance a JOIN members m ON m.id = a.member_id
          ORDER BY a.check_in DESC`,
  },
  subscriptions: {
    filename: 'memberships.csv',
    sql: `SELECT m.code AS member_code, m.first_name, m.last_name, p.name AS plan,
                 s.start_date, s.end_date, s.price, s.discount, s.status
          FROM subscriptions s
          JOIN members m ON m.id = s.member_id
          JOIN plans p ON p.id = s.plan_id
          ORDER BY s.start_date DESC`,
  },
  seats: {
    filename: 'seats.csv',
    sql: `SELECT se.code, z.name AS zone, se.row_label, se.col_index, se.seat_type, se.status
          FROM seats se LEFT JOIN seat_zones z ON z.id = se.zone_id
          ORDER BY se.zone_id, se.row_label, se.col_index`,
  },
  lockers: {
    filename: 'lockers.csv',
    sql: `SELECT lk.code, z.name AS zone, lk.monthly_fee, lk.status
          FROM lockers lk LEFT JOIN seat_zones z ON z.id = lk.zone_id
          ORDER BY lk.zone_id, lk.code`,
  },
  expenses: {
    filename: 'expenses.csv',
    sql: `SELECT spent_on, category, amount, method, vendor, note FROM expenses ORDER BY spent_on DESC`,
  },
});

/** Exports that carry amounts collected, charged or spent. */
const FINANCE_EXPORTS = new Set(['payments', 'subscriptions', 'expenses']);

const csvCell = (value) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

reportRoutes.get('/export/:entity', (req, res) => {
  const specs = exportSpecs();
  const spec = specs[req.params.entity];
  if (!spec) throw badRequest(`Nothing to export for "${req.params.entity}"`, { entity: `try one of: ${Object.keys(specs).join(', ')}` });
  if (FINANCE_EXPORTS.has(req.params.entity) && !userCan(req.user, 'finance')) {
    throw forbidden('Your account does not have access to revenue and collections. Ask the gym owner to turn it on.');
  }

  const rows = all(spec.sql);
  const headers = rows.length ? Object.keys(rows[0]) : [];
  const csv = [headers.join(','), ...rows.map((row) => headers.map((h) => csvCell(row[h])).join(','))].join('\n');

  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${spec.filename}"`);
  res.send(`${csv}\n`);
});
