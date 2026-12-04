/**
 * Install, update and offline plumbing for the installed app.
 *
 * Loaded ahead of app.js (see index.html) because the first thing it does is
 * repoint the manifest link at *this gym's* manifest — a browser that has
 * already read the generic one would install "GymBook" pointing at the root
 * domain instead of the gym the owner is actually looking at.
 */
import { isNativeApp, pathPrefix } from './api.js';
import { h, openModal, renderIcon, toast } from './ui.js';
import { currentVerticalKey } from './vertical.js';

const DISMISSED_KEY = 'gymbook.install.dismissed';
/** Mirrors the banner's presence onto <body>, which is how app.css lifts the
 * toasts clear of it — the two share the bottom edge of the screen. */
const BANNER_FLAG = 'has-install-banner';

/* ---------------------------------------------------------------- manifest */

/**
 * Points <link rel="manifest"> at the tenant-scoped manifest — and, while on
 * the member portal, at that tenant's *member* manifest instead of the staff
 * one, so a member installing from /#/portal gets an icon that opens back
 * into the portal rather than the staff dashboard's login screen.
 *
 * Two gyms addressed by path (/g/acme/, /g/pulse/) share one origin, so a
 * single static manifest would give both installs the same name, icon and
 * start_url. The server generates the manifest per gym (and per persona);
 * this picks the right URL for the address this tab was opened at.
 *
 * Re-run on every hashchange, not just at load: a browser reads whichever
 * manifest is linked at the moment install is triggered, and a tab can move
 * between the staff app and #/portal (e.g. the "Open the member app" link on
 * the staff login screen) without a full reload in between.
 */
