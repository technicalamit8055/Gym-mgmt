import {
  ApiError,
  api,
  coachBookApp,
  forgetGym,
  gymLocked,
  isNativeApp,
  landingBrand,
  memberSession,
  nativeAppName,
  needsGymChoice,
  pathSlug,
  session,
} from './api.js';
import {
  buildForm,
  clear,
  closeModal,
  h,
  handleBackButton,
  installMotion,
  isFullscreen,
  openModal,
  renderIcon,
  setCurrency,
  skeletonPage,
  toast,
  toggleFullscreen,
  onFullscreenChange,
} from './ui.js';
import { applyGymIcons, onInstallChange, promptInstall } from './pwa.js';
import { hideNativeSplash, syncNativeSplash } from './nativeSplash.js';
import { updateIfAvailable } from './appUpdate.js';
import { releaseStaffPush, staffBell } from './staffBell.js';
import { installStickyHeaders, measureTopbar } from './stickyHeader.js';
import {
  getAppMode,
  getAppTheme,
  isCoaching,
  isLibrary,
  setAppTheme,
  setVertical,
  t,
  toggleAppMode,
  useMemberMode,
  usePlatformTheme,
} from './vertical.js';
import { marketingContent } from './marketing.js';
import { renderLanding } from './views/landing.js';
import { renderLandingLibrary } from './views/landingLibrary.js';
import { renderInstituteSite } from './views/coaching/landingPage.js';
import { renderSignup } from './views/signup.js';
import { renderSettings } from './views/settings.js';
import { renderPrintTemplates } from './views/printTemplates.js';
import { renderPlatformConsole } from './views/platform.js';
import { renderSellerPanel } from './views/sellerPanel.js';
import { renderReset } from './views/reset.js';
import { renderPay } from './views/pay.js';
import { renderInvite } from './views/invite.js';
import { renderDashboard } from './views/dashboard.js';
import { renderMembers, renderMemberDetail } from './views/members.js';
import { renderCheckIn } from './views/checkin.js';
import { renderPlans } from './views/plans.js';
import { renderBilling } from './views/billing.js';
import { renderClasses } from './views/classes.js';
import { renderEquipment } from './views/equipment.js';
import { renderStaff } from './views/staff.js';
import { renderDevices } from './views/devices.js';
import { renderSessions } from './views/sessions.js';
import { renderReports } from './views/reports.js';
import { renderWhatsApp } from './views/whatsapp.js';
import { renderTrials } from './views/trials.js';
import { renderNotifications } from './views/notifications.js';
import { renderSeats } from './views/seats.js';
import { renderLockers } from './views/lockers.js';
import { renderExpenses } from './views/expenses.js';
import { renderFitnessPlans } from './views/fitnessPlans.js';
import { renderPortal } from './views/portal.js';
import { renderFindGym } from './views/findGym.js';
import { renderTrainerClient, renderTrainerClients, renderTrainerToday } from './views/trainer.js';
import { coachingNav, coachingRoutes, coachingTabs } from './views/coaching/routes.js';
import { renderPublicChangelog, renderWhatsNew, showWhatsNewPopup, unseenChanges } from './views/changelog.js';

/**
 * Built by buildNav()/buildRoutes(), called from boot() once the vertical is
 * known — a gym and a library share this shell but not this sidebar, and the
 * static import graph above runs before setVertical() does, so these cannot
 * be module-level constants (see the t()-at-top-level trap in vertical.js).
 */
let NAV = [];
let ROUTES = [];

/** `icon` names an entry in the icon set in ui.js — never a glyph, so the
 * sidebar renders identically on a Windows desk terminal and an iPad. */
function buildNav() {
  // CoachBook's sidebar lives with its views (views/coaching/routes.js).
  if (isCoaching()) return coachingNav();
  if (isLibrary()) {
    return [
      { section: 'Daily' },
      { path: '/dashboard', label: 'Dashboard', icon: 'dashboard' },
      { path: '/check-in', label: t('checkin'), icon: 'checkin' },
      { path: '/members', label: t('members'), icon: 'members' },
      { section: 'Business' },
      { path: '/billing', label: t('memberships'), icon: 'billing' },
      { path: '/plans', label: t('plans'), icon: 'plans' },
      { path: '/reports', label: 'Reports', icon: 'reports', perm: 'finance' },
      // Sends under the library's own WhatsApp number, so the API limits it to
      // the billing roles — hide it rather than let staff click into a 403.
      { path: '/whatsapp', label: 'WhatsApp', icon: 'whatsapp', roles: ['admin', 'manager'] },
      { path: '/notifications', label: 'Push notifications', icon: 'bell', roles: ['admin', 'manager'] },
      { section: 'Operations' },
      { path: '/seats', label: t('seats'), icon: 'seats' },
      { path: '/lockers', label: t('lockers'), icon: 'lockers' },
      { path: '/expenses', label: t('expenses'), icon: 'expenses', perm: 'finance' },
      { path: '/devices', label: 'Biometric devices', icon: 'devices' },
      { path: '/sessions', label: t('shifts'), icon: 'sessions' },
      { path: '/staff', label: t('staff'), icon: 'staff' },
      { path: '/templates', label: 'Print templates', icon: 'print', roles: ['admin', 'manager'] },
      { path: '/settings', label: t('settings'), icon: 'settings' },
      { path: '/whats-new', label: "What's new", icon: 'sparkle' },
    ];
  }
  return [
    { section: 'Daily' },
    { path: '/dashboard', label: 'Dashboard', icon: 'dashboard' },
    // The trainer app (views/trainer.js) — a trainer's home, and there for an
    // owner or manager who coaches clients of their own.
    { path: '/trainer', label: 'My clients', icon: 'users' },
    { path: '/check-in', label: 'Check-in desk', icon: 'checkin' },
    { path: '/members', label: 'Members', icon: 'members' },
    // Leads and free trial passes; the WhatsApp front desk books into it.
    { path: '/trials', label: 'Trials & leads', icon: 'userPlus' },
    { section: 'Business' },
    { path: '/billing', label: 'Memberships & billing', icon: 'billing' },
    { path: '/plans', label: 'Plans', icon: 'plans' },
    { path: '/reports', label: 'Reports', icon: 'reports', perm: 'finance' },
    // Sends under the gym's own WhatsApp number, so the API limits it to the
    // billing roles — hide it rather than let a trainer click into a 403.
    { path: '/whatsapp', label: 'WhatsApp', icon: 'whatsapp', roles: ['admin', 'manager'] },
    // Same reach as WhatsApp — every member's lock screen — so the same roles.
    { path: '/notifications', label: 'Push notifications', icon: 'bell', roles: ['admin', 'manager'] },
    { section: 'Operations' },
    { path: '/classes', label: 'Classes', icon: 'classes' },
    // Under Operations rather than Business: it is what trainers set up, and
    // the money side of it (what the add-on costs) is one tab inside it.
    { path: '/fitness-plans', label: 'Workout & Diet plans', icon: 'weight' },
    { path: '/equipment', label: 'Equipment', icon: 'equipment' },
    { path: '/devices', label: 'Biometric devices', icon: 'devices' },
    { path: '/sessions', label: 'Gym sessions', icon: 'sessions' },
    { path: '/staff', label: 'Staff', icon: 'staff' },
    { path: '/templates', label: 'Print templates', icon: 'print', roles: ['admin', 'manager'] },
    { path: '/settings', label: 'Gym settings', icon: 'settings' },
    { path: '/whats-new', label: "What's new", icon: 'sparkle' },
  ];
}

