import { Router } from 'express';
import { deviceNameOf, requireMemberAuth } from '../auth.js';
import { config } from '../config.js';
import { HttpError, badRequest, notFound, tooManyRequests } from '../errors.js';
import { bookTrial, gymMemberSession, gymStanding, joinGym, linkMembership, partnerGym, sendLinkCode, trialPassFor } from '../gymConnect.js';
import { accountGyms, accountTrials, disconnectGym, gymLinkOf, inPersonalSpace, isPersonalSpace } from '../personal.js';
import { createLimiter } from '../rateLimit.js';
import { parse, today } from '../validate.js';
import { findMemberByIdentifier } from './portal.js';

/**
 * A GymVym account's gyms (src/gymConnect.js): the finder's link / trial /
 * join actions on one gym, the gyms it is linked to, and leaving one.
 * Personal space only (/g/personal/api/portal/gyms): it is the account that
 * acts, entering each gym's database for the gym's part. The public preview
 * of a gym is the directory's (routes/directory.js).
 */
export const gymConnectRoutes = Router();

gymConnectRoutes.use((req, _res, next) => {
  if (!isPersonalSpace()) return next(notFound('Open this from your GymVym account'));
  next();
});
gymConnectRoutes.use(requireMemberAuth);

/** Wrong codes and passwords, per account and gym: the same budget as signing in. */
const proofLimiter = createLimiter({
  maxAttempts: config.loginMaxAttempts,
  windowMs: config.loginWindowMs,
  lockoutMs: config.loginLockoutMs,
});

/** Codes sent and trials booked, per account: each one messages a real
 * person or files a lead at a real gym. */
const sendLimiter = createLimiter({ maxAttempts: 10, windowMs: config.loginWindowMs, lockoutMs: config.loginLockoutMs });

function guard(limiter, key, res, message) {
  const gate = limiter.check(key);
  if (gate.locked) {
    res.set('Retry-After', String(gate.retryAfterSeconds));
    throw tooManyRequests(message);
  }
}

const sessionOptions = (req) => ({ userAgent: req.get('user-agent'), deviceName: deviceNameOf(req) });

/** How a stored link or trial reads in the account's list. */
function trialSummary(row, standing) {
  return {
    slug: row.tenant_slug,
    gym_name: standing.name ?? row.gym_name ?? row.tenant_slug,
    code: row.code,
    valid_from: row.valid_from,
    valid_until: row.valid_until,
  };
}

/** The account's gyms: linked ones, with where each stands now, and trial
 * passes still to use. A gym that has closed stays listed so it can be
 * removed; its history is in the account either way. */
gymConnectRoutes.get('/', (req, res) => {
  const accountId = req.member.id;
  const links = inPersonalSpace(() => accountGyms(accountId));
  const linkedSlugs = new Set(links.map((l) => l.tenant_slug));
  const gyms = links.map((link) => {
    const standing = gymStanding(link.tenant_slug);
    return {
      slug: link.tenant_slug,
      gym_name: standing.name ?? link.gym_name ?? link.tenant_slug,
      gym_code: standing.tenant?.gym_code ?? null,
      state: standing.state,
      linked_at: link.linked_at,
      last_used_at: link.last_used_at,
    };
  });
  const todayIso = today();
  const seen = new Set();
  const trials = inPersonalSpace(() => accountTrials(accountId))
    .filter((row) => row.valid_until >= todayIso && !linkedSlugs.has(row.tenant_slug))
    .filter((row) => (seen.has(row.tenant_slug) ? false : seen.add(row.tenant_slug)))
    .map((row) => {
      const standing = gymStanding(row.tenant_slug);
      return standing.state === 'closed' ? null : trialSummary(row, standing);
    })
    .filter(Boolean);
  res.json({ gyms, trials });
});

/** This account and one gym: linked (and as which member), and its trial pass. */
gymConnectRoutes.get('/:slug', async (req, res, next) => {
  try {
    const gym = partnerGym(req.params.slug);
    const link = inPersonalSpace(() => gymLinkOf(req.member.id, gym.slug));
    res.json({
      slug: gym.slug,
      linked: link ? { linked_at: link.linked_at } : null,
      trial: await trialPassFor(gym, req.member.id),
    });
  } catch (err) {
    next(err);
  }
});

