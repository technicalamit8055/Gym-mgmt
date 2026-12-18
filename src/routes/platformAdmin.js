import crypto from 'node:crypto';
import fs from 'node:fs';
import express, { Router } from 'express';
import { issuePlatformToken, readToken } from '../auth.js';
import { archiveTenantDatabase, listBackups, runBackup } from '../backup.js';
import { storageSummary } from '../recordingStorage.js';
import { config } from '../config.js';
import {
  activateDomain,
  addDomain,
  changeDomainHostname,
  deactivateDomain,
  findDomainById,
  listAllDomains,
  listDomainsForTenant,
  removeDomain,
  runDomainCheck,
  serializeDomain,
  setupInfo,
} from '../customDomains.js';
import {
  MAX_MEDIA_BYTES,
  MEDIA_MIMES,
  MUSCLE_MEDIA_MIMES,
  clearCatalogMedia,
  clearMuscleMedia,
  createCatalogExercise,
  deleteCatalogExercise,
  deleteCatalogExercises,
  importCatalog,
  listCatalog,
  listMuscleGroups,
  setCatalogMedia,
  setCatalogMediaFromUrl,
  setMuscleMedia,
  updateCatalogExercise,
} from '../exerciseCatalog.js';
import { EQUIPMENT_TYPES, MUSCLE_GROUPS } from '../fitness.js';
import {
  FOOD_CATEGORIES,
  bulkUpdateCatalog,
  createCatalogFood,
  deleteCatalogFood,
  importFoodCatalog,
  listCatalogReports,
  listFoodCatalog,
  resolveCatalogReports,
  updateCatalogFood,
} from '../foodCatalog.js';
import { all, closeDb, get, tenantStorage } from '../db.js';
import { platformDemandPriorities } from '../foodDemand.js';
import {
  clearNavBadge,
  clearNavBadgeImage,
  listNavBadges,
  NAV_BADGE_TABS,
  NAV_BADGE_TONES,
  setNavBadge,
  setNavBadgeImage,
} from '../navBadges.js';
import {
  BANNER_LINKS,
  COLLECTION_MODES,
  FULFILLMENT_STATUSES,
  MAX_STORE_IMAGE_BYTES,
  STORE_CATEGORIES,
  STORE_STATUSES,
  STORE_VERTICALS,
  storeCategoriesFor,
  storeSettings,
  addProductImage,
  addonTiers,
  clearBannerImage,
  commissionBalances,
  createBadge,
  createBanner,
  createStoreProduct,
  deleteBadge,
  deleteBanner,
  deleteProductImage,
  deleteStoreProduct,
  emptyPlatformRevenue,
  listBadges,
  listBanners,
  makeProductImagePrimary,
  setBadgeImage,
  setBannerImage,
  updateBadge,
  updateBanner,
  listStoreOrders,
  listStoreProducts,
  monetizationSettings,
  monetizationSummary,
  platformRevenueByTenant,
  recordPayout,
  updateMonetizationSettings,
  updateStoreOrder,
  updateStoreProduct,
} from '../monetization.js';
import {
  USER_FILTERS,
  USER_SORTS,
  accountDetail,
  deleteAccount,
  disconnectAccountGym,
  issueTemporaryPassword,
  listAccounts,
  setAccountBlocked,
  signOutAccount,
  updateAccount,
} from '../personalAdmin.js';
import { lookupStoreBarcode } from '../productBarcode.js';
import { isRazorpayOrdersConfigured } from '../razorpay.js';
import {
  adjustSubscription as adjustReceptionistSubscription,
  billingSettings as receptionistBillingSettings,
  listReceptionistAccounts,
  receptionistSummary,
  recentReceptionistPayments,
  recordManualPayment as recordManualReceptionistPayment,
  updateBillingSettings as updateReceptionistBillingSettings,
} from '../coaching/receptionistBilling.js';
import {
  createSeller,
  deleteSeller,
  listSellers,
  recordSellerPayout,
  resetSellerPassword,
  sellerGymOptions,
  updateSeller,
} from '../sellers.js';
import { badRequest, conflict, forbidden, notFound, tooManyRequests, unauthorized } from '../errors.js';
import { issuePasswordReset } from '../passwordReset.js';
import { createLimiter } from '../rateLimit.js';
import { s3Configured } from '../s3.js';
import { tenantPlatformUrl, tenantUrl } from '../tenant.js';
import { BUSINESS_TYPES, verticalFor } from '../verticals.js';
import {
  deleteTenant,
  expireOverdueTrials,
  findTenantBySlug,
  listDevicesForTenant,
  listTenants,
  setTenantBusinessType,
  setTenantAiEnabled,
  setTenantMemberAppAfterLapse,
  setTenantStatus,
  setTenantTrialEnd,
  tenantDbPath,
  updateTenantProfile,
  withoutLogoBytes,
} from '../tenants.js';
import { parse, startOfMonth, today } from '../validate.js';
import { getWhatsAppStatus, hasStoredCredentials } from '../whatsapp.js';

export const platformAdminRoutes = Router();

/**
 * The console exists only when BOTH credentials are configured.
 *
 * The failure mode this guards against is the obvious one: an unset password
 * must never be read as "no password needed". Every route below re-checks
 * this rather than relying on the mount being skipped, so there is no ordering
 * in which the console can come up unguarded.
 */
export function isPlatformAdminConfigured() {
  return Boolean(config.platformAdminEmail && config.platformAdminPassword);
}

/** Constant-time comparison over fixed-length digests, so neither the length
 * nor the content of the configured credentials leaks through timing. */