function buildRoutes() {
  const shared = [
    { pattern: /^\/dashboard$/, title: 'Dashboard', view: renderDashboard },
    {
      pattern: /^\/check-in$/,
      title: t('checkin'),
      icon: 'scan',
      iconTone: 'blue',
      subtitle: `Quickly check in ${t('members').toLowerCase()} using QR code, card or biometric`,
      view: renderCheckIn,
    },
    { pattern: /^\/members$/, title: t('members'), view: renderMembers },
    { pattern: /^\/members\/(\d+)$/, title: t('member'), view: renderMemberDetail },
    // The optional tail is where a staff alert lands: the "To confirm" queue,
    // or the memberships list filtered to last night's expiries.
    // `/billing/store/demand` is where a desk-hold alert lands: Store &
    // Commissions, open on one of its views.
    { pattern: /^\/billing(?:\/(confirm|expired|expiring)|\/(store)(?:\/(platform|local|demand|pickups))?)?$/, title: t('memberships'), subtitle: 'Manage memberships, payments and invoices', view: renderBilling },
    {
      pattern: /^\/plans$/,
      title: t('plans'),
      icon: isLibrary() ? 'book' : 'barbell',
      iconTone: 'blue',
      subtitle: isLibrary() ? 'Create and manage library passes' : 'Create and manage gym membership plans',
      view: renderPlans,
    },
    { pattern: /^\/reports$/, title: 'Reports', subtitle: 'Track your business performance and member activity', view: renderReports },
    { pattern: /^\/whatsapp$/, title: 'WhatsApp Automation', view: renderWhatsApp },
    {
      pattern: /^\/notifications$/,
      title: 'Push notifications',
      icon: 'bell',
      subtitle: `Announcements and automated reminders on ${t('members').toLowerCase()}’ phones`,
      view: renderNotifications,
    },
    { pattern: /^\/devices$/, title: 'Biometric devices', view: renderDevices },
    { pattern: /^\/sessions$/, title: t('shifts'), view: renderSessions },
    { pattern: /^\/staff$/, title: t('staff'), view: renderStaff },
    {
      pattern: /^\/templates$/,
      title: 'Print templates',
      icon: 'print',
      subtitle: isCoaching() ? 'How your receipts, ID cards and OMR sheets look' : 'How your receipts and ID cards look',
      view: renderPrintTemplates,
    },
    {
      pattern: /^\/settings$/,
      title: t('settings'),
      icon: 'settings',
      subtitle: `Manage your ${isLibrary() ? 'library' : 'gym'} details, appearance and system preferences`,
      view: renderSettings,
    },
    {
      pattern: /^\/whats-new$/,
      title: "What's new",
      icon: 'sparkle',
      iconTone: 'blue',
      subtitle: 'New features, improvements and fixes, newest first',
      view: renderWhatsNew,
    },
  ];
  if (isCoaching()) {
    // Its own dashboard replaces the shared one; the rest of `shared`
    // (students, gate check-in, reports, WhatsApp, staff, settings) stands.
    return [...coachingRoutes(), ...shared.filter((route) => !route.pattern.test('/dashboard'))];
  }
  if (isLibrary()) {
    return [
      ...shared,
      { pattern: /^\/seats(?:\/(\d+))?$/, title: t('seats'), view: renderSeats },
      { pattern: /^\/lockers$/, title: t('lockers'), view: renderLockers },
      { pattern: /^\/expenses$/, title: t('expenses'), view: renderExpenses },
    ];
  }
  return [
    ...shared,
    {
      pattern: /^\/trials$/,
      title: 'Trials & leads',
      icon: 'ticket',
      iconTone: 'blue',
      subtitle: 'Free trial passes, WhatsApp enquiries and follow-ups — until they join',
      view: renderTrials,
    },
    {
      pattern: /^\/classes$/,
      title: 'Classes & timetable',
      icon: 'calendar',
      iconTone: 'orange',
      subtitle: 'Manage your fitness classes and weekly schedule.',
      view: renderClasses,
    },
    { pattern: /^\/fitness-plans$/, title: 'Workout & Diet plans', view: renderFitnessPlans },
    { pattern: /^\/trainer$/, title: 'Today', view: renderTrainerToday },
    { pattern: /^\/trainer\/clients(?:\?.*)?$/, title: 'My clients', view: renderTrainerClients },
    { pattern: /^\/trainer\/clients\/(\d+)$/, title: 'Client', view: renderTrainerClient },
    // /equipment/issues is where a broken-machine alert lands; /floor is the demand report.
    { pattern: /^\/equipment(?:\/(issues|floor))?$/, title: 'Equipment', view: renderEquipment },
  ];
}

/**
 * An institute's public website (views/coaching/landingPage.js). Always at
 * "#/site"; dispatch() also shows it at "#/" on the institute's own domain.
 * Titled by the page itself, never with a "— GymBook" suffix.
 */
const SITE_ROUTE = {
  pattern: /^\/site$/,
  ownTitle: true,
  title: () => gymName(),
  view: (ctx) => renderInstituteSite(ctx),
};

/**
 * Pages that exist before anyone signs in, and outside any one gym.
 *
 * These render full-page instead of inside the app shell: the shell's sidebar
 * is a gym's navigation, and on the root domain there is no gym for it to
 * navigate. Matched ahead of the authenticated routes above.
 *
 * The first entry is a dispatcher, not a fixed page: which marketing site it
 * shows depends on landingBrand (the real URL path, read once in api.js), not
 * on anything resolved from a tenant — there is no tenant yet.
 */
