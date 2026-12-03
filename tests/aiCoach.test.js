import assert from 'node:assert/strict';
import { memberToken as signInMember } from './helpers/memberAuth.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-coach-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.GOOGLE_CLOUD_PROJECT = 'test-project';
process.env.AI_COACH_DAILY_LIMIT = '3';
process.env.AI_PLAN_DAILY_LIMIT = '2';

const { createApp } = await import('../src/app.js');
const { closeDb } = await import('../src/db.js');
const { closeRegistryDb } = await import('../src/tenants.js');
const { config } = await import('../src/config.js');
const { cleanMealPlan, cleanSwap, contextSteps, parsePlanReply, parseReply, parseTranscript, partialAnswer, sanitiseMentions, sanitiseSession, setAiClientForTests, swapOptions } = await import(
  '../src/aiCoach.js'
);
const { addDays, today } = await import('../src/validate.js');

const TENANT = 'coachgym';

let base;
let server;

const call = async (method, urlPath, body, { token, tenant = TENANT } = {}) => {
  const res = await fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

/** A stand-in for Gemini that records what it was asked and replies with
 * whatever the test queued (a string is the raw response text). Streamed, the
 * queued thoughts come first, then the reply in small pieces like the real one. */
const fake = {
  calls: [],
  reply: JSON.stringify({ answer: 'Drop to 15 kg and aim for 12.' }),
  thoughts: [],
  fail: false,
  failMidStream: false,
  busyOnce: false,
  replies: [],
  models: {
    generateContentStream: async (params) => {
      fake.calls.push(params);
      if (fake.fail) throw new Error('vertex down');
      return (async function* () {
        for (const text of fake.thoughts) yield { candidates: [{ content: { parts: [{ text, thought: true }] } }] };
        for (let i = 0; i < fake.reply.length; i += 7) {
          if (fake.failMidStream && i > 0) throw new Error('stream reset');
          yield { candidates: [{ content: { parts: [{ text: fake.reply.slice(i, i + 7) }] } }] };
        }
        yield { usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 60, thoughtsTokenCount: 40 } };
      })();
    },
    generateContent: async (params) => {
      fake.calls.push(params);
      if (fake.fail) throw new Error('vertex down');
      if (fake.busyOnce) {
        fake.busyOnce = false;
        throw Object.assign(new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}'), { status: 429 });
      }
      // A queue of replies, one per call, for flows that make more than one.
      if (fake.replies.length) {
        return { text: fake.replies.shift(), usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 60, thoughtsTokenCount: 40 } };
      }
      return { text: fake.reply, usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 60, thoughtsTokenCount: 40 } };
    },
  },
};

let adminToken;
let memberToken;
let memberId;
let otherToken;
let otherId;

const lastContext = () => {
  const params = fake.calls.at(-1);
  const prompt = params.contents.at(-1).parts[0].text;
  return JSON.parse(prompt.slice('MEMBER CONTEXT:\n'.length, prompt.indexOf('\n\nQUESTION:')));
};

before(async () => {
  setAiClientForTests(fake);
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  await call('POST', '/api/platform/signup', {
    slug: TENANT,
    gym_name: 'Coach Gym',
    admin_name: 'Owner',
    admin_email: 'owner@coachgym.test',
    admin_password: 'ownerpass123',
  }, { tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'owner@coachgym.test', password: 'ownerpass123' })).body.token;

  const member = await call(
    'POST',
    '/api/members',
    { first_name: 'Asha', last_name: 'Rao', phone: '9876500021', gender: 'female', date_of_birth: '1996-04-10', health_notes: 'Left shoulder impingement' },
    { token: adminToken },
  );
  memberId = member.body.id;
  memberToken = await signInMember(call, { staffToken: adminToken, memberId });

  const other = await call('POST', '/api/members', { first_name: 'Vikram', last_name: 'Shah', phone: '9876500022' }, { token: adminToken });
  otherId = other.body.id;
  otherToken = await signInMember(call, { staffToken: adminToken, memberId: otherId });
});

after(() => {
  setAiClientForTests(null);
  server.close();
  closeDb();
  closeRegistryDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  fake.calls = [];
  fake.thoughts = [];
  fake.fail = false;
  fake.failMidStream = false;
  fake.busyOnce = false;
  fake.replies = [];
  fake.reply = JSON.stringify({ answer: 'Drop to 15 kg and aim for 12.' });
});

describe('Ask Coach access', () => {
  it('sits behind the Diet & Workout add-on', async () => {
    const res = await call('POST', '/api/portal/coach/ask', { question: 'Next set?', screen: 'workout' }, { token: memberToken });
    assert.equal(res.status, 402);
    assert.equal(res.body.details.code, 'fitness_addon_required');
    assert.equal(fake.calls.length, 0);
  });

  it('opens once the member has the add-on', async () => {
    const sub = await call('POST', '/api/fitness-addons/subscribe', { member_id: memberId }, { token: adminToken });
    assert.ok(sub.status === 200 || sub.status === 201, JSON.stringify(sub.body));
    const status = await call('GET', '/api/portal/coach/status', undefined, { token: memberToken });
    assert.equal(status.status, 200);
    assert.deepEqual(status.body, {
      enabled: true,
      daily_limit: 3,
      remaining_today: 3,
      plan_daily_limit: 2,
      plans_remaining_today: 2,
      // No Diet settings yet: the profile's defaults (4 days, maintain).
      plan_defaults: { goal: 'general_fitness', days_per_week: 4 },
      review_daily_limit: 15,
      reviews_remaining_today: 15,
    });
  });
});

describe('Ask Coach context', () => {
  before(async () => {
    await call('POST', '/api/portal/weight', { weight_kg: 62.5, log_date: today() }, { token: memberToken });
    const log = await call(
      'POST',
      '/api/portal/workouts/logs',
      {
        workout_name: 'Shoulders',
        duration_seconds: 2400,
        sets: [
          { exercise_name: 'Lateral Raise', muscle_group: 'shoulders', set_number: 1, set_type: 'normal', weight_kg: 7.5, reps: 12, rpe: 8, completed: true },
          { exercise_name: 'Lateral Raise', muscle_group: 'shoulders', set_number: 2, set_type: 'normal', weight_kg: 7.5, reps: 10, rpe: 9, completed: true },
        ],
      },
      { token: memberToken },
    );
    assert.equal(log.status, 201, JSON.stringify(log.body));
  });

  it('gives the exercise picker the whole last session, with effort, for the next-set chip', async () => {
    const res = await call('GET', '/api/portal/workouts/exercises?q=Lateral%20Raise', undefined, { token: memberToken });
    assert.equal(res.status, 200);
    const item = res.body.items.find((i) => i.name === 'Lateral Raise');
    assert.deepEqual(
      item.last_session.map(({ weight_kg, reps, rpe, set_type }) => ({ weight_kg, reps, rpe, set_type })),
      [
        { weight_kg: 7.5, reps: 12, rpe: 8, set_type: 'normal' },
        { weight_kg: 7.5, reps: 10, rpe: 9, set_type: 'normal' },
      ],
    );
    // "Previous" stays the single last set it always was.
    assert.equal(item.previous.reps, 10);
    // Distinct weights, for learning the kit's step: two sets at 7.5 are one.
    assert.deepEqual(item.logged_weights, [7.5]);
  });

  it('answers with the member’s own profile, history and live session', async () => {
    fake.reply = JSON.stringify({
      answer: 'Go back to 7.5 kg for 10.',
      suggestion: { exercise: 'Lateral Raise', weight_kg: 7.5, reps: 10 },
    });
    const res = await call(
      'POST',
      '/api/portal/coach/ask',
      {
        question: 'What weight should I select for the next set?',
        screen: 'workout',
        unit: 'kg',
        session: {
          workout_name: 'Shoulders',
          elapsed_seconds: 600,
          exercises: [
            {
              name: 'Lateral Raise',
              equipment: 'dumbbell',
              target_sets: 3,
              target_reps: '8-15',
              sets: [
                { set_type: 'normal', weight_kg: 7.5, reps: 13, completed: true },
                { set_type: 'normal', weight_kg: 10, reps: 6, rpe: 10, completed: true },
                { set_type: 'normal', weight_kg: 0, reps: 0, completed: false },
              ],
              suggestion: { weight_kg: 7.5, reps: 12 },
            },
          ],
        },
      },
      { token: memberToken },
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.answer, 'Go back to 7.5 kg for 10.');
    assert.deepEqual(res.body.suggestion, { exercise: 'Lateral Raise', weight_kg: 7.5, reps: 10 });
    assert.equal(res.body.remaining_today, 2);

    const params = fake.calls[0];
    assert.equal(params.model, config.aiCoach.model);
    assert.equal(params.config.responseMimeType, 'application/json');
    assert.match(params.config.systemInstruction, /coach/);

    const ctx = lastContext();
    assert.equal(ctx.member.sex, 'female');
    assert.ok(ctx.member.age >= 29);
    assert.equal(ctx.member.bodyweight_kg, 62.5);
    assert.equal(ctx.member.limitations, 'Left shoulder impingement');
    assert.equal(ctx.live_session.exercises[0].sets[1].rpe, 10);
    assert.deepEqual(ctx.live_session.exercises[0].next_set_suggestion, { kg: 7.5, reps: 12 });
    assert.equal(ctx.exercise_history['Lateral Raise'].length, 1);
    assert.match(ctx.exercise_history['Lateral Raise'][0], /7\.5×12, 7\.5×10/);
    assert.equal(ctx.last_7_days[0].name, 'Shoulders');
  });

  it('sends earlier turns back as the chat’s memory', async () => {
    const res = await call('POST', '/api/portal/coach/ask', { question: 'And after that?', screen: 'workout' }, { token: memberToken });
    assert.equal(res.status, 200);
    const contents = fake.calls[0].contents;
    assert.equal(contents.length, 3);
    assert.equal(contents[0].parts[0].text, 'What weight should I select for the next set?');
    assert.equal(contents[1].role, 'model');
  });

  it('never shows one member another member’s logs', async () => {
    await call('POST', '/api/fitness-addons/subscribe', { member_id: otherId }, { token: adminToken });
    const res = await call('POST', '/api/portal/coach/ask', { question: 'How am I doing?', screen: 'diet' }, { token: otherToken });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const ctx = lastContext();
    assert.equal(ctx.member.first_name, 'Vikram');
    assert.deepEqual(ctx.exercise_history, {});
    assert.deepEqual(ctx.last_7_days, []);
    assert.equal(ctx.member.limitations, null);
  });
});

