import assert from 'node:assert/strict';
import { memberToken as signInMember } from './helpers/memberAuth.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gymbook-coachchat-test-'));
process.env.DB_FILE = path.join(tmpDir, 'default.db');
process.env.PLATFORM_DB_FILE = path.join(tmpDir, 'platform.db');
process.env.TENANTS_DIR = path.join(tmpDir, 'tenants');
process.env.AUTH_SECRET = 'test-secret';
process.env.GOOGLE_CLOUD_PROJECT = 'test-project';
process.env.AI_COACH_DAILY_LIMIT = '200';

const { createApp } = await import('../src/app.js');
const { closeDb, get, run, tenantStorage } = await import('../src/db.js');
const { closeRegistryDb, tenantDbPath } = await import('../src/tenants.js');
const { config } = await import('../src/config.js');
const { setAiClientForTests } = await import('../src/aiCoach.js');
const { createAnswerFilter, systemInstruction } = await import('../src/coachAgent.js');
const { coachBrief, checkinMembers, weeklyConsistency } = await import('../src/coachBrief.js');
const { sweepPushNotifications } = await import('../src/notifications.js');
const { addDays, today } = await import('../src/validate.js');

const TENANT = 'chatgym';
const inGym = (fn) => tenantStorage.run({ slug: TENANT, dbFile: tenantDbPath(TENANT), timezone: 'UTC', businessType: 'gym' }, fn);