const PUBLIC_ROUTES = [
  {
    pattern: /^\/?$/,
    landing: true,
    platformOwned: true,
    // The same title the server wrote into the HTML (src/marketing.js) —
    // search engines that run JavaScript read this one, so the two must agree.
    title: () => marketingContent(landingBrand).title,
    view: (ctx) => (landingBrand === 'library' ? renderLandingLibrary(ctx) : renderLanding(ctx)),
  },
  // "?type=gym|library|coaching" pre-selects the business type (see signup.js).
  { pattern: /^\/signup(\?|$)/, title: 'Set up your account', view: renderSignup, platformOwned: true },
  { pattern: /^\/platform$/, title: 'Operator console', view: renderPlatformConsole, platformOwned: true },
  // Partner supplement shops — their own sign-in, not the console's or a gym's.
  { pattern: /^\/seller$/, title: 'Shop panel', view: renderSellerPanel, platformOwned: true },
  // Public by necessity — someone redeeming a reset link cannot sign in. The
  // pattern allows the trailing `?token=…` the link carries in the hash.
  { pattern: /^\/reset(\?|$)/, title: 'Set a new password', view: renderReset },
  // A pay link from a WhatsApp reminder — public too; the token in the hash is the credential.
  { pattern: /^\/pay(\?|$)/, title: 'Pay online', view: renderPay },
  // A member's invite link: the friend claims a free trial pass, no sign-in.
  { pattern: /^\/invite(\?|$)/, title: 'Your free trial pass', view: renderInvite },
  // The member app: its own sign-in (member code/phone + password, a different
  // credential from any staff login) and its own tab shell. Rendered full-page
  // like every other entry here — a member has no staff sidebar to sit inside.
  // Both patterns share one view: renderPortal itself decides sign-in vs. app
  // shell from whether a member session exists, which is what lets a
  // just-completed sign-in on /portal/login redraw straight into the app
  // (ctx.rerender() re-enters this same route) instead of looping back to the
  // sign-in screen a route-level "always show login" flag would force.
  // Before sign-in in the store-listed member app, which serves every gym and
  // so asks which one first. Platform-owned: no gym's palette applies yet.
  { pattern: /^\/portal\/find-gym$/, title: 'Find your gym', view: renderFindGym, platformOwned: true },
  { pattern: /^\/portal\/login$/, title: 'Member Sign in', view: renderPortal },
  { pattern: /^\/portal(\/.*)?$/, title: 'Member Portal', view: renderPortal },
  // The product changelog, linked from the landing footer.
  { pattern: /^\/changelog(\?|$)/, title: 'Changelog', view: renderPublicChangelog, platformOwned: true },
  SITE_ROUTE,
];

const root = () => document.getElementById('app');

