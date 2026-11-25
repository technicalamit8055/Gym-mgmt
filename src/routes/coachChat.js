import { Router } from 'express';
import { coachConfigured, questionsToday } from '../aiCoach.js';
import {
  CHAT_SCREENS,
  MAX_CHAT_QUESTION,
  MAX_MEMORIES,
  MAX_PHOTO_BYTES,
  PHOTO_TYPES,
  chatOf,
  forget,
  listChats,
  markCardDone,
  memoriesOf,
  remember,
  saveTurn,
  streamChat,
  turnOf,
  turnsOf,
} from '../coachAgent.js';
import { COACH_LENGTHS, COACH_STYLES, coachBrief, coachSettings, saveCoachSettings } from '../coachBrief.js';
import { config } from '../config.js';
import { run } from '../db.js';
import { HttpError, badRequest, notFound, tooManyRequests } from '../errors.js';
import { fitnessSettings } from '../fitness.js';
import { parse } from '../validate.js';
import { exercisePickerRows } from './workouts.js';

/**
 * The AI coach's chat (src/coachAgent.js), mounted under /portal/coach behind
 * the member sign-in and the Diet & Workout add-on. `limiter` is its burst
 * guard; the daily cap is shared with the one-shot coach (questionsToday
 * counts both).
 */