function matches(supplied, expected) {
  const a = crypto.createHash('sha256').update(String(supplied)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

const loginLimiter = createLimiter({
  maxAttempts: config.loginMaxAttempts,
  windowMs: config.loginWindowMs,
  lockoutMs: config.loginLockoutMs,
});

platformAdminRoutes.post('/login', (req, res) => {
  if (!isPlatformAdminConfigured()) {
    throw notFound('The operator console is not enabled on this deployment');
  }

  const gate = loginLimiter.check(req.ip);
  if (gate.locked) {
    res.set('Retry-After', String(gate.retryAfterSeconds));
    throw tooManyRequests('Too many failed attempts. Try again later.');
  }
  loginLimiter.recordAttempt(req.ip);

  const body = parse(req.body, {
    email: { type: 'email', required: true },
    password: { type: 'string', required: true },
  });

  // Both comparisons always run — short-circuiting on a wrong email would make
  // "is this address the operator's?" measurable.
  const emailOk = matches(body.email, config.platformAdminEmail);
  const passwordOk = matches(body.password, config.platformAdminPassword);
  if (!emailOk || !passwordOk) throw unauthorized('Those credentials did not work');

  loginLimiter.recordSuccess(req.ip);
  res.json({ token: issuePlatformToken(config.platformAdminEmail), email: config.platformAdminEmail });
});

function requirePlatformAdmin(req, _res, next) {
  if (!isPlatformAdminConfigured()) return next(notFound('The operator console is not enabled on this deployment'));

  const header = req.get('authorization') || '';
  const claims = readToken(header.startsWith('Bearer ') ? header.slice(7) : header);
  if (!claims) return next(unauthorized('Your session has expired, please sign in again'));
  // A gym's own admin token has no scope and must not reach the console, no
  // matter how privileged that admin is inside their own gym.
  if (claims.scope !== 'platform') return next(forbidden('This area is limited to platform operators'));
  if (claims.email !== config.platformAdminEmail) {
    // The configured operator changed since this token was issued.
    return next(unauthorized('Your session has expired, please sign in again'));
  }

  req.platformAdmin = { email: claims.email };
  return next();
}

platformAdminRoutes.use(requirePlatformAdmin);

/**
 * Runs `fn` against one gym's own database.
 *
 * The timezone goes into the store because money and joining dates are
 * gym-local calendar facts: without it, `today()` inside would answer in the
 * server's zone and a gym in IST would see its early-morning takings land in
 * the wrong month.
 */
function inTenant(tenant, fn) {
  const slug = typeof tenant === 'string' ? tenant : tenant.slug;
  const timezone = typeof tenant === 'string' ? undefined : tenant.timezone || undefined;
  const businessType = typeof tenant === 'string' ? 'gym' : tenant.business_type || 'gym';
  return tenantStorage.run({ slug, dbFile: tenantDbPath(slug), timezone, businessType }, fn);
}

/** Cheap per-gym numbers for the console list. Opening a gym's DB to count
 * rows is why this is opt-in (`?stats=1`): every gym touched leaves a cached
 * SQLite handle open, which is fine for a page you load on purpose and not
 * something to do on every poll. */
function tenantStats(tenant) {
  try {
    return inTenant(tenant, () => {
      const monthStart = startOfMonth(today());
      return {
        members: get("SELECT COUNT(*) AS n FROM members WHERE status = 'active'").n,
        members_total: get('SELECT COUNT(*) AS n FROM members').n,
        staff: get('SELECT COUNT(*) AS n FROM users WHERE active = 1').n,
        visits_30d: get("SELECT COUNT(*) AS n FROM attendance WHERE check_in >= datetime('now', '-30 days')").n,
        new_members_month: get('SELECT COUNT(*) AS n FROM members WHERE joined_on >= ?', [monthStart]).n,
        revenue_month: get('SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE paid_on >= ?', [monthStart]).n,
        revenue_total: get('SELECT COALESCE(SUM(amount), 0) AS n FROM payments').n,
        last_visit_at: get('SELECT MAX(check_in) AS t FROM attendance').t ?? null,
      };
    });
  } catch {
    // A registry row whose DB file is missing or unreadable should show up in
    // the list as a problem to look at, not take the whole page down.
    return null;
  }
}

/**
 * The deeper per-gym picture behind a single row — who runs it, what it sells,
 * and whether its integrations are actually live.
 */
function tenantDetail(tenant) {
  try {
    return inTenant(tenant, () => ({
      staff: all('SELECT id, name, email, role, active, created_at FROM users ORDER BY id'),
      plans: all('SELECT name, price, duration_days, active FROM plans ORDER BY id LIMIT 20'),
      recent_payments: all(
        `SELECT pay.amount, pay.method, pay.paid_on, m.first_name, m.last_name
           FROM payments pay
           JOIN members m ON m.id = pay.member_id
          ORDER BY pay.paid_on DESC, pay.id DESC
          LIMIT 8`,
      ),
    }));
  } catch {
    return null;
  }
}

/**
 * Whether this gym's WhatsApp is linked — deliberately without the pairing QR.
 *
 * The QR *is* the credential: anyone who scans it links their own phone to the
 * gym's number and can message its members as the gym. The operator has no
 * reason to hold that, so only the state crosses this boundary.
 */
function whatsappSummary(slug) {
  const status = getWhatsAppStatus(slug);
  return {
    state: status.state,
    connected: status.connected,
    error: status.error ?? null,
    has_credentials: hasStoredCredentials(slug),
  };
}

platformAdminRoutes.get('/tenants', (req, res) => {
  // resolveTenant only sweeps lapsed trials when a request resolves to a real
  // gym, and console requests never do — so without this the list would keep
  // showing 'trial' for gyms whose trial ran out days ago.
  expireOverdueTrials();

  const withStats = req.query.stats === '1' || req.query.stats === 'true';
  const businessTypeFilter = req.query.business_type ? String(req.query.business_type) : null;
  // One query for every gym's domains rather than one per row.
  const domainsBySlug = new Map();
  for (const domain of listAllDomains()) {
    if (!domainsBySlug.has(domain.tenant_slug)) domainsBySlug.set(domain.tenant_slug, []);
    domainsBySlug.get(domain.tenant_slug).push({ id: domain.id, hostname: domain.hostname, status: domain.status });
  }
  const revenueBySlug = platformRevenueByTenant();
  const items = listTenants()
    .filter((tenant) => !businessTypeFilter || (tenant.business_type || 'gym') === businessTypeFilter)
    .map((tenant) => ({
      slug: tenant.slug,
      gym_name: tenant.gym_name ?? tenant.display_name,
      business_type: tenant.business_type || 'gym',
      currency: tenant.currency,
      timezone: tenant.timezone ?? null,
      status: tenant.status,
      trial_ends_on: tenant.trial_ends_on ?? null,
      created_at: tenant.created_at,
      suspended_at: tenant.suspended_at ?? null,
      suspended_reason: tenant.suspended_reason ?? null,
      razorpay_subscription_id: tenant.razorpay_subscription_id ?? null,
      member_app_after_lapse: Boolean(tenant.member_app_after_lapse),
      ai_enabled: tenant.ai_enabled !== 0,
      platform_revenue: revenueBySlug.get(tenant.slug) ?? emptyPlatformRevenue(),
      custom_domains: domainsBySlug.get(tenant.slug) ?? [],
      stats: withStats ? tenantStats(tenant) : undefined,
    }));
  res.json({ items, total: items.length });
});

/**
 * Platform growth, straight off the registry.
 *
 * Deliberately touches no gym's database: `/tenants?stats=1` already opens
 * every one of them and carries per-gym revenue back, so the console rolls the
 * money up from rows it has already been given rather than paying for a second
 * pass over every SQLite file on the deployment.
 */
platformAdminRoutes.get('/analytics', (_req, res) => {
  expireOverdueTrials();
  const tenants = listTenants();

  // Last 12 months, pre-seeded so a month nobody signed up in reads as a zero
  // rather than dropping out of the series and distorting its shape.
  const months = new Map();
  const now = new Date();
  for (let back = 11; back >= 0; back -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    months.set(d.toISOString().slice(0, 7), 0);
  }
  for (const tenant of tenants) {
    const key = String(tenant.created_at || '').slice(0, 7);
    if (months.has(key)) months.set(key, months.get(key) + 1);
  }

  const byStatus = {};
  for (const tenant of tenants) byStatus[tenant.status] = (byStatus[tenant.status] || 0) + 1;

  res.json({
    total: tenants.length,
    by_status: byStatus,
    signups_by_month: [...months].map(([month, count]) => ({ month, count })),
  });
});

platformAdminRoutes.get('/tenants/:slug', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');
  res.json({
    // Without this the logo BLOB would be serialised into the response as a
    // byte-per-array-entry JSON object — megabytes of noise nobody reads.
    tenant: withoutLogoBytes(tenant),
    stats: tenantStats(tenant),
    platform_revenue: platformRevenueByTenant().get(tenant.slug) ?? emptyPlatformRevenue(),
    detail: tenantDetail(tenant),
    devices: listDevicesForTenant(tenant.slug),
    whatsapp: whatsappSummary(tenant.slug),
    url: tenantUrl(req, tenant.slug),
    platform_url: tenantPlatformUrl(req, tenant.slug),
    domains: listDomainsForTenant(tenant.slug).map(serializeDomain),
    domain_setup: setupInfo(),
  });
});

/**
 * Edits a gym's identity on its owner's behalf — the support case where
 * someone typed their gym's name wrong at signup, or moved cities and needs
 * their timezone corrected.
 *
 * Billing status is not reachable here; that has its own route, so a rename
 * can never silently change what a gym is paying.
 */
platformAdminRoutes.patch('/tenants/:slug', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  const body = parse(req.body, {
    gym_name: { type: 'string', min: 2, max: 120 },
    currency: { type: 'string', min: 1, max: 8 },
    timezone: { type: 'string', max: 64 },
    // Colour is operator-only: the owner's own PATCH does not accept it.
    theme: { type: 'enum', values: verticalFor(tenant.business_type).themes },
  });

  if (body.timezone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: body.timezone });
    } catch {
      throw badRequest('Some fields need attention', { timezone: 'is not a recognised timezone' });
    }
  }

  const updated = updateTenantProfile(tenant.slug, {
    theme: body.theme,
    gymName: body.gym_name,
    currency: body.currency ? body.currency.toUpperCase() : undefined,
    timezone: body.timezone,
  });
  console.warn(`[platform] gym "${tenant.slug}" profile edited by ${req.platformAdmin.email}`);
  res.json({ tenant: withoutLogoBytes(updated) });
});