function applyManifestLink() {
  const link = document.querySelector('link[rel="manifest"]');
  if (!link || !pathPrefix) return;
  const isPortal = window.location.hash.replace(/^#/, '').startsWith('/portal');
  link.href = `${pathPrefix}/${isPortal ? 'portal-manifest.webmanifest' : 'manifest.webmanifest'}`;
}

/* ------------------------------------------------------------- gym branding */

/** index.html hardcodes GymBook's own icons — the only markup a browser has
 * before the tenant's vertical is known. Held so a gym that clears its logo
 * can be put back without a reload. */
const DEFAULT_APPLE_ICON = document.querySelector('link[rel="apple-touch-icon"]')?.href;
const DEFAULT_FAVICONS = [...document.querySelectorAll('link[rel="icon"]')];

/** SeatBook's and CoachBook's own marks, mirroring the iconDir split in
 * src/verticals.js — a library or institute with no uploaded logo installs
 * with the book or the graduation cap, not the barbell index.html declares.
 * A gym has no entry: index.html's own icons are its defaults. */
const VERTICAL_ICON_DIR = { library: '/icons/library', coaching: '/icons/coaching' };
const VERTICAL_BRAND = { gym: 'GymBook', library: 'SeatBook', coaching: 'CoachBook' };
const brandName = () => VERTICAL_BRAND[currentVerticalKey()] || VERTICAL_BRAND.gym;

/** What the install banner/modal/toast call the app. Defaults to the
 * vertical's own brand until applyGymIcons() names a real gym — set once at
 * boot from platform.tenant, which is known before any of these can fire. */
let appName = brandName();

/**
 * Swaps in the gym's own logo as the home-screen and tab icon, and names it
 * in the install UI instead of the generic GymBook/SeatBook brand.
 *
 * iOS ignores the manifest entirely for "Add to Home Screen" and reads
 * <link rel="apple-touch-icon"> off the live document at the moment you tap it
 * — so pointing it at this gym once the tenant is known is all iPhones need,
 * even though that happens after first paint. Browsers re-read the favicon
 * link the same way.
 *
 * @param {string|null|undefined} iconUrl `app_icon_url` from
 *   /api/platform/tenant. Null (no logo, or one just removed) restores this
 *   vertical's own default icon — GymBook's barbell, or SeatBook's book for a
 *   library tenant, rather than always falling back to whatever index.html
 *   happened to declare.
 * @param {string|null|undefined} name What to call the app in install copy —
 *   pass the gym's own name (app.js's gymName()) once it's known. Falls back
 *   to the vertical brand when absent.
 */
export function applyGymIcons(iconUrl, name) {
  appName = name || brandName();
  const iconDir = VERTICAL_ICON_DIR[currentVerticalKey()];
  const defaultAppleIcon = iconDir ? `${iconDir}/apple-touch-icon.png` : DEFAULT_APPLE_ICON;
  const defaultFavicons = iconDir
    ? [
        { href: `${iconDir}/favicon-32.png`, sizes: '32x32' },
        { href: `${iconDir}/icon-192.png`, sizes: '192x192' },
      ].map((f) => h('link', { rel: 'icon', type: 'image/png', ...f }))
    : DEFAULT_FAVICONS;

  for (const link of document.querySelectorAll('link[rel="apple-touch-icon"]')) {
    if (iconUrl || defaultAppleIcon) link.href = iconUrl || defaultAppleIcon;
  }

  // Replaced rather than repointed: the markup declares two favicon sizes, and
  // a gym's icon is not either of the sizes they claim.
  for (const link of document.querySelectorAll('link[rel="icon"]')) link.remove();
  if (iconUrl) {
    document.head.append(h('link', { rel: 'icon', href: iconUrl }));
  } else {
    document.head.append(...defaultFavicons);
  }
}

/* -------------------------------------------------------------- detection */

export const isStandalone = () =>
  // The Capacitor app is installed by definition — never offer to install it.
  isNativeApp ||
  window.matchMedia('(display-mode: standalone)').matches ||
  window.matchMedia('(display-mode: fullscreen)').matches ||
  // iOS never implemented beforeinstallprompt or, until recently, the
  // display-mode query — this non-standard flag is how Safari reports it.
  window.navigator.standalone === true;

export const isIos = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  // iPadOS 13+ reports itself as a Mac; the touch points give it away.
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ---------------------------------------------------------------- install */

/** Chrome's deferred beforeinstallprompt event, or null if it hasn't fired. */
let installEvent = null;
const listeners = new Set();

/** Whether offering "Install app" would lead anywhere on this browser. */
export const canInstall = () =>
  !isStandalone() && (Boolean(installEvent) || (isIos() && !isStandalone()));

/** Notified whenever canInstall() changes, so the shell can show or hide its
 * install button without polling. */
export function onInstallChange(callback) {
  listeners.add(callback);
  callback(canInstall());
  return () => listeners.delete(callback);
}

const notify = () => listeners.forEach((cb) => cb(canInstall()));

window.addEventListener('beforeinstallprompt', (event) => {
  // Without this Chrome shows its own mini-infobar and the event is spent, so
  // the sidebar button would have nothing left to trigger.
  event.preventDefault();
  installEvent = event;
  notify();
  maybeShowBanner();
});

window.addEventListener('appinstalled', () => {
  installEvent = null;
  localStorage.setItem(DISMISSED_KEY, 'installed');
  document.querySelector('.install-banner')?.remove();
  document.body.classList.remove(BANNER_FLAG);
  notify();
  toast(`${appName} is installed — open it from your home screen`);
});

/** iOS has no programmatic install, so the only honest thing to offer is the
 * exact sequence of taps, naming the buttons as Safari labels them. */
function showIosInstructions() {
  openModal({
    title: `Add ${appName} to your home screen`,
    body: h(
      'div',
      { class: 'install-steps' },
      h('p', { class: 'muted' }, 'iPhone and iPad install web apps from Safari itself:'),
      h(
        'ol',
        {},
        h('li', {}, 'Open this page in ', h('strong', {}, 'Safari'), ' (Chrome on iOS cannot install apps).'),
        h('li', {}, 'Tap the ', h('strong', {}, 'Share'), ' button — the square with an arrow, at the bottom of the screen.'),
        h('li', {}, 'Scroll down and tap ', h('strong', {}, 'Add to Home Screen'), '.'),
        h('li', {}, 'Tap ', h('strong', {}, 'Add'), `. ${appName} then opens full-screen, without the browser bars.`),
      ),
    ),
  });
}

/**
 * Runs the install flow this browser actually supports.
 * @returns {Promise<boolean>} true once an install was accepted.
 */
export async function promptInstall() {
  if (installEvent) {
    const event = installEvent;
    // A beforeinstallprompt event is single-use: whether the user accepts or
    // dismisses, holding on to it would only produce an "already used" error.
    installEvent = null;
    notify();
    event.prompt();
    const { outcome } = await event.userChoice;
    if (outcome !== 'accepted') toast('You can install later from the sidebar', 'info');
    return outcome === 'accepted';
  }

  if (isIos()) {
    showIosInstructions();
    return false;
  }

  openModal({
    title: `Install ${appName}`,
    body: h(
      'div',
      { class: 'install-steps' },
      h(
        'p',
        { class: 'muted' },
        'Your browser installs apps from its own menu. Look for “Install app”, “Add to Home screen” or an install icon in the address bar.',
      ),
      h('p', { class: 'muted' }, 'Chrome, Edge and Samsung Internet on Android all support it; on iPhone and iPad, use Safari.'),
    ),
  });
  return false;
}

/* ---------------------------------------------------- member Home reminder */

/** The member Home's "install the app" card snoozes like push.js's
 * notification card — longer each time "Not now" is tapped — rather than
 * being dismissed for good the way the one-time banner below is. Scoped per
 * gym: two gyms on one origin are two separate installs. */
const INSTALL_PRIMER_KEY = `gymbook.install.reminder${pathPrefix ? `.${pathPrefix.slice(3)}` : ''}`;
const INSTALL_SNOOZE_DAYS = [2, 5, 10, 21, 30];
const DAY_MS = 24 * 60 * 60 * 1000;

function readInstallPrimer() {
  try {
    const value = JSON.parse(localStorage.getItem(INSTALL_PRIMER_KEY));
    if (value && typeof value === 'object') return { count: Number(value.count) || 0, until: Number(value.until) || 0 };
  } catch {
    // Missing, unreadable or storage blocked: never snoozed.
  }
  return { count: 0, until: 0 };
}

/** Whether the Home install card may show now (it still needs canInstall()). */
export const installPrimerDue = (now = Date.now()) => readInstallPrimer().until <= now;

export function snoozeInstallPrimer(now = Date.now()) {
  const { count } = readInstallPrimer();
  const days = INSTALL_SNOOZE_DAYS[Math.min(count, INSTALL_SNOOZE_DAYS.length - 1)];
  try {
    localStorage.setItem(INSTALL_PRIMER_KEY, JSON.stringify({ count: count + 1, until: now + days * DAY_MS }));
  } catch {
    // Storage blocked: the card simply comes back next visit.
  }
}

/* ----------------------------------------------------------------- banner */

/** A one-time nudge, and only where it can be acted on. Dismissing it is
 * remembered — a front-desk PC that will never be installed should not be
 * asked twice. */
function maybeShowBanner() {
  if (!canInstall() || isStandalone()) return;
  if (localStorage.getItem(DISMISSED_KEY)) return;
  if (document.querySelector('.install-banner')) return;

  const dismiss = () => {
    banner.remove();
    document.body.classList.remove(BANNER_FLAG);
  };

  const banner = h(
    'div',
    { class: 'install-banner', role: 'region', 'aria-label': `Install ${appName}` },
    h('span', { class: 'install-icon' }, renderIcon('download', { size: 20 })),
    h(
      'div',
      { class: 'install-copy' },
      h('strong', {}, `Install ${appName}`),
      h('span', { class: 'muted' }, 'Full screen, opens from your home screen, works offline.'),
    ),
    h(
      'button',
      {
        class: 'btn primary sm',
        onclick: () => {
          // Either the browser takes over with its own prompt, or a modal
          // explains how — the banner has said all it can say either way.
          dismiss();
          promptInstall();
        },
      },
      'Install',
    ),
    h(
      'button',
      {
        class: 'btn ghost sm',
        'aria-label': 'Dismiss',
        onclick: () => {
          localStorage.setItem(DISMISSED_KEY, String(Date.now()));
          dismiss();
        },
      },
      renderIcon('close', { size: 15 }),
    ),
  );
  document.body.append(banner);
  document.body.classList.add(BANNER_FLAG);
}

/* --------------------------------------------------------------- updates */

/** Offers the waiting worker rather than swapping it in silently: a reload
 * mid-shift would discard whatever half-filled form is on screen. */
function offerUpdate(registration) {
  if (document.querySelector('.toast-update')) return;

  const node = h(
    'div',
    { class: 'toast info toast-update' },
    h('span', {}, `A new version of ${appName} is ready.`),
    h(
      'button',
      {
        class: 'btn sm primary',
        onclick: () => {
          // The reload comes from controllerchange, once the new worker has
          // actually taken over — reloading here would just re-run the old one.
          reloadOnControllerChange = true;
          registration.waiting?.postMessage('gymbook:skip-waiting');
          node.remove();
        },
      },
      'Reload',
    ),
    h('button', { class: 'btn sm ghost', onclick: () => node.remove() }, 'Later'),
  );
  document.getElementById('toasts').append(node);
}

/** How often a long-lived window re-checks for a deploy. A check-in desk is
 * left open for days at a time, and a browser only looks for a new worker on
 * navigation — which such a tab never does. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;

function watchForUpdates(registration) {
  if (registration.waiting && navigator.serviceWorker.controller) offerUpdate(registration);

  setInterval(() => registration.update().catch(() => {}), UPDATE_CHECK_MS);

  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    if (!installing) return;
    installing.addEventListener('statechange', () => {
      // No controller means this is the very first install, not an update —
      // there is nothing for the user to reload into.
      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
        offerUpdate(registration);
      }
    });
  });
}

/** Set only by the update prompt's Reload button. The worker calls claim() as
 * soon as it activates, which fires controllerchange on the very first visit
 * too — reloading on that one would yank the page out from under someone who
 * is mid-way through typing their password. */
let reloadOnControllerChange = false;

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // Service workers need a secure context. localhost counts; a plain-http LAN
  // address (a front-desk PC hitting 192.168.x.x) does not, and registering
  // there only throws.
  if (!window.isSecureContext) return;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloadOnControllerChange) return;
    reloadOnControllerChange = false;
    window.location.reload();
  });

  window.addEventListener('load', async () => {
    try {
      // Scope '/' so one worker serves the root domain and every /g/<slug> gym
      // on this origin; /sw.js sits at the root, which is what permits it.
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      watchForUpdates(registration);
    } catch (err) {
      console.warn('Service worker registration failed:', err);
    }
  });
}

