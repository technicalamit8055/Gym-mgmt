/**
 * Google Play in-app updates for the Android app.
 *
 * The AppUpdate plugin (@capawesome/capacitor-app-update, synced into android/)
 * asks Play whether a newer build is on the store and can hand over to Play's
 * full-screen "immediate" update flow. In a browser, on iOS, or in an older app
 * build without the plugin, every export resolves quietly: checkForUpdate()
 * gives { available: false } and the update functions do nothing.
 */
import { isNativeApp } from './api.js';

const PLUGIN = 'AppUpdate';
const supported = isNativeApp
  && window.Capacitor?.getPlatform?.() === 'android'
  && Boolean(window.Capacitor?.isPluginAvailable?.(PLUGIN));
const call = (method, options = {}) => window.Capacitor.nativePromise(PLUGIN, method, options);

/** Play's UpdateAvailability.UPDATE_AVAILABLE / UPDATE_IN_PROGRESS. */
const UPDATE_AVAILABLE = 2;
const UPDATE_IN_PROGRESS = 3;

/** AppUpdateResultCode values returned by performImmediateUpdate. */
export const UpdateResult = Object.freeze({
  OK: 0,
  CANCELED: 1,
  FAILED: 2,
  NOT_AVAILABLE: 3,
  NOT_ALLOWED: 4,
  INFO_MISSING: 5,
});

export function inAppUpdatesSupported() {
  return supported;
}

/**
 * Asks Play whether a newer version is published.
 * Resolves { available, immediateAllowed, inProgress, versionCode, currentVersionCode };
 * never rejects (a sideloaded or debug build has no Play listing to compare with).
 */
export async function checkForUpdate() {
  const none = { available: false, immediateAllowed: false, inProgress: false, versionCode: null, currentVersionCode: null };
  if (!supported) return none;
  try {
    const info = await call('getAppUpdateInfo');
    return {
      available: info?.updateAvailability === UPDATE_AVAILABLE,
      immediateAllowed: Boolean(info?.immediateUpdateAllowed),
      inProgress: info?.updateAvailability === UPDATE_IN_PROGRESS,
      versionCode: info?.availableVersionCode ?? null,
      currentVersionCode: info?.currentVersionCode ?? null,
    };
  } catch {
    return none;
  }
}

/**
 * Opens Play's full-screen immediate update. Resolves an UpdateResult code;
 * NOT_AVAILABLE off Android or when the plugin is missing.
 */
export async function startImmediateUpdate() {
  if (!supported) return UpdateResult.NOT_AVAILABLE;
  try {
    const result = await call('performImmediateUpdate');
    return typeof result?.code === 'number' ? result.code : UpdateResult.FAILED;
  } catch {
    return UpdateResult.FAILED;
  }
}

/**
 * Checks Play and, when a newer build is out (or an immediate update was left
 * half-done) and Play allows it, starts the immediate flow. Resolves true when
 * the flow was started.
 */
export async function updateIfAvailable() {
  const info = await checkForUpdate();
  if (!info.inProgress && !(info.available && info.immediateAllowed)) return false;
  await startImmediateUpdate();
  return true;
}

/** Sends the member to the app's Play Store page; a no-op off Android. */
export async function openStoreListing() {
  if (!supported) return;
  try {
    await call('openAppStore');
  } catch {
    /* no Play Store on this device */
  }
}