/**
 * Permanently deletes a gym: its registry row, its devices and its database.
 *
 * The only irreversible thing this console can do, so it is guarded three ways
 * — the gym must already be cancelled (so a live gym cannot be destroyed by a
 * misclick), the caller must echo its slug back, and a verified snapshot is
 * written first and the delete abandoned if that snapshot cannot be taken.
 */
platformAdminRoutes.delete('/tenants/:slug', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  if (tenant.status !== 'cancelled') {
    throw badRequest('Only a cancelled gym can be deleted — set its status to Cancelled first', {
      status: `is "${tenant.status}"`,
    });
  }
  if (String(req.body?.confirm_slug ?? '') !== tenant.slug) {
    throw badRequest('Type the gym’s address exactly to confirm', { confirm_slug: 'does not match' });
  }

  const dbFile = tenantDbPath(tenant.slug);

  let archive;
  try {
    archive = archiveTenantDatabase(tenant.slug, dbFile);
  } catch (err) {
    throw conflict(`Refusing to delete: could not archive this gym first (${err.message})`);
  }

  // Close before unlinking. An open handle would keep writing its WAL back out
  // after the delete, and on Windows the unlink simply fails.
  closeDb(dbFile);
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(`${dbFile}${suffix}`, { force: true });
    } catch (err) {
      console.error(`[platform] could not remove ${dbFile}${suffix}: ${err.message}`);
    }
  }

  deleteTenant(tenant.slug);
  console.warn(
    `[platform] gym "${tenant.slug}" DELETED by ${req.platformAdmin.email}; archived to ${archive.file ?? 'nothing (no database file)'}`,
  );

  res.json({
    ok: true,
    slug: tenant.slug,
    archived_to: archive.file ?? null,
    archived_rows: archive.rows ?? null,
  });
});

