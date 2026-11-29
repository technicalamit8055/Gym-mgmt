import express, { Router } from 'express';
import { DELETION_FIELDS, deletionPageHtml, privacyPolicyHtml } from '../legalPages.js';
import { recordDeletionRequest } from '../memberDeletion.js';
import { createLimiter } from '../rateLimit.js';

/**
 * /privacy and /delete-account (src/legalPages.js): public, the same on every
 * address the server answers (the platform root, a gym's subdomain, its own
 * domain), so it is mounted ahead of the tenant resolver.
 */
export const legalRoutes = Router();

// A form anyone can post: a handful an hour from one address is plenty.
const requestLimiter = createLimiter({ maxAttempts: 5, windowMs: 60 * 60 * 1000, lockoutMs: 60 * 60 * 1000 });

const sendHtml = (res, html, status = 200) => {
  res.set('Cache-Control', 'no-cache');
  res.status(status).type('html').send(html);
};

legalRoutes.get(['/privacy', '/privacy-policy'], (_req, res) => sendHtml(res, privacyPolicyHtml()));

legalRoutes.get(['/delete-account', '/account-deletion'], (_req, res) => sendHtml(res, deletionPageHtml()));

legalRoutes.post('/delete-account', express.urlencoded({ extended: false, limit: '16kb' }), async (req, res) => {
  const values = {};
  for (const [name, f] of Object.entries(DELETION_FIELDS)) {
    values[name] = String(req.body?.[name] ?? '').trim().slice(0, f.max);
  }
  const missing = Object.entries(DELETION_FIELDS).find(([name, f]) => f.required && !values[name]);
  if (missing) return sendHtml(res, deletionPageHtml({ values, error: `Please fill in: ${missing[1].label}.` }), 400);

  const gate = requestLimiter.check(req.ip);
  if (gate.locked) {
    res.set('Retry-After', String(gate.retryAfterSeconds));
    return sendHtml(res, deletionPageHtml({ values, error: 'Too many requests from here. Please try again later.' }), 429);
  }
  requestLimiter.recordAttempt(req.ip);

  const done = await recordDeletionRequest(values);
  return sendHtml(res, deletionPageHtml({ done }));
});
