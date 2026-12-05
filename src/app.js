import path from 'node:path';
import express from 'express';
import { config, ROOT } from './config.js';
import { siteEnabled, siteShellHtml } from './coaching/site.js';
import { hostnameOf, isPlatformHost, primaryDomainFor } from './customDomains.js';
import { HttpError } from './errors.js';
import { attendanceRoutes } from './routes/attendance.js';
import { authRoutes, staffRoutes } from './routes/auth.js';
import { bookingRoutes, classRoutes } from './routes/classes.js';
import { coachingRoutes } from './routes/coaching/index.js';
import { coachingPortalRoutes } from './routes/coaching/portal.js';
import { liveHlsRoutes, recordingHlsRoutes } from './routes/coaching/liveHls.js';
import { studioRoutes } from './routes/coaching/studio.js';
import { handleYoutubeCallback } from './routes/coaching/youtube.js';
import { handleTlsAsk } from './routes/customDomains.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { dietRoutes } from './routes/diets.js';
import { equipmentRoutes } from './routes/equipment.js';
import { equipmentPhotoRoutes, machineRoutes } from './routes/machines.js';
import { exerciseMediaRoutes } from './routes/exerciseMedia.js';
import { expenseRoutes } from './routes/expenses.js';
import { fitnessAddonRoutes } from './routes/fitnessAddons.js';
import { leaderboardAdminRoutes } from './routes/leaderboardAdmin.js';
import { legalRoutes } from './routes/legal.js';
import { lockerRoutes } from './routes/lockers.js';
import { marketingRoutes } from './routes/marketing.js';
import { memberRoutes } from './routes/members.js';
import { documentFileRoutes, memberDocumentRoutes } from './routes/memberDocuments.js';
import { mcpRoutes } from './routes/mcp.js';
import { memberPhotoRoutes } from './routes/memberPhotos.js';
import { announcementImageRoutes, notificationRoutes, portalNotificationRoutes } from './routes/notifications.js';
import { paymentRoutes } from './routes/payments.js';
import { onlinePaymentRoutes, portalPayRoutes, publicPayRoutes } from './routes/onlinePayments.js';
import { staffAlertRoutes } from './routes/staffAlerts.js';
import { planRoutes } from './routes/plans.js';
import { platformRoutes } from './routes/platform.js';
import { portalRoutes } from './routes/portal.js';
import { gymConnectRoutes } from './routes/gymConnect.js';
import { pwaRoutes } from './routes/pwa.js';
import { qrRoutes } from './routes/qr.js';
import { portalReferralRoutes, publicInviteRoutes } from './routes/referrals.js';
import { templateRoutes } from './routes/templates.js';
import { reportRoutes } from './routes/reports.js';
import { seatRoutes } from './routes/seats.js';
import { sellerRoutes } from './routes/seller.js';
import { sessionRoutes } from './routes/sessions.js';
import { siteRoutes } from './routes/site.js';
import { storeHubRoutes } from './routes/storeHub.js';
import { storeMediaRoutes } from './routes/storeMedia.js';
import { subscriptionRoutes } from './routes/subscriptions.js';
import { trialRoutes } from './routes/trials.js';
import { whatsappRoutes } from './routes/whatsapp.js';
import { workoutRoutes } from './routes/workouts.js';
import { trainerRoutes } from './routes/trainer.js';
import { biometricRoutes } from './routes/biometric.js';
import { handleRazorpayWebhook } from './routes/billing.js';
import { deviceAttendanceRoutes } from './routes/deviceAttendance.js';
import { deviceRoutes } from './routes/devices.js';
import { personalSpaceGate, requireActiveSubscription, resolveTenant } from './tenant.js';
import { startReceptionists } from './receptionists.js';
import { changelogEntries } from './changelog.js';

