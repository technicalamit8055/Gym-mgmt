import { Router } from 'express';
import { requireAuth, requirePermission, requireRole, userCan } from '../auth.js';
import { config } from '../config.js';
import { all, get, run } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { parse, today, toInt } from '../validate.js';
import { generateReceiptPdf } from '../receiptPdf.js';
import { getWhatsAppStatus, receiptMessage, sendWhatsAppMessage } from '../whatsapp.js';
import { settleReferralFor } from '../referrals.js';

export const paymentRoutes = Router();
paymentRoutes.use(requireAuth);

const PAYMENT_SELECT = `
  SELECT pay.*, m.code AS member_code, m.first_name, m.last_name, m.phone,
         p.name AS plan_name, s.start_date, s.end_date, s.price, s.discount
  FROM payments pay
  JOIN members m ON m.id = pay.member_id
  LEFT JOIN subscriptions s ON s.id = pay.subscription_id
  LEFT JOIN plans p ON p.id = s.plan_id
`;

/** Collecting a fee or printing its receipt; the whole ledger needs finance. */
const handlesPayments = requirePermission('finance', 'fees');

paymentRoutes.get('/', handlesPayments, (req, res) => {
  // Without finance, only the payments of the one member being served — the
  // gym-wide ledger and its totals are what the owner keeps to themselves.
  if (!userCan(req.user, 'finance') && !req.query.member_id) {
    throw forbidden('Your account does not have access to revenue and collections. Ask the gym owner to turn it on.');
  }
  const where = [];
  const params = [];
  if (req.query.member_id) {
    where.push('pay.member_id = ?');
    params.push(Number(req.query.member_id));
  }
  if (req.query.method) {
    where.push('pay.method = ?');
    params.push(String(req.query.method));
  }
  if (req.query.from) {
    where.push('pay.paid_on >= ?');
    params.push(String(req.query.from));
  }
  if (req.query.to) {
    where.push('pay.paid_on <= ?');
    params.push(String(req.query.to));
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(toInt(req.query.limit, 50), 500);
  const items = all(`${PAYMENT_SELECT} ${clause} ORDER BY pay.paid_on DESC, pay.id DESC LIMIT ?`, [
    ...params,
    limit,
  ]);
  const totals = get(
    `SELECT COUNT(*) AS count, COALESCE(SUM(pay.amount), 0) AS amount FROM payments pay ${clause}`,
    params,
  );
  res.json({ items, totals });
});

paymentRoutes.post('/', requirePermission('fees'), (req, res) => {
  const body = parse(req.body, {
    member_id: { type: 'int', required: true },
    subscription_id: { type: 'int' },
    amount: { type: 'number', required: true, min: 0.01 },
    method: { type: 'enum', values: ['cash', 'card', 'upi', 'bank', 'online'], default: 'cash' },
    // Defaulted here rather than left to the column's own DEFAULT (date('now')),
    // which is UTC — a 5am cash payment at an IST gym would land on yesterday's
    // takings and never appear in "collected today".
    paid_on: { type: 'date', default: today() },
    reference: { type: 'string', max: 80 },
    note: { type: 'string', max: 300 },
  });

  if (!get('SELECT id FROM members WHERE id = ?', [body.member_id])) throw notFound('Member not found');
  if (body.subscription_id) {
    const sub = get('SELECT member_id FROM subscriptions WHERE id = ?', [body.subscription_id]);
    if (!sub) throw notFound('Membership not found');
    if (sub.member_id !== body.member_id) {
      throw badRequest('That membership belongs to a different member', { subscription_id: 'mismatch' });
    }
  }

  const columns = Object.keys(body).filter((k) => body[k] !== null);
  const info = run(
    `INSERT INTO payments (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    columns.map((c) => body[c]),
  );

  // A referred friend's first payment toward their membership earns the
  // member who invited them their reward (src/referrals.js).
  if (body.subscription_id) settleReferralFor(body.member_id);

  const paymentRecord = get(`${PAYMENT_SELECT} WHERE pay.id = ?`, [info.lastInsertRowid]);

  sendAutoReceiptIfEnabled(info.lastInsertRowid, req).catch((err) =>
    console.error('[whatsapp] auto-receipt failed:', err.message),
  );

  res.status(201).json(paymentRecord);
});

export async function sendAutoReceiptIfEnabled(paymentId, req, overrides = null) {
  if (!paymentId) return;
  try {
    const row = get(`${PAYMENT_SELECT} WHERE pay.id = ?`, [paymentId]);
    if (!row || !row.phone) return;
    const paymentRecord = overrides ? { ...row, ...overrides } : row;

    const settings = get('SELECT auto_receipt, send_pdf_receipt, receipt_template FROM whatsapp_settings WHERE id = 1');
    if (settings?.auto_receipt && getWhatsAppStatus().connected) {
      const gymName = req?.tenant?.gym_name || config.gymName || 'GymBook';
      let doc = null;
      if (settings.send_pdf_receipt !== 0) {
        try {
          const pdfBuffer = await generateReceiptPdf(paymentRecord, {
            gymName,
            logoBuffer: req?.tenant?.logo_bytes ? Buffer.from(req.tenant.logo_bytes) : null,
            currency: req?.tenant?.currency || 'INR',
          });
          const receiptNo = paymentRecord.id ? `PAY-${String(paymentRecord.id).padStart(5, '0')}` : '00000';
          doc = {
            buffer: pdfBuffer,
            fileName: `Receipt_${receiptNo}.pdf`,
            mimetype: 'application/pdf',
          };
        } catch (pdfErr) {
          console.error('[whatsapp] failed to generate PDF receipt:', pdfErr.message);
        }
      }
      await sendWhatsAppMessage({
        phone: paymentRecord.phone,
        message: receiptMessage(paymentRecord, {
          gymName,
          template: settings.receipt_template,
        }),
        document: doc,
        type: 'receipt',
        memberId: paymentRecord.member_id,
      });
    }
  } catch (err) {
    console.error('[whatsapp] could not send auto-receipt:', err.message);
  }
}

paymentRoutes.get('/:id/receipt', handlesPayments, (req, res) => {
  const payment = get(`${PAYMENT_SELECT} WHERE pay.id = ?`, [Number(req.params.id)]);
  if (!payment) throw notFound('Payment not found');
  res.json(payment);
});

/** The receipt as the gym's templated PDF — what "Download receipt" saves. */
paymentRoutes.get('/:id/receipt.pdf', handlesPayments, async (req, res) => {
  const payment = get(`${PAYMENT_SELECT} WHERE pay.id = ?`, [Number(req.params.id)]);
  if (!payment) throw notFound('Payment not found');
  const pdf = await generateReceiptPdf(payment, {
    gymName: req.tenant?.gym_name || config.gymName || 'GymBook',
    logoBuffer: req.tenant?.logo_bytes ? Buffer.from(req.tenant.logo_bytes) : null,
    currency: req.tenant?.currency || 'INR',
  });
  const receiptNo = `PAY-${String(payment.id).padStart(5, '0')}`;
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="Receipt_${receiptNo}${payment.member_code ? `-${payment.member_code}` : ''}.pdf"`);
  res.send(pdf);
});

paymentRoutes.delete('/:id', requireRole('admin'), (req, res) => {
  const info = run('DELETE FROM payments WHERE id = ?', [Number(req.params.id)]);
  if (!info.changes) throw notFound('Payment not found');
  res.json({ ok: true });
});
