import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '..');

if (process.env.NODE_ENV !== 'test') {
  try {
    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(path.join(ROOT, '.env'));
    }
  } catch {
    // .env file is optional (loads PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD)
  }
}


function splitList(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export const config = {
  port: Number(process.env.PORT || 3000),
  dbFile: process.env.DB_FILE || path.join(ROOT, 'data', 'gym.db'),
  // A stable secret keeps sessions alive across restarts. Generated per-process
  // when unset, which is fine for local development.
  secret: process.env.AUTH_SECRET || 'dev-only-secret-change-me',
  // How long a device may go unused before it has to sign in again. Staff and
  // member tokens renew themselves while in use (see auth.js).
  tokenTtlSeconds: Number(process.env.TOKEN_TTL || 60 * 60 * 24 * 30),
  currency: process.env.CURRENCY || 'INR',
  gymName: process.env.GYM_NAME || 'GymBook',
  // Multi-tenant platform registry (which gyms exist) and where their
  // individual SQLite files live. Separate from dbFile, which stays the
  // single-tenant/dev fallback database.
  platformDbFile: process.env.PLATFORM_DB_FILE || path.join(ROOT, 'data', 'platform.db'),
  tenantsDir: process.env.TENANTS_DIR || path.join(ROOT, 'data', 'tenants'),
  // GymVym personal accounts (src/personal.js): one SQLite file holding every
  // member account that belongs to no gym, and the fitness history of gym
  // members who linked one. Beside the platform DB so it rides the same volume
  // and backups.
  personalDbFile:
    process.env.PERSONAL_DB_FILE ||
    path.join(path.dirname(path.resolve(process.env.PLATFORM_DB_FILE || path.join(ROOT, 'data', 'platform.db'))), 'personal.db'),
  personal: {
    // Diet & Workout tracking for someone with no gym: free for everyone when
    // PERSONAL_FITNESS_FREE=1, otherwise a free trial from sign-up and then the
    // platform's add-on (the operator's prices, paid online).
    fitnessFree: process.env.PERSONAL_FITNESS_FREE === '1',
    trialDays: Math.max(0, Number(process.env.PERSONAL_TRIAL_DAYS ?? 14) || 0),
  },
  // Exercise demos (images, GIFs, short clips) uploaded from the operator
  // console. Defaults to sit beside the platform DB so it rides the same volume
  // and backup story: /data/exercise-media on Fly, ./data/exercise-media locally.
  exerciseMediaDir:
    process.env.EXERCISE_MEDIA_DIR ||
    path.join(path.dirname(path.resolve(process.env.PLATFORM_DB_FILE || path.join(ROOT, 'data', 'platform.db'))), 'exercise-media'),
  // Store product photos and banners uploaded from the operator console, beside
  // the platform DB for the same reason as exercise media above.
  storeMediaDir:
    process.env.STORE_MEDIA_DIR ||
    path.join(path.dirname(path.resolve(process.env.PLATFORM_DB_FILE || path.join(ROOT, 'data', 'platform.db'))), 'store-media'),
  // Recordings of private classes this server carried (src/coaching/serverRecording.js),
  // one folder per institute. Beside the platform DB like the media above —
  // and the largest thing on it: about 0.8 GB per hour of class recorded.
  recordingsDir:
    process.env.RECORDINGS_DIR ||
    path.join(path.dirname(path.resolve(process.env.PLATFORM_DB_FILE || path.join(ROOT, 'data', 'platform.db'))), 'recordings'),
  // The disk recordings are on (src/recordingStorage.js): under warnPct free,
  // the operator is warned (console card, and a daily email where email is
  // set up); under stopPct — or under stopBytes, on a small disk — new
  // recordings stop, and one in progress stops where it is. Live classes go
  // on regardless.
  recordingDisk: {
    warnPct: Number(process.env.RECORDING_WARN_FREE_PCT || 20),
    stopPct: Number(process.env.RECORDING_STOP_FREE_PCT || 10),
    stopBytes: 2 * 1024 ** 3,
  },
  trialDays: Number(process.env.TRIAL_DAYS || 7),
  // Open Food Facts, for the member app's barcode scanner (src/foodBarcode.js).
  // Overridable so tests can point it at a local stub instead of the internet.
  foodDbUrl: (process.env.FOOD_DB_URL || 'https://world.openfoodfacts.org').replace(/\/+$/, ''),
  // Open Food Facts asks every client to identify itself this way.
  foodDbUserAgent: process.env.FOOD_DB_USER_AGENT || 'GymBook/1.0 (gym management software; member food logging)',
  // Open Library, for filling in a book from its ISBN when the coaching store
  // scans one (src/productBarcode.js). Overridable for tests, like the above.
  bookDbUrl: (process.env.BOOK_DB_URL || 'https://openlibrary.org').replace(/\/+$/, ''),
  // USDA FoodData Central (src/foodUsda.js), for whole foods in food search.
  // DEMO_KEY works without signing up but allows only ~30 requests an hour per
  // IP; a free key from https://fdc.nal.usda.gov/api-key-signup allows 1,000.
  usdaApiKey: process.env.USDA_API_KEY || 'DEMO_KEY',
  usdaApiUrl: (process.env.USDA_API_URL || 'https://api.nal.usda.gov/fdc/v1').replace(/\/+$/, ''),
  // The online tier of food search (src/foodSearch.js). Off means search only
  // ever reads the gym's own library — for servers without outbound internet.
  foodSearchOnline: process.env.FOOD_SEARCH_ONLINE !== 'false',
  foodSearchTimeoutMs: Number(process.env.FOOD_SEARCH_TIMEOUT_MS || 4000),
  // The member app's Ask Coach chat (src/aiCoach.js): Gemini on Google Vertex
  // AI, billed to this Google Cloud project. Off until GOOGLE_CLOUD_PROJECT is
  // set. Credentials are Google's Application Default Credentials — on a
  // server, GOOGLE_APPLICATION_CREDENTIALS pointing at a service-account JSON
  // with the "Vertex AI User" role. The model id changes with Google's
  // releases, so it is a setting rather than code; check the Vertex console.
  aiCoach: {
    project: process.env.GOOGLE_CLOUD_PROJECT || '',
    location: process.env.GOOGLE_CLOUD_LOCATION || 'global',
    model: process.env.AI_COACH_MODEL || 'gemini-3.8-flash',
    // Questions per member per day — the cost ceiling. The next-set chip is
    // worked out on the phone and never counts.
    dailyLimit: Number(process.env.AI_COACH_DAILY_LIMIT || 20),
    // AI-generated workout plans per member per day. Each one sends the whole
    // exercise library, so it costs several questions' worth.
    planDailyLimit: Number(process.env.AI_PLAN_DAILY_LIMIT || 3),
    // Questions to the coach inside the plan builder (rate this plan, best
    // exercises for a muscle), per member and per staff user per day. Each
    // sends the plan and the library, so they have their own ceilings; staff
    // get more because a trainer writes plans for the whole gym.
    planReviewDailyLimit: Number(process.env.AI_PLAN_REVIEW_DAILY_LIMIT || 15),
    staffPlanReviewDailyLimit: Number(process.env.AI_STAFF_PLAN_REVIEW_DAILY_LIMIT || 40),
    // Voice questions written down per member per day. Writing one down is
    // not a question (only sending it is), so it has its own ceiling: twice
    // the questions leaves room to re-record a misheard one.
    voiceDailyLimit: Number(process.env.AI_VOICE_DAILY_LIMIT || 40),
    // A diet answer with a meal plan, after up to ~1000 tokens of thinking,
    // takes 7–17 s and sometimes more; at 20 s ordinary slow replies were cut
    // off. The sheet shows the coach working meanwhile, so waiting is fine.
    timeoutMs: Number(process.env.AI_COACH_TIMEOUT_MS || 45000),
  },
  // CoachBook's DPP & test generator (src/coaching/papers.js): the same Vertex
  // project as the coach. A paper is a long, maths-heavy JSON document that
  // the model has to solve as it writes, so it gets more time than a chat.
  aiTests: {
    model: process.env.AI_TEST_MODEL || process.env.AI_COACH_MODEL || 'gemini-3.8-flash',
    // Papers generated per institute per rolling day — the cost ceiling.
    dailyLimit: Number(process.env.AI_TEST_DAILY_LIMIT || 40),
    timeoutMs: Number(process.env.AI_TEST_TIMEOUT_MS || 150000),
  },
  // CoachBook's WhatsApp admissions receptionist (src/coaching/receptionist.js):
  // the same Vertex project as the coach, so it is off until that is set and
  // each institute has also switched it on in its own settings.
  aiReceptionist: {
    model: process.env.AI_RECEPTIONIST_MODEL || process.env.AI_COACH_MODEL || 'gemini-3.8-flash',
    // A parent types "hi" / "fees?" / "for 12th JEE" as three messages; the
    // bot waits this long after the last one before answering all of them.
    // With a model reply at 3–10 s and a moment of "typing…", 2.5 s keeps
    // the whole answer inside 15 s of the parent's last message.
    debounceMs: Number(process.env.AI_RECEPTIONIST_DEBOUNCE_MS || 2500),
    // ...but never longer than this after the first, so a parent typing a
    // long stream of messages is not left waiting either.
    maxWaitMs: Number(process.env.AI_RECEPTIONIST_MAX_WAIT_MS || 6000),
    // The whole tool-calling exchange for one reply. Past it the parent gets
    // a holding message and the desk gets the chat to answer.
    timeoutMs: Number(process.env.AI_RECEPTIONIST_TIMEOUT_MS || 25000),
    // AI replies per institute per rolling day — the cost ceiling.
    dailyLimit: Number(process.env.AI_RECEPTIONIST_DAILY_LIMIT || 400),
    // AI replies to one chat per rolling hour. A parent never needs more; two
    // auto-responders talking to each other would need thousands.
    chatHourlyLimit: Number(process.env.AI_RECEPTIONIST_CHAT_HOURLY_LIMIT || 15),
  },
  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
    planId: process.env.RAZORPAY_PLAN_ID || '',
    // Razorpay requires a finite total_count on subscription create; there's
    // no "forever" option. This is a large-but-finite stand-in (~10 years of
    // monthly cycles) — revisit against Razorpay's actual max once real
    // dashboard access exists. If exhausted, Razorpay auto-completes the
    // subscription and the gym would need to hit /subscribe again.
    totalCount: Number(process.env.RAZORPAY_TOTAL_COUNT || 120),
    // Overridable so tests can point the Orders API at a local stub.
    apiBase: (process.env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1').replace(/\/+$/, ''),
  },
  // Opt-in only: trusting X-Forwarded-For without a real proxy in front lets
  // a client spoof its own IP and dodge the rate limiter below.
  trustProxy: process.env.TRUST_PROXY === 'true',
  // Origins allowed to call the API cross-origin. The member app's Capacitor
  // WebView serves its bundled pages from https://localhost (Android) or
  // capacitor://localhost (iOS), so every API call it makes is cross-origin.
  // Auth is a bearer token, never a cookie, so no credentials are allowed.
  corsOrigins: ['https://localhost', 'http://localhost', 'capacitor://localhost', ...splitList(process.env.CORS_ORIGINS)],
  loginMaxAttempts: Number(process.env.LOGIN_MAX_ATTEMPTS || 15),
  loginWindowMs: Number(process.env.LOGIN_WINDOW_MS || 15 * 60_000),
  loginLockoutMs: Number(process.env.LOGIN_LOCKOUT_MS || 2 * 60_000),
  signupMaxAttempts: Number(process.env.SIGNUP_MAX_ATTEMPTS || 10),
  signupWindowMs: Number(process.env.SIGNUP_WINDOW_MS || 60 * 60_000),
  signupLockoutMs: Number(process.env.SIGNUP_LOCKOUT_MS || 60 * 60_000),
  // The member app's gym finder searches as the member types, and Indian
  // mobile carriers put many phones behind one IP — so this is generous, and
  // only there to stop someone paging through the whole directory.
  directoryMaxRequests: Number(process.env.DIRECTORY_MAX_REQUESTS || 120),
  directoryWindowMs: Number(process.env.DIRECTORY_WINDOW_MS || 60_000),
  directoryLockoutMs: Number(process.env.DIRECTORY_LOCKOUT_MS || 60_000),
  // The exact production hostname (e.g. "yourapp.fly.dev" or, later, a real
  // domain) once deployed. Unset locally/in tests, where subdomain detection
  // falls back to inferring from label count instead (see tenant.js).
  rootDomain: process.env.ROOT_DOMAIN || '',
  // Which address shape signup hands a new gym: "path" (/g/acme, works on any
  // hostname) or "subdomain" (acme.example.com, needs wildcard DNS + TLS on a
  // domain you own). Both are always *accepted* — this only picks which one
  // gets advertised. Defaults to the one that cannot be misconfigured.
  tenantUrlMode: process.env.TENANT_URL_MODE === 'subdomain' ? 'subdomain' : 'path',
  // Gyms bringing their own domain (app.theirgym.com). Off until `target` is
  // set: connecting a domain is only useful once this deployment can also
  // issue it a certificate (see docs/CUSTOM_DOMAINS.md), and a gym handed DNS
  // instructions for a feature that cannot finish would be stuck.
  customDomains: {
    // The hostname a gym's CNAME points at, e.g. "domains.gymbook.app".
    target: (process.env.CUSTOM_DOMAIN_TARGET || '').trim().toLowerCase().replace(/\.$/, ''),
    // This server's public IPv4 address(es), for root domains, which cannot
    // carry a CNAME. Optional: without them a root domain is told to use an
    // ALIAS/ANAME/flattened CNAME instead, and is checked against whatever
    // `target` resolves to.
    ipv4: splitList(process.env.CUSTOM_DOMAIN_IPV4),
    // Asked directly rather than through the OS resolver, whose cache would
    // keep reporting a record the owner fixed minutes ago. Empty string to
    // fall back to the system resolver (e.g. egress-restricted hosts).
    dnsServers:
      process.env.CUSTOM_DOMAIN_DNS_SERVERS === undefined
        ? ['1.1.1.1', '8.8.8.8']
        : splitList(process.env.CUSTOM_DOMAIN_DNS_SERVERS),
    maxPerTenant: Number(process.env.CUSTOM_DOMAIN_LIMIT || 3),
    // How long a "Check DNS" answer is reused before the next click asks the
    // DNS servers again.
    checkCooldownMs: Number(process.env.CUSTOM_DOMAIN_CHECK_COOLDOWN_MS ?? 10_000),
  },
  // Web Push (src/webPush.js). The VAPID key pair is generated on first boot
  // and kept in keyFile, beside the platform DB so it rides the same volume —
  // losing it silently unsubscribes every member. Set both keys explicitly to
  // pin them instead (e.g. when several machines serve one origin).
  push: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    // Push services contact this address if our sends misbehave. Apple rejects
    // a VAPID token without a real mailto:/https: subject.
    subject:
      process.env.VAPID_SUBJECT ||
      (process.env.PLATFORM_ADMIN_EMAIL ? `mailto:${process.env.PLATFORM_ADMIN_EMAIL}` : 'mailto:notifications@gymbook.app'),
    keyFile:
      process.env.VAPID_KEY_FILE ||
      path.join(path.dirname(path.resolve(process.env.PLATFORM_DB_FILE || path.join(ROOT, 'data', 'platform.db'))), 'vapid-keys.json'),
    // How often server.js runs the reminder sweep. Short, because a hydration
    // reminder at 11:00 should not arrive at 11:55.
    sweepIntervalMs: Number(process.env.PUSH_SWEEP_INTERVAL_MS || 5 * 60_000),
  },
  // Native push for the Android member app (android/), through Firebase Cloud
  // Messaging (src/fcm.js). credentialsFile is a service-account key allowed
  // to send for the Firebase project — Firebase console › Project settings ›
  // Service accounts › Generate new private key. projectId defaults to the
  // key's own project. Unset: the app's notification switch explains that
  // push isn't set up on this server, and web push carries on regardless.
  fcm: {
    credentialsFile: process.env.FCM_CREDENTIALS || '',
    projectId: process.env.FCM_PROJECT_ID || '',
  },
  // CoachBook's unlisted YouTube classes (src/coaching/youtube.js): an
  // institute signs in to its channel once, and every class a smartboard
  // streams becomes its own unlisted broadcast. One OAuth client for the
  // whole platform — Google Cloud console › APIs & Services › Credentials,
  // type "Web application" — with redirectUri registered on it exactly.
  // Unset: the Smartboards page says YouTube sign-in isn't set up on this
  // server, and boards keep streaming with a typed-in key (public streams).
  // See docs/YOUTUBE.md.
  youtube: {
    clientId: process.env.YOUTUBE_CLIENT_ID || '',
    clientSecret: process.env.YOUTUBE_CLIENT_SECRET || '',
    // One fixed address for every institute — Google allows no wildcards —
    // so it is a platform path, never under /g/<slug> or a custom domain.
    redirectUri:
      process.env.YOUTUBE_REDIRECT_URI ||
      (process.env.ROOT_DOMAIN
        ? `https://${process.env.ROOT_DOMAIN}/api/youtube/callback`
        : `http://localhost:${process.env.PORT || 3000}/api/youtube/callback`),
  },
  // CoachBook's private classes (src/coaching/privateStream.js): smartboards
  // stream privately instead of to YouTube, and each student's app gets its
  // own signed link that runs out, played in CoachBook's own player with a
  // quality menu. Who carries the video, for the whole platform:
  //   selfhosted  (default) this server itself (src/coaching/selfHostedStream.js):
  //               no account, no per-minute bill — only the server's bandwidth
  //   cloudflare  Cloudflare Stream, below: billed by the minute watched
  // See docs/PRIVATE_STREAMING.md.
  privateStreamBackend: process.env.PRIVATE_STREAM_BACKEND === 'cloudflare' ? 'cloudflare' : 'selfhosted',
  // Only for PRIVATE_STREAM_BACKEND=cloudflare. One Cloudflare account for the
  // whole platform. keyId and keyPem are a Stream signing key (`npm run
  // stream:key` makes one and prints both).
  cloudflareStream: {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
    apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN || '',
    // The <code> in customer-<code>.cloudflarestream.com (Stream › any video › its links).
    customerCode: process.env.CLOUDFLARE_STREAM_CUSTOMER_CODE || '',
    keyId: process.env.CLOUDFLARE_STREAM_KEY_ID || '',
    // base64 of the PEM, exactly as Cloudflare returns it.
    keyPem: process.env.CLOUDFLARE_STREAM_KEY_PEM || '',
  },
  // Operator console credentials. Both must be set for the console to exist
  // at all — an unset password must never mean "no password required".
  platformAdminEmail: (process.env.PLATFORM_ADMIN_EMAIL || '').toLowerCase(),
  platformAdminPassword: process.env.PLATFORM_ADMIN_PASSWORD || '',
  // The address the public privacy policy and account-deletion pages give for
  // privacy questions (src/legalPages.js). Falls back to the operator's own;
  // with neither, the pages point at the deletion request form only.
  privacyContactEmail: process.env.PRIVACY_CONTACT_EMAIL || process.env.PLATFORM_ADMIN_EMAIL || '',
  backup: {
    dir: process.env.BACKUP_DIR || path.join(ROOT, 'backups'),
    // On by default in production, where losing a gym's data is unrecoverable,
    // and off in development, where an automatic timer would just litter the
    // working copy. 0 disables it in favour of an external scheduler.
    intervalHours: Number(
      process.env.BACKUP_INTERVAL_HOURS ?? (process.env.NODE_ENV === 'production' ? 24 : 0),
    ),
    // How many local backup folders to keep. Old ones are pruned so a daily
    // backup cannot fill the volume and stop the live database writing.
    keep: Number(process.env.BACKUP_KEEP || 14),
    // Any S3-compatible store (Cloudflare R2, Backblaze B2, MinIO, S3). Uploads
    // stay disabled until all four required values are present — see s3.js.
    s3: {
      bucket: process.env.BACKUP_S3_BUCKET || '',
      endpoint: process.env.BACKUP_S3_ENDPOINT || '',
      region: process.env.BACKUP_S3_REGION || 'auto',
      accessKeyId: process.env.BACKUP_S3_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.BACKUP_S3_SECRET_ACCESS_KEY || '',
      prefix: process.env.BACKUP_S3_PREFIX || '',
    },
  },
};

/** Pseudo-slug used whenever a request resolves to no real tenant (dev/single-gym mode). */
export const DEFAULT_TENANT_SLUG = 'default';

/** Refuses to start with the dev-only secret in production — the single
 * most damaging misconfiguration, since every tenant's session tokens would
 * be signed with a publicly-known key. Call at process startup. */
export function assertProductionReady(env = process.env) {
  if (env.NODE_ENV === 'production' && !env.AUTH_SECRET) {
    throw new Error('Refusing to start: AUTH_SECRET must be set when NODE_ENV=production (see README).');
  }
}
