import { Router } from 'express';
import { requireMemberAuth } from '../auth.js';
import { config } from '../config.js';
import { conflict, HttpError, notFound, tooManyRequests } from '../errors.js';
import { baseUrlFor } from '../onlinePayments.js';
import { createLimiter } from '../rateLimit.js';
import {
  claimInvite,
  invitePreview,
  inviteBlock,
  inviteCodeFor,
  inviteLink,
  inviteMessage,
  memberReferrals,
  referralSettings,
  rewardLabel,
} from '../referrals.js';
import { sendTrialPass, trialQrSvg } from '../trialPasses.js';
import { parse } from '../validate.js';
import { whatsappReady } from '../whatsapp.js';

/**
 * GymVym member referrals over HTTP (the rules are src/referrals.js):
 *
 * - portalReferralRoutes, under /api/portal/referrals — the member's own
 *   invite link and the friends who claimed it.
 * - publicInviteRoutes, under /api/invite — the page a friend opens from the
 *   link. Public: the invite code in the URL names the member, and claiming
 *   it only ever issues a trial pass under the gym's normal trial rules.
 *
 * The desk's side (the reward settings, the referral list, marking credit
 * used) is in routes/trials.js beside the rest of the trials desk.
 */

const gymNameOf = (req) => req.tenant?.gym_name || req.tenant?.display_name || config.gymName || 'GymBook';
const currencyOf = (req) => {
  const code = req.tenant?.currency || 'INR';
  return code === 'INR' ? '₹' : `${code} `;
};

/* ── The member's side ───────────────────────────────────────────────── */

export const portalReferralRoutes = Router();
portalReferralRoutes.use(requireMemberAuth);

portalReferralRoutes.get('/', (req, res) => {
  const s = referralSettings();
  // An account without trials (a study hall, an institute) has no invites:
  // `available: false` and the app leaves the row out altogether.
  if (!s || !s.enabled) return res.json({ available: false });
  const block = inviteBlock(req.member);
  const reward = rewardLabel(s, { currency: currencyOf(req) });
  const base = {
    available: true,
    can_invite: !block,
    blocked_reason: block,
    reward,
    reward_type: s.reward_type,
    trial_days: s.trial_days,
    trial_visits: s.trial_visits,
    ...memberReferrals(req.member.id),
  };
  if (block) return res.json(base);
  const code = inviteCodeFor(req.member.id);
  const link = inviteLink(baseUrlFor(req), code);
  res.json({
    ...base,
    code,
    link,
    message: inviteMessage({ gymName: gymNameOf(req), firstName: req.member.first_name, link, trialDays: s.trial_days }),
  });
});

/* ── The friend's side ───────────────────────────────────────────────── */

export const publicInviteRoutes = Router();

// Generous for a person, tight for a script trying numbers: each claim
// files a lead and can use up a number's one trial.
const inviteLimiter = createLimiter({ maxAttempts: 30, windowMs: 10 * 60_000, lockoutMs: 15 * 60_000 });

publicInviteRoutes.use((req, _res, next) => {
  const gate = inviteLimiter.check(req.ip);
  if (gate.locked) {
    _res.set('Retry-After', String(gate.retryAfterSeconds));
    return next(tooManyRequests('Too many attempts — wait a few minutes and try again.'));
  }
  inviteLimiter.recordAttempt(req.ip);
  _res.set('Cache-Control', 'no-store');
  next();
});

publicInviteRoutes.get('/:code', (req, res) => {
  if (!referralSettings()) throw notFound('This invite link is not valid');
  res.json({ ...invitePreview(req.params.code), gym_name: gymNameOf(req) });
});

/**
 * A friend claiming the invite. On success: the pass, its QR to show at the
 * desk, and — when the gym's WhatsApp is linked — the same pass sent to
 * their number, so they have it even if they close the page. A refusal is a
 * 409 with a reason written for the friend.
 */
publicInviteRoutes.post('/:code/claim', async (req, res, next) => {
  try {
    if (!referralSettings()) throw notFound('This invite link is not valid');
    const body = parse(req.body ?? {}, {
      name: { type: 'string', required: true, min: 2, max: 100 },
      phone: { type: 'string', required: true, min: 6, max: 30 },
    });
    const result = claimInvite(req.params.code, { name: body.name, phone: body.phone });
    if (!result.ok) throw conflict(result.reason, { code: result.code });

    let sent = false;
    if (whatsappReady()) {
      try {
        sent = await sendTrialPass(result.pass.id, { gymName: gymNameOf(req), author: 'staff', userName: 'Member invite' });
      } catch (err) {
        // The pass is issued either way; it is on the screen in front of them.
        if (!(err instanceof HttpError)) console.error('[referrals] sending the pass failed:', err.message);
      }
    }
    const { pass } = result;
    res.status(201).json({
      gym_name: gymNameOf(req),
      name: result.lead.name,
      referrer_first_name: result.referrer.first_name,
      code: pass.code,
      payload: pass.payload,
      valid_from: pass.valid_from,
      valid_until: pass.valid_until,
      visits_allowed: pass.visits_allowed,
      svg: await trialQrSvg(pass.code),
      sent_on_whatsapp: Boolean(sent),
    });
  } catch (err) {
    next(err);
  }
});
