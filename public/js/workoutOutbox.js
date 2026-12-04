import { api, ApiError } from './api.js';
import { memberLocal } from './memberSync.js';

/**
 * Finished workouts waiting on this phone for a signal.
 *
 * A gym in a basement drops the connection mid-session, and Finish is the one
 * moment the logger needs the server. So Finish never sends straight away: it
 * puts the workout here first, then tries. Whatever does not get through —
 * no signal, a reply lost on the way back, the app closed mid-send — stays
 * queued and goes up the next time the phone is online, in the order the
 * workouts were finished.
 *
 * Each workout carries a `client_id` made when the session started. The
 * server keeps one log per id (POST /portal/workouts/logs), so a workout sent
 * twice — a retry after a lost reply, two tabs draining at once, the same
 * session finished on two phones — is still one entry in history.
 *
 * Entries are scoped by gym and member (memberLocal) and wiped at sign-out.
 */

const store = memberLocal('portal.workoutOutbox');

/** How often a phone with something queued looks for a signal again. */
const RETRY_MS = 30_000;

const readQueue = () => {
  const list = store.read();
  return Array.isArray(list) ? list.filter((entry) => entry && entry.client_id && entry.payload) : [];
};

/** A new id for a workout session — on the payload's client_id. */
export function newWorkoutClientId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The queue, oldest first: { client_id, payload, queued_at, error? }. */
export const queuedWorkouts = readQueue;

/**
 * Puts a finished workout in the queue. `payload` is the POST body and must
 * carry its client_id; queuing the same one again replaces it. Returns false
 * when the phone would not store it — the caller then has to send it itself.
 */
export function queueWorkout(payload) {
  const list = readQueue().filter((entry) => entry.client_id !== payload.client_id);
  list.push({ client_id: payload.client_id, payload, queued_at: Date.now() });
  return store.write(list);
}

/** Read fresh each time: another tab, or a sign-in, may have changed it. */
function settle(clientId, change) {
  const list = readQueue();
  const next = change ? list.map((entry) => (entry.client_id === clientId ? change(entry) : entry)) : list.filter((e) => e.client_id !== clientId);
  store.write(next.length ? next : null);
}

/**
 * Whether a failed send is worth trying again later: the network, the server
 * being down or busy, or a session that has to be signed back in. Anything
 * else — the server refusing the workout itself — will not change by waiting.
 */
export function isRetryable(err) {
  if (!(err instanceof ApiError)) return true;
  return err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500;
}

let draining = null;

/**
 * Sends everything queued, oldest first. Resolves to { sent, left }: `sent`
 * maps each client_id that reached the server to its reply. Stops at the
 * first send that fails for want of a signal — the rest would fail too. A
 * workout the server refuses outright keeps its place, with the reason, and
 * is tried again next time, rather than being thrown away. One drain at a
 * time; a second call joins the one running.
 */
export function syncQueuedWorkouts() {
  if (!draining) {
    draining = (async () => {
      const sent = new Map();
      for (const entry of readQueue()) {
        try {
          const res = await api.portal.saveWorkoutLog(entry.payload);
          settle(entry.client_id, null);
          sent.set(entry.client_id, res);
        } catch (err) {
          if (isRetryable(err)) break;
          settle(entry.client_id, (e) => ({ ...e, error: err.message || 'Refused by the server' }));
        }
      }
      if (sent.size) {
        window.dispatchEvent(new CustomEvent('gymbook:workouts-synced', { detail: { count: sent.size } }));
      }
      return { sent, left: readQueue().length };
    })().finally(() => {
      draining = null;
    });
  }
  return draining;
}

const drainIfQueued = () => {
  if (readQueue().length) syncQueuedWorkouts().catch(() => {});
};

// The signal came back, the app came back to the front, or just a while
// passed: any of them may be the moment a queued workout can go.
if (typeof window !== 'undefined' && globalThis.localStorage) {
  window.addEventListener('online', drainIfQueued);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') drainIfQueued();
  });
  // unref: in a Node test this timer must not hold the process open.
  setInterval(drainIfQueued, RETRY_MS).unref?.();
}