describe('Ask Coach @ exercises', () => {
  let token;
  before(async () => {
    const member = await call('POST', '/api/members', { first_name: 'Neha', last_name: 'Iyer', phone: '9876500023' }, { token: adminToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    token = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
    const log = await call(
      'POST',
      '/api/portal/workouts/logs',
      {
        workout_name: 'Legs',
        duration_seconds: 1800,
        sets: [{ exercise_name: 'Leg Press', muscle_group: 'legs', set_number: 1, set_type: 'normal', weight_kg: 80, reps: 10, completed: true }],
      },
      { token },
    );
    assert.equal(log.status, 201, JSON.stringify(log.body));
  });

  it('reads the history of an exercise picked with @ from another day of the plan', async () => {
    const res = await call(
      'POST',
      '/api/portal/coach/ask',
      {
        question: 'How heavy should @Leg Press be on Friday?',
        screen: 'workout',
        session: { workout_name: 'Push', exercises: [{ name: 'Bench Press', sets: [] }] },
        mentions: ['Leg Press', 'leg press ', 42],
      },
      { token },
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const ctx = lastContext();
    assert.deepEqual(ctx.asked_about, ['Leg Press']);
    assert.match(ctx.exercise_history['Leg Press'][0], /80×10/);
    assert.match(fake.calls[0].config.systemInstruction, /written with @/);
  });

  it('leaves asked_about out when nothing was picked', async () => {
    const res = await call('POST', '/api/portal/coach/ask', { question: 'Next set?', screen: 'workout' }, { token });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(lastContext().asked_about, undefined);
  });
});

describe('Ask Coach limits and failures', () => {
  it('rejects empty, oversized and unknown-screen questions without calling Gemini', async () => {
    assert.equal((await call('POST', '/api/portal/coach/ask', { question: '  ', screen: 'workout' }, { token: memberToken })).status, 400);
    assert.equal((await call('POST', '/api/portal/coach/ask', { question: 'x'.repeat(501) }, { token: memberToken })).status, 400);
    assert.equal((await call('POST', '/api/portal/coach/ask', { question: 'Hi', screen: 'store' }, { token: memberToken })).status, 400);
    assert.equal(fake.calls.length, 0);
  });

  it('does not count a provider failure or a malformed reply', async () => {
    fake.fail = true;
    const down = await call('POST', '/api/portal/coach/ask', { question: 'Next set?' }, { token: memberToken });
    assert.equal(down.status, 502);
    assert.equal(down.body.details.code, 'coach_unavailable');

    fake.fail = false;
    fake.reply = 'Sure! Use 15 kg.';
    const garbled = await call('POST', '/api/portal/coach/ask', { question: 'Next set?' }, { token: memberToken });
    assert.equal(garbled.status, 502);

    const status = await call('GET', '/api/portal/coach/status', undefined, { token: memberToken });
    assert.equal(status.body.remaining_today, 1);
  });

  it('stops at the daily cap', async () => {
    assert.equal((await call('POST', '/api/portal/coach/ask', { question: 'One more?' }, { token: memberToken })).status, 200);
    const capped = await call('POST', '/api/portal/coach/ask', { question: 'And another?' }, { token: memberToken });
    assert.equal(capped.status, 429);
    assert.equal(capped.body.details.code, 'coach_limit_reached');
  });

  it('is off when the gym switches it off or the platform has no Vertex project', async () => {
    const off = await call('PUT', '/api/fitness-addons/settings', { ai_coach_enabled: false }, { token: adminToken });
    assert.equal(off.status, 200);
    assert.equal(off.body.settings.ai_coach_enabled, 0);
    let status = await call('GET', '/api/portal/coach/status', undefined, { token: memberToken });
    assert.equal(status.body.enabled, false);
    const ask = await call('POST', '/api/portal/coach/ask', { question: 'Next set?' }, { token: memberToken });
    assert.equal(ask.status, 503);
    assert.equal(ask.body.details.code, 'ai_disabled');

    await call('PUT', '/api/fitness-addons/settings', { ai_coach_enabled: true }, { token: adminToken });
    const project = config.aiCoach.project;
    config.aiCoach.project = '';
    try {
      status = await call('GET', '/api/portal/coach/status', undefined, { token: memberToken });
      assert.equal(status.body.enabled, false);
    } finally {
      config.aiCoach.project = project;
    }
  });
});

/** A streamed question: every Server-Sent Event in order, as { event, data }.
 * A refusal before streaming comes back as plain JSON, with no events. */
const askStreamed = async (body, token, urlPath = '/api/portal/coach/ask') => {
  const res = await fetch(`${base}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${token}`, 'X-Tenant-Slug': TENANT },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!String(res.headers.get('content-type')).startsWith('text/event-stream')) {
    return { status: res.status, body: text ? JSON.parse(text) : null, events: [] };
  }
  const events = text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => ({ event: /^event: (.+)$/m.exec(block)[1], data: JSON.parse(/^data: (.+)$/m.exec(block)[1]) }));
  return { status: res.status, events };
};

describe('Ask Coach streaming', () => {
  // A member of their own, so the daily counts above are left alone.
  let streamToken;

  before(async () => {
    const member = await call(
      'POST',
      '/api/members',
      { first_name: 'Meera', last_name: 'Iyer', phone: '9876500023', health_notes: 'Bad lower back' },
      { token: adminToken },
    );
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    streamToken = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
  });

  it('streams what it reads, its thinking and the answer, then the same reply the JSON route gives', async () => {
    const answer = 'Stay at 40 kg — "hold" until 12 feels easy.\nThen add 2.5 kg.';
    fake.thoughts = ['**Checking the last set**\n\nTen reps at RPE 9 ', 'is near the top.'];
    fake.reply = JSON.stringify({ answer, suggestion: { exercise: 'Goblet Squat', weight_kg: 40, reps: 10 } });
    const session = {
      workout_name: 'Legs',
      exercises: [{ name: 'Goblet Squat', sets: [{ weight_kg: 40, reps: 10, rpe: 9, completed: true }, { weight_kg: 40, reps: 0 }] }],
    };
    const res = await askStreamed({ question: 'Next set?', screen: 'workout', session }, streamToken);
    assert.equal(res.status, 200);

    assert.deepEqual(
      res.events.filter((e) => e.event === 'step').map((e) => e.data.text),
      [
        'Reading your profile and goal',
        'Reading this session — 1 exercise, 1 set done',
        'No workouts logged this week yet',
        'Keeping your injury notes in mind',
      ],
    );
    const thinking = res.events.filter((e) => e.event === 'thought').map((e) => e.data.text);
    assert.equal(thinking.join(''), fake.thoughts.join(''));
    const pieces = res.events.filter((e) => e.event === 'answer').map((e) => e.data.text);
    assert.ok(pieces.length > 3, 'the answer arrives in pieces');
    assert.equal(pieces.join(''), answer);
    // Steps first, every thought before the answer starts, done last.
    assert.equal(res.events[0].event, 'step');
    assert.ok(res.events.findLastIndex((e) => e.event === 'thought') < res.events.findIndex((e) => e.event === 'answer'));
    assert.deepEqual(res.events.at(-1), {
      event: 'done',
      data: { answer, suggestion: { exercise: 'Goblet Squat', weight_kg: 40, reps: 10 }, remaining_today: 2 },
    });
    assert.deepEqual(fake.calls[0].config.thinkingConfig, { thinkingBudget: 1024, includeThoughts: true });

    // Saved like any other question: it is the chat's memory next time.
    await askStreamed({ question: 'And then?', screen: 'workout' }, streamToken);
    assert.equal(fake.calls[1].contents[0].parts[0].text, 'Next set?');
  });

  it('ends with an error event, not counted, when Gemini fails mid-answer', async () => {
    fake.failMidStream = true;
    const res = await askStreamed({ question: 'Next set?', screen: 'workout' }, streamToken);
    assert.equal(res.status, 200);
    assert.deepEqual(res.events.at(-1), {
      event: 'error',
      data: { error: 'The coach could not answer just now — try again in a moment', code: 'coach_unavailable' },
    });
    assert.ok(!res.events.some((e) => e.event === 'done'));
    const status = await call('GET', '/api/portal/coach/status', undefined, { token: streamToken });
    assert.equal(status.body.remaining_today, 1);
  });

  it('refuses a bad question as plain JSON before streaming anything', async () => {
    const res = await askStreamed({ question: ' ', screen: 'workout' }, streamToken);
    assert.equal(res.status, 400);
    assert.deepEqual(res.events, []);
    assert.equal(fake.calls.length, 0);
  });
});

describe('AI workout generator', () => {
  // Vikram, the second member: the first has used up their burst allowance on
  // the chat tests above.
  const ask = (body) => call('POST', '/api/portal/coach/plan', body, { token: otherToken });
  const goodPlan = () =>
    JSON.stringify({
      name: 'Dumbbell Upper/Lower',
      description: 'Add 2 kg when every set hits the top of the range.',
      days: [
        {
          day_name: 'Upper',
          exercises: [
            { exercise_name: 'Dumbbell Bench Press', target_sets: 4, target_reps: '8-12', rest_seconds: 90, target_rpe: 8 },
            // Wrong case: matched to the library's spelling.
            { exercise_name: 'one-arm dumbbell row', target_sets: 3, target_reps: '10 – 12', rest_seconds: 75 },
            // Not in the library: dropped and reported.
            { exercise_name: 'Laser Cannon Press', target_sets: 3, target_reps: '10', rest_seconds: 60 },
            // A repeat in the same day: dropped quietly.
            { exercise_name: 'Dumbbell Bench Press', target_sets: 2, target_reps: '12', rest_seconds: 60 },
          ],
        },
        {
          day_name: 'Lower',
          exercises: [{ exercise_name: 'Goblet Squat', target_sets: 99, target_reps: 'lots', rest_seconds: 9999, notes: 'Keep chest up' }],
        },
      ],
    });

  it('builds a draft from the gym’s library, cut to the member’s equipment', async () => {
    fake.reply = goodPlan();
    const res = await ask({
      goal: 'muscle_gain',
      level: 'beginner',
      days_per_week: 2,
      minutes: 45,
      equipment: 'dumbbells',
      split: 'custom',
      notes: 'My split — Day 1: Upper; Day 2: Lower. Bad left knee',
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.plans_remaining_today, 1);
    assert.deepEqual(res.body.dropped, ['Laser Cannon Press']);

    const [upper, lower] = res.body.plan.days;
    assert.deepEqual(upper.exercises.map((e) => e.exercise_name), ['Dumbbell Bench Press', 'One-Arm Dumbbell Row']);
    assert.equal(upper.exercises[0].muscle_group, 'chest');
    assert.equal(upper.exercises[0].equipment, 'dumbbell');
    assert.equal(upper.exercises[1].target_reps, '10-12');
    // Out-of-range numbers are clamped, junk reps fall back.
    assert.deepEqual(
      { sets: lower.exercises[0].target_sets, reps: lower.exercises[0].target_reps, rest: lower.exercises[0].rest_seconds },
      { sets: 8, reps: '8-12', rest: 300 },
    );

    // What Gemini was shown: the request, the member, and dumbbell kit only.
    const prompt = fake.calls[0].contents[0].parts[0].text;
    assert.match(prompt, /"split":"custom"/);
    assert.match(prompt, /"notes":"My split — Day 1: Upper; Day 2: Lower. Bad left knee"/);
    assert.match(prompt, /"first_name":"Vikram"/);
    assert.match(prompt, /Dumbbell Bench Press \| chest \| dumbbell/);
    assert.doesNotMatch(prompt, /\| barbell/);
    assert.match(fake.calls[0].config.systemInstruction, /ONLY exercises from that gym's EXERCISE LIBRARY/);
  });

  it('saves through the ordinary plan route once the member is happy with it', async () => {
    fake.reply = goodPlan();
    const draft = (await ask({ goal: 'strength', level: 'intermediate', days_per_week: 2 })).body.plan;
    const saved = await call('POST', '/api/portal/workouts/routines', { ...draft, activate: true }, { token: otherToken });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.active, true);
    assert.equal(saved.body.days.length, 2);
    assert.equal(saved.body.days[0].exercises[0].exercise_name, 'Dumbbell Bench Press');
  });

  it('checks the request, does not count failures, and stops at its own daily cap', async () => {
    const bad = await ask({ goal: 'get_huge', level: 'beginner', days_per_week: 3 });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.details.goal);
    const badSplit = await ask({ goal: 'strength', level: 'beginner', days_per_week: 3, split: 'random' });
    assert.equal(badSplit.status, 400);
    assert.ok(badSplit.body.details.split);
    assert.equal(fake.calls.length, 0);

    // Two plans made above; a third is over the cap of 2.
    fake.reply = goodPlan();
    const capped = await ask({ goal: 'fat_loss', level: 'beginner', days_per_week: 3 });
    assert.equal(capped.status, 429);
    assert.equal(capped.body.details.code, 'plan_limit_reached');
    assert.equal(fake.calls.length, 0);
  });
});

describe('Coach meal plans', () => {
  // A member of their own, so the daily caps above are left alone.
  let token;
  let mealMemberId;
  const plan = {
    name: 'High-protein rest of today',
    meals: [
      {
        meal_type: 'lunch',
        name: 'Chicken rice bowl',
        items: [
          { food_name: 'Grilled chicken breast', portion: '150 g', calories: 248, protein_g: 46.5, carbs_g: 0, fats_g: 5.4 },
          { food_name: 'Cooked white rice', portion: '1 cup', calories: 205, protein_g: 4.3, carbs_g: 44.5, fats_g: 0.4 },
        ],
      },
      {
        meal_type: 'dinner',
        items: [{ food_name: 'Paneer bhurji', portion: '200 g', calories: 520, protein_g: 36, carbs_g: 10, fats_g: 38 }],
      },
    ],
  };

  before(async () => {
    const member = await call('POST', '/api/members', { first_name: 'Neha', last_name: 'Kapoor', phone: '9876500024' }, { token: adminToken });
    mealMemberId = member.body.id;
    await call('POST', '/api/fitness-addons/subscribe', { member_id: mealMemberId }, { token: adminToken });
    token = await signInMember(call, { staffToken: adminToken, memberId: mealMemberId });
  });

  it('sends back a meal plan with the answer and remembers it for the next question', async () => {
    fake.reply = JSON.stringify({ answer: 'Here is the rest of today: **973 calories, 87g protein**.', meal_plan: plan });
    const res = await call('POST', '/api/portal/coach/ask', { question: 'Suggest a meal plan', screen: 'diet' }, { token });
    assert.equal(res.status, 200);
    assert.equal(res.body.meal_plan.name, plan.name);
    assert.deepEqual(res.body.meal_plan.totals, { calories: 973, protein_g: 86.8, carbs_g: 54.5, fats_g: 43.8 });
    assert.equal(res.body.meal_plan.meals[1].name, null);
    assert.ok(fake.calls[0].config.responseJsonSchema.properties.meal_plan, 'the model is asked for a plan');
    assert.ok(fake.calls[0].config.maxOutputTokens >= 8192, 'room for a whole day');

    fake.reply = JSON.stringify({ answer: 'Swapped the chicken for tofu.' });
    const plain = await call('POST', '/api/portal/coach/ask', { question: 'Make lunch vegetarian', screen: 'diet' }, { token });
    const earlier = JSON.parse(fake.calls[1].contents[1].parts[0].text);
    assert.equal(earlier.meal_plan.meals[0].items[0].food_name, 'Grilled chicken breast');
    // A plain answer carries no plan at all.
    assert.ok(!('meal_plan' in plain.body));
  });

  it('tells the coach which meals are already logged today', async () => {
    await call('POST', '/api/portal/diets/entries', { meal_type: 'breakfast', food_name: 'Oats', calories: 300 }, { token });
    fake.reply = JSON.stringify({ answer: 'Fine.' });
    await call('POST', '/api/portal/coach/ask', { question: 'What should I eat next?', screen: 'diet' }, { token });
    assert.deepEqual(lastContext().diet_today.meals_logged, ['breakfast']);
  });

  it('has no way to log a plan in one go — its foods are tracked one by one', async () => {
    const res = await call('POST', '/api/portal/diets/entries/batch', { meals: plan.meals }, { token });
    assert.equal(res.status, 404);
  });

  it('saves, lists and deletes plans, each member only their own', async () => {
    const saved = await call('POST', '/api/portal/diets/meal-plans', { name: plan.name, meals: plan.meals }, { token });
    assert.equal(saved.status, 201);
    assert.equal(saved.body.name, plan.name);
    assert.equal(saved.body.totals.calories, 973);
    // Unknown meal types become snacks rather than failing the save.
    const odd = await call('POST', '/api/portal/diets/meal-plans', { meals: [{ meal_type: 'brunch', items: plan.meals[1].items }] }, { token });
    assert.equal(odd.body.name, 'Meal plan');
    assert.equal(odd.body.meals[0].meal_type, 'snack');

    const list = await call('GET', '/api/portal/diets/meal-plans', undefined, { token });
    assert.deepEqual(list.body.items.map((p) => p.id), [odd.body.id, saved.body.id]);
    assert.deepEqual((await call('GET', '/api/portal/diets/meal-plans', undefined, { token: otherToken })).body.items, []);

    assert.equal((await call('DELETE', `/api/portal/diets/meal-plans/${saved.body.id}`, undefined, { token: otherToken })).status, 404);
    assert.equal((await call('DELETE', `/api/portal/diets/meal-plans/${saved.body.id}`, undefined, { token })).status, 200);
    assert.equal((await call('GET', '/api/portal/diets/meal-plans', undefined, { token })).body.items.length, 1);
    assert.equal((await call('POST', '/api/portal/diets/meal-plans', { name: 'Nothing', meals: [] }, { token })).status, 400);
  });

  it('cleans a plan: bad numbers, nameless foods and empty meals', () => {
    assert.equal(cleanMealPlan(null), null);
    assert.equal(cleanMealPlan({ meals: [{ meal_type: 'lunch', items: [] }] }), null);
    const cleaned = cleanMealPlan({
      meals: [
        { meal_type: 'dinner', items: [{ food_name: 'Dal', calories: '180.6', protein_g: -3, carbs_g: 'lots' }, { calories: 100 }] },
        { meal_type: 'snack', items: [] },
      ],
    });
    assert.deepEqual(cleaned, {
      name: 'Meal plan',
      meals: [{ meal_type: 'dinner', name: null, items: [{ food_name: 'Dal', portion: '1 serving', calories: 181, protein_g: 0, carbs_g: 0, fats_g: 0 }] }],
      totals: { calories: 181, protein_g: 0, carbs_g: 0, fats_g: 0 },
    });
  });
});

describe('Coach eating habits', () => {
  // Members of their own, so the daily caps above are left alone.
  let token;
  let freshToken;
  const daysAgo = (n) => addDays(today(), -n);
  const log = (entry) => call('POST', '/api/portal/diets/entries', entry, { token });

  before(async () => {
    const member = await call('POST', '/api/members', { first_name: 'Ravi', last_name: 'Menon', phone: '9876500031' }, { token: adminToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    token = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
    const fresh = await call('POST', '/api/members', { first_name: 'Meera', last_name: 'Iyer', phone: '9876500032' }, { token: adminToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: fresh.body.id }, { token: adminToken });
    freshToken = await signInMember(call, { staffToken: adminToken, memberId: fresh.body.id });

    for (let n = 1; n <= 5; n++) {
      await log({ meal_type: 'breakfast', food_name: 'Oats', quantity: 0.8, serving_unit: '100g', calories: 300, protein_g: 10, log_date: daysAgo(n) });
      await log({ meal_type: 'lunch', food_name: 'Dal | tadka', calories: 250, protein_g: 12, log_date: daysAgo(n) });
      if (n <= 4) await log({ meal_type: 'breakfast', food_name: 'Boiled eggs', serving_unit: '2 eggs', calories: 140, protein_g: 12, log_date: daysAgo(n) });
    }
    // Once in five days is not a habit; today is diet_today, not a habit; a
    // month and more ago is out of the window.
    await log({ meal_type: 'dinner', food_name: 'Pizza', calories: 800, log_date: daysAgo(1) });
    await log({ meal_type: 'snack', food_name: 'Banana', calories: 100 });
    await log({ meal_type: 'snack', food_name: 'Samosa', calories: 260, log_date: daysAgo(40) });
    await log({ meal_type: 'snack', food_name: 'Samosa', calories: 260, log_date: daysAgo(41) });
  });

  it('tells the coach what the member usually eats, meal by meal', async () => {
    fake.reply = JSON.stringify({ answer: 'Fine.' });
    const res = await call('POST', '/api/portal/coach/ask', { question: 'Analyse my eating habits', screen: 'diet' }, { token });
    assert.equal(res.status, 200);
    const habits = lastContext().eating_habits;
    assert.equal(habits.days_logged, 5);
    assert.deepEqual(habits.usual_foods, {
      breakfast: ['Oats | 0.8 × 100g | 300 kcal, 10g protein | 5 of 5 days', 'Boiled eggs | 2 eggs | 140 kcal, 12g protein | 4 of 5 days'],
      // A "|" in a name would split the line, so it is swapped out.
      lunch: ['Dal / tadka | serving | 250 kcal, 12g protein | 5 of 5 days'],
    });
    assert.deepEqual(habits.meal_logged_on_days, { breakfast: 5, lunch: 5, dinner: 1 });
    // (1490 + 3 × 690 + 550) / 5 kcal; (4 × 34 + 22) / 5 protein.
    assert.equal(habits.average_logged_day.calories, 822);
    assert.equal(habits.average_logged_day.protein_g, 32);
    assert.match(fake.calls[0].config.systemInstruction, /usual_foods/);
  });

  it('marks the foods in a plan the member already eats', async () => {
    fake.reply = JSON.stringify({
      answer: 'Built from your usual foods.',
      meal_plan: {
        name: 'Your usual day',
        meals: [
          {
            meal_type: 'breakfast',
            items: [
              { food_name: 'oats', portion: '80 g', calories: 300, protein_g: 10, carbs_g: 54, fats_g: 5 },
              { food_name: 'Whey Protein', portion: '30 g', calories: 120, protein_g: 24, carbs_g: 3, fats_g: 1 },
            ],
          },
        ],
      },
    });
    const res = await call('POST', '/api/portal/coach/ask', { question: 'Plan my day from foods I usually eat', screen: 'diet' }, { token });
    const [oats, whey] = res.body.meal_plan.meals[0].items;
    assert.equal(oats.usual, true);
    assert.ok(!('usual' in whey));
  });

  it('leaves habits out of workout questions and for a member with nothing logged', async () => {
    fake.reply = JSON.stringify({ answer: 'Fine.' });
    await call('POST', '/api/portal/coach/ask', { question: 'How heavy today?', screen: 'workout' }, { token });
    assert.ok(!('eating_habits' in lastContext()));
    await call('POST', '/api/portal/coach/ask', { question: 'Analyse my eating habits', screen: 'diet' }, { token: freshToken });
    assert.ok(!('eating_habits' in lastContext()));
  });

  it('says it is looking at the usual foods', () => {
    const steps = contextSteps({
      screen: 'diet',
      member: {},
      last_7_days: [],
      eating_habits: { days_logged: 12, usual_foods: { breakfast: ['a', 'b'], lunch: ['c'] } },
    });
    assert.ok(steps.includes('Looking at what you usually eat — 3 foods over 12 logged days'));
  });
});

describe('Coach exercise swaps', () => {
  // A member of their own, so the daily caps above are left alone.
  let token;
  let library;
  let replacement;
  const session = (name) => ({
    workout_name: 'Shoulders',
    exercises: [
      { name: 'Lateral Raise', muscle_group: 'shoulders', target_sets: 3, sets: [{ weight_kg: 7.5, reps: 12, completed: true }] },
      { name, muscle_group: 'shoulders', current: true, target_sets: 3, sets: [{ weight_kg: 0, reps: 0, completed: false }] },
    ],
  });

  before(async () => {
    const member = await call('POST', '/api/members', { first_name: 'Ravi', last_name: 'Iyer', phone: '9876500025' }, { token: adminToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    token = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
    library = (await call('GET', '/api/portal/workouts/exercises?muscle_group=shoulders', undefined, { token })).body.items;
    replacement = library.find((item) => !['Lateral Raise', 'Overhead Press'].includes(item.name));
    assert.ok(replacement, 'the library has a shoulder exercise to swap to');
  });

  it('gives the coach the gym’s same-muscle alternatives and sends back a swap it can make', async () => {
    fake.reply = JSON.stringify({
      answer: `Try ${replacement.name} instead.`,
      swap: { from: 'overhead press', to: replacement.name.toUpperCase() },
    });
    const res = await call(
      'POST',
      '/api/portal/coach/ask',
      { question: 'Suggest a swap for this exercise', screen: 'workout', session: session('Overhead Press') },
      { token },
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // Both names come back in their real spelling.
    assert.deepEqual(res.body.swap, { from: 'Overhead Press', to: replacement.name, muscle_group: 'shoulders' });

    const ctx = lastContext();
    assert.equal(ctx.live_session.exercises[1].current, true);
    const options = ctx.swap_options.shoulders;
    assert.ok(options.some((line) => line.startsWith(`${replacement.name} |`)));
    assert.ok(!options.some((line) => line.startsWith('Lateral Raise |')), 'nothing already in the session');
    assert.ok(fake.calls[0].config.responseJsonSchema.properties.swap, 'the model is asked for a swap');
  });

  it('drops a swap to an exercise the gym does not have, or from one not in the session', async () => {
    fake.reply = JSON.stringify({ answer: 'Try the Zottman press.', swap: { from: 'Overhead Press', to: 'Zottman Press 3000' } });
    const invented = await call('POST', '/api/portal/coach/ask', { question: 'Swap?', screen: 'workout', session: session('Overhead Press') }, { token });
    assert.equal(invented.status, 200);
    assert.ok(!('swap' in invented.body));

    fake.reply = JSON.stringify({ answer: 'Swap it.', swap: { from: 'Leg Press', to: replacement.name } });
    const absent = await call('POST', '/api/portal/coach/ask', { question: 'Swap?', screen: 'workout', session: session('Overhead Press') }, { token });
    assert.ok(!('swap' in absent.body));
  });

  it('checks a swap against the session and library', () => {
    const lib = [{ name: 'Arnold Press', muscle_group: 'shoulders' }, { name: 'Face Pull', muscle_group: 'shoulders' }];
    const live = { exercises: [{ name: 'Overhead Press' }] };
    assert.deepEqual(cleanSwap({ from: 'Overhead Press', to: 'arnold press' }, { session: live, library: lib }), {
      from: 'Overhead Press',
      to: 'Arnold Press',
      muscle_group: 'shoulders',
    });
    assert.equal(cleanSwap({ from: 'Overhead Press', to: 'Overhead Press' }, { session: live, library: [...lib, { name: 'Overhead Press' }] }), null);
    assert.equal(cleanSwap(null, { session: live, library: lib }), null);
    assert.equal(cleanSwap({ from: 'Overhead Press', to: 'Arnold Press' }, { session: live, library: null }), null);
    assert.equal(parseReply('{"answer":"Ok","swap":{"from":"A","to":" "}}').swap, null);
    assert.equal(swapOptions({ exercises: [] }, lib), null);
  });
});

describe('Ask Coach helpers', () => {
  it('rejects a plan with nothing from the library in it', () => {
    const library = [{ name: 'Push-Up', muscle_group: 'chest', equipment: 'bodyweight' }];
    assert.throws(() => parsePlanReply('{"name":"X","days":[{"day_name":"A","exercises":[{"exercise_name":"Moon Squat"}]}]}', library));
    assert.throws(() => parsePlanReply('not json', library));
    const ok = parsePlanReply(
      '{"name":"","days":[{"day_name":"","exercises":[{"exercise_name":"push-up","target_sets":3,"target_reps":"15","rest_seconds":45}]},{"day_name":"B","exercises":[]}]}',
      library,
      { days: 3 },
    );
    assert.equal(ok.plan.name, 'AI plan');
    assert.equal(ok.plan.days.length, 1);
    assert.equal(ok.plan.days[0].day_name, 'Day 1');
    assert.equal(ok.plan.days[0].exercises[0].exercise_name, 'Push-Up');
  });

  it('keeps only a usable suggestion from the model’s JSON', () => {
    assert.deepEqual(parseReply('{"answer":" Hold at 30 kg. "}'), { answer: 'Hold at 30 kg.', suggestion: null, swap: null, meal_plan: null });
    assert.deepEqual(
      parseReply('{"answer":"Go up","suggestion":{"exercise":"Bench Press","weight_kg":"62.5","reps":8}}').suggestion,
      { exercise: 'Bench Press', weight_kg: 62.5, reps: 8 },
    );
    assert.equal(parseReply('{"answer":"Ok","suggestion":{"exercise":"Bench","weight_kg":60,"reps":0}}').suggestion, null);
    assert.deepEqual(
      parseReply('```json\n{"answer":"Drop to 10 kg."}\n```'),
      { answer: 'Drop to 10 kg.', suggestion: null, swap: null, meal_plan: null },
    );
    assert.deepEqual(
      parseReply('Here is your recommendation: {"answer":"Push for 10 reps."} Hope this helps!'),
      { answer: 'Push for 10 reps.', suggestion: null, swap: null, meal_plan: null },
    );
    assert.throws(() => parseReply('not json'));
    assert.throws(() => parseReply('{"answer":""}'));
  });

  it('reads the answer out of a JSON reply that is still arriving', () => {
    const whole = JSON.stringify({ answer: 'Say "hold"\nthen 5 × 8', suggestion: null });
    assert.equal(partialAnswer(''), '');
    assert.equal(partialAnswer('{"suggestion":{"reps":8},"answ'), '');
    assert.equal(partialAnswer('{"answer": "Go to 6'), 'Go to 6');
    assert.equal(partialAnswer(whole), 'Say "hold"\nthen 5 × 8');
    // Every prefix is a prefix of the answer: nothing shown is ever taken back.
    for (let i = 0; i <= whole.length; i++) assert.ok('Say "hold"\nthen 5 × 8'.startsWith(partialAnswer(whole.slice(0, i))));
    // An escape cut in half waits for the rest instead of showing a backslash.
    assert.equal(partialAnswer('{"answer":"60 kg \\'), '60 kg ');
    assert.equal(partialAnswer('{"answer":"5 \\u00'), '5 ');
    assert.equal(partialAnswer('{"answer":"5 \\u00d7 8"}'), '5 × 8');
  });

  it('describes what the coach read from the context it was actually sent', () => {
    const steps = contextSteps({
      screen: 'diet',
      member: { limitations: null },
      plan: { name: 'PPL' },
      live_session: { exercises: [{ name: 'Squat', sets: [{ done: true }] }] },
      exercise_history: { Squat: ['x'], Bench: ['x'], Row: ['x'] },
      last_7_days: [{}, {}],
      diet_today: { eaten: { calories: 1240 }, targets: { calories: 2100 } },
    });
    assert.deepEqual(steps, [
      'Reading your profile and goal',
      'Checking your last sessions of Squat and Bench and 1 more',
      'Looking back at 2 workouts this week',
      'Following your plan, PPL',
      "Comparing today's food with your targets — 1240 of 2100 kcal",
    ]);
  });

  it('keeps a few short, distinct @ exercise names', () => {
    assert.equal(sanitiseMentions('Squat'), null);
    assert.equal(sanitiseMentions(['', '  ']), null);
    assert.deepEqual(sanitiseMentions(['Squat', 'squat', ' Row ', 'x'.repeat(200)]), ['Squat', 'Row', 'x'.repeat(80)]);
    assert.equal(sanitiseMentions(Array.from({ length: 20 }, (_, i) => `Move ${i}`)).length, 5);
  });

  it('says which @ exercises the coach is looking at', () => {
    const steps = contextSteps({ screen: 'workout', member: {}, asked_about: ['Leg Press', 'Hip Thrust'], last_7_days: [] });
    assert.ok(steps.includes('Looking at Leg Press and Hip Thrust'));
  });

  it('coerces a hostile session into plain numbers and short strings', () => {
    const clean = sanitiseSession({
      workout_name: 'x'.repeat(500),
      exercises: [{ name: 'Squat', sets: [{ set_type: 'evil', weight_kg: 'NaN', reps: -4, rpe: 99, completed: 'yes' }] }],
    });
    assert.equal(clean.workout_name.length, 80);
    assert.deepEqual(clean.exercises[0].sets[0], { type: 'normal', kg: 0, reps: 0, rpe: 10, done: true });
    assert.equal(sanitiseSession('nope'), null);
    const stack = sanitiseSession({ exercises: [{ name: 'Leg Press', weight_step: '6.5 kg' }] });
    assert.equal(stack.exercises[0].weight_step, '6.5 kg');
  });
});

describe('Coach voice questions', () => {
  // A member of their own, so the daily counts above are left alone.
  let voiceToken;
  let voiceMemberId;
  // Any bytes do: the fake Gemini never listens.
  const audio = Buffer.from('fake opus clip').toString('base64');
  const transcribe = (body, token = voiceToken) => call('POST', '/api/portal/coach/transcribe', body, { token });

  before(async () => {
    const member = await call('POST', '/api/members', { first_name: 'Rohit', last_name: 'Jain', phone: '9876500031' }, { token: adminToken });
    voiceMemberId = member.body.id;
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    voiceToken = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
  });

  /** The member's logged clips, newest first, read from the gym's own database. */
  const clipRows = async (memberId = voiceMemberId) => {
    const { all, tenantStorage } = await import('../src/db.js');
    const { tenantDbPath } = await import('../src/tenants.js');
    return tenantStorage.run({ dbFile: tenantDbPath(TENANT), businessType: 'gym' }, () =>
      all('SELECT * FROM ai_voice_transcriptions WHERE member_id = ? ORDER BY id DESC', [memberId]),
    );
  };

  it('writes a spoken question down — Hinglish in Roman letters — without counting it', async () => {
    fake.reply = JSON.stringify({ text: '  bhai next set mein\n kitna weight lagaun? ' });
    const res = await transcribe({ audio, mime_type: 'audio/webm;codecs=opus', screen: 'workout' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { text: 'bhai next set mein kitna weight lagaun?' });

    const params = fake.calls[0];
    assert.deepEqual(params.contents[0].parts[0], { inlineData: { mimeType: 'audio/webm', data: audio } });
    assert.match(params.config.systemInstruction, /Hinglish/);
    assert.match(params.config.systemInstruction, /never translate/);

    // Not a question: nothing saved, nothing used up.
    const status = await call('GET', '/api/portal/coach/status', undefined, { token: voiceToken });
    assert.equal(status.body.remaining_today, 3);
  });

  it('hands back an empty text when nothing was said', async () => {
    fake.reply = JSON.stringify({ text: '' });
    const res = await transcribe({ audio, mime_type: 'audio/mp4', screen: 'diet' });
    assert.deepEqual(res.body, { text: '' });
    assert.match(fake.calls[0].contents[0].parts[1].text, /food/);
  });

  it('refuses an unknown format, a missing or oversized clip and an unknown screen without calling Gemini', async () => {
    assert.equal((await transcribe({ audio, mime_type: 'video/mp4' })).status, 400);
    assert.equal((await transcribe({ audio: '', mime_type: 'audio/webm' })).status, 400);
    assert.equal((await transcribe({ audio: 'not base64!', mime_type: 'audio/webm' })).status, 400);
    assert.equal((await transcribe({ audio: 'A'.repeat(3 * 1024 * 1024), mime_type: 'audio/webm' })).status, 400);
    assert.equal((await transcribe({ audio, mime_type: 'audio/webm', screen: 'store' })).status, 400);
    assert.equal(fake.calls.length, 0);
  });

  it('is a 502 when Gemini fails or does not reply with the JSON asked for', async () => {
    fake.fail = true;
    const down = await transcribe({ audio, mime_type: 'audio/ogg' });
    assert.equal(down.status, 502);
    assert.equal(down.body.details.code, 'coach_unavailable');
    fake.fail = false;
    fake.reply = 'bhai next set?';
    assert.equal((await transcribe({ audio, mime_type: 'audio/ogg' })).status, 502);
  });

  it('tries once more when Vertex is busy', async () => {
    fake.busyOnce = true;
    fake.reply = JSON.stringify({ text: 'aaj kitna cardio karun?' });
    const res = await transcribe({ audio, mime_type: 'audio/webm' });
    assert.equal(res.status, 200);
    assert.equal(res.body.text, 'aaj kitna cardio karun?');
    assert.equal(fake.calls.length, 2);
  });

  it('rewrites Hindi that came back in Devanagari into Roman letters', async () => {
    fake.replies = [
      JSON.stringify({ text: 'आज मेरा protein बहुत कम हुआ है, dinner में क्या खाऊं?' }),
      JSON.stringify({ text: 'Aaj mera protein bahut kam hua hai, dinner mein kya khaun?' }),
    ];
    const res = await transcribe({ audio, mime_type: 'audio/webm', screen: 'diet' });
    assert.equal(res.body.text, 'Aaj mera protein bahut kam hua hai, dinner mein kya khaun?');
    assert.equal(fake.calls.length, 2);
    // The second call is text only: the Devanagari, no audio.
    assert.deepEqual(fake.calls[1].contents[0].parts, [{ text: 'आज मेरा protein बहुत कम हुआ है, dinner में क्या खाऊं?' }]);
    assert.match(fake.calls[1].config.systemInstruction, /never translate/);
  });

  it('keeps the Devanagari when the rewrite fails', async () => {
    fake.replies = [JSON.stringify({ text: 'कितने reps?' }), 'not json'];
    const res = await transcribe({ audio, mime_type: 'audio/webm' });
    assert.equal(res.status, 200);
    assert.equal(res.body.text, 'कितने reps?');
  });

  it('logs each clip written down — its size and tokens, never the words', async () => {
    fake.reply = JSON.stringify({ text: 'kal leg day hai, aaj kya karun?' });
    await transcribe({ audio, mime_type: 'audio/ogg;codecs=opus', screen: 'diet' });
    const [row] = await clipRows();
    assert.equal(row.screen, 'diet');
    assert.equal(row.mime_type, 'audio/ogg');
    assert.equal(row.audio_bytes, Math.round(audio.length * 0.75));
    assert.equal(row.heard, 1);
    assert.equal(row.input_tokens, 1500);
    assert.equal(row.output_tokens, 100);
    assert.ok(!JSON.stringify(row).includes('leg day'));

    fake.reply = JSON.stringify({ text: '' });
    await transcribe({ audio, mime_type: 'audio/webm' });
    assert.equal((await clipRows())[0].heard, 0);
  });

  it('counts the Devanagari rewrite’s tokens with the clip’s', async () => {
    fake.replies = [JSON.stringify({ text: 'कितने sets?' }), JSON.stringify({ text: 'kitne sets?' })];
    await transcribe({ audio, mime_type: 'audio/webm' });
    const [row] = await clipRows();
    assert.equal(row.input_tokens, 3000);
    assert.equal(row.output_tokens, 200);
  });

  it('stops at its own daily cap, and a failed clip does not count', async () => {
    // A member of their own: the clips above already fill this minute's burst allowance.
    const member = await call('POST', '/api/members', { first_name: 'Kabir', last_name: 'Sen', phone: '9876500032' }, { token: adminToken });
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    const token = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });

    fake.reply = JSON.stringify({ text: 'kitna cardio?' });
    assert.equal((await transcribe({ audio, mime_type: 'audio/webm' }, token)).status, 200);
    fake.fail = true;
    assert.equal((await transcribe({ audio, mime_type: 'audio/webm' }, token)).status, 502);
    fake.fail = false;
    assert.equal((await clipRows(member.body.id)).length, 1);

    fake.calls = [];
    const cap = config.aiCoach.voiceDailyLimit;
    config.aiCoach.voiceDailyLimit = 1;
    try {
      const capped = await transcribe({ audio, mime_type: 'audio/webm' }, token);
      assert.equal(capped.status, 429);
      assert.equal(capped.body.details.code, 'voice_limit_reached');
      assert.equal(fake.calls.length, 0);
    } finally {
      config.aiCoach.voiceDailyLimit = cap;
    }
  });

  it('stops once the day’s questions are used up', async () => {
    for (let i = 0; i < 3; i++) {
      assert.equal((await call('POST', '/api/portal/coach/ask', { question: `Q${i}?` }, { token: voiceToken })).status, 200);
    }
    const capped = await transcribe({ audio, mime_type: 'audio/webm' });
    assert.equal(capped.status, 429);
    assert.equal(capped.body.details.code, 'coach_limit_reached');
  });

  it('keeps a transcript to one line no longer than a typed question', () => {
    const fenced = `\`\`\`json\n${JSON.stringify({ text: 'aaj\n dinner mein   kya khaun?' })}\n\`\`\``;
    assert.equal(parseTranscript(fenced), 'aaj dinner mein kya khaun?');
    assert.equal(parseTranscript(JSON.stringify({ text: 'x'.repeat(900) })).length, 500);
    assert.throws(() => parseTranscript('{"answer":"hi"}'));
  });
});

describe('Coach in the plan builder', () => {
  let token;
  const draft = () => ({
    name: 'My PPL',
    days: [
      {
        day_name: 'Push',
        exercises: [
          // A tampered muscle group: the library's wins for the volume count.
          { exercise_name: 'Barbell Bench Press', muscle_group: 'biceps', target_sets: 4, target_reps: '6-8', rest_seconds: 150 },
          { exercise_name: 'Cable Fly', muscle_group: 'chest', target_sets: 3, target_reps: '12', rest_seconds: 60 },
        ],
      },
      { day_name: 'Pull', exercises: [{ exercise_name: 'Lat Pulldown', muscle_group: 'lats', target_sets: 3, target_reps: '10', rest_seconds: 90 }] },
      // Half-written: still day 3, so a suggestion can point at it.
      { day_name: '', exercises: [] },
    ],
  });
  const review = (body) => call('POST', '/api/portal/coach/plan-review', body, { token });
  const rated = () =>
    JSON.stringify({
      answer: 'A decent start: **7 sets of chest** but legs are missing.',
      rating: {
        score: 6,
        verdict: 'Good start, no legs',
        strengths: ['Heavy compound first on Push'],
        improvements: ['Add a leg day', 'More back volume', 'Rear delts', 'Calves', 'A fifth one is cut'],
      },
      suggestions: [
        { exercise_name: 'leg press', day: 3, target_sets: 4, target_reps: '8 – 12', rest_seconds: 120, reason: 'Quads have no work' },
        // Not in the library: dropped and reported.
        { exercise_name: 'Laser Squat', day: 3, target_sets: 3, target_reps: '10', rest_seconds: 90, reason: 'x' },
        // A swap for something on that day.
        { exercise_name: 'Seated Cable Row', day: 2, replaces: 'lat pulldown', target_sets: 3, target_reps: '10', rest_seconds: 90, reason: 'Rows' },
        // Already on that day and not a swap: nothing to do.
        { exercise_name: 'Cable Fly', day: 1, target_sets: 3, target_reps: '12', rest_seconds: 60, reason: 'dup' },
        // A day that does not exist: kept, with no day picked but the new day it asked for.
        { exercise_name: 'Romanian Deadlift', day: 9, new_day: 'Legs', target_sets: 3, target_reps: '8', rest_seconds: 120, reason: 'Hamstrings' },
      ],
    });

  before(async () => {
    const member = await call(
      'POST',
      '/api/members',
      { first_name: 'Ravi', last_name: 'Das', phone: '9876500031', health_notes: 'Lower back pain' },
      { token: adminToken },
    );
    await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
    token = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
  });

  it('rates the draft with the weekly sets counted, and keeps only suggestions it can apply', async () => {
    fake.reply = rated();
    const res = await review({ mode: 'rate', plan: draft() });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.rating, { score: 6, verdict: 'Good start, no legs' });
    assert.deepEqual(res.body.strengths, ['Heavy compound first on Push']);
    assert.equal(res.body.improvements.length, 4);
    assert.deepEqual(res.body.weekly_sets, [
      { muscle_group: 'chest', sets: 7 },
      { muscle_group: 'lats', sets: 3 },
    ]);
    assert.deepEqual(res.body.dropped, ['Laser Squat']);
    assert.equal(res.body.suggestions.length, 3);
    const [press, row, rdl] = res.body.suggestions;
    assert.deepEqual(
      { name: press.exercise_name, group: press.muscle_group, day: press.day_index, reps: press.target_reps, replaces: press.replaces },
      { name: 'Leg Press', group: 'quadriceps', day: 2, reps: '8-12', replaces: null },
    );
    assert.deepEqual({ day: row.day_index, replaces: row.replaces, new_day: row.new_day }, { day: 1, replaces: 'Lat Pulldown', new_day: null });
    assert.deepEqual({ day: rdl.day_index, new_day: rdl.new_day }, { day: null, new_day: 'Legs' });
    assert.equal(res.body.remaining_today, config.aiCoach.planReviewDailyLimit - 1);

    // What Gemini saw: the draft, the counted sets, the injury and the library.
    const prompt = fake.calls[0].contents.at(-1).parts[0].text;
    assert.match(prompt, /^TASK: rate/);
    assert.match(prompt, /"day":3,"day_name":"Day 3"/);
    assert.match(prompt, /WEEKLY SETS:\n\[\{"muscle_group":"chest","sets":7\}/);
    assert.match(prompt, /"limitations":"Lower back pain"/);
    assert.doesNotMatch(prompt, /"first_name"/);
    assert.match(prompt, /Leg Press \| quadriceps \| machine/);
    assert.match(prompt, /QUESTION:\nRate this plan for building muscle/);

    const status = await call('GET', '/api/portal/coach/status', undefined, { token });
    assert.equal(status.body.reviews_remaining_today, config.aiCoach.planReviewDailyLimit - 1);
  });

  it('answers a question, with the earlier turns as its memory', async () => {
    fake.reply = JSON.stringify({
      answer: 'Try **Incline Dumbbell Press**.',
      strengths: ['dropped without a rating'],
      suggestions: [{ exercise_name: 'Incline Dumbbell Press', day: 1, target_sets: 3, target_reps: '10', rest_seconds: 90, reason: 'Upper chest' }],
    });
    const res = await review({
      question: 'Best exercises for chest?',
      plan: draft(),
      history: [{ question: 'Rate it', answer: 'A 6.' }, { question: 'no answer' }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.rating, null);
    assert.deepEqual(res.body.strengths, []);
    assert.equal(res.body.suggestions[0].exercise_name, 'Incline Dumbbell Press');
    const { contents } = fake.calls[0];
    assert.equal(contents.length, 3);
    assert.equal(contents[0].parts[0].text, 'Rate it');
    assert.match(contents[2].parts[0].text, /^TASK: ask/);
  });

  it('refuses a bad request or an empty plan to rate, and does not count failures', async () => {
    for (const body of [{ plan: draft() }, { question: 'Hi', plan: 'nope' }, { mode: 'judge', question: 'Hi', plan: draft() }]) {
      assert.equal((await review(body)).status, 400, JSON.stringify(body));
    }
    const empty = await review({ mode: 'rate', plan: { days: [{ day_name: 'A', exercises: [] }] } });
    assert.equal(empty.status, 400);
    assert.equal(fake.calls.length, 0);

    fake.fail = true;
    const down = await review({ question: 'Hi', plan: draft() });
    assert.equal(down.status, 502);
    assert.equal(down.body.details.code, 'coach_unavailable');
    fake.fail = false;
    fake.reply = 'not json';
    assert.equal((await review({ question: 'Hi', plan: draft() })).status, 502);
    const status = await call('GET', '/api/portal/coach/status', undefined, { token });
    assert.equal(status.body.reviews_remaining_today, config.aiCoach.planReviewDailyLimit - 2);
  });

  it('stops at its own daily cap', async () => {
    const cap = config.aiCoach.planReviewDailyLimit;
    config.aiCoach.planReviewDailyLimit = 2;
    try {
      const capped = await review({ question: 'Hi', plan: draft() });
      assert.equal(capped.status, 429);
      assert.equal(capped.body.details.code, 'review_limit_reached');
      assert.equal(fake.calls.length, 0);
    } finally {
      config.aiCoach.planReviewDailyLimit = cap;
    }
  });

  it('works for staff on a gym template, counted against the staff user', async () => {
    const status = await call('GET', '/api/workouts/coach/status', undefined, { token: adminToken });
    assert.deepEqual(status.body, {
      enabled: true,
      daily_limit: config.aiCoach.staffPlanReviewDailyLimit,
      remaining_today: config.aiCoach.staffPlanReviewDailyLimit,
    });
    fake.reply = rated();
    const res = await call(
      'POST',
      '/api/workouts/coach/review',
      { mode: 'rate', plan: { ...draft(), goal: 'muscle_gain', level: 'beginner', days_per_week: 6 } },
      { token: adminToken },
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    // Two days with exercises run six times a week: each one three times.
    assert.deepEqual(res.body.weekly_sets, [
      { muscle_group: 'chest', sets: 21 },
      { muscle_group: 'lats', sets: 9 },
    ]);
    const prompt = fake.calls[0].contents.at(-1).parts[0].text;
    assert.match(prompt, /MEMBER: none/);
    assert.match(prompt, /"goal":"muscle_gain","level":"beginner","days_per_week":6/);
    assert.equal(res.body.remaining_today, config.aiCoach.staffPlanReviewDailyLimit - 1);

    // A member token is not a staff session.
    assert.equal((await call('POST', '/api/workouts/coach/review', { question: 'Hi', plan: draft() }, { token })).status, 401);
  });

  describe('streamed, for the Ask Coach sheet', () => {
    // A member of their own: the questions above used most of Ravi's burst allowance.
    let streamToken;
    const streamed = (body) => askStreamed(body, streamToken, '/api/portal/coach/plan-review');

    before(async () => {
      const member = await call('POST', '/api/members', { first_name: 'Meera', last_name: 'Pillai', phone: '9876500032' }, { token: adminToken });
      await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
      streamToken = await signInMember(call, { staffToken: adminToken, memberId: member.body.id });
    });

    it('streams what it reads, its thinking and the answer, then the same reply the JSON route gives', async () => {
      fake.thoughts = ['**Counting the sets**\nChest has 7.'];
      fake.reply = rated();
      const res = await streamed({ mode: 'rate', plan: draft() });
      assert.equal(res.status, 200);
      const steps = res.events.filter((e) => e.event === 'step').map((e) => e.data.text);
      assert.deepEqual(steps.slice(0, 3), [
        'Reading your plan — 2 days, 3 exercises',
        'Counting sets per muscle — chest 7, lats 3',
        'Checking balance and recovery between days',
      ]);
      assert.ok(steps.includes('Reading your profile and goal'));
      assert.match(steps.at(-1), /^Choosing from your gym's \d+ exercises$/);
      assert.deepEqual(res.events.filter((e) => e.event === 'thought').map((e) => e.data.text), fake.thoughts);
      const typed = res.events.filter((e) => e.event === 'answer').map((e) => e.data.text).join('');
      const done = res.events.at(-1);
      assert.equal(done.event, 'done');
      assert.equal(typed, done.data.answer);
      assert.equal(done.data.rating.score, 6);
      assert.equal(done.data.suggestions[0].exercise_name, 'Leg Press');
      assert.equal(done.data.remaining_today, config.aiCoach.planReviewDailyLimit - 1);
      // Asked for thought summaries, as the chat is.
      assert.equal(fake.calls[0].config.thinkingConfig.includeThoughts, true);
    });

    it('ends with an error event, not counted, when Gemini fails mid-answer; refuses a bad question as plain JSON', async () => {
      fake.reply = rated();
      fake.failMidStream = true;
      const res = await streamed({ question: 'Hi', plan: draft() });
      assert.deepEqual(res.events.at(-1), {
        event: 'error',
        data: { error: 'The coach could not look at this plan just now — try again in a moment', code: 'coach_unavailable' },
      });
      fake.failMidStream = false;
      const status = await call('GET', '/api/portal/coach/status', undefined, { token: streamToken });
      assert.equal(status.body.reviews_remaining_today, config.aiCoach.planReviewDailyLimit - 1);

      const bad = await streamed({ mode: 'rate', plan: { days: [] } });
      assert.equal(bad.status, 400);
      assert.deepEqual(bad.events, []);
    });
  });

  it('is off when the gym switches the coach off', async () => {
    await call('PUT', '/api/fitness-addons/settings', { ai_coach_enabled: false }, { token: adminToken });
    try {
      assert.equal((await review({ question: 'Hi', plan: draft() })).status, 503);
      const staff = await call('GET', '/api/workouts/coach/status', undefined, { token: adminToken });
      assert.equal(staff.body.enabled, false);
    } finally {
      await call('PUT', '/api/fitness-addons/settings', { ai_coach_enabled: true }, { token: adminToken });
    }
  });
});