function currentPath() {
  return window.location.hash.replace(/^#/, '');
}

export function navigate(path) {
  window.location.hash = path;
}

/* ---------------------------------------------------------------- platform */

/**
 * Which gym this browser tab is looking at, resolved once at boot from the
 * host or the /g/<slug> path prefix. `tenant` is null on the root domain and
 * in single-gym dev mode; `missing` means the address named a gym that does
 * not exist.
 */
let platform = { tenant: null };

const gymName = () => platform.tenant?.gym_name || 'GymBook';

/** The browser-tab suffix: what this product is, per vertical. */
const productTagline = () =>
  platform.tenant?.vertical?.tagline || (isCoaching() ? 'Coaching & Institute Management' : isLibrary() ? 'Study Hall Management' : 'Gym Management');

/** How long boot waits for the gym's details before calling it offline. A
 * phone on a weak signal can leave a request hanging for minutes, and with no
 * limit the launch screen just sits there looking frozen; this way the member
 * gets the "no internet" screen and its Try again button instead. */
const BOOT_TIMEOUT_MS = 10000;

/**
 * The gym's details as the last boot loaded them — its name, theme and
 * modules, all public — kept so a signed-in member can open the app with no
 * signal and carry on a workout (see renderPortal's offline path). Scoped by
 * gym like the session keys in api.js.
 */
const PLATFORM_CACHE_KEY = `gymbook.platformContext${pathSlug ? `.${pathSlug}` : ''}`;

function rememberPlatformContext(context) {
  try {
    if (context && typeof context === 'object') localStorage.setItem(PLATFORM_CACHE_KEY, JSON.stringify(context));
  } catch {
    // Storage full or blocked: the app just won't open offline.
  }
}

/** The remembered context, only for a member already signed in and opening
 * the member app — the one place there is anything to do offline. */
function offlinePlatformContext() {
  if (!memberSession.token || !currentPath().startsWith('/portal')) return null;
  try {
    const context = JSON.parse(localStorage.getItem(PLATFORM_CACHE_KEY));
    return context && typeof context === 'object' ? context : null;
  } catch {
    return null;
  }
}

async function loadPlatformContext() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BOOT_TIMEOUT_MS);
  try {
    const context = await api.tenantContext({ signal: controller.signal });
    rememberPlatformContext(context);
    return context;
  } catch (err) {
    if (err?.name === 'AbortError' || isOfflineError(err)) {
      const cached = offlinePlatformContext();
      if (cached) return cached;
    }
    if (err?.name === 'AbortError') throw new TypeError('Timed out reaching the server');
    // resolveTenant serves the SPA shell for an unknown gym so we can say so
    // in HTML; the API call behind it is what actually reports the 404.
    if (err instanceof ApiError && err.status === 404) {
      return { tenant: null, missing: true, slug: pathSlug || window.location.host.split('.')[0] };
    }
    if (err instanceof ApiError && err.status === 403) {
      return { tenant: null, closed: true, slug: pathSlug || window.location.host.split('.')[0] };
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function renderNotice(title, body, actions) {
  clear(root()).append(
    h(
      'div',
      { class: 'onboard' },
      h(
        'div',
        { class: 'onboard-card', style: 'text-align:center' },
        h('h1', {}, title),
        h('p', { class: 'sub' }, body),
        h('div', { class: 'row', style: 'justify-content:center;gap:8px' }, ...actions),
      ),
    ),
  );
  root().className = '';
}

/* ------------------------------------------------------------------- login */

/** What the sign-in panel says about the product, per vertical — a gym front desk
 * and a study hall care about different things, so the pitch follows the tenant. */
function authPitch() {
  if (isCoaching()) {
    return {
      title: 'Every batch, fee and result in one place.',
      body: 'Run the institute from one screen — who attended, which installment is due, and how each batch did in the last test.',
      points: [
        ['checkin', 'One-tap attendance with instant parent alerts'],
        ['wallet', 'Installment fees, receipts and reminders on WhatsApp'],
        ['trophy', 'Test marks, ranks and report cards in seconds'],
      ],
    };
  }
  if (isLibrary()) {
    return {
      title: 'Every seat, student and fee in one calm place.',
      body: 'Run the hall from a single screen — who is seated, whose pass is ending, and what is still owed.',
      points: [
        ['seats', 'A live seat map of the whole hall'],
        ['billing', 'Passes, fees and renewals that follow up on their own'],
        ['lockers', 'Attendance, lockers and expenses in step'],
      ],
    };
  }
  return {
    title: 'Your front desk, without the friction.',
    body: 'Check members in, collect payments and keep every renewal on track — from the desk or from a phone.',
    points: [
      ['checkin', 'QR and biometric check-ins in one tap'],
      ['billing', 'Memberships, dues and renewals tracked for you'],
      ['classes', 'Classes, trainers and equipment under one roof'],
    ],
  };
}

function renderLogin(message) {
  // The login card replaces the shell wholesale. Leaving `shell` set would
  // leave renderRoute() writing views into nodes that are no longer in the
  // document — a blank page after the next sign-in.
  shell = undefined;

  const form = buildForm(
    [
      { name: 'email', label: 'Email', type: 'email', required: true, full: true, placeholder: 'you@gym.com' },
      { name: 'password', label: 'Password', type: 'password', required: true, full: true },
    ],
    {
      submitLabel: 'Sign in',
      onSubmit: async (values) => {
        const { token, user } = await api.login(values.email, values.password);
        session.save(token, user);
        toast(`Welcome back, ${user.name.split(' ')[0]}`);
        await boot();
      },
    },
  );
  form.querySelector('.modal-foot').remove();
  form.append(
    h('button', { class: 'btn primary lg block', type: 'submit' }, 'Sign in', renderIcon('arrowRight', { size: 17 })),
  );

  const tenant = platform.tenant;
  // Built per call: the same node can't sit in both the brand panel and the
  // phone-width header at once.
  const logo = () =>
    tenant?.logo_url
      ? h('img', { class: 'login-logo-img', src: tenant.logo_url, alt: gymName() })
      : h('span', { class: 'login-logo-mark' }, renderIcon(isCoaching() ? 'graduation' : isLibrary() ? 'book' : 'dumbbell', { size: 22 }));
  const pitch = authPitch();

  clear(root()).append(
    h(
      'div',
      { class: 'auth' },
      h(
        'aside',
        { class: 'auth-aside', 'aria-hidden': 'true' },
        h('div', { class: 'auth-brand' }, logo(), h('span', {}, gymName())),
        h(
          'div',
          { class: 'auth-pitch' },
          h('h2', {}, pitch.title),
          h('p', {}, pitch.body),
          h(
            'ul',
            { class: 'auth-points' },
            ...pitch.points.map(([icon, text]) =>
              h('li', {}, h('span', { class: 'pt-icon' }, renderIcon(icon, { size: 16 })), text),
            ),
          ),
        ),
        h('div', { class: 'auth-foot' }, `Powered by ${t('brand')}`),
      ),
      h(
        'main',
        { class: 'auth-main' },
        h(
          'div',
          { class: 'auth-card' },
          h('div', { class: 'auth-mobile-brand' }, logo(), h('span', {}, gymName())),
          h('h1', {}, 'Welcome back'),
          h(
            'p',
            { class: 'sub' },
            tenant
              ? `Sign in to your ${t('org')} to continue.`
              : 'Gym management — members, billing, classes and check-ins.',
          ),
          tenant?.status === 'suspended'
            ? h(
                'p',
                { class: 'login-notice' },
                'Access is paused because the trial or last payment lapsed. Sign in as an admin to subscribe — nothing has been deleted.',
              )
            : null,
          message ? h('p', { class: 'login-notice', role: 'alert' }, message) : null,
          form,
          h(
            'p',
            { class: 'auth-alt' },
            `${t('member')}? `,
            h('a', { href: '#/portal' }, `Open the ${t('member')} app →`),
          ),
          platform.site?.enabled
            ? h(
                'p',
                { class: 'auth-alt', style: 'margin-top:8px' },
                h('a', { href: platform.site.on_root ? '#/' : '#/site' }, `← Back to the ${gymName()} website`),
              )
            : null,
        ),
      ),
    ),
  );
  root().className = '';
}

/** Cancels the previous shell's install-availability subscription. */
let unsubscribeInstall;

function renderBrandLogoNode() {
  const logoUrl = platform.tenant?.logo_url;
  if (logoUrl) {
    return h('div', { class: 'logo' }, h('img', { class: 'logo-img', src: logoUrl, alt: gymName() }));
  }
  // No uploaded logo: a gym falls back to the stock badge, a library keeps its
  // book glyph (the badge is a dumbbell, which means nothing in a reading room),
  // and an institute its graduation cap.
  if (isCoaching()) return h('div', { class: 'logo' }, renderIcon('graduation', { size: 19 }));
  if (!isLibrary()) {
    return h('div', { class: 'logo logo-default' }, h('img', { class: 'logo-img', src: '/icons/gym-logo.svg', alt: gymName() }));
  }
  return h('div', { class: 'logo' }, renderIcon('book', { size: 19 }));
}

/** Paints the sidebar brand (mark + name) into `brand`; shared by the first
 * render and the live rename/logo change in the gymbook:gym-updated handler. */
function fillBrand(brand) {
  brand.setAttribute('title', gymName());
  clear(brand).append(renderBrandLogoNode(), h('span', { class: 'brand-name' }, gymName()));
}

/** "Amit Singh" -> "AS", for the sidebar's account chip. */
const userInitials = (name = '') =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] || '')
    .join('')
    .toUpperCase() || '?';

/**
 * Repaints a control that means two different things depending on state — the
 * fullscreen pair and the light/dark pair both swap their icon rather than
 * their position, so the button never moves under a thumb already on it.
 */
function setControlIcon(button, name, label) {
  clear(button).append(renderIcon(name, { size: label ? 15 : 17 }));
  if (label) button.append(label);
}

/** Whether this account opens on the trainer app rather than the dashboard:
 * a trainer, at a gym (a library has no trainers, an institute its own app). */
const isTrainerHome = () => session.user?.role === 'trainer' && !isCoaching() && !isLibrary();

/** Where "#/" and an unknown address lead for whoever is signed in. */
const homePath = () => (isTrainerHome() ? '/trainer' : '/dashboard');

/**
 * The four screens used all day, which the phone tab bar puts under a thumb.
 * Labels are the short ones: a tab is ~70px wide, so "Memberships & billing"
 * from the sidebar would be truncated to nothing useful.
 */
function buildTabs() {
  if (isCoaching()) return coachingTabs();
  // A trainer's day is their clients and their classes, not the till: the
  // trainer app's screens take the tab bar. `exact` keeps Today from lighting
  // up under Clients, whose path it prefixes.
  if (isTrainerHome()) {
    return [
      { path: '/trainer', label: 'Today', icon: 'home', exact: true },
      { path: '/trainer/clients', label: 'Clients', icon: 'users' },
      { path: '/check-in', label: 'Check-in', icon: 'checkin' },
      { path: '/classes', label: 'Classes', icon: 'calendar' },
    ];
  }
  return [
    { path: '/dashboard', label: 'Home', icon: 'home' },
    { path: '/check-in', label: isLibrary() ? 'Attendance' : 'Check-in', icon: 'checkin' },
    { path: '/members', label: t('members'), icon: 'members' },
    { path: '/billing', label: 'Billing', icon: 'billing' },
  ];
}

