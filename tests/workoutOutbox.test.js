import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

/*
 * The member app's queue of workouts finished without a signal
 * (public/js/workoutOutbox.js), run against a stand-in for the browser: a
 * localStorage, a window and a fetch whose answers each test decides. The
 * server side of the same promise — one log per client_id — is in
 * tests/fitness.test.js ("workouts finished offline").
 */

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};
const events = new EventTarget();
globalThis.window = {
  location: { pathname: '/g/basement-gym/', host: 'localhost', origin: 'http://localhost' },
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
};
globalThis.document = { visibilityState: 'visible', addEventListener() {} };

/** What the "server" does with the next requests: a function per call. */
let answer = () => new Response('{}', { status: 201 });
const sent = [];
globalThis.fetch = async (url, init = {}) => {
  sent.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
  return answer(sent.length, sent.at(-1));
};
const offline = () => {
  throw new TypeError('Failed to fetch');
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const { memberSession } = await import('../public/js/api.js');
const { clearMemberDeviceData, hasUnsyncedMemberState, memberLocal, memberSynced } = await import('../public/js/memberSync.js');
const { newWorkoutClientId, queueWorkout, queuedWorkouts, syncQueuedWorkouts } = await import('../public/js/workoutOutbox.js');

const workout = (clientId) => ({
  client_id: clientId,
  workout_name: 'Leg day',
  duration_seconds: 2400,
  ended_at: new Date().toISOString(),
  sets: [{ exercise_name: 'Back Squat', muscle_group: 'legs', set_type: 'normal', weight_kg: 100, reps: 5, completed: true }],
});

const signIn = (id) => memberSession.save(`token-${id}`, { id, first_name: `Member ${id}` });

beforeEach(() => {
  store.clear();
  sent.length = 0;
  answer = () => json(201, { log: { id: 1 }, prs: [] });
  signIn(7);
});

describe('workout outbox', () => {
  it('makes a distinct id for every session', () => {
    const ids = new Set(Array.from({ length: 50 }, newWorkoutClientId));
    assert.equal(ids.size, 50);
    for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{8,64}$/, 'the shape the server accepts');
  });

  it('keeps a workout finished offline and sends it once the signal is back', async () => {
    assert.equal(queueWorkout(workout('w-offline-1')), true);
    answer = offline;
    const first = await syncQueuedWorkouts();
    assert.equal(first.sent.size, 0);
    assert.equal(first.left, 1, 'still on the phone');
    assert.equal(queuedWorkouts()[0].error, undefined, 'no signal is not a refusal');

    answer = () => json(201, { log: { id: 41 }, prs: [] });
    let announced = 0;
    window.addEventListener('gymbook:workouts-synced', (e) => (announced += e.detail.count), { once: true });
    const second = await syncQueuedWorkouts();
    assert.equal(second.sent.get('w-offline-1').log.id, 41);
    assert.equal(second.left, 0);
    assert.deepEqual(queuedWorkouts(), []);
    assert.equal(announced, 1);

    const posted = sent.at(-1);
    assert.match(posted.url, /\/g\/basement-gym\/api\/portal\/workouts\/logs$/);
    assert.equal(posted.method, 'POST');
    assert.equal(posted.body.client_id, 'w-offline-1', 'the id the server de-duplicates on');
  });

  it('treats the service worker’s offline 503 and a lost reply as "try again later"', async () => {
    queueWorkout(workout('w-503'));
    answer = () => json(503, { error: "You're offline", code: 'offline' });
    assert.equal((await syncQueuedWorkouts()).left, 1);
    answer = () => json(504, { error: 'Gateway timeout' });
    assert.equal((await syncQueuedWorkouts()).left, 1);
    assert.equal(queuedWorkouts()[0].error, undefined);
  });

  it('sends in the order finished, and stops at the first one without a signal', async () => {
    queueWorkout(workout('w-a'));
    queueWorkout(workout('w-b'));
    queueWorkout(workout('w-c'));
    answer = (n) => (n === 1 ? json(201, { log: { id: 1 }, prs: [] }) : offline());
    const result = await syncQueuedWorkouts();
    assert.deepEqual([...result.sent.keys()], ['w-a']);
    assert.equal(sent.length, 2, 'no point trying the third with the second just failed');
    assert.deepEqual(
      queuedWorkouts().map((e) => e.client_id),
      ['w-b', 'w-c'],
    );
  });

  it('never throws away a workout the server refuses — it keeps it with the reason', async () => {
    queueWorkout(workout('w-refused'));
    queueWorkout(workout('w-fine'));
    answer = (_n, req) =>
      req.body.client_id === 'w-refused' ? json(400, { error: 'Some sets need attention' }) : json(201, { log: { id: 9 }, prs: [] });
    const result = await syncQueuedWorkouts();
    assert.deepEqual([...result.sent.keys()], ['w-fine'], 'one refusal does not hold up the rest');
    const [kept] = queuedWorkouts();
    assert.equal(kept.client_id, 'w-refused');
    assert.equal(kept.error, 'Some sets need attention');
  });

  it('queues the same workout once however often Finish is tapped', () => {
    queueWorkout(workout('w-twice'));
    queueWorkout(workout('w-twice'));
    assert.equal(queuedWorkouts().length, 1);
  });

  it('runs one send at a time, so two triggers cannot post the same workout twice', async () => {
    queueWorkout(workout('w-once'));
    let release;
    answer = () => new Promise((resolve) => (release = () => resolve(json(201, { log: { id: 3 }, prs: [] }))));
    const a = syncQueuedWorkouts();
    const b = syncQueuedWorkouts();
    assert.equal(a, b, 'the second call joins the first');
    await new Promise((r) => setTimeout(r, 0));
    release();
    await a;
    assert.equal(sent.length, 1);
  });

  it('keeps each member’s queue to themselves on a shared phone', () => {
    queueWorkout(workout('w-member-7'));
    signIn(8);
    assert.deepEqual(queuedWorkouts(), []);
    signIn(7);
    assert.equal(queuedWorkouts().length, 1);
  });
});

describe('signing out on a shared phone', () => {
  it('wipes the queue, the workout in progress and the offline copies — and only that member’s', async () => {
    const session = memberSynced('active_workout_test', 'test.activeWorkout', { delay: 60_000 });
    const profile = memberLocal('test.me');

    signIn(8);
    profile.write({ name: 'Someone else' });

    signIn(7);
    queueWorkout(workout('w-private'));
    session.write({ workout_name: 'Leg day', exercises: [] });
    profile.write({ name: 'Member 7' });
    assert.equal(hasUnsyncedMemberState(), true, 'the open session has not reached the account');

    clearMemberDeviceData();
    assert.deepEqual(queuedWorkouts(), []);
    assert.equal(session.read(), null);
    assert.equal(profile.read(), null);
    assert.equal(hasUnsyncedMemberState(), false);
    assert.equal(
      [...store.keys()].filter((key) => key.endsWith('.7') || key.endsWith('.7.unsynced')).length,
      0,
      'nothing of member 7 is left in storage',
    );

    signIn(8);
    assert.deepEqual(profile.read(), { name: 'Someone else' }, 'another member’s copy is untouched');
    // The wiped session's delayed send must not fire later and resurrect it.
    await session.flush();
    assert.equal(sent.length, 0);
  });
});