/* ── GymVym users ────────────────────────────────────────────────────── */

/*
 * The people with a GymVym account of their own (src/personal.js), managed
 * apart from any gym: a gym's members are its own business and stay on its
 * desk. See src/personalAdmin.js for what each action does.
 */

const accountId = (req) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) throw notFound('No GymVym account with that id');
  return id;
};

platformAdminRoutes.get('/users', (req, res) => {
  const filter = USER_FILTERS.includes(req.query.filter) ? req.query.filter : 'all';
  const sort = USER_SORTS.includes(req.query.sort) ? req.query.sort : 'newest';
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : '';
  res.json(listAccounts({ q, filter, sort, offset: req.query.offset }));
});

platformAdminRoutes.get('/users/:id', (req, res) => {
  res.json(accountDetail(accountId(req)));
});

platformAdminRoutes.patch('/users/:id', (req, res) => {
  const id = accountId(req);
  const body = parse(req.body, {
    first_name: { type: 'string', min: 1, max: 60 },
    last_name: { type: 'string', max: 60 },
    email: { type: 'email' },
    phone: { type: 'string', max: 20 },
  });
  const account = updateAccount(id, body);
  console.warn(`[platform] GymVym account ${account.code} edited by ${req.platformAdmin.email}`);
  res.json({ account });
});

platformAdminRoutes.post('/users/:id/block', (req, res) => {
  const id = accountId(req);
  const body = parse(req.body, {
    blocked: { type: 'boolean', required: true },
    reason: { type: 'string', max: 300 },
  });
  const result = setAccountBlocked(id, body.blocked, body.reason);
  console.warn(`[platform] GymVym account #${id} ${body.blocked ? 'BLOCKED' : 'unblocked'} by ${req.platformAdmin.email}`);
  res.json(result);
});

platformAdminRoutes.post('/users/:id/sign-out', (req, res) => {
  const id = accountId(req);
  const signedOut = signOutAccount(id);
  console.warn(`[platform] GymVym account #${id} signed out of ${signedOut} device(s) by ${req.platformAdmin.email}`);
  res.json({ signed_out: signedOut });
});

/** A temporary password for the operator to pass on, shown once — the same
 * reasoning as a gym owner's reset link: the operator is already talking to
 * the person, and nothing is sent from here. */
platformAdminRoutes.post('/users/:id/password-reset', (req, res) => {
  const id = accountId(req);
  const result = issueTemporaryPassword(id);
  console.warn(`[platform] temporary password issued for GymVym account ${result.code} by ${req.platformAdmin.email}`);
  res.json(result);
});

platformAdminRoutes.delete('/users/:id/gyms/:slug', (req, res) => {
  const id = accountId(req);
  const result = disconnectAccountGym(id, String(req.params.slug));
  console.warn(`[platform] GymVym account #${id} disconnected from "${req.params.slug}" by ${req.platformAdmin.email}`);
  res.json(result);
});

platformAdminRoutes.delete('/users/:id', (req, res) => {
  const id = accountId(req);
  const result = deleteAccount(id, req.body?.confirm_code);
  console.warn(`[platform] GymVym account ${result.code} DELETED by ${req.platformAdmin.email}`);
  res.json({ ok: true, ...result });
});

/* ── Backups ─────────────────────────────────────────────────────────── */

/** One backup at a time per process: two concurrent VACUUM INTO runs would
 * race on the same destination folder and each report the other's files. */
let backupInFlight = false;

/** The disk class recordings are on, and which institutes use it (src/recordingStorage.js). */
platformAdminRoutes.get('/storage', (_req, res) => {
  res.json(storageSummary());
});

platformAdminRoutes.get('/backups', (_req, res) => {
  res.json({
    items: listBackups({ limit: 20 }),
    running: backupInFlight,
    offsite: s3Configured(),
    dir: config.backup.dir,
    interval_hours: config.backup.intervalHours,
    keep: config.backup.keep,
  });
});

platformAdminRoutes.post('/backups/run', async (req, res) => {
  if (backupInFlight) throw conflict('A backup is already running');
  backupInFlight = true;
  try {
    const summary = await runBackup({ quiet: true });
    console.warn(`[platform] manual backup ${summary.stamp} run by ${req.platformAdmin.email}`);
    res.json(summary);
  } finally {
    backupInFlight = false;
  }
});

/**
 * Issues a password reset link for a gym whose owner is locked out.
 *
 * The operator is the out-of-band authority here — they already control every
 * gym's status and billing from this console, so being able to hand back a
 * one-hour single-use link grants nothing they could not already do. The link
 * is returned to the operator to pass on, never emailed, because this app has
 * no mail transport.
 *
 * Available whatever the tenant's status: a suspended gym is exactly the case
 * where someone needs to get back in to pay.
 */
platformAdminRoutes.post('/tenants/:slug/password-reset', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  const body = parse(req.body, { email: { type: 'email' } });

  const issued = tenantStorage.run(
    {
      slug: tenant.slug,
      dbFile: tenantDbPath(tenant.slug),
      timezone: tenant.timezone || undefined,
      businessType: tenant.business_type || 'gym',
    },
    () => issuePasswordReset(body.email),
  );

  console.warn(
    `[platform] password reset issued for ${issued.email} at gym "${tenant.slug}" by ${req.platformAdmin.email}`,
  );

  res.json({
    slug: tenant.slug,
    email: issued.email,
    name: issued.name,
    expires_at: issued.expires_at,
    expires_in_minutes: issued.expires_in_minutes,
    // Both forms, because which one reaches this gym depends on whether the
    // deployment has wildcard DNS — see tenantUrl() in tenant.js.
    reset_path: `/g/${tenant.slug}/#/reset?token=${issued.token}`,
    url: `${tenantUrl(req, tenant.slug)}/#/reset?token=${issued.token}`,
  });
});

const STATUSES = ['trial', 'active', 'suspended', 'cancelled'];