export function coachChatRoutes({ limiter }) {
  const routes = Router();

  /** On everything but reading and deleting what is already the member's. */
  const requireCoach = (_req, _res, next) =>
    next(
      coachConfigured() && fitnessSettings().ai_coach_enabled !== 0
        ? undefined
        : new HttpError(503, 'The coach is not available at this gym', { code: 'ai_disabled' }),
    );
  const remaining = (memberId) => Math.max(0, config.aiCoach.dailyLimit - questionsToday(memberId));
  const ownChat = (req) => {
    const chat = chatOf(req.member.id, req.params.id);
    if (!chat) throw notFound('Conversation not found');
    return chat;
  };
  const ownTurn = (req) => {
    const turn = turnOf(req.member.id, req.params.id);
    if (!turn) throw notFound('Message not found');
    return turn;
  };

  /** Home's card and the start of every chat: no AI call, so no cost. */
  routes.get('/brief', requireCoach, (req, res) => {
    res.json({
      brief: coachBrief(req.member.id),
      settings: coachSettings(req.member.id),
      recent: listChats(req.member.id).slice(0, 3),
      remaining_today: remaining(req.member.id),
    });
  });

  routes.get('/settings', (req, res) => {
    res.json({ settings: coachSettings(req.member.id), memories: memoriesOf(req.member.id) });
  });
  routes.put('/settings', requireCoach, (req, res) => {
    const body = parse(req.body, {
      style: { type: 'enum', values: COACH_STYLES },
      length: { type: 'enum', values: COACH_LENGTHS },
      daily_checkin: { type: 'boolean' },
      checkin_time: { type: 'string', max: 5 },
    });
    if (body.checkin_time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.checkin_time)) {
      throw badRequest('Pick a time', { checkin_time: 'must be HH:MM' });
    }
    res.json({ settings: saveCoachSettings(req.member.id, body), memories: memoriesOf(req.member.id) });
  });

  routes.post('/memories', requireCoach, (req, res) => {
    const { fact } = parse(req.body, { fact: { type: 'string', required: true, min: 2, max: 160 } });
    if (memoriesOf(req.member.id).length >= MAX_MEMORIES) throw badRequest(`The coach can keep ${MAX_MEMORIES} notes — remove one first`);
    remember(req.member.id, fact);
    res.status(201).json({ memories: memoriesOf(req.member.id) });
  });
  routes.delete('/memories/:id', (req, res) => {
    if (!forget(req.member.id, req.params.id)) throw notFound('That note is not there any more');
    res.json({ memories: memoriesOf(req.member.id) });
  });

  routes.get('/chats', (req, res) => res.json({ items: listChats(req.member.id, { q: String(req.query.q ?? '') }) }));
  routes.delete('/chats', (req, res) => {
    run('DELETE FROM ai_coach_chats WHERE member_id = ?', [req.member.id]);
    res.json({ ok: true });
  });
  routes.get('/chats/:id', (req, res) => {
    const chat = ownChat(req);
    res.json({ id: chat.id, title: chat.title, turns: turnsOf(chat.id) });
  });
  routes.put('/chats/:id', (req, res) => {
    const chat = ownChat(req);
    const { title } = parse(req.body, { title: { type: 'string', required: true, min: 1, max: 60 } });
    run('UPDATE ai_coach_chats SET title = ? WHERE id = ?', [title, chat.id]);
    res.json({ id: chat.id, title });
  });
  routes.delete('/chats/:id', (req, res) => {
    run('DELETE FROM ai_coach_chats WHERE id = ?', [ownChat(req).id]);
    res.json({ ok: true });
  });

  routes.put('/turns/:id/feedback', (req, res) => {
    const turn = ownTurn(req);
    const value = req.body?.value ?? null;
    if (![1, -1, null].includes(value)) throw badRequest('Thumbs up or down', { value: 'must be 1, -1 or null' });
    run('UPDATE ai_coach_turns SET feedback = ? WHERE id = ?', [value, turn.id]);
    res.json({ ok: true });
  });
  /** A card was used: its food logged, its class booked. */
  routes.post('/turns/:id/cards/:index/done', (req, res) => {
    if (!markCardDone(ownTurn(req), Number(req.params.index))) throw notFound('Card not found');
    res.json({ ok: true });
  });

  /**
   * One message, always answered as Server-Sent Events: `step`, `thought`,
   * `answer` and `card` as they come, then `done` with what was saved, or
   * `error`. Anything refused before the model is called is a JSON error. A
   * failure is not counted against the day's questions and saves nothing.
   */
  routes.post('/chat', requireCoach, async (req, res) => {
    const memberId = req.member.id;
    const question = String(req.body?.question ?? '').trim();
    const screen = String(req.body?.screen ?? 'home');
    if (!CHAT_SCREENS.includes(screen)) throw badRequest('Unknown screen', { screen: `must be one of ${CHAT_SCREENS.join(', ')}` });
    if (question.length > MAX_CHAT_QUESTION) throw badRequest(`Keep messages under ${MAX_CHAT_QUESTION} characters`, { question: 'is too long' });

    let photo = null;
    if (req.body?.photo) {
      const mimeType = String(req.body.photo.mime_type ?? '');
      const data = String(req.body.photo.data ?? '');
      if (!PHOTO_TYPES.includes(mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
        throw badRequest('Send a JPEG, PNG or WebP photo', { photo: 'is not a picture the coach can read' });
      }
      if (data.length * 0.75 > MAX_PHOTO_BYTES) throw badRequest('That photo is too large', { photo: 'is too large' });
      photo = { mimeType, data };
    }
    if (!question && !photo) throw badRequest('Ask the coach something', { question: 'is required' });

    let chat = null;
    if (req.body?.chat_id != null) {
      chat = chatOf(memberId, req.body.chat_id);
      if (!chat) throw notFound('Conversation not found');
    }
    const replaceFrom = chat && req.body?.replace_turn_id != null ? Number(req.body.replace_turn_id) : null;
    const turns = chat ? turnsOf(chat.id) : [];
    if (replaceFrom !== null && !turns.some((t) => t.id === replaceFrom)) throw notFound('Message not found');

    const limit = config.aiCoach.dailyLimit;
    if (questionsToday(memberId) >= limit) {
      throw tooManyRequests(`That's your ${limit} coach questions for today — ask again tomorrow`, { code: 'coach_limit_reached' });
    }
    const burstKey = `${req.tenant?.slug ?? ''}:${memberId}`;
    const burst = limiter.check(burstKey);
    if (burst.locked) throw tooManyRequests(`Slow down a little — try again in ${burst.retryAfterSeconds}s`, { code: 'coach_burst' });
    limiter.recordAttempt(burstKey);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const gone = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) gone.abort();
    });

    try {
      const reply = await streamChat({
        memberId,
        screen,
        question,
        photo,
        session: req.body?.session,
        unit: req.body?.unit,
        mentions: req.body?.mentions,
        history: replaceFrom === null ? turns : turns.filter((t) => t.id < replaceFrom),
        library: () => exercisePickerRows({}),
        signal: gone.signal,
        onStep: (text) => emit('step', { text }),
        onThought: (text) => emit('thought', { text }),
        onAnswer: (text) => emit('answer', { text }),
        onCard: (card) => emit('card', card),
      });
      // Stopped as the last words arrived: to the member it was never answered.
      if (gone.signal.aborted) return;
      const saved = saveTurn({ memberId, chat, screen, question, hasPhoto: Boolean(photo), reply, replaceFrom });
      emit('done', {
        ...saved,
        answer: reply.answer,
        cards: reply.cards,
        follow_ups: reply.follow_ups,
        ...(reply.diet && { diet: reply.diet }),
        remaining_today: remaining(memberId),
      });
    } catch (err) {
      if (gone.signal.aborted) return;
      console.error('Coach chat failed:', err?.message ?? err);
      emit('error', { error: 'The coach could not answer just now — try again in a moment', code: 'coach_unavailable' });
    }
    res.end();
  });

  return routes;
}