let base;
let server;
const request = (method, urlPath, body, { token, tenant = TENANT } = {}) =>
  fetch(`${base}${urlPath}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenant ? { 'X-Tenant-Slug': tenant } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
const call = async (...args) => {
  const res = await request(...args);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

/** A stand-in for Gemini: each queued round is a list of parts to stream. */
const fake = {
  calls: [],
  rounds: [],
  fail: false,
  models: {
    generateContentStream: async (params) => {
      // As it was when asked: the caller keeps adding to contents.
      fake.calls.push({ ...params, contents: structuredClone(params.contents) });
      if (fake.fail) throw new Error('vertex down');
      const parts = fake.rounds.shift() ?? [{ text: 'Done.' }];
      return (async function* () {
        for (const part of parts) {
          if (part.text && !part.thought) {
            for (let i = 0; i < part.text.length; i += 5) yield { candidates: [{ content: { parts: [{ text: part.text.slice(i, i + 5) }] } }] };
          } else {
            yield { candidates: [{ content: { parts: [part] } }] };
          }
        }
        yield { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 50, thoughtsTokenCount: 10 } };
      })();
    },
  },
};
const tool = (name, args = {}) => ({ functionCall: { name, args } });

const ask = async (body, token = memberToken) => {
  const res = await request('POST', '/api/portal/coach/chat', body, { token });
  const raw = await res.text();
  if (!String(res.headers.get('content-type')).startsWith('text/event-stream')) return { status: res.status, body: JSON.parse(raw), events: [] };
  const events = raw
    .split('\n\n')
    .filter(Boolean)
    .map((block) => ({ event: /^event: (.*)$/m.exec(block)[1], data: JSON.parse(/^data: (.*)$/m.exec(block)[1]) }));
  return {
    status: res.status,
    events,
    of: (name) => events.filter((e) => e.event === name).map((e) => e.data),
    done: events.find((e) => e.event === 'done')?.data,
    text: events.filter((e) => e.event === 'answer').map((e) => e.data.text).join(''),
  };
};
const lastResponses = (callIndex = -1) =>
  Object.fromEntries(fake.calls.at(callIndex).contents.at(-1).parts.map((p) => [p.functionResponse.name, p.functionResponse.response]));

let adminToken;
let memberToken;
let memberId;
let otherToken;
let otherId;

async function newMember(first, phone) {
  const member = await call('POST', '/api/members', { first_name: first, last_name: 'Test', phone }, { token: adminToken });
  await call('POST', '/api/fitness-addons/subscribe', { member_id: member.body.id }, { token: adminToken });
  return { id: member.body.id, token: await signInMember(call, { staffToken: adminToken, memberId: member.body.id }) };
}

/** A fresh member for tests that would trip the per-minute burst guard. */
let phones = 9876510100;
const another = (name = 'Extra') => newMember(name, String(phones++));

before(async () => {
  setAiClientForTests(fake);
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('POST', '/api/platform/signup', { slug: TENANT, gym_name: 'Chat Gym', admin_name: 'Owner', admin_email: 'o@chatgym.test', admin_password: 'ownerpass123' }, { tenant: null });
  adminToken = (await call('POST', '/api/auth/login', { email: 'o@chatgym.test', password: 'ownerpass123' })).body.token;
  ({ id: memberId, token: memberToken } = await newMember('Asha', '9876510021'));
  ({ id: otherId, token: otherToken } = await newMember('Vikram', '9876510022'));
  // Only Vikram has a logged workout and weigh-ins.
  await call('POST', '/api/portal/workouts/logs', {
    workout_name: 'Secret Session',
    duration_seconds: 1800,
    sets: [{ exercise_name: 'Bench Press', muscle_group: 'chest', set_number: 1, set_type: 'normal', weight_kg: 60, reps: 8, completed: true }],
  }, { token: otherToken });
  for (const [days, kg] of [[20, 80], [10, 79], [0, 78.5]]) {
    await call('POST', '/api/portal/weight', { weight_kg: kg, log_date: addDays(today(), -days) }, { token: otherToken });
  }
});

after(() => {
  setAiClientForTests(null);
  server.close();
  closeDb();
  closeRegistryDb();
});

beforeEach(() => {
  fake.calls = [];
  fake.rounds = [];
  fake.fail = false;
});

describe('Coach chat', () => {
  it('sits behind the add-on', async () => {
    const plain = await call('POST', '/api/members', { first_name: 'No', last_name: 'Addon', phone: '9876510099' }, { token: adminToken });
    const token = await signInMember(call, { staffToken: adminToken, memberId: plain.body.id });
    assert.equal((await ask({ question: 'Hi' }, token)).status, 402);
    assert.equal((await call('GET', '/api/portal/coach/brief', undefined, { token })).status, 402);
  });

  it('streams an answer, hides its trailer, and saves the conversation', async () => {
    fake.rounds = [[{ text: '**Thinking**', thought: true }, { text: 'Rest today.\n\n[[next]] Why? | What about tomorrow? | Stretch ideas\n[[title]] Rest day' }]];
    const res = await ask({ question: 'Should I train today?', screen: 'home' });
    assert.equal(res.status, 200);
    assert.equal(res.text, 'Rest today.');
    assert.equal(res.done.answer, 'Rest today.');
    assert.deepEqual(res.done.follow_ups, ['Why?', 'What about tomorrow?', 'Stretch ideas']);
    assert.equal(res.done.title, 'Rest day');
    assert.ok(res.of('thought').length);
    const chat = await call('GET', `/api/portal/coach/chats/${res.done.chat_id}`, undefined, { token: memberToken });
    assert.equal(chat.body.turns.length, 1);
    assert.equal(chat.body.turns[0].question, 'Should I train today?');
    assert.deepEqual(chat.body.turns[0].follow_ups, res.done.follow_ups);
  });

  it('sends the earlier turns of the same chat, and replaces from an edited question', async () => {
    const { token } = await another();
    fake.rounds = [[{ text: 'First.' }], [{ text: 'Second.' }], [{ text: 'Edited.' }]];
    const one = await ask({ question: 'One' }, token);
    const two = await ask({ question: 'Two', chat_id: one.done.chat_id }, token);
    assert.deepEqual(fake.calls[1].contents.map((c) => c.role), ['user', 'model', 'user']);
    const edited = await ask({ question: 'Two again', chat_id: one.done.chat_id, replace_turn_id: two.done.turn_id }, token);
    assert.equal(fake.calls[2].contents.length, 3);
    const chat = await call('GET', `/api/portal/coach/chats/${edited.done.chat_id}`, undefined, { token });
    assert.deepEqual(chat.body.turns.map((t) => t.question), ['One', 'Two again']);
  });

  it('looks things up, for this member only', async () => {
    fake.rounds = [[{ ...tool('get_workouts', { days: 60 }), thoughtSignature: 'sig' }, tool('get_body_weight')], [{ text: 'Nothing logged yet.' }]];
    const res = await ask({ question: 'How am I doing?' });
    assert.ok(res.of('step').some((s) => s.text === 'Reading your workouts'));
    // The model's own parts go back untouched, signature included.
    assert.equal(fake.calls[1].contents.at(-2).parts[0].thoughtSignature, 'sig');
    assert.deepEqual(lastResponses().get_workouts, { workouts: [] });
    assert.deepEqual(lastResponses().get_body_weight, { weigh_ins: [] });

    fake.rounds = [[tool('get_workouts')], [{ text: 'You trained.' }]];
    await ask({ question: 'How am I doing?' }, otherToken);
    assert.equal(lastResponses().get_workouts.workouts[0].name, 'Secret Session');
  });

  it('draws a chart from the database, never from the model', async () => {
    fake.rounds = [[tool('show_chart', { metric: 'body_weight', points: [{ date: '2020-01-01', value: 1 }] })], [{ text: 'Trending down.' }]];
    const res = await ask({ question: 'Show my weight' }, otherToken);
    assert.deepEqual(res.of('card')[0].points.map((p) => p.value), [80, 79, 78.5]);
    const { body } = await call('GET', `/api/portal/coach/chats/${res.done.chat_id}`, undefined, { token: otherToken });
    assert.equal(body.turns[0].cards[0].type, 'chart');
  });

  it('only proposes: nothing is logged until the member taps', async () => {
    const { token, id } = await another();
    const food = inGym(() => {
      run("INSERT INTO food_library (name, serving_unit, calories, protein_g, carbs_g, fats_g) VALUES ('Test Roti', '1 piece', 100, 3, 20, 1)");
      return get("SELECT id FROM food_library WHERE name = 'Test Roti'");
    });
    fake.rounds = [
      [
        tool('propose_food_log', {
          meal_type: 'lunch',
          // The figures sent beside a library food are ignored.
          items: [{ food_name: 'x', food_id: food.id, quantity: 2, calories: 9999 }, { food_name: 'Dal', portion: '1 bowl', calories: 180, protein_g: 9 }],
        }),
        tool('propose_water', { ml: 99999 }),
      ],
      [{ text: 'Tap to log it.' }],
    ];
    const res = await ask({ question: 'Had 2 roti and dal' }, token);
    const [card] = res.of('card');
    assert.equal(res.of('card').length, 1);
    assert.deepEqual(card.items.map((i) => [i.food_name, i.calories, i.estimate]), [['Test Roti', 200, false], ['Dal', 180, true]]);
    assert.equal(lastResponses().propose_water.ok, false);
    assert.equal(inGym(() => get('SELECT COUNT(*) AS n FROM diet_logs WHERE member_id = ?', [id])).n, 0);

    const done = await call('POST', `/api/portal/coach/turns/${res.done.turn_id}/cards/0/done`, {}, { token });
    assert.equal(done.status, 200);
    const chat = await call('GET', `/api/portal/coach/chats/${res.done.chat_id}`, undefined, { token });
    assert.equal(chat.body.turns[0].cards[0].done, true);
    // Not another member's to mark.
    assert.equal((await call('POST', `/api/portal/coach/turns/${res.done.turn_id}/cards/0/done`, {}, { token: otherToken })).status, 404);
  });

  it('builds workouts only from the gym’s library', async () => {
    const { token } = await another();
    const library = (await call('GET', '/api/portal/workouts/exercises', undefined, { token })).body.items;
    const real = library[0].name;
    fake.rounds = [
      [tool('show_workout', { name: 'Quick', exercises: [{ exercise_name: 'Made Up Press', target_sets: 3, target_reps: '10', rest_seconds: 60 }] })],
      [tool('show_workout', { name: 'Quick', exercises: [{ exercise_name: real.toUpperCase(), target_sets: 3, target_reps: '10', rest_seconds: 60 }, { exercise_name: 'Made Up', target_sets: 3, target_reps: '10', rest_seconds: 60 }] })],
      [{ text: 'Ready.' }],
    ];
    const res = await ask({ question: '20 minutes' }, token);
    assert.equal(lastResponses(1).show_workout.ok, false);
    assert.deepEqual(res.of('card')[0].exercises.map((e) => e.exercise_name), [real]);
    assert.deepEqual(lastResponses(2).show_workout.not_in_library, ['Made Up']);
  });

  it('refuses a starvation target', async () => {
    const { token } = await another();
    fake.rounds = [[tool('propose_targets', { calories: 600, protein_g: 80, carbs_g: 20, fats_g: 20 })], [{ text: 'That is too low.' }]];
    const res = await ask({ question: 'Set me to 600 kcal' }, token);
    assert.equal(res.of('card').length, 0);
    assert.equal(lastResponses().propose_targets.ok, false);
  });

  it('stops looking things up and answers on the last round', async () => {
    const { token } = await another();
    fake.rounds = Array.from({ length: 5 }, () => [tool('get_plan')]).concat([[{ text: 'Enough.' }]]);
    const res = await ask({ question: 'Loop' }, token);
    assert.equal(res.done.answer, 'Enough.');
    assert.equal(fake.calls.length, 6);
    assert.equal(fake.calls[4].config.toolConfig, undefined);
    assert.equal(fake.calls[5].config.toolConfig.functionCallingConfig.mode, 'NONE');
  });

  it('reads a photo without keeping it, and refuses what is not one', async () => {
    const { token } = await another();
    fake.rounds = [[{ text: 'Looks like poha.' }]];
    const res = await ask({ question: '', photo: { mime_type: 'image/jpeg', data: 'aGVsbG8=' } }, token);
    assert.deepEqual(fake.calls[0].contents.at(-1).parts[0], { inlineData: { mimeType: 'image/jpeg', data: 'aGVsbG8=' } });
    const { body } = await call('GET', `/api/portal/coach/chats/${res.done.chat_id}`, undefined, { token });
    assert.equal(body.turns[0].has_photo, true);
    assert.ok(!JSON.stringify(body).includes('aGVsbG8='));
    assert.equal((await ask({ question: 'x', photo: { mime_type: 'image/svg+xml', data: 'aGVsbG8=' } }, token)).status, 400);
    assert.equal((await ask({ question: 'x', photo: { mime_type: 'image/jpeg', data: 'A'.repeat(2_100_000) } }, token)).status, 400);
  });

  it('refuses a bad request, and neither counts nor saves a failure', async () => {
    const { token } = await another();
    assert.equal((await ask({ question: '  ' }, token)).status, 400);
    assert.equal((await ask({ question: 'x', screen: 'nope' }, token)).status, 400);
    assert.equal((await ask({ question: 'x'.repeat(2001) }, token)).status, 400);
    const before = (await call('GET', '/api/portal/coach/brief', undefined, { token })).body.remaining_today;
    fake.fail = true;
    const failed = await ask({ question: 'Hi' }, token);
    assert.equal(failed.of('error')[0].code, 'coach_unavailable');
    assert.equal((await call('GET', '/api/portal/coach/brief', undefined, { token })).body.remaining_today, before);
    assert.deepEqual((await call('GET', '/api/portal/coach/chats', undefined, { token })).body.items, []);
  });

  it('keeps one member out of another’s conversations', async () => {
    fake.rounds = [[{ text: 'Private.' }]];
    const mine = await ask({ question: 'Mine' }, otherToken);
    const { token } = await another();
    for (const [method, url, body] of [
      ['GET', `/chats/${mine.done.chat_id}`],
      ['PUT', `/chats/${mine.done.chat_id}`, { title: 'x' }],
      ['DELETE', `/chats/${mine.done.chat_id}`],
      ['PUT', `/turns/${mine.done.turn_id}/feedback`, { value: 1 }],
    ]) {
      assert.equal((await call(method, `/api/portal/coach${url}`, body, { token })).status, 404, `${method} ${url}`);
    }
    assert.equal((await ask({ question: 'x', chat_id: mine.done.chat_id }, token)).status, 404);
  });

  it('searches, renames and deletes, without handing questions back', async () => {
    const { token } = await another();
    fake.rounds = [[{ text: 'Eat paneer.\n[[title]] Protein ideas' }], [{ text: 'Squat.' }]];
    const food = await ask({ question: 'protein?' }, token);
    await ask({ question: 'legs?' }, token);
    const found = await call('GET', '/api/portal/coach/chats?q=paneer', undefined, { token });
    assert.deepEqual(found.body.items.map((c) => c.title), ['Protein ideas']);
    await call('PUT', `/api/portal/coach/chats/${food.done.chat_id}`, { title: 'Food' }, { token });
    assert.equal((await call('GET', `/api/portal/coach/chats/${food.done.chat_id}`, undefined, { token })).body.title, 'Food');
    await call('DELETE', '/api/portal/coach/chats', undefined, { token });
    assert.deepEqual((await call('GET', '/api/portal/coach/chats', undefined, { token })).body.items, []);
    const { body } = await call('GET', '/api/portal/coach/status', undefined, { token });
    assert.equal(body.remaining_today, 198);
  });

  it('shares the daily cap with the one-shot coach', async () => {
    const { token } = await another();
    const limit = config.aiCoach.dailyLimit;
    config.aiCoach.dailyLimit = 1;
    try {
      await ask({ question: 'One' }, token);
      const res = await ask({ question: 'Two' }, token);
      assert.equal(res.status, 429);
      assert.equal(res.body.details.code, 'coach_limit_reached');
    } finally {
      config.aiCoach.dailyLimit = limit;
    }
  });

  it('is off when the gym switches it off', async () => {
    await call('PUT', '/api/fitness-addons/settings', { ai_coach_enabled: false }, { token: adminToken });
    assert.equal((await ask({ question: 'Hi' })).status, 503);
    // What is already the member's stays theirs to read and delete.
    assert.equal((await call('GET', '/api/portal/coach/chats', undefined, { token: memberToken })).status, 200);
    await call('PUT', '/api/fitness-addons/settings', { ai_coach_enabled: true }, { token: adminToken });
  });
});

describe('Coach memory and settings', () => {
  it('remembers, tells the model, and forgets on request', async () => {
    const { token } = await another();
    fake.rounds = [[tool('remember', { fact: 'Vegetarian, no eggs' })], [{ text: 'Noted.' }], [{ text: 'Paneer.' }]];
    const res = await ask({ question: 'I am vegetarian' }, token);
    assert.equal(res.of('card')[0].type, 'memory');
    await ask({ question: 'Dinner?' }, token);
    assert.ok(fake.calls.at(-1).contents.at(-1).parts[0].text.includes('Vegetarian, no eggs'));
    const { body } = await call('GET', '/api/portal/coach/settings', undefined, { token });
    assert.deepEqual(body.memories.map((m) => m.fact), ['Vegetarian, no eggs']);
    assert.equal((await call('DELETE', `/api/portal/coach/memories/${body.memories[0].id}`, undefined, { token: otherToken })).status, 404);
    const left = await call('DELETE', `/api/portal/coach/memories/${body.memories[0].id}`, undefined, { token });
    assert.deepEqual(left.body.memories, []);
  });

  it('saves how to be coached; the check-in is off until switched on', async () => {
    const { token } = await another();
    const first = await call('GET', '/api/portal/coach/settings', undefined, { token });
    assert.deepEqual(first.body.settings, { style: 'friendly', length: 'balanced', daily_checkin: false, checkin_time: '08:00' });
    const saved = await call('PUT', '/api/portal/coach/settings', { style: 'tough', daily_checkin: true, checkin_time: '07:30' }, { token });
    assert.deepEqual(saved.body.settings, { style: 'tough', length: 'balanced', daily_checkin: true, checkin_time: '07:30' });
    assert.equal((await call('PUT', '/api/portal/coach/settings', { checkin_time: '25:00' }, { token })).status, 400);
    assert.equal((await call('PUT', '/api/portal/coach/settings', { style: 'mean' }, { token })).status, 400);
    assert.match(systemInstruction(saved.body.settings), /never about the person or their body/);
  });
});

describe('Coach brief', () => {
  it('greets a new member with somewhere to start', async () => {
    const { token } = await another('Nia');
    const { body } = await call('GET', '/api/portal/coach/brief', undefined, { token });
    assert.match(body.brief.greeting, /Nia/);
    assert.match(body.brief.headline, /first plan/);
    assert.equal(body.brief.prompts[0].text, 'Build me a workout plan');
  });

  it('reads the member’s own week', async () => {
    const { body } = await call('GET', '/api/portal/coach/brief', undefined, { token: otherToken });
    assert.equal(body.brief.trained_today, 'Secret Session');
    assert.equal(body.brief.week.done, 1);
  });

  it('counts weeks against their own training days, so rest days never break it', async () => {
    const { id } = await another();
    inGym(() => {
      run('INSERT INTO member_nutrition_profiles (member_id, training_days) VALUES (?, 2)', [id]);
      // A Wednesday; two sessions in each of the two weeks before, none yet this week.
      for (const date of ['2026-06-01', '2026-06-04', '2026-06-08', '2026-06-13']) {
        run("INSERT INTO workout_logs (member_id, workout_name, log_date, started_at) VALUES (?, 'W', ?, ?)", [id, date, `${date} 10:00:00`]);
      }
      assert.deepEqual(weeklyConsistency(id, '2026-06-17'), { done: 0, goal: 2, weeks: 2, days_left: 5, frozen: null, freezes_available: 0, workouts_total: 4 });
      assert.equal(weeklyConsistency(id, '2026-06-24').weeks, 0);
      assert.match(coachBrief(id, { on: '2026-06-17', now: '20:00' }).greeting, /Good evening/);
    });
  });

  it('sends the check-in once, at the member’s time, and stops when it goes unread', async () => {
    const { id, token } = await another('Ria');
    await call('PUT', '/api/portal/coach/settings', { daily_checkin: true, checkin_time: '07:30' }, { token });
    const sent = () => inGym(() => get("SELECT COUNT(*) AS n FROM member_notifications WHERE member_id = ? AND dedupe_key LIKE 'coach:%'", [id]).n);
    const at = (hhmm) => inGym(() => sweepPushNotifications({ now: new Date(`2026-06-17T${hhmm}:00Z`) }));
    await at('07:35');
    assert.equal(sent(), 0, 'no device to send to');
    inGym(() => run("INSERT INTO push_subscriptions (member_id, endpoint, p256dh, auth, platform) VALUES (?, 'https://push.test/x', 'k', 'a', 'android')", [id]));
    await at('06:00');
    assert.equal(sent(), 0);
    await at('07:35');
    await at('07:50');
    assert.equal(sent(), 1);
    const row = inGym(() => get("SELECT * FROM member_notifications WHERE member_id = ? AND dedupe_key LIKE 'coach:%'", [id]));
    assert.equal(row.screen, 'coach');
    assert.match(row.title, /Good morning, Ria/);
    inGym(() => {
      for (let i = 0; i < 3; i++) run("INSERT INTO member_notifications (member_id, category, title, body, dedupe_key) VALUES (?, 'workout', 't', 'b', ?)", [id, `coach:old${i}`]);
      assert.ok(!checkinMembers().some((m) => m.member_id === id));
      run("UPDATE member_notifications SET read_at = datetime('now') WHERE member_id = ?", [id]);
      assert.ok(checkinMembers().some((m) => m.member_id === id));
    });
  });
});

describe('Coach answer filter', () => {
  const stream = (text, size) => {
    let out = '';
    const filter = createAnswerFilter((t) => (out += t));
    for (let i = 0; i < text.length; i += size) filter.push(text.slice(i, i + size));
    return { ...filter.end(), out };
  };

  it('never shows any of the trailer, however it is cut up', () => {
    const text = 'Do [3] sets.\n\n[[next]] A | B\n[[title]] Sets';
    for (let size = 1; size < text.length; size++) {
      const { out, text: whole, follow_ups: next, title } = stream(text, size);
      assert.equal(out, 'Do [3] sets.');
      assert.equal(whole, out);
      assert.deepEqual(next, ['A', 'B']);
      assert.equal(title, 'Sets');
    }
  });

  it('shows brackets that turn out to be text', () => {
    assert.equal(stream('Use [[ brackets', 1).out, 'Use [[ brackets');
    assert.equal(stream('Ends with [', 1).out, 'Ends with [');
  });
});
