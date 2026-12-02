import { Router } from 'express';
import { MANAGES_BILLING, requireAuth, requirePermission, requireRole, userCan } from '../auth.js';
import { config } from '../config.js';
import { all, get, run, tx } from '../db.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { expireOverdueSubscriptions } from '../maintenance.js';
import { sellMembership } from '../memberships.js';
import { releaseSeat } from '../seats.js';
import { addDays, parse, today, toInt } from '../validate.js';
import { moduleEnabled } from '../verticals.js';
import { freezeMessage, getWhatsAppStatus, sendWhatsAppMessage } from '../whatsapp.js';

import { sendAutoReceiptIfEnabled } from './payments.js';

export const subscriptionRoutes = Router();
subscriptionRoutes.use(requireAuth);

const SUB_SELECT = `
  SELECT s.*, p.name AS plan_name, p.duration_days,
         m.code AS member_code, m.first_name, m.last_name, m.email, m.phone,
         sess.name AS session_name,
         COALESCE(pay.total, 0) AS paid,
         (s.price - s.discount + s.addon_total) - COALESCE(pay.total, 0) AS due
  FROM subscriptions s
  JOIN plans p ON p.id = s.plan_id
  JOIN members m ON m.id = s.member_id
  LEFT JOIN sessions sess ON sess.id = s.session_id
  LEFT JOIN (SELECT subscription_id, SUM(amount) AS total FROM payments GROUP BY subscription_id) pay
    ON pay.subscription_id = s.id
`;

const withoutTakings = (row) => ({ ...row, price: null, discount: null, addon_total: null, paid: null });

