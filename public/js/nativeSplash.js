/**
 * The Android app's co-brand launch ("GymVym × <gym>", BrandSplash.java):
 * the app icon slides aside for the gym's logo while the page boots. Native
 * code draws it before this page exists, so the page's part is to keep the
 * app's copy of the logo current — handed over while a member is signed in to
 * a gym that has one, taken back otherwise — and to say when its first screen
 * is up so the launch screen can go. On the web, and in an app build without
 * the plugin, every export is a no-op.
 */
import { isNativeApp, memberSession, serverOrigin, serverUrl } from './api.js';

const PLUGIN = 'BrandSplash';
const available = isNativeApp && Boolean(window.Capacitor?.isPluginAvailable?.(PLUGIN));
const call = (method, options = {}) => window.Capacitor.nativePromise(PLUGIN, method, options);

/** The logo_url last handed to the app, so a boot only sends a new logo. */
const SENT_KEY = 'gymbook.brandSplash.logo';
/** Longest side in px: the launch screen shows it at up to ~220dp. */
const SIZE = 512;

function sentUrl() {
  try {
    return localStorage.getItem(SENT_KEY);
  } catch {
    return null;
  }
}

function setSent(url) {
  try {
    if (url) localStorage.setItem(SENT_KEY, url);
    else localStorage.removeItem(SENT_KEY);
  } catch {
    /* storage blocked: the logo is just sent again next time */
  }
}

/** The logo redrawn as PNG — whatever was uploaded (SVG included), Android
 * can always decode the result. Returns base64 without the data: prefix. */
function logoPng(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const cross = serverOrigin(url);
    if (cross) img.crossOrigin = cross;
    img.onload = () => {
      const w0 = img.naturalWidth || SIZE;
      const h0 = img.naturalHeight || SIZE;
      const scale = Math.min(1, SIZE / Math.max(w0, h0));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w0 * scale));
      canvas.height = Math.max(1, Math.round(h0 * scale));
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/png').split(',')[1]);
    };
    img.onerror = () => reject(new Error('logo did not load'));
    img.src = serverUrl(url);
  });
}

let syncing = Promise.resolve();

/**
 * Brings the app's copy of the logo in line with this gym and session. Run
 * after boot and whenever the member signs in or out (api.js raises
 * gymbook:member-session). Calls queue, so a sign-out can't be overtaken by a
 * slower upload from just before it.
 */
export function syncNativeSplash(tenant) {
  if (!available) return syncing;
  syncing = syncing
    .catch(() => {})
    .then(async () => {
      const url = memberSession.token && tenant?.logo_url ? tenant.logo_url : null;
      if (url === sentUrl()) return;
      if (!url) {
        await call('forget');
        setSent(null);
        return;
      }
      await call('remember', { png: await logoPng(url) });
      setSent(url);
    })
    .catch(() => {
      /* offline or a broken logo: the launch keeps whatever it had */
    });
  return syncing;
}

/** The page's first screen is up: the launch screen may go. */
export function hideNativeSplash() {
  if (available) call('hide').catch(() => {});
}