function renderShell() {
  const user = session.user;
  const nav = h('nav', { class: 'sidebar', 'aria-label': 'Main navigation' });
  const brand = h('div', { class: 'brand' });
  fillBrand(brand);
  nav.append(brand);

  for (const item of NAV) {
    if (item.section) {
      nav.append(h('div', { class: 'nav-section' }, item.section));
      continue;
    }
    if (item.roles && !item.roles.includes(user?.role)) continue;
    if (item.perm && !session.has(item.perm)) continue;
    nav.append(
      h(
        'a',
        {
          class: 'nav-link',
          href: `#${item.path}`,
          dataset: { path: item.path },
          // Tapping the link the drawer is already on fires no hashchange, so
          // renderRoute's close never runs — close here too.
          onclick: () => setNavOpen(false),
        },
        h('span', { class: 'icon' }, renderIcon(item.icon)),
        item.label,
      ),
    );
  }

  // Something shipped since "What's new" was last opened: a dot on its link,
  // and once, a short card listing it. Best-effort — a failed fetch shows
  // neither. The card waits for the first screen to settle, and never covers
  // a dialog the user already has open.
  unseenChanges()
    .then((unseen) => {
      if (!unseen.length || currentPath().startsWith('/whats-new')) return;
      nav.querySelector('.nav-link[data-path="/whats-new"]')?.classList.add('has-unseen');
      setTimeout(() => {
        const busy = document.getElementById('modal-root')?.children.length;
        if (!nav.isConnected || busy || currentPath().startsWith('/whats-new')) return;
        showWhatsNewPopup(unseen, { navigate });
      }, 1500);
    })
    .catch(() => {});

  // Hidden until a browser reports an install is possible — the subscription
  // is also what un-hides it if Chrome fires its prompt after the shell is
  // already on screen. Dropped first, so signing out and back in doesn't leave
  // the previous shell's button subscribed.
  const installBtn = h(
    'button',
    { class: 'btn sm ghost install-wide install-hidden', onclick: () => promptInstall() },
    renderIcon('download', { size: 15 }),
    'Install app',
  );
  unsubscribeInstall?.();
  unsubscribeInstall = onInstallChange((available) =>
    installBtn.classList.toggle('install-hidden', !available),
  );

  nav.append(
    h(
      'div',
      { class: 'sidebar-footer' },
      h(
        'div',
        { class: 'sidebar-user' },
        h('div', { class: 'avatar sm' }, userInitials(user?.name)),
        h(
          'div',
          { class: 'sidebar-user-meta' },
          h('div', { class: 'sidebar-user-name' }, user?.name || ''),
          h('div', { class: 'sidebar-user-role' }, user?.role || ''),
        ),
      ),
      h(
        'div',
        { class: 'sidebar-actions' },
        installBtn,
        h('button', { class: 'btn sm ghost', onclick: openPasswordModal }, renderIcon('key', { size: 15 }), 'Password'),
        h('button', { class: 'btn sm ghost', onclick: signOutHere }, renderIcon('logout', { size: 15 }), 'Sign out'),
        h(
          'button',
          { id: 'btn-fullscreen-sidebar', class: 'btn sm ghost', onclick: () => toggleFullscreen() },
          renderIcon(isFullscreen() ? 'minimize' : 'maximize', { size: 15 }),
          'Fullscreen',
        ),
      ),
    ),
  );

  const title = h('h1', {}, 'Dashboard');
  // Optional one-liner under the title, set per route (see buildRoutes).
  const subtitle = h('p', { class: 'topbar-sub', hidden: true });
  // Optional brand tile before the title, also set per route.
  const titleIcon = h('span', { class: 'topbar-icon', hidden: true });
  const content = h('div', { class: 'content' }, skeletonPage());
  const actions = h('div', { class: 'row' });

  // Every role's own alerts: payments to confirm, expiries, trials booked…
  // (staffBell.js). One per shell; the previous shell's polling stops here.
  bell?.stop();
  bell = staffBell({ navigate });

  const fullscreenTopbarBtn = h(
    'button',
    {
      id: 'btn-fullscreen-topbar',
      class: 'btn ghost icon-only',
      type: 'button',
      title: isFullscreen() ? 'Exit Fullscreen' : 'Enter Fullscreen Mode',
      'aria-label': isFullscreen() ? 'Exit Fullscreen' : 'Enter Fullscreen Mode',
      onclick: () => toggleFullscreen(),
    },
    renderIcon(isFullscreen() ? 'minimize' : 'maximize'),
  );

  const modeTopbarBtn = h(
    'button',
    {
      id: 'btn-mode-topbar',
      class: 'btn ghost icon-only',
      type: 'button',
      title: getAppMode() === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode',
      'aria-label': getAppMode() === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode',
      onclick: () => {
        const mode = toggleAppMode();
        modeTopbarBtn.title = mode === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode';
        modeTopbarBtn.setAttribute('aria-label', modeTopbarBtn.title);
        setControlIcon(modeTopbarBtn, mode === 'light' ? 'sun' : 'moon');
      },
    },
    renderIcon(getAppMode() === 'light' ? 'sun' : 'moon'),
  );

  const navToggle = h(
    'button',
    {
      class: 'btn ghost nav-toggle',
      type: 'button',
      'aria-label': 'Open navigation',
      'aria-expanded': 'false',
      onclick: () => setNavOpen(!nav.classList.contains('open')),
    },
    renderIcon('menu', { size: 19 }),
  );
  const scrim = h('div', { class: 'nav-scrim', onclick: () => setNavOpen(false) });

  // Phone-only (CSS hides it above 900px). "More" opens the same drawer as the
  // menu button, for everything that isn't one of the four everyday screens.
  const tabbar = h(
    'nav',
    { class: 'tabbar', 'aria-label': 'Quick navigation' },
    ...buildTabs().map((tab) =>
      h(
        'a',
        { class: 'tab', href: `#${tab.path}`, dataset: { path: tab.path, exact: tab.exact ? '1' : '' } },
        renderIcon(tab.icon, { size: 21 }),
        h('span', {}, tab.label),
      ),
    ),
    h(
      'button',
      { class: 'tab tab-more', type: 'button', 'aria-label': 'More', onclick: () => setNavOpen(true) },
      renderIcon('layoutGrid', { size: 21 }),
      h('span', {}, 'More'),
    ),
  );

  clear(root()).append(
    h(
      'div',
      { class: 'shell' },
      nav,
      scrim,
      h(
        'div',
        { class: 'main' },
        h('header', { class: 'topbar' }, navToggle, titleIcon, h('div', { class: 'topbar-title' }, title, subtitle), h('div', { class: 'spacer' }), actions, bell.node, modeTopbarBtn, fullscreenTopbarBtn),
        content,
      ),
      tabbar,
    ),
  );
  root().className = '';
  measureTopbar(document.querySelector('.topbar'));
  return { nav, title, titleIcon, subtitle, content, actions, navToggle, scrim, tabbar };
}