subscriptionRoutes.get('/', (req, res) => {
  expireOverdueSubscriptions();
  const where = [];
  const params = [];

  if (req.query.member_id) {
    where.push('s.member_id = ?');
    params.push(Number(req.query.member_id));
  }
  if (req.query.status) {
    where.push('s.status = ?');
    params.push(String(req.query.status));
  }
  if (req.query.expiring_in) {
    where.push("s.status = 'active' AND s.end_date <= date('now', ?)");
    params.push(`+${toInt(req.query.expiring_in, 7)} day`);
  }
  if (req.query.due === 'true') {
    where.push('(s.price - s.discount + s.addon_total) - COALESCE(pay.total, 0) > 0');
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(toInt(req.query.limit, 50), 500);
  const items = all(`${SUB_SELECT} ${clause} ORDER BY s.end_date DESC, s.id DESC LIMIT ?`, [...params, limit]);
  // Summed across the gym, price and paid are its takings, so without finance
  // they are left out. `due` stays: the desk tells a member what they owe.
  // Collecting for one member (fees + member_id) still needs the full figures.
  const seesMoney = userCan(req.user, 'finance') || (userCan(req.user, 'fees') && req.query.member_id);
  res.json({ items: seesMoney ? items : items.map(withoutTakings) });
});

subscriptionRoutes.post('/', requirePermission('fees'), (req, res) => {
  const body = parse(req.body, {
    member_id: { type: 'int', required: true },
    plan_id: { type: 'int', required: true },
    start_date: { type: 'date' },
    discount: { type: 'number', min: 0, default: 0 },
    note: { type: 'string', max: 300 },
    payment_amount: { type: 'number', min: 0 },
    payment_method: { type: 'enum', values: ['cash', 'card', 'upi', 'bank', 'online'], default: 'cash' },
    reference: { type: 'string', max: 80 },
    // Below this line: meaningful only once a shift is in play (a library
    // pass). A gym sale never sends these, and both stay null throughout.
    session_id: { type: 'int', min: 1 },
    seat_id: { type: 'int', min: 1 },
  });

  const { subscriptionId, paymentId } = sellMembership({
    memberId: body.member_id,
    planId: body.plan_id,
    startDate: body.start_date,
    discount: body.discount,
    note: body.note,
    sessionId: body.session_id ?? null,
    seatId: body.seat_id ?? null,
    payment: body.payment_amount > 0 ? { amount: body.payment_amount, method: body.payment_method, reference: body.reference } : null,
  });

  if (paymentId) {
    sendAutoReceiptIfEnabled(paymentId, req).catch((err) =>
      console.error('[whatsapp] auto-receipt for membership failed:', err.message),
    );
  }

  res.status(201).json(get(`${SUB_SELECT} WHERE s.id = ?`, [subscriptionId]));
});

subscriptionRoutes.post('/:id/freeze', requireRole(...MANAGES_BILLING), (req, res) => {
  const sub = loadSubscription(req.params.id);
  if (sub.status !== 'active') throw badRequest('Only an active membership can be frozen');
  run("UPDATE subscriptions SET status = 'frozen', frozen_on = ? WHERE id = ?", [today(), sub.id]);
  run("UPDATE members SET status = 'frozen', updated_at = datetime('now') WHERE id = ?", [sub.member_id]);

  const updated = get(`${SUB_SELECT} WHERE s.id = ?`, [sub.id]);
  sendAutoFreezeNoticeIfEnabled(updated, req).catch((err) =>
    console.error('[whatsapp] auto-freeze notice failed:', err.message),
  );
  res.json(updated);
});

/** Fire-and-forget WhatsApp notice for a freshly frozen membership — mirrors
 * sendAutoReceiptIfEnabled so the member hears it from the gym, not just
 * finds out at the door next time their card doesn't work. */
async function sendAutoFreezeNoticeIfEnabled(sub, req) {
  try {
    const member = get('SELECT phone FROM members WHERE id = ?', [sub.member_id]);
    if (!member?.phone) return;

    const settings = get('SELECT auto_freeze, freeze_template FROM whatsapp_settings WHERE id = 1');
    if (settings?.auto_freeze && getWhatsAppStatus().connected) {
      const gymName = req?.tenant?.gym_name || config.gymName || 'GymBook';
      await sendWhatsAppMessage({
        phone: member.phone,
        message: freezeMessage(sub, { gymName, template: settings.freeze_template }),
        type: 'freeze',
        memberId: sub.member_id,
      });
    }
  } catch (err) {
    console.error('[whatsapp] could not send freeze notice:', err.message);
  }
}

subscriptionRoutes.post('/:id/resume', requireRole(...MANAGES_BILLING), (req, res) => {
  const sub = loadSubscription(req.params.id);
  if (sub.status !== 'frozen') throw badRequest('Only a frozen membership can be resumed');

  // Give back the days the membership sat frozen.
  const frozenDays = sub.frozen_on
    ? Math.max(
        Math.round((Date.parse(`${today()}T00:00:00Z`) - Date.parse(`${sub.frozen_on}T00:00:00Z`)) / 86_400_000),
        0,
      )
    : 0;

  const newEndDate = addDays(sub.end_date, frozenDays);

  // One transaction: a resume that credited the subscription's end_date but
  // failed to move the seat with it would leave the seat map showing a desk
  // as free that the student just paid to keep.
  tx(() => {
    run("UPDATE subscriptions SET status = 'active', frozen_on = NULL, end_date = ? WHERE id = ?", [newEndDate, sub.id]);
    run("UPDATE members SET status = 'active', updated_at = datetime('now') WHERE id = ?", [sub.member_id]);
    if (moduleEnabled('seats')) {
      run("UPDATE seat_allocations SET end_date = ? WHERE subscription_id = ? AND status = 'active'", [
        newEndDate,
        sub.id,
      ]);
    }
    if (moduleEnabled('lockers')) {
      run("UPDATE locker_allocations SET end_date = ? WHERE subscription_id = ? AND status = 'active'", [
        newEndDate,
        sub.id,
      ]);
    }
  });

  res.json({ ...get(`${SUB_SELECT} WHERE s.id = ?`, [sub.id]), days_credited: frozenDays });
});

/**
 * Moves a running membership's dates by hand — a comp, a correction, a deal
 * struck at the desk. Price and payments are left alone: changing the dates
 * is not a re-sale.
 *
 * The only guard is overlap with the member's other live memberships in the
 * same shift (a queued renewal, usually), which is the same rule a sale obeys.
 * An end date in the past is allowed and simply expires the membership on the
 * next sweep.
 */
subscriptionRoutes.patch('/:id/dates', requireRole(...MANAGES_BILLING), (req, res) => {
  const sub = loadSubscription(req.params.id);
  if (sub.status !== 'active' && sub.status !== 'frozen') {
    throw badRequest('Only an active or frozen membership can have its dates changed');
  }
  const body = parse(req.body, {
    start_date: { type: 'date', required: true },
    end_date: { type: 'date', required: true },
  });
  if (body.end_date < body.start_date) {
    throw badRequest('End date cannot be before the start date', { end_date: 'must be on or after the start date' });
  }

  const clash = get(
    `SELECT start_date, end_date FROM subscriptions
     WHERE member_id = ? AND id != ? AND status IN ('active', 'frozen') AND session_id IS ?
       AND start_date <= ? AND end_date >= ?
     ORDER BY start_date LIMIT 1`,
    [sub.member_id, sub.id, sub.session_id, body.end_date, body.start_date],
  );
  if (clash) {
    throw conflict(`Those dates overlap another membership (${clash.start_date} to ${clash.end_date})`);
  }

  tx(() => {
    run('UPDATE subscriptions SET start_date = ?, end_date = ? WHERE id = ?', [body.start_date, body.end_date, sub.id]);
    // Seat and locker ride on the membership, as in /resume.
    if (moduleEnabled('seats')) {
      run("UPDATE seat_allocations SET start_date = ?, end_date = ? WHERE subscription_id = ? AND status = 'active'", [
        body.start_date,
        body.end_date,
        sub.id,
      ]);
    }
    if (moduleEnabled('lockers')) {
      run("UPDATE locker_allocations SET end_date = ? WHERE subscription_id = ? AND status = 'active'", [
        body.end_date,
        sub.id,
      ]);
    }
  });
  expireOverdueSubscriptions();

  res.json(get(`${SUB_SELECT} WHERE s.id = ?`, [sub.id]));
});

subscriptionRoutes.post('/:id/cancel', requireRole(...MANAGES_BILLING), (req, res) => {
  const sub = loadSubscription(req.params.id);
  if (sub.status === 'cancelled') throw badRequest('This membership is already cancelled');
  tx(() => {
    run("UPDATE subscriptions SET status = 'cancelled' WHERE id = ?", [sub.id]);
    if (moduleEnabled('seats')) {
      const allocation = get("SELECT id FROM seat_allocations WHERE subscription_id = ? AND status = 'active'", [sub.id]);
      if (allocation) releaseSeat(allocation.id, { reason: 'cancelled' });
    }
    if (moduleEnabled('lockers')) {
      run(
        "UPDATE locker_allocations SET status = 'released', released_on = ?, released_reason = 'cancelled' WHERE subscription_id = ? AND status = 'active'",
        [today(), sub.id],
      );
    }
  });
  res.json(get(`${SUB_SELECT} WHERE s.id = ?`, [sub.id]));
});

function loadSubscription(rawId) {
  const sub = get('SELECT * FROM subscriptions WHERE id = ?', [Number(rawId)]);
  if (!sub) throw notFound('Membership not found');
  return sub;
}