platformAdminRoutes.post('/tenants/:slug/status', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  const body = parse(req.body, {
    status: { type: 'enum', values: STATUSES, required: true },
    reason: { type: 'string', max: 200 },
    trial_ends_on: { type: 'date' },
  });

  if (body.status === 'trial' && !body.trial_ends_on && !tenant.trial_ends_on) {
    throw badRequest('Some fields need attention', { trial_ends_on: 'is required to start a trial' });
  }

  setTenantStatus(tenant.slug, body.status, body.reason || `set to ${body.status} by operator`);
  if (body.trial_ends_on) setTenantTrialEnd(tenant.slug, body.trial_ends_on);

  res.json({ tenant: findTenantBySlug(tenant.slug) });
});

/**
 * Whether a gym's members keep their member app while the gym is suspended —
 * kept open for a gym whose members still buy from the store or pay for the
 * add-on, closed for one that brings nothing in. Settable whatever the current
 * status, so it can be decided before a trial runs out; it only takes effect
 * while the gym is suspended. Its own route for the same reason as status: a
 * profile edit should never change who can get in.
 */
platformAdminRoutes.post('/tenants/:slug/member-app', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  const body = parse(req.body, { allowed: { type: 'boolean', required: true } });

  const updated = setTenantMemberAppAfterLapse(tenant.slug, body.allowed);
  console.warn(
    `[platform] member app after lapse ${body.allowed ? 'allowed' : 'restricted'} for gym "${tenant.slug}" by ${req.platformAdmin.email}`,
  );
  res.json({ tenant: withoutLogoBytes(updated) });
});

/**
 * Turns every AI feature on or off for one gym — Ask Coach, the plan builder
 * and reviewer, voice admin, the WhatsApp receptionist, CoachBook's admissions
 * assistant and paper generator. For a gym abusing the model, one that has not
 * paid for it, or one that asked for it off. Overrides the owner's own Ask
 * Coach switch; takes effect on the gym's next request.
 */
platformAdminRoutes.post('/tenants/:slug/ai', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  const body = parse(req.body, { enabled: { type: 'boolean', required: true } });

  const updated = setTenantAiEnabled(tenant.slug, body.enabled);
  console.warn(`[platform] AI ${body.enabled ? 'enabled' : 'disabled'} for gym "${tenant.slug}" by ${req.platformAdmin.email}`);
  res.json({ tenant: withoutLogoBytes(updated) });
});

/**
 * The mis-selected-at-signup repair: an owner who picked "Gym" when they
 * meant "Library / study hall", or the other way round. Deliberately not
 * reachable from the owner's own settings page — the nav, the seeded
 * catalogue and the member-code prefix all follow from this, so changing it
 * mid-life is an operator support action, not a self-service setting.
 */
platformAdminRoutes.post('/tenants/:slug/business-type', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');

  const body = parse(req.body, {
    business_type: { type: 'enum', values: BUSINESS_TYPES, required: true },
  });

  res.json({ tenant: setTenantBusinessType(tenant.slug, body.business_type) });
});

/* ── Custom domains ────────────────────────────────────────────────────── */

/**
 * Every gym's own domains in one list, for spotting the ones stuck on DNS and
 * for support: the operator can connect a domain on a gym's behalf, re-run its
 * check, move it to a corrected hostname, force it live (say, for a gym whose
 * DNS host cannot publish TXT records — once you have confirmed ownership some
 * other way), take it out of routing, or disconnect it.
 */
platformAdminRoutes.get('/domains', (_req, res) => {
  const items = listAllDomains().map(serializeDomain);
  res.json({ ...setupInfo(), items, total: items.length });
});

platformAdminRoutes.post('/tenants/:slug/domains', (req, res) => {
  const tenant = findTenantBySlug(req.params.slug);
  if (!tenant) throw notFound('No gym with that address');
  const body = parse(req.body, { activate: { type: 'boolean' } });
  const domain = addDomain(tenant.slug, req.body?.hostname, { activate: Boolean(body.activate) });
  console.warn(
    `[platform] domain "${domain.hostname}" added to gym "${tenant.slug}"${body.activate ? ' (activated)' : ''} by ${req.platformAdmin.email}`,
  );
  res.status(201).json({ domain: serializeDomain(domain) });
});

function domainOr404(id) {
  const domain = findDomainById(Number(id));
  if (!domain) throw notFound('No such domain');
  return domain;
}

/** No cooldown here: the operator is debugging one domain, not mashing a button. */
platformAdminRoutes.post('/domains/:id/check', async (req, res) => {
  const { domain, result } = await runDomainCheck(domainOr404(req.params.id).id, { cooldownMs: 0 });
  res.json({ domain: serializeDomain(domain), result, throttled: false });
});

platformAdminRoutes.patch('/domains/:id', (req, res) => {
  let domain = domainOr404(req.params.id);
  const body = parse(req.body, {
    hostname: { type: 'string', max: 253 },
    status: { type: 'enum', values: ['active', 'pending'] },
  });

  // Hostname first: a moved domain drops back to pending, and an explicit
  // status in the same request then decides where it ends up.
  if (body.hostname) domain = changeDomainHostname(domain.id, body.hostname);
  if (body.status === 'active') domain = activateDomain(domain.id);
  if (body.status === 'pending') domain = deactivateDomain(domain.id);

  console.warn(
    `[platform] domain #${domain.id} "${domain.hostname}" (gym "${domain.tenant_slug}") now ${domain.status}, edited by ${req.platformAdmin.email}`,
  );
  res.json({ domain: serializeDomain(domain) });
});

platformAdminRoutes.delete('/domains/:id', (req, res) => {
  const domain = domainOr404(req.params.id);
  removeDomain(domain.id);
  console.warn(
    `[platform] domain "${domain.hostname}" disconnected from gym "${domain.tenant_slug}" by ${req.platformAdmin.email}`,
  );
  res.json({ ok: true });
});

/* ── Exercise catalogue ────────────────────────────────────────────────── */