/**
 * Opens or closes the mobile navigation drawer.
 *
 * Above 900px the drawer doesn't exist (CSS pins the sidebar open and hides
 * the toggle), so these classes are inert there and it's safe to call this
 * from shared paths like renderRoute.
 */
function setNavOpen(open) {
  if (!shell) return;
  shell.nav.classList.toggle('open', open);
  shell.scrim.classList.toggle('open', open);
  shell.navToggle.setAttribute('aria-expanded', String(open));
  shell.navToggle.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  document.body.classList.toggle('nav-open', open);
}

function openPasswordModal() {
  openModal({
    title: 'Change your password',
    body: buildForm(
      [
        { name: 'current_password', label: 'Current password', type: 'password', required: true, full: true },
        { name: 'new_password', label: 'New password', type: 'password', required: true, full: true, hint: 'At least 8 characters' },
      ],
      {
        submitLabel: 'Update password',
        onSubmit: async (values) => {
          await api.changePassword(values);
          toast('Password updated');
          closeModal();
        },
      },
    ),
  });
}

/* ------------------------------------------------------------------ router */

let shell;
/** The topbar's notification bell for the current shell (staffBell.js). */
let bell;

/**
 * Renders one of the pre-auth pages, full-page, with no app shell around it.
 *
 * `rerender` re-runs the same public route, which is how the signup success
 * screen and the operator console's sign-in/sign-out swap themselves out
 * without a page load.
 */
async function renderPublicRoute(publicRoute) {
  shell = undefined;
  const ownTitle = typeof publicRoute.title === 'function' ? publicRoute.title() : publicRoute.title;
  // The landing dispatcher already names its own brand; every other public
  // page (signup, the operator console, password reset) is platform-owned and
  // keeps the fixed suffix regardless of which marketing site sent someone
  // there.
  document.title = publicRoute.landing || publicRoute.ownTitle ? ownTitle : `${ownTitle} — GymBook`;

  const swap = (node) => {
    clear(root()).append(node);
    root().className = '';
  };

  try {
    const view = await publicRoute.view({
      context: platform,
      navigate,
      rerender: () => renderPublicRoute(publicRoute),
      swap,
    });
    swap(view);
  } catch (err) {
    console.error(err);
    swap(
      h(
        'div',
        { class: 'onboard' },
        h(
          'div',
          { class: 'onboard-card', style: 'text-align:center' },
          h('h1', {}, 'Could not load this page'),
          h('p', { class: 'sub' }, err.message || 'Unexpected error'),
          h('button', { class: 'btn primary', onclick: () => renderPublicRoute(publicRoute) }, 'Try again'),
        ),
      ),
    );
  }
}

let lastRenderedPath = null;