/** Step one of linking by code: send it to the phone or email on the membership. */
gymConnectRoutes.post('/:slug/link/code', async (req, res, next) => {
  try {
    const gym = partnerGym(req.params.slug);
    const body = parse(req.body, { identifier: { type: 'string', required: true, min: 3, max: 60 } });
    const key = `code:${req.member.id}`;
    guard(sendLimiter, key, res, 'Too many codes asked for. Try again later.');
    sendLimiter.recordAttempt(key);
    res.json(await sendLinkCode(gym, body.identifier, findMemberByIdentifier));
  } catch (err) {
    next(err);
  }
});

/**
 * Links a membership at this gym to the account, on the code just sent or
 * that gym login's password, and answers with a session for it so the app
 * can open the gym signed in.
 */
gymConnectRoutes.post('/:slug/link', (req, res) => {
  const gym = partnerGym(req.params.slug);
  const body = parse(req.body, {
    identifier: { type: 'string', required: true, min: 3, max: 60 },
    code: { type: 'string', max: 12 },
    password: { type: 'string', max: 200 },
  });
  if (!body.code && !body.password) throw badRequest('Enter the code we sent, or your gym app password', { code: 'is required' });
  const key = `${gym.slug}:${req.member.id}`;
  guard(proofLimiter, key, res, 'Too many wrong attempts. Try again later.');
  let result;
  try {
    result = linkMembership(gym, req.member, body, findMemberByIdentifier);
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) proofLimiter.recordAttempt(key);
    throw err;
  }
  proofLimiter.recordSuccess(key);
  const session = gymMemberSession(gym, req.member, result.member.id, sessionOptions(req));
  res.status(result.already ? 200 : 201).json({ linked: true, already: result.already, moved: result.moved, gym: { slug: gym.slug, gym_name: gym.name }, ...session });
});

/** Opens a linked gym: a session for the account's member there. */
gymConnectRoutes.post('/:slug/session', (req, res) => {
  const gym = partnerGym(req.params.slug);
  const link = inPersonalSpace(() => gymLinkOf(req.member.id, gym.slug));
  if (!link) throw notFound(`This account is not linked to ${gym.name}`, { code: 'not_linked' });
  res.json({ gym: { slug: gym.slug, gym_name: gym.name }, ...gymMemberSession(gym, req.member, link.gym_member_id, sessionOptions(req)) });
});

/** Books a free trial pass at this gym; its QR comes back to show at the desk. */
gymConnectRoutes.post('/:slug/trial', async (req, res, next) => {
  try {
    const gym = partnerGym(req.params.slug);
    const body = parse(req.body ?? {}, { start_on: { type: 'string', max: 10 } });
    const key = `trial:${req.member.id}`;
    guard(sendLimiter, key, res, 'Too many bookings. Try again later.');
    sendLimiter.recordAttempt(key);
    const result = await bookTrial(gym, req.member, { startOn: body.start_on || null });
    res.status(result.created ? 201 : 200).json({ gym: { slug: gym.slug, gym_name: gym.name }, ...result });
  } catch (err) {
    next(err);
  }
});

/** Joins this gym on a plan: the new membership's pay sheet, and a session
 * for it so the app can carry on at the gym (its Pay tab tracks the claim). */
gymConnectRoutes.post('/:slug/join', async (req, res, next) => {
  try {
    const gym = partnerGym(req.params.slug);
    const body = parse(req.body, { plan_id: { type: 'int', required: true, min: 1 } });
    const { memberId, pay } = await joinGym(gym, req.member, { planId: body.plan_id });
    const session = gymMemberSession(gym, req.member, memberId, sessionOptions(req));
    res.status(201).json({ gym: { slug: gym.slug, gym_name: gym.name }, pay, ...session });
  } catch (err) {
    next(err);
  }
});

/**
 * Disconnects the account from a gym (src/personal.js disconnectGym). Works
 * for a gym that has lapsed, closed or been removed — the slug is then only
 * a row in the account to forget.
 */
gymConnectRoutes.delete('/:slug', (req, res) => {
  const slug = String(req.params.slug ?? '').toLowerCase();
  const link = inPersonalSpace(() => gymLinkOf(req.member.id, slug));
  if (!link) throw notFound('This account is not linked to that gym', { code: 'not_linked' });
  const result = disconnectGym({ accountId: req.member.id, slug, gymMemberId: link.gym_member_id });
  res.json({ disconnected: true, ...result });
});