/**
 * The platform-wide exercise library: every gym and member sees these, with
 * the demo image / GIF / clip uploaded here. See src/exerciseCatalog.js.
 */

platformAdminRoutes.get('/catalog/exercises', (req, res) => {
  const items = listCatalog({
    q: req.query.q ? String(req.query.q).trim() : undefined,
    muscle_group: req.query.muscle_group,
    equipment: req.query.equipment,
    withMedia: req.query.media,
  });
  res.json({
    items,
    total: items.length,
    muscle_groups: MUSCLE_GROUPS,
    equipment: EQUIPMENT_TYPES,
    media: { max_bytes: MAX_MEDIA_BYTES, mimes: MEDIA_MIMES },
  });
});

platformAdminRoutes.post('/catalog/exercises', (req, res) => {
  res.status(201).json(createCatalogExercise(req.body));
});

/** Bulk create-or-update by name. The sheet is parsed in the browser; this
 * takes plain rows, capped so a runaway paste cannot hold the event loop. */
platformAdminRoutes.post('/catalog/import', (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  if (!rows) throw badRequest('Send the rows as an array', { rows: 'is required' });
  if (rows.length > 1000) throw badRequest('Import at most 1000 exercises at a time', { rows: 'at most 1000' });
  res.json(importCatalog(rows));
});

platformAdminRoutes.post('/catalog/exercises/bulk-delete', (req, res) => {
  const result = deleteCatalogExercises(req.body?.ids);
  console.warn(`[platform] ${result.deleted} catalogue exercise(s) deleted in bulk by ${req.platformAdmin.email}`);
  res.json(result);
});