async function renderRoute() {
  const path = currentPath() || homePath();
  const match = ROUTES.map((route) => ({ route, params: path.match(route.pattern) })).find((r) => r.params);

  if (!match) {
    navigate(homePath());
    return;
  }
  // A screen the owner has not given this account (Reports, Expenses): the
  // menu hides it, and a typed or bookmarked address lands on the dashboard.
  const gate = NAV.find((item) => item.perm && item.path && path.startsWith(item.path));
  if (gate && !session.has(gate.perm)) {
    navigate(homePath());
    return;
  }

  setNavOpen(false);
  for (const link of shell.nav.querySelectorAll('.nav-link')) {
    const active = path.startsWith(link.dataset.path);
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  // The phone tab bar mirrors the nav; "More" lights up on any screen that
  // isn't one of its four, so the bar always says where you are.
  let onTab = false;
  for (const tab of shell.tabbar.querySelectorAll('.tab[data-path]')) {
    const active = tab.dataset.exact ? path === tab.dataset.path : path.startsWith(tab.dataset.path);
    onTab ||= active;
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  shell.tabbar.querySelector('.tab-more').classList.toggle('active', !onTab);

  shell.title.textContent = match.route.title;
  shell.subtitle.textContent = match.route.subtitle || '';
  shell.subtitle.hidden = !match.route.subtitle;
  clear(shell.titleIcon);
  if (match.route.icon) shell.titleIcon.append(renderIcon(match.route.icon, { size: 22, stroke: 2 }));
  shell.titleIcon.hidden = !match.route.icon;
  shell.titleIcon.dataset.tone = match.route.iconTone || '';
  clear(shell.actions);
  clear(shell.content).append(skeletonPage(/^\/(dashboard|reports)/.test(path) ? 'cards' : 'list'));
  // A new screen starts at the top. reload() re-enters this function for the
  // same path and must keep the reader's place, so only a changed path resets.
  if (path !== lastRenderedPath) window.scrollTo(0, 0);
  lastRenderedPath = path;

  const context = {
    params: match.params.slice(1),
    setTitle: (text) => {
      shell.title.textContent = text;
    },
    setActions: (...nodes) => clear(shell.actions).append(...nodes.flat().filter(Boolean)),
    reload: renderRoute,
    navigate,
  };

  try {
    const view = await match.route.view(context);
    clear(shell.content).append(view);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return;
    console.error(err);
    clear(shell.content).append(
      h(
        'div',
        { class: 'card' },
        h('h3', {}, 'Could not load this page'),
        h('p', { class: 'muted' }, err.message || 'Unexpected error'),
        h('button', { class: 'btn', onclick: renderRoute }, 'Try again'),
      ),
    );
  }
}

/**
 * Decides what this URL should show, given who is signed in and which gym (if
 * any) the address resolves to. Re-run on every hash change, so it is also
 * what moves between the public pages and the app.
 */
async function dispatch() {
  const path = currentPath();
  // The Capacitor app is the member app and nothing else: the staff app and
  // the landing pages are not part of it, so every other route leads back.
  if (isNativeApp && !path.startsWith('/portal')) {
    navigate('/portal'); // fires hashchange -> dispatch()
    return;
  }
  // The store app has no gym until the member picks one; until then the
  // finder is the only screen there is.
  const findingGym = path === '/portal/find-gym';
  if (needsGymChoice && !findingGym) {
    navigate('/portal/find-gym');
    return;
  }
  useMemberMode(path.startsWith('/portal'));

  // In the store app the gym came from the finder, not an address, so the way
  // out of a gym that has since closed is back to the finder.
  const backToFinder = isNativeApp && !gymLocked;
  if ((platform.missing || platform.closed) && backToFinder && !findingGym) {
    const place = coachBookApp ? 'institute' : 'gym';
    renderNotice(
      platform.missing ? `This ${place} is no longer on ${nativeAppName}` : `This ${place}’s account is closed`,
      `Ask your ${place} about it, or choose another ${place}.`,
      [h('button', { class: 'btn primary', type: 'button', onclick: forgetGym }, coachBookApp ? 'Choose an institute' : 'Choose a gym')],
    );
    return;
  }
  if (platform.missing && !findingGym) {
    renderNotice(
      'No gym at this address',
      `Nothing is set up at "${platform.slug}". Check the spelling, or create a gym with that address.`,
      [
        h('a', { class: 'btn primary', href: `${window.location.origin}/#/signup` }, 'Set up a gym'),
        h('a', { class: 'btn ghost', href: window.location.origin }, 'Back to the site'),
      ],
    );
    return;
  }
  if (platform.closed && !findingGym) {
    renderNotice('This account is closed', 'Contact support if you think this is a mistake.', [
      h('a', { class: 'btn ghost', href: window.location.origin }, 'Back to the site'),
    ]);
    return;
  }

  // "#/login": where staff sign in once an institute's website has taken over
  // "#/" on its own domain. Signed out, it falls through to renderLogin()
  // below; signed in, it goes on to the app; the root domain has no sign-in.
  if (path === '/login' && (session.token || !platform.tenant)) {
    navigate(session.token ? homePath() : '/');
    return;
  }

  const publicRoute = PUBLIC_ROUTES.find((r) => r.pattern.test(path));

  // "#/" means the landing page only on the root domain with nobody signed
  // in. Inside a gym it means the dashboard, and a signed-in dev on the root
  // domain wants their dashboard too rather than bouncing off their own
  // marketing page on every reload. Signup and the console are always public.
  const skipLanding = publicRoute?.landing && Boolean(platform.tenant || session.token);

  // GymBook's own pages keep the default palette even under a gym's address;
  // everything else here — staff app, login, member portal — wears the gym's.
  usePlatformTheme(publicRoute?.platformOwned && !skipLanding);

  if (publicRoute && !skipLanding) {
    await renderPublicRoute(publicRoute);
    return;
  }

  if (!session.token) {
    // A real gym has a login screen; the root domain has nothing to sign into,
    // so send it to the landing page (the hash is non-empty here — an empty
    // one would have matched the landing route above — so this always fires a
    // hashchange, and dispatch() runs again).
    if (!platform.tenant) {
      navigate('/');
      return;
    }
    // On an institute's own domain with its website published, the address
    // itself opens the website; staff sign in at #/login instead.
    if (platform.site?.on_root && (path === '/' || path === '')) {
      await renderPublicRoute(SITE_ROUTE);
      return;
    }
    renderLogin();
    return;
  }

  try {
    // The owner may have changed this account's role or money permissions
    // since it signed in; the menu and screens read the cached copy.
    const me = await api.me();
    session.refreshUser(me?.user);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      renderLogin('Your session expired — please sign in again');
      return;
    }
    throw err;
  }

  if (!shell) shell = renderShell();
  await renderRoute();
}

/**
 * Whether an error means "the server could not be reached".
 *
 * Offline, this arrives one of two ways: a rejected fetch (TypeError) with no
 * service worker in play, or the worker's own JSON 503 stand-in, which it
 * substitutes precisely so failures land here as an ApiError instead of a bare
 * network exception. See public/sw.js.
 */
function isOfflineError(err) {
  if (err instanceof ApiError) return err.status === 503;
  return err instanceof TypeError || !navigator.onLine;
}

/** Set while the "can't reach the server" notice is on screen, so that
 * reconnecting can clear it without anyone tapping anything. */
let awaitingReconnect = false;

/** The member app is GymVym or CoachBook in the store; the web stays GymBook. */
const appBrand = isNativeApp ? nativeAppName : 'GymBook';

/**
 * Which product the offline screen is for. A boot that failed before
 * setVertical() ran never learned it, so fall back to the vertical the last
 * successful boot left for the splash (see setVertical in vertical.js).
 */
function offlineVertical() {
  if (document.body.dataset.vertical) return isLibrary() ? 'library' : 'gym';
  try {
    return localStorage.getItem('gymbook.splash.vertical') === 'library' ? 'library' : 'gym';
  } catch {
    return 'gym';
  }
}

/** The gym's own "no internet" screen. Each vertical gets its own art, so a
 * study hall keeps the plain notice until it has one. The image is in the
 * service worker's shell so it is there with no network. */
function renderGymOffline() {
  const retry = h('button', { class: 'gym-offline-btn', type: 'button' }, 'Try again');
  retry.onclick = () => {
    retry.disabled = true;
    boot();
  };
  clear(root()).append(
    h(
      'div',
      { class: 'gym-offline', role: 'alert' },
      h('img', { class: 'gym-offline-art', src: '/images/portal/offline-gym.webp', alt: '', width: 588, height: 512 }),
      h('h1', {}, 'No internet connection'),
      h('p', {}, 'Could not connect to the internet, please check your internet'),
      retry,
    ),
  );
  root().className = '';
}

/** The installed app has no browser error page behind it: a failed boot would
 * otherwise leave a home-screen icon that opens to "Loading…" forever. */
function renderBootFailure(err) {
  console.error(err);
  if (isOfflineError(err)) {
    awaitingReconnect = true;
    if (offlineVertical() === 'gym') {
      renderGymOffline();
      return;
    }
    renderNotice(
      `Can't reach ${appBrand}`,
      'You appear to be offline. Nothing has been lost — reconnect and this page will pick up where it left off.',
      [h('button', { class: 'btn primary', onclick: () => boot() }, 'Try again')],
    );
    return;
  }
  renderNotice(`Could not start ${appBrand}`, err?.message || 'Unexpected error', [
    h('button', { class: 'btn primary', onclick: () => boot() }, 'Try again'),
  ]);
}

async function boot() {
  installMotion();
  installStickyHeaders();
  try {
    platform = await loadPlatformContext();
    // The real fix for a currency that used to come from /api/health, which
    // never returned one — every gym rendered INR regardless of its setting.
    setCurrency(platform.tenant?.currency);
    // Decides every label in the sidebar and every route title below — must
    // run before buildNav()/buildRoutes(), and before anything reads t().
    // The CoachBook app before an institute is chosen is still CoachBook's.
    setVertical(platform.tenant?.business_type ?? (coachBookApp ? 'coaching' : undefined), platform.tenant?.theme);
    NAV = buildNav();
    ROUTES = buildRoutes();
    document.title = `${gymName()} — ${productTagline()}`;
    // A gym that uploaded a logo installs and appears in the tab strip under
    // its own brand, not GymBook's barbell. A member landing straight on
    // #/portal (their normal entry point — a link or QR code from the gym,
    // not a click-through from the staff app) sees install copy that calls
    // it "<Gym> Member", matching the distinct manifest applyManifestLink()
    // picks for that route.
    applyGymIcons(platform.tenant?.app_icon_url, currentPath().startsWith('/portal') ? `${gymName()} Member` : gymName());
    // The Android launch screen shows this gym's logo next to the app icon
    // while a member is signed in (nativeSplash.js). Held back so the logo
    // download never competes with the first screen.
    const bootTenant = platform.tenant;
    setTimeout(() => syncNativeSplash(bootTenant), 2500);
    await dispatch();
    awaitingReconnect = false;
  } catch (err) {
    renderBootFailure(err);
  }
}

// The Android app asks here on every back press (MainActivity.java), and
// leaves to the home screen when this answers false: nothing left to close.
if (isNativeApp) window.gymvymBack = handleBackButton;

window.addEventListener('hashchange', () => {
  dispatch().catch(renderBootFailure);
});

window.addEventListener('online', () => {
  if (awaitingReconnect) boot();
});

/* An installed app can sit in the background for days without reloading, so
 * a palette the owner changed on another device would never reach it. Ask
 * again whenever it comes back into view — one small public call — and
 * repaint only if the theme actually moved. */
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !platform.tenant) return;
  try {
    const { tenant } = await api.tenantContext();
    if (tenant?.theme && tenant.theme !== getAppTheme()) {
      platform = { ...platform, tenant: { ...platform.tenant, theme: tenant.theme } };
      setAppTheme(tenant.theme);
    }
  } catch {
    // Offline or a blip: keep the current palette, try again next time.
  }
});