/* -------------------------------------------------------------- connection */

/** Standalone apps have no browser reload button and no network error page of
 * their own, so losing connectivity has to be visible in-app. */
function watchConnection() {
  window.addEventListener('offline', () => {
    document.body.classList.add('is-offline');
    // In the member app a workout keeps logging offline (workoutOutbox.js), so
    // telling a member mid-set that nothing saves would be wrong.
    const member = window.location.hash.startsWith('#/portal');
    toast(
      member
        ? "You're offline — workouts keep saving on this phone and sync when you reconnect"
        : "You're offline — check-ins and edits won't save until you reconnect",
      'error',
    );
  });
  window.addEventListener('online', () => {
    document.body.classList.remove('is-offline');
    toast('Back online');
  });
  if (!navigator.onLine) document.body.classList.add('is-offline');
}

// The Capacitor app ships its pages inside the APK, so it has no manifest to
// install from and nothing for a service worker to cache.
if (!isNativeApp) {
  applyManifestLink();
  // The manifest link also needs correcting if this tab moves between the
  // staff app and #/portal without a full reload — see applyManifestLink().
  window.addEventListener('hashchange', applyManifestLink);
  registerServiceWorker();
}
watchConnection();
if (isStandalone()) document.body.classList.add('is-installed');
// Safari fires no beforeinstallprompt, so the iOS nudge has to be offered on
// its own — after first paint, so it never competes with the login screen.
if (isIos()) window.addEventListener('load', () => setTimeout(maybeShowBanner, 1200));