export function createApp() {
  // The WhatsApp receptionists (CoachBook's admissions assistant, GymBook's
  // front desk) listen on every tenant's socket; each ignores all but its own
  // vertical's accounts that have switched it on.
  startReceptionists();
  const app = express();
  app.disable('x-powered-by');
  // Opt-in (config.trustProxy, TRUST_PROXY env var): only correct once a real
  // reverse proxy is actually in front — otherwise a client's own
  // X-Forwarded-For would be trusted, spoofing req.ip and req.protocol.
  app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    if (req.secure) {
      // includeSubDomains only on the platform's own hostnames. On a gym's
      // root domain it would force HTTPS onto every other site that gym runs
      // under it — their WordPress on www, their mail webmail — for six months.
      const ownHost = isPlatformHost(hostnameOf(req.get('host')));
      res.set('Strict-Transport-Security', `max-age=15552000${ownHost ? '; includeSubDomains' : ''}`);
    }
    next();
  });

  // Ahead of everything else, the tenant resolver and the auth checks
  // included: a preflight carries no Authorization header, so it has to be
  // answered before anything that would refuse it for lacking one.
  const corsOrigins = new Set(config.corsOrigins);
  app.use((req, res, next) => {
    const origin = req.get('origin');
    // On every response, not only the CORS ones: an <img> fetches with no
    // Origin, and without Vary its cached copy (photos and logos are cached as
    // immutable) would answer the app's later CORS read and fail it.
    res.vary('Origin');
    if (!origin || !corsOrigins.has(origin)) return next();
    res.set('Access-Control-Allow-Origin', origin);
    // Receipts and exports name their download in Content-Disposition; the
    // app picks up a renewed session token from X-Renewed-Token.
    res.set('Access-Control-Expose-Headers', 'Content-Disposition, X-Renewed-Token');
    if (req.method !== 'OPTIONS') return next();
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
    res.set('Access-Control-Allow-Headers', req.get('access-control-request-headers') || 'Content-Type, Authorization');
    res.set('Access-Control-Max-Age', '600');
    return res.status(204).end();
  });

  // Razorpay signs the RAW request body, so this path needs the bytes before
  // express.json() below parses (and thereby consumes) them. Mounted before
  // resolveTenant too: Razorpay calls one fixed URL with no tenant subdomain
  // context — the handler resolves its own tenant via razorpay_subscription_id
  // and must not be subject to resolveTenant's unknown/cancelled-tenant response.
  app.post(
    '/api/platform/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '1mb' }),
    handleRazorpayWebhook,
  );

  // Fixed paths dictated by the fingerprint terminal's own firmware
  // convention — not tenant-subdomain-routed (see deviceAttendance.js for
  // why), so mounted here alongside the Razorpay webhook.
  app.use('/iclock', deviceAttendanceRoutes);

  app.use(express.json({ limit: '5mb' }));

  // Tenant-agnostic: uptime monitors and load balancers must get 200 even
  // against a Host header that doesn't resolve to any gym.
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // The product changelog (changelog.json, kept up to date by the git hook in
  // .githooks/) — the same for every gym, and public, so ahead of the tenant.
  app.get('/api/changelog', (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json({ entries: changelogEntries() });
  });

  // Asked by the TLS-terminating proxy, not a browser, before it requests a
  // certificate for a hostname it has never seen — so it cannot depend on
  // that hostname already resolving to a gym.
  app.get('/api/custom-domains/tls-check', handleTlsAsk);

  // Google sends every institute's YouTube sign-in back to this one address
  // (a registered redirect URI cannot vary by gym), so it finds its own
  // institute from the sign-in's state — see routes/coaching/youtube.js.
  app.get('/api/youtube/callback', handleYoutubeCallback);

  // GymVym for ChatGPT: the MCP endpoint and its OAuth sign-in live at fixed
  // platform-wide paths (ChatGPT is given one URL for every gym), and find
  // the member's gym from the gym code they type — see routes/mcp.js.
  app.use(mcpRoutes);

  // The privacy policy and account-deletion page Google Play links to: one
  // copy for every gym, on whichever address it is asked for.
  app.use(legalRoutes);

  app.use(resolveTenant);
  // A GymVym personal account's space answers the member app only.
  app.use(personalSpaceGate);

  // The installed-app manifest, named after whichever gym the address resolved
  // to. Outside /api so the subscription gate below never applies: a lapsed
  // gym's home-screen icon must still open the page that takes payment.
  app.use(pwaRoutes);

  // Signup, login, and billing must stay reachable even while a tenant is
  // suspended (lapsed trial/payment) — the gate below only applies past here.
  app.use('/api/platform', platformRoutes);
  app.use('/api/auth', authRoutes);

  // Ahead of the subscription gate, and with no requireAuth of its own: these
  // URLs are individually signed (src/photo.js), and a lapsed gym serving
  // broken avatars on the page that takes their payment helps nobody.
  app.use('/api/member-photos', memberPhotoRoutes);
  // Platform-wide exercise demos: not per-gym and nothing private, so it sits
  // out here with the other URLs an <img> has to be able to fetch.
  app.use('/api/exercise-media', exerciseMediaRoutes);
  // Photos on broken-equipment reports, by unguessable token, so the staff
  // push notification can show one (see src/floor.js).
  app.use('/api/equipment-photos', equipmentPhotoRoutes);
  // Store product photos and banners: platform-wide, public, like the above.
  app.use('/api/store-media', storeMediaRoutes);
  // The partner shops' own panel. A shop belongs to no gym, so no gym's
  // subscription can gate it; it has its own sign-in (routes/seller.js).
  app.use('/api/seller', sellerRoutes);
  // Same reasoning as member photos: an unauthenticated but signed URL, so an
  // <img>/<a> tag can fetch it, and reachable even for a lapsed gym.
  app.use('/api/document-files', documentFileRoutes);
  // A push notification's picture, fetched by the phone with no session; the
  // URL carries its own token (see routes/notifications.js).
  app.use('/api/announcement-images', announcementImageRoutes);

  // Scoped to /api, not the whole app: the gate must not reach express.static
  // and the SPA fallback below, or a gym whose trial lapsed would get a JSON
  // 402 for "/" and never be able to load the billing page that fixes it.
  app.use('/api', requireActiveSubscription);

  app.use('/api/staff', staffRoutes);
  app.use('/api/devices', deviceRoutes);
  app.use('/api/members', memberRoutes);
  // Member push subscriptions, preferences and the notification center — a
  // router of its own (see routes/notifications.js) under the portal's path.
  app.use('/api/portal/notifications', portalNotificationRoutes);
  // CoachBook's student & parent screens (timetable, attendance, tests,
  // notes, fees) — the same member sign-in, gated on the coaching modules.
  app.use('/api/portal/coaching', coachingPortalRoutes);
  // Paying a renewal, dues or a fee installment from the app (onlinePayments.js).
  app.use('/api/portal/pay', portalPayRoutes);
  app.use('/api/portal/machines', machineRoutes);
  // A member's invite link and the friends who claimed it (src/referrals.js).
  app.use('/api/portal/referrals', portalReferralRoutes);
  // A GymVym account linking, trialling at, joining or leaving a gym (src/gymConnect.js).
  app.use('/api/portal/gyms', gymConnectRoutes);
  app.use('/api/portal', portalRoutes);
  app.use('/api/notifications', notificationRoutes);
  // The staff app's bell: every role's own alerts inbox and alert settings.
  app.use('/api/staff-alerts', staffAlertRoutes);
  app.use('/api/plans', planRoutes);
  app.use('/api/subscriptions', subscriptionRoutes);
  app.use('/api/payments', paymentRoutes);
  // The desk's side of online payments: UPI settings and the "to confirm" queue.
  app.use('/api/online-payments', onlinePaymentRoutes);
  // A pay link from a WhatsApp reminder: the URL's token is the only credential.
  app.use('/api/pay', publicPayRoutes);
  // A member's invite link, opened by a friend: the code names the member,
  // and claiming it issues a trial pass under the gym's own trial rules.
  app.use('/api/invite', publicInviteRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/sessions', sessionRoutes);
  app.use('/api/biometric', biometricRoutes);
  app.use('/api/qr', qrRoutes);
  app.use('/api/templates', templateRoutes);
  app.use('/api/classes', classRoutes);
  app.use('/api/bookings', bookingRoutes);
  app.use('/api/equipment', equipmentRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/whatsapp', whatsappRoutes);
  // Leads, free trial passes and the WhatsApp front-desk assistant (GymBook).
  app.use('/api/trials', trialRoutes);
  // Gated inside each router itself (requireModule(...)), not here — see
  // verticals.js for why the mount list stays a plain map of paths to routers.
  app.use('/api/seats', seatRoutes);
  app.use('/api/lockers', lockerRoutes);
  app.use('/api/expenses', expenseRoutes);
  app.use('/api/member-documents', memberDocumentRoutes);
  app.use('/api/workouts', workoutRoutes);
  app.use('/api/diets', dietRoutes);
  // The trainer app's own reads: one trainer's clients and their day.
  app.use('/api/trainer', trainerRoutes);
  app.use('/api/fitness-addons', fitnessAddonRoutes);
  app.use('/api/leaderboard', leaderboardAdminRoutes);
  app.use('/api/store-hub', storeHubRoutes);
  // CoachBook: courses, batches, admissions, fees, attendance, timetable,
  // tests and study material — one mount, gated per module inside.
  app.use('/api/coaching', coachingRoutes);
  // The classroom smartboard's controller (the studio/ app), signed in with
  // its own device token rather than a person's — see coaching/studio.js.
  app.use('/api/studio', studioRoutes);
  // A private class's video, for students' players: a signed link, no sign-in.
  app.use('/api/live-hls', liveHlsRoutes);
  // A recorded lecture this server holds, the same way.
  app.use('/api/recording-hls', recordingHlsRoutes);
  // An institute's public website: its content and enquiry form, no sign-in.
  app.use('/api/site', siteRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'No such endpoint' });
  });

  // An institute with a published website gets its own name in index.html's
  // <title> and share tags (see siteShellHtml) — WhatsApp link previews and
  // search engines read those without running the page's JavaScript.
  app.get(['/', '/index.html'], (req, res, next) => {
    const tenant = req.tenant;
    if (tenant?.business_type !== 'coaching' || !['trial', 'active'].includes(tenant.status) || !siteEnabled()) {
      return next();
    }
    const domain = primaryDomainFor(tenant.slug);
    res.set('Cache-Control', 'no-cache');
    res.type('html').send(
      siteShellHtml(tenant, {
        origin: `${req.protocol}://${req.get('host')}`,
        canonical: domain ? `https://${domain}/` : null,
      }),
    );
  });

  // The platform's own marketing pages ("/" and "/library" on the root
  // domain), robots.txt and sitemap.xml — see src/marketing.js. Ahead of
  // express.static so "/" is the rewritten shell, not the bare index.html.
  app.use(marketingRoutes);

  app.use(
    express.static(path.join(ROOT, 'public'), {
      setHeaders(res, filePath) {
        // A cached service worker script is a stuck deployment: the browser
        // would keep re-registering the old one, and the new shell would never
        // install. Icons are the opposite — content-stable, so let them sit.
        if (path.basename(filePath) === 'sw.js') {
          res.set('Cache-Control', 'no-cache');
          res.set('Service-Worker-Allowed', '/');
        } else if (
          filePath.includes(`${path.sep}icons${path.sep}`) ||
          filePath.includes(`${path.sep}fonts${path.sep}`)
        ) {
          res.set('Cache-Control', 'public, max-age=604800');
        }
      },
    }),
  );
  app.get('*splat', (_req, res) => {
    res.sendFile(path.join(ROOT, 'public', 'index.html'));
  });

  // eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, details: err.details });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'That upload is too large' });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body is not valid JSON' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong on our side' });
  });

  return app;
}