/** Drops the session and shows whatever this address offers signed-out
 * visitors — a gym's login card, or the landing page on the root domain. */
/**
 * The Sign out button: on a shared desk PC, the next person to sign in must
 * not keep getting this person's alerts, so this browser is released first —
 * while the session that can do that still exists. Bounded, so a dead
 * network never holds up signing out.
 */
async function signOutHere() {
  await Promise.race([releaseStaffPush(), new Promise((resolve) => setTimeout(resolve, 2000))]);
  signOut();
}

function signOut(message) {
  bell?.stop();
  bell = undefined;
  session.clear();
  shell = undefined;
  lastRenderedPath = null;
  if (platform.tenant) {
    renderLogin(typeof message === 'string' ? message : undefined);
    return;
  }
  if (currentPath() === '/' || currentPath() === '') {
    renderPublicRoute(PUBLIC_ROUTES[0]);
  } else {
    navigate('/'); // fires hashchange -> dispatch()
  }
}

window.addEventListener('gymbook:signed-out', () => {
  signOut('Your session expired — please sign in again');
});

// The member portal manages its own session entirely inside views/portal.js —
// api.js already cleared memberSession by the time this fires, so all that's
// needed here is to re-enter the portal route, which will now paint its
// sign-in screen instead of the app shell. A no-op anywhere else: nothing
// outside the portal depends on a member session.
window.addEventListener('gymbook:member-signed-out', () => {
  if (currentPath().startsWith('/portal')) dispatch().catch(renderBootFailure);
});

// A member signed in or out: the Android launch screen's logo follows.
window.addEventListener('gymbook:member-session', () => syncNativeSplash(platform.tenant));

// Raised by the settings page after a rename or logo change. Repainting the brand
// element beats rebuilding the shell and losing scroll position.
window.addEventListener('gymbook:gym-updated', (event) => {
  platform = { ...platform, tenant: event.detail };
  if (event.detail?.theme) setAppTheme(event.detail.theme);
  document.title = `${gymName()} — ${productTagline()}`;
  applyGymIcons(platform.tenant?.app_icon_url, gymName());
  const brand = shell?.nav.querySelector('.brand');
  if (brand) fillBrand(brand);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') setNavOpen(false);
});

/* Rotating a phone to landscape, or dragging a desktop window wider, can cross
 * 900px while the drawer is open — the drawer styles stop applying but
 * body.nav-open would keep the page unscrollable. */
window.matchMedia('(min-width: 901px)').addEventListener('change', (event) => {
  if (event.matches) setNavOpen(false);
});

function updateFullscreenButtons(active = isFullscreen()) {
  document.body.classList.toggle('is-fullscreen', active);
  const label = active ? 'Exit Fullscreen' : 'Enter Fullscreen Mode';
  const icon = active ? 'minimize' : 'maximize';

  const topbarBtn = document.getElementById('btn-fullscreen-topbar');
  if (topbarBtn) {
    topbarBtn.title = label;
    topbarBtn.setAttribute('aria-label', label);
    setControlIcon(topbarBtn, icon);
  }
  const sidebarBtn = document.getElementById('btn-fullscreen-sidebar');
  if (sidebarBtn) {
    sidebarBtn.title = label;
    setControlIcon(sidebarBtn, icon, 'Fullscreen');
  }
  const checkinBtn = document.getElementById('btn-fullscreen-checkin');
  if (checkinBtn) {
    checkinBtn.title = label;
    setControlIcon(checkinBtn, icon, active ? 'Exit Fullscreen' : 'Kiosk Fullscreen');
  }
}

onFullscreenChange((active) => {
  updateFullscreenButtons(active);
});

/** The boot splash in index.html stays up until the first screen — whichever
 * renderer paints it, a login card, the shell's skeleton or a boot-failure
 * notice — lands in #app, then fades out and removes itself. Watching #app
 * rather than calling this from each renderer means a new entry path can't
 * forget to. */
function dismissSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const observer = new MutationObserver(() => {
    if (!root().childElementCount) return;
    observer.disconnect();
    // The Android app's launch screen (BrandSplash.java) covers this one.
    hideNativeSplash();
    splash.classList.add('is-done');
    // A timer, not transitionend: under reduced motion there's no transition
    // to end. Matches the 0.32s fade in app.css with a little to spare.
    setTimeout(() => splash.remove(), 400);
  });
  observer.observe(root(), { childList: true });
}

dismissSplash();
boot();

// The Android app asks Google Play for a newer build once per launch and, if one
// is out, hands over to Play's full-screen update (appUpdate.js). Held back so
// it never competes with the first screen; a no-op in a browser.
setTimeout(updateIfAvailable, 3000);