platformAdminRoutes.patch('/catalog/exercises/:id', (req, res) => {
  res.json(updateCatalogExercise(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/catalog/exercises/:id', (req, res) => {
  deleteCatalogExercise(Number(req.params.id));
  res.json({ ok: true });
});

/**
 * The upload is the raw file, not JSON-wrapped base64: a GIF of several
 * megabytes would otherwise cost a third more on the wire and blow through the
 * JSON body limit. The format is read from the bytes themselves (see
 * sniffMedia), so the Content-Type the browser sends only has to be present.
 */
platformAdminRoutes.put(
  '/catalog/exercises/:id/media',
  express.raw({ type: () => true, limit: MAX_MEDIA_BYTES }),
  (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw badRequest('Send the file as the request body');
    res.json(setCatalogMedia(Number(req.params.id), req.body));
  },
);

/** The same, from a link (e.g. a CDN's .mp4): the server downloads it and
 * stores the copy, so the demo never depends on the link staying up. */
platformAdminRoutes.post('/catalog/exercises/:id/media-url', async (req, res) => {
  res.json(await setCatalogMediaFromUrl(Number(req.params.id), req.body?.url));
});

platformAdminRoutes.delete('/catalog/exercises/:id/media', (req, res) => {
  res.json(clearCatalogMedia(Number(req.params.id)));
});

/** The muscle group pictures behind the member's "Muscle Group" filter —
 * one highlighted-body image per group, uploaded the same raw way. */
platformAdminRoutes.get('/catalog/muscles', (req, res) => {
  res.json({ items: listMuscleGroups(), media: { max_bytes: MAX_MEDIA_BYTES, mimes: MUSCLE_MEDIA_MIMES } });
});

platformAdminRoutes.put(
  '/catalog/muscles/:group/media',
  express.raw({ type: () => true, limit: MAX_MEDIA_BYTES }),
  (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw badRequest('Send the file as the request body');
    res.json(setMuscleMedia(req.params.group, req.body));
  },
);

platformAdminRoutes.delete('/catalog/muscles/:group/media', (req, res) => {
  res.json(clearMuscleMedia(req.params.group));
});

/* ── Food catalogue ────────────────────────────────────────────────────── */

/**
 * The platform-wide food database: every gym's library is a synced copy, and
 * the blue tick set here is what members see. See src/foodCatalog.js.
 */

platformAdminRoutes.get('/catalog/foods', (req, res) => {
  res.json({
    ...listFoodCatalog({
      q: req.query.q ? String(req.query.q).trim() : undefined,
      category: req.query.category,
      verified: req.query.verified,
      flagged: req.query.flagged,
      reported: req.query.reported,
    }),
    categories: FOOD_CATEGORIES,
  });
});

/** Reports gyms' members and staff filed on catalogue foods ("the calories
 * look wrong"), newest first. ?status=open (default), resolved, dismissed, all. */
platformAdminRoutes.get('/catalog/foods/reports', (req, res) => {
  res.json({ items: listCatalogReports({ status: req.query.status ? String(req.query.status) : 'open' }) });
});

/** Close one report, or every open one on a food: { status, catalog_id }. */
platformAdminRoutes.patch('/catalog/foods/reports/:id', (req, res) => {
  res.json(resolveCatalogReports({ id: Number(req.params.id), status: String(req.body?.status ?? '') }));
});

platformAdminRoutes.post('/catalog/foods/:id/reports/resolve', (req, res) => {
  res.json(resolveCatalogReports({ catalogId: Number(req.params.id), status: String(req.body?.status ?? 'resolved') }));
});

platformAdminRoutes.post('/catalog/foods', (req, res) => {
  res.status(201).json(createCatalogFood(req.body));
});

/** Bulk create-or-update by name. CSV and JSON are both parsed in the
 * browser; this takes plain rows. */
platformAdminRoutes.post('/catalog/foods/import', (req, res) => {
  res.json(importFoodCatalog(req.body?.rows, { verified: req.body?.verified === true }));
});

platformAdminRoutes.post('/catalog/foods/bulk', (req, res) => {
  res.json(bulkUpdateCatalog({ ids: req.body?.ids, action: req.body?.action }));
});

platformAdminRoutes.patch('/catalog/foods/:id', (req, res) => {
  res.json(updateCatalogFood(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/catalog/foods/:id', (req, res) => {
  deleteCatalogFood(Number(req.params.id));
  res.json({ ok: true });
});

/* ── Store & monetization ──────────────────────────────────────────────── */

/**
 * The platform's own revenue switches: whether the member store is open, how
 * the Diet & Workout add-on is paid for, the gym's cut of each, and the one
 * supplement catalogue every gym's members shop from. See src/monetization.js.
 */

function monetizationState() {
  const settings = monetizationSettings();
  return {
    settings,
    // Each store's switch, cut and promises under the same names — the gym
    // store's and the coaching store's (src/monetization.js).
    stores: Object.fromEntries(STORE_VERTICALS.map((v) => [v, storeSettings(v, settings)])),
    addon_tiers: addonTiers(settings),
    razorpay_configured: isRazorpayOrdersConfigured(),
    summary: monetizationSummary(),
    options: {
      store_statuses: STORE_STATUSES,
      collection_modes: COLLECTION_MODES,
      categories: STORE_CATEGORIES,
      categories_by_store: Object.fromEntries(STORE_VERTICALS.map((v) => [v, storeCategoriesFor(v)])),
      verticals: STORE_VERTICALS,
      fulfillment_statuses: FULFILLMENT_STATUSES,
      banner_links: BANNER_LINKS,
    },
  };
}

/** `?vertical=gym|coaching` narrows a store list to one store. */
const storeQuery = (req) => (STORE_VERTICALS.includes(req.query.vertical) ? req.query.vertical : undefined);

platformAdminRoutes.get('/monetization', (_req, res) => {
  res.json(monetizationState());
});

platformAdminRoutes.put('/monetization', (req, res) => {
  updateMonetizationSettings(req.body);
  res.json(monetizationState());
});

/* ── The AI receptionist: what institutes and gyms pay ────────────────── */

/** Usage numbers from each account's own database: whether the assistant
 * is switched on, and its replies, captured leads and bookings (demos for
 * an institute, free trials for a gym) over 30 days — what the operator
 * weighs a renewal or a custom price against. */
function receptionistUsage(slug) {
  try {
    const tenant = findTenantBySlug(slug);
    const coaching = tenant.business_type === 'coaching';
    return inTenant(tenant, () => ({
      switched_on: Boolean(get(`SELECT ai_receptionist FROM ${coaching ? 'coaching_settings' : 'gym_receptionist_settings'} WHERE id = 1`)?.ai_receptionist),
      replies_30d: get("SELECT COUNT(*) AS n FROM wa_messages WHERE author = 'ai' AND created_at >= datetime('now', '-30 days')").n,
      leads_30d: coaching
        ? get("SELECT COUNT(*) AS n FROM student_inquiries WHERE ai_captured = 1 AND created_at >= datetime('now', '-30 days')").n
        : get("SELECT COUNT(*) AS n FROM gym_leads WHERE ai_captured = 1 AND created_at >= datetime('now', '-30 days')").n,
      demos_30d: coaching
        ? get("SELECT COUNT(*) AS n FROM student_inquiries WHERE ai_captured = 1 AND demo_slot_id IS NOT NULL AND updated_at >= datetime('now', '-30 days')").n
        : get("SELECT COUNT(*) AS n FROM trial_passes WHERE issued_by = 'ai' AND created_at >= datetime('now', '-30 days')").n,
    }));
  } catch {
    return null;
  }
}

function receptionistState() {
  return {
    settings: receptionistBillingSettings(),
    summary: receptionistSummary(),
    institutes: listReceptionistAccounts().map((row) => ({ ...row, usage: receptionistUsage(row.slug) })),
    payments: recentReceptionistPayments(),
    razorpay_configured: isRazorpayOrdersConfigured(),
  };
}

platformAdminRoutes.get('/receptionist', (_req, res) => {
  res.json(receptionistState());
});

platformAdminRoutes.put('/receptionist/settings', (req, res) => {
  updateReceptionistBillingSettings(req.body);
  console.warn(`[platform] AI receptionist pricing changed by ${req.platformAdmin.email}`);
  res.json(receptionistState());
});

/** A UPI/cash/bank payment taken outside the app, or months given free. */
platformAdminRoutes.post('/receptionist/:slug/payments', (req, res) => {
  recordManualReceptionistPayment(req.params.slug, req.body, { by: req.platformAdmin.email });
  console.warn(`[platform] AI receptionist payment recorded for "${req.params.slug}" by ${req.platformAdmin.email}`);
  res.status(201).json(receptionistState());
});

/** One institute's own price, a longer trial, or ending its access. */
platformAdminRoutes.patch('/receptionist/:slug', (req, res) => {
  adjustReceptionistSubscription(req.params.slug, req.body);
  console.warn(`[platform] AI receptionist plan for "${req.params.slug}" adjusted by ${req.platformAdmin.email}`);
  res.json(receptionistState());
});

/* ── Member app menu badges ────────────────────────────────────────────── */

/** "Offer" on the Store tab, "New" on Diet — see src/navBadges.js. */
function navBadgeState() {
  return { items: listNavBadges(), tabs: NAV_BADGE_TABS, tones: NAV_BADGE_TONES };
}

platformAdminRoutes.get('/nav-badges', (_req, res) => {
  res.json(navBadgeState());
});

platformAdminRoutes.put('/nav-badges/:tab', (req, res) => {
  setNavBadge(String(req.params.tab), req.body);
  res.json(navBadgeState());
});

platformAdminRoutes.delete('/nav-badges/:tab', (req, res) => {
  clearNavBadge(String(req.params.tab));
  res.json(navBadgeState());
});

// The sticker goes up as the raw file; the console shrinks it first.
platformAdminRoutes.put('/nav-badges/:tab/image', express.raw({ type: () => true, limit: MAX_STORE_IMAGE_BYTES }), (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw badRequest('Send the image as the request body');
  setNavBadgeImage(String(req.params.tab), req.body);
  res.json(navBadgeState());
});

platformAdminRoutes.delete('/nav-badges/:tab/image', (req, res) => {
  clearNavBadgeImage(String(req.params.tab));
  res.json(navBadgeState());
});

/** The central catalogue only — partner shops keep their own shelves. */
platformAdminRoutes.get('/store/products', (req, res) => {
  const vertical = storeQuery(req);
  const items = listStoreProducts({
    sellerId: Number.isInteger(Number(req.query.seller)) && Number(req.query.seller) > 0 ? Number(req.query.seller) : null,
    q: req.query.q ? String(req.query.q).trim() : undefined,
    category: req.query.category ? String(req.query.category) : undefined,
    vertical,
  });
  res.json({ items, total: items.length, categories: vertical ? storeCategoriesFor(vertical) : STORE_CATEGORIES });
});

/** A scanned pack: the central catalogue's own product, or details to start
 * a new one from (src/productBarcode.js) — a book's from its ISBN when the
 * scan is for the coaching store. */
platformAdminRoutes.get('/store/barcode/:code', async (req, res) => {
  res.json(await lookupStoreBarcode(req.params.code, { sellerId: null, vertical: storeQuery(req) ?? 'gym' }));
});

platformAdminRoutes.post('/store/products', (req, res) => {
  res.status(201).json(createStoreProduct(req.body));
});

platformAdminRoutes.patch('/store/products/:id', (req, res) => {
  res.json(updateStoreProduct(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/store/products/:id', (req, res) => {
  res.json(deleteStoreProduct(Number(req.params.id)));
});

/** Product photos go up as the raw file, like exercise demos; the console
 * shrinks them in the browser first. */
const rawImage = express.raw({ type: () => true, limit: MAX_STORE_IMAGE_BYTES });

platformAdminRoutes.post('/store/products/:id/images', rawImage, (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw badRequest('Send the image as the request body');
  res.status(201).json(addProductImage(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/store/products/:id/images/:imageId', (req, res) => {
  res.json(deleteProductImage(Number(req.params.id), Number(req.params.imageId)));
});

platformAdminRoutes.post('/store/products/:id/images/:imageId/primary', (req, res) => {
  res.json(makeProductImagePrimary(Number(req.params.id), Number(req.params.imageId)));
});

platformAdminRoutes.get('/store/banners', (req, res) => {
  res.json({ items: listBanners({ vertical: storeQuery(req) }) });
});

platformAdminRoutes.post('/store/banners', (req, res) => {
  res.status(201).json(createBanner(req.body));
});

platformAdminRoutes.patch('/store/banners/:id', (req, res) => {
  res.json(updateBanner(Number(req.params.id), req.body));
});

platformAdminRoutes.put('/store/banners/:id/image', rawImage, (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw badRequest('Send the image as the request body');
  res.json(setBannerImage(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/store/banners/:id/image', (req, res) => {
  res.json(clearBannerImage(Number(req.params.id)));
});

platformAdminRoutes.delete('/store/banners/:id', (req, res) => {
  res.json(deleteBanner(Number(req.params.id)));
});

/** Quality badges: the library products pick from, each with its icon. */
platformAdminRoutes.get('/store/badges', (_req, res) => {
  res.json({ items: listBadges() });
});

platformAdminRoutes.post('/store/badges', (req, res) => {
  res.status(201).json(createBadge(req.body));
});

platformAdminRoutes.patch('/store/badges/:id', (req, res) => {
  res.json(updateBadge(Number(req.params.id), req.body));
});

platformAdminRoutes.put('/store/badges/:id/image', rawImage, (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw badRequest('Send the image as the request body');
  res.json(setBadgeImage(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/store/badges/:id', (req, res) => {
  res.json(deleteBadge(Number(req.params.id)));
});

platformAdminRoutes.get('/store/orders', (req, res) => {
  const items = listStoreOrders({
    status: req.query.status ? String(req.query.status) : undefined,
    tenantSlug: req.query.tenant ? String(req.query.tenant) : undefined,
    vertical: storeQuery(req),
  });
  res.json({ items, total: items.length });
});

platformAdminRoutes.patch('/store/orders/:id', (req, res) => {
  res.json(updateStoreOrder(Number(req.params.id), req.body));
});

/** What to onboard next: packs and searches members across every gym track
 * that no shelf sells yet (src/foodDemand.js). `?refresh=1` re-reads every
 * gym now instead of using copies up to an hour old. */
platformAdminRoutes.get('/store/demand', (req, res) => {
  res.json(platformDemandPriorities({ force: req.query.refresh === '1' }));
});

/* ── Partner shops ─────────────────────────────────────────────────────── */

/** Supplement shops that sell to their area's gyms from their own panel —
 * see src/sellers.js. */
platformAdminRoutes.get('/sellers', (_req, res) => {
  const settings = monetizationSettings();
  res.json({
    items: listSellers(),
    gyms: sellerGymOptions(),
    gym_commission_pct: settings.store_commission_pct,
    // The default cut a new shop's tenants get, per store it can sell in.
    gym_commission_pct_by_store: Object.fromEntries(STORE_VERTICALS.map((v) => [v, storeSettings(v, settings).store_commission_pct])),
  });
});

platformAdminRoutes.post('/sellers', (req, res) => {
  res.status(201).json(createSeller(req.body));
});

platformAdminRoutes.patch('/sellers/:id', (req, res) => {
  res.json(updateSeller(Number(req.params.id), req.body));
});

platformAdminRoutes.delete('/sellers/:id', (req, res) => {
  res.json(deleteSeller(Number(req.params.id)));
});

platformAdminRoutes.post('/sellers/:id/reset-password', (req, res) => {
  res.json(resetSellerPassword(Number(req.params.id)));
});

platformAdminRoutes.post('/sellers/:id/payout', (req, res) => {
  res.json(recordSellerPayout(Number(req.params.id), req.body));
});

platformAdminRoutes.get('/commissions', (_req, res) => {
  res.json({ items: commissionBalances() });
});

/** Settles a gym's payable balance once the bank transfer has gone out. */
platformAdminRoutes.post('/commissions/:slug/payout', (req, res) => {
  res.json(recordPayout(req.params.slug, req.body));
});
