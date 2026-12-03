import { ApiError, api, memberSession } from './api.js';
import { coachCard } from './coachCards.js';
import { inlineRuns, markdownBlocks, plainText } from './coachMarkdown.js';
import { briefNode, openHistoryPanel, openSettingsPanel, readsAloud } from './coachPanels.js';
import { SETTLE_CHARS, answerTokens, plainLength } from './coachText.js';
import { fitImage } from './photo.js';
import { MUSCLE_CHOICES, bestExercisesQuestion, planReplyExtras } from './planCoach.js';
import { append, h, openModal, closeModal, renderIcon, svg, toast } from './ui.js';

/**
 * Ask Coach: the member app's chat, opened from Home, the workout logger, the
 * next-set chip's "why?" and the Diet tab. The server (src/coachAgent.js) adds
 * everything it knows about the member and looks up the rest; all the phone
 * has to send is the question, a photo if there is one and, mid-workout, the
 * session that exists only on the phone.
 *
 * Those screens share one conversation. Conversations are kept on the server:
 * a chat opens on the daily brief, earlier ones are under the clock, and an
 * answer can carry cards that do something when tapped (coachCards.js), follow
 * -up questions, and the usual tools (copy, read aloud, another answer, thumbs).
 *
 * The plan editor opens the same sheet on its 'plan' screen, which is still
 * one-shot questions about the draft in front of it (src/aiCoach.js): no
 * history, photos or cards beyond the plan's own.
 *
 * Replies are streamed, and the bubble shows the coach at work the way the big
 * assistants do: what it is reading ticks off line by line, Gemini's thinking
 * headlines shimmer in the header, then the answer is typed out word by word
 * and the thinking folds away under "Thought for 3s".
 *
 * The open thread is kept for as long as the app is open, so closing the sheet
 * to log a set and opening it again picks up where it left off — even
 * mid-answer: each bubble is one node that lives with its turn.
 */

const SCAN_PROMPT = 'Scan my meal';
const QUICK_PROMPTS = {
  // Until the daily brief brings ones for this member, today.
  home: [
    ['dumbbell', 'What should I train today?'],
    ['utensils', 'What should I eat next?'],
    ['camera', SCAN_PROMPT],
    ['barChart', 'How was my week?'],
  ],
  workout: [
    ['barbell', 'What weight for my next set?'],
    ['sets', 'How many reps should I do?'],
    ['refresh', 'Suggest a swap for this exercise'],
    ['trendUp', 'Am I ready to go heavier?'],
  ],
  diet: [
    ['utensils', 'What should I eat next?'],
    ['camera', SCAN_PROMPT],
    // Both read the member's last month of food (eating_habits on the server).
    ['history', 'Plan my day from foods I usually eat'],
    ['activity', 'Analyse my eating habits'],
    ['barChart', 'How much protein do I have left?'],
    ['fileText', 'Suggest a meal plan'],
    ['target', 'Is today on track for my goal?'],
  ],
  // The plan editor's coach. The first is a rating: it is asked as one, so the
  // reply always carries the score, the volume chart and the fixes.
  plan: [
    ['trophy', 'Rate my plan for muscle building'],
    ['search', 'What’s missing in my plan?'],
    ['barChart', 'Is my weekly volume right for each muscle?'],
    ['refresh', 'Suggest better exercises to swap in'],
  ],
};
const RATE_PROMPT = QUICK_PROMPTS.plan[0][1];
const FEATURES = {
  plan: [
    ['trophy', 'Plan', 'rating', 'blue'],
    ['barChart', 'Volume', 'check', 'green'],
    ['barbell', 'Exercise', 'ideas', 'blue'],
  ],
};
const HERO = {
  plan: 'Building a plan? I’ll rate it, spot what’s missing and pick the best exercises from your gym. 💪',
};
const HINTS = {
  home: 'Ask anything about training, food or recovery. The coach knows your plan and your history.',
  workout: 'The coach sees your plan, your history and this session — no need to explain.',
  diet: 'The coach sees your targets, today’s food and what you usually eat — no need to explain.',
  plan: 'The coach sees this plan as you edit it, your profile and your injuries — no need to explain.',
};
/** The diet sheet's "Recommended for you": each card asks the coach for that
 * kind of meal, fitted to what the member has left today. */
const MEAL_IDEAS = [
  {
    title: 'High Protein Meal',
    sub: 'Chicken + Rice + Veggies',
    art: 'food-protein-meal',
    emoji: '🍗',
    tone: 'peach',
    ask: 'Give me a high-protein meal, like chicken with rice and veggies, that fits what I have left today.',
  },
  {
    title: 'Quick & Healthy Snack',
    sub: 'Greek Yogurt + Fruits',
    art: 'food-yogurt-snack',
    emoji: '🥣',
    tone: 'blue',
    ask: 'Suggest a quick healthy snack, like Greek yogurt with fruit, that fits my macros.',
  },
  {
    title: 'Healthy Fats Option',
    sub: 'Avocado + Nuts',
    art: 'food-healthy-fats',
    emoji: '🥑',
    tone: 'green',
    ask: 'Suggest a healthy-fats option, like avocado or nuts, that fits what I have left today.',
  },
];
const MORE_IDEAS = 'Give me a few more meal ideas that fit what I have left today.';
const RINGS = [
  ['calories', 'Calories', 'flame', ' kcal'],
  ['protein_g', 'Protein', 'leaf', 'g'],
  ['carbs_g', 'Carbs', 'wheat', 'g'],
  ['fats_g', 'Fats', 'droplet', 'g'],
];
const asset = (name) => `/images/coach/${name}.webp`;
/** An illustration that is simply left out until its file exists. */
const art = (name, attrs = {}) => h('img', { src: asset(name), alt: '', decoding: 'async', onerror: (e) => e.currentTarget.remove(), ...attrs });

const UNAVAILABLE = 'The coach could not answer just now — try again in a moment';
/** The longest question, typed or spoken (MAX_QUESTION_LENGTH on the server). */
const MAX_QUESTION = 500;
/** And in the chat (MAX_CHAT_QUESTION). */
const MAX_CHAT_QUESTION = 2000;

/* ── Voice questions ── */

/** A spoken question stops itself here; the server takes up to about this much. */
const VOICE_MAX_MS = 60_000;
/** What to record in, best first: Opus where the browser has it, AAC on Safari. */
const VOICE_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

/** Whether this browser can record from the mic at all (not on plain http). */
const voiceSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && window.isSecureContext);

/** The browser's own speech recognition (Google's service in Chrome and
 * Edge, Apple's in Safari): free to the gym, used for English questions. */
const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition || null;
/** The voice switch: English on the free recogniser, everything else on Gemini. */
const VOICE_LANGS = [
  ['en', 'English'],
  ['any', 'Hinglish / any'],
];
const VOICE_LANG_KEY = 'gymbook.coach.voiceLang';
/** The member's last pick on this phone; Hinglish / any until they choose. */
function readVoiceLang() {
  try {
    return localStorage.getItem(VOICE_LANG_KEY) === 'en' ? 'en' : 'any';
  } catch {
    return 'any';
  }
}
function saveVoiceLang(value) {
  try {
    localStorage.setItem(VOICE_LANG_KEY, value);
  } catch {}
}
/** Recogniser errors that mean this browser has the API but no service
 * behind it (an iPhone home-screen app, Brave): Gemini takes over. */
const SPEECH_UNAVAILABLE = new Set(['service-not-allowed', 'language-not-supported', 'network']);

/**
 * Listens with the browser's recogniser; the same handle shape as
 * recordVoice, with `kind: 'speech'`. `onText` gets the words so far as they
 * are recognised. `stop()` resolves to the text ('' if nothing was said) or
 * throws an Error whose `code` is the recogniser's error; `cancel()` resolves
 * to null. `onEnd` is called if the recogniser stops by itself.
 */
function recogniseSpeech({ lang, onText }) {
  const recogniser = new SpeechRecognitionApi();
  recogniser.lang = lang;
  recogniser.interimResults = true;
  recogniser.maxAlternatives = 1;
  // Android Chrome's continuous mode repeats earlier words in every result,
  // so there it takes one phrase and ends at the pause (onEnd finishes it).
  recogniser.continuous = !/Android/i.test(navigator.userAgent);

  let heard = '';
  let error = null;
  recogniser.onresult = (event) => {
    let text = '';
    for (const result of event.results) text += `${result[0].transcript} `;
    heard = text.replace(/\s+/g, ' ').trim();
    onText(heard);
  };
  recogniser.onerror = (event) => {
    error = event.error;
  };

  const handle = { kind: 'speech', onTick: null, onEnd: null };
  let stopping = false;
  const ended = new Promise((resolve) => {
    recogniser.onend = () => {
      resolve();
      if (!stopping) handle.onEnd?.();
    };
  });
  const started = Date.now();
  const ticker = setInterval(() => handle.onTick?.(Date.now() - started), 250);
  try {
    recogniser.start();
  } catch (err) {
    clearInterval(ticker);
    throw err;
  }

  let done = null;
  const end = (keep) =>
    (done ??= (async () => {
      stopping = true;
      clearInterval(ticker);
      if (keep) recogniser.stop();
      else recogniser.abort();
      await ended;
      if (!keep) return null;
      // "no-speech" is only silence, and "aborted" our own abort.
      if (error && error !== 'no-speech' && error !== 'aborted') {
        if (error === 'network' && !navigator.onLine) error = 'offline';
        throw Object.assign(new Error(error), { code: error });
      }
      return heard.slice(0, MAX_QUESTION);
    })());
  handle.stop = () => end(true);
  handle.cancel = () => end(false).catch(() => null);
  return handle;
}

/** A blob as bare base64, for a JSON body. */
const blobBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/**
 * Starts recording one voice question; throws if the mic is refused. Returns
 * a handle: `stop()` resolves to the clip (a Blob, null if nothing came out)
 * and `cancel()` throws it away — either way the mic is released. The
 * handle's `onTick(ms)` is called a few times a second with the time so far,
 * and `onLevel(0..1)` every frame with the loudness, for the meter.
 */
async function recordVoice({ onLevel }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const type = VOICE_TYPES.find((t) => window.MediaRecorder.isTypeSupported?.(t));
  let recorder;
  try {
    // Speech needs little: 32 kbps keeps a minute around 250 KB.
    recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32_000 } : {});
  } catch {
    recorder = new MediaRecorder(stream);
  }
  const chunks = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size) chunks.push(event.data);
  };
  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });

  const handle = { onTick: null, heardNothing: false };

  // The level meter: the dot that swells with the voice, and the loudest
  // moment, so a muted or wrong mic is caught on the phone instead of coming
  // back from Gemini as "nothing said". A nicety: recording works without it.
  let audioCtx = null;
  let frame = 0;
  let peak = 0;
  try {
    audioCtx = new AudioContext();
    // Safari starts it suspended, and a suspended meter reads silence.
    audioCtx.resume?.().catch(() => {});
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    audioCtx.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const measure = () => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += ((v - 128) / 128) ** 2;
      const level = Math.min(1, Math.sqrt(sum / samples.length) * 5);
      peak = Math.max(peak, level);
      onLevel(level);
      frame = requestAnimationFrame(measure);
    };
    measure();
  } catch {}

  const started = Date.now();
  const ticker = setInterval(() => handle.onTick?.(Date.now() - started), 250);
  recorder.start();

  let ended = null;
  const end = (keep) => {
    ended ??= (async () => {
      clearInterval(ticker);
      cancelAnimationFrame(frame);
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      // Judged only on a meter that really ran: speech peaks well above
      // 0.2, a quiet room sits under 0.03, a muted mic is a flat 0.
      handle.heardNothing = audioCtx?.state === 'running' && peak < 0.03;
      audioCtx?.close().catch(() => {});
      for (const track of stream.getTracks()) track.stop();
      // Under half a second is a mis-tap, not a question.
      if (!keep || !chunks.length || Date.now() - started < 500) return null;
      return new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' });
    })();
    return ended;
  };
  handle.stop = () => end(true);
  handle.cancel = () => end(false);
  return handle;
}
/** Gap between the "reading" lines, so they read as work being done. */
const STEP_MS = 260;
/** Gap between typed words; a backlog is typed faster so a long reply never lags. */
const WORD_MS = 38;

/** The open conversation, shared by every screen but the plan editor. */
/** `replace` is the first saved turn a question being asked again takes the
 * place of, until an answer to it has been saved. */
const chat = { id: null, title: null, replace: null };
const threads = { chat: [], plan: [] };
/** Each thread's question being answered, as the AbortController that stops it. */
const inFlight = { chat: null, plan: null };
/** Device text-to-speech. Android's WebView has none, so the button hides there. */
const canSpeak = typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined';

/** Forgets a screen's thread: the plan editor's, each time a plan is opened,
 * since that chat was about another plan. */
export function resetCoachThread(screen) {
  threads[screen] = [];
}

/** The plan chat so far as { question, answer } pairs, for the plan coach's
 * memory: answered turns only, the last few. */
function planHistory(thread) {
  const pairs = [];
  for (let i = 0; i + 1 < thread.length; i += 2) {
    const [asked, reply] = [thread[i], thread[i + 1]];
    if (asked.role === 'user' && reply.role === 'coach' && !reply.live && !reply.error && reply.text) {
      pairs.push({ question: asked.text, answer: reply.text });
    }
  }
  return pairs.slice(-4);
}

/** Which of the status's counts a screen spends: plan questions have their own. */
const countsFor = (screen) =>
  screen === 'plan'
    ? { left: 'reviews_remaining_today', limit: 'review_daily_limit', capped: 'review_limit_reached' }
    : { left: 'remaining_today', limit: 'daily_limit', capped: 'coach_limit_reached' };
/** The open sheet's hooks, for a reply that finishes after its sheet was
 * closed and opened again. */
let activeSheet = null;
let statusPromise = null;
let status = null;

/** Whether this gym has the coach, cached for the app's lifetime (refreshed
 * after every question, which also moves the remaining count). Never throws:
 * a member without the add-on or offline just doesn't see the button. */
export function coachStatus({ refresh = false } = {}) {
  if (!statusPromise || refresh) {
    statusPromise = api.portal
      .coachStatus()
      .then((s) => (status = s))
      .catch(() => (status = { enabled: false, remaining_today: 0, daily_limit: 0 }));
  }
  return statusPromise;
}

const noticeKey = () => `gymbook.coach.notice.${memberSession.member?.id ?? 'anon'}`;
const noticeSeen = () => {
  try {
    return localStorage.getItem(noticeKey()) === '1';
  } catch {
    return false;
  }
};
const markNoticeSeen = () => {
  try {
    localStorage.setItem(noticeKey(), '1');
  } catch {
    // Storage blocked: the notice just shows again next time.
  }
};

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const grow = () => activeSheet?.onGrow();

/** The coach's face: the mascot once its picture loads, the sparkle until then. */
const coachAvatar = () =>
  h('span', { class: 'coach-avatar' }, renderIcon('sparkle', { size: 18, stroke: 2 }), art('coach-avatar', { width: 48, height: 48 }));

/**
 * Gemini's thought summaries are short markdown sections, each opening with a
 * bold headline ("**Checking the last set**"). Read from the whole text so far
 * every time, since a chunk can end mid-line.
 */
function thoughtSections(raw) {
  const sections = [];
  for (const line of raw.split('\n')) {
    const head = /^\s*\*\*(.+?)\*\*\s*$/.exec(line);
    if (head) {
      sections.push({ title: head[1].trim(), body: '' });
      continue;
    }
    const text = line.replace(/\*\*/g, '').trim();
    if (!text) continue;
    if (!sections.length) sections.push({ title: '', body: '' });
    const last = sections.at(-1);
    last.body += (last.body ? ' ' : '') + text;
  }
  return sections;
}

/** One token of the answer (see coachText.js): a word, a bold run or a
 * coloured number chip. `animate` gives it the fade-in. */
function tokenNode(token, animate) {
  const fade = animate ? ' coach-word' : '';
  if (token.kind === 'kcal' || token.kind === 'protein') return h('span', { class: `coach-num is-${token.kind}${fade}` }, token.text);
  if (token.kind === 'bold') return h('strong', { class: fade.trim() || null }, token.text);
  return animate ? h('span', { class: 'coach-word' }, token.text) : document.createTextNode(token.text);
}

/**
 * Types the answer into `node` a token at a time, each fading in, behind a
 * blinking caret. `push` adds streamed text; the last few characters wait
 * until they cannot turn into a chip or a bold run any more, so nothing on
 * screen changes shape. `end` marks the text complete and resolves once it is
 * all on screen.
 */
function createTyper(node) {
  const caret = h('span', { class: 'coach-caret', 'aria-hidden': 'true' });
  node.append(caret);
  let target = '';
  let final = false;
  let shown = 0;
  let last = 0;
  let raf = 0;
  let resolveDone;
  const finished = new Promise((resolve) => (resolveDone = resolve));

  const ready = () => {
    const tokens = answerTokens(target);
    if (final) return tokens;
    const settled = plainLength(target) - SETTLE_CHARS;
    let n = 0;
    while (n < tokens.length && tokens[n].end <= settled) n++;
    return tokens.slice(0, n);
  };
  const tick = (now) => {
    raf = 0;
    const tokens = ready();
    const backlog = tokens.length - shown;
    if (backlog > 0 && now - last >= WORD_MS) {
      const n = reducedMotion() ? backlog : Math.min(backlog, backlog > 24 ? 4 : backlog > 10 ? 2 : 1);
      for (const token of tokens.slice(shown, shown + n)) caret.before(tokenNode(token, true));
      shown += n;
      last = now;
      grow();
    }
    if (shown < tokens.length) raf = requestAnimationFrame(tick);
    else if (final) resolveDone();
  };
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(tick);
  };
  return {
    get started() {
      return target.trim().length > 0;
    },
    /** Words already on screen. */
    get shown() {
      return shown;
    },
    push(chunk) {
      target += chunk;
      kick();
    },
    end(full) {
      if (full != null) target = full;
      final = true;
      kick();
      return finished;
    },
    /** Stopped by the member: leave what is on screen and type no more. */
    halt() {
      cancelAnimationFrame(raf);
      raf = 0;
      caret.remove();
      resolveDone();
    },
  };
}

/* ── Chat answers ─────────────────────────────────────────────────────── */

const runNodes = (text) =>
  inlineRuns(text).map(({ text: words, kind }) =>
    kind === 'bold' ? h('strong', {}, words) : kind === 'italic' ? h('em', {}, words) : kind === 'code' ? h('code', {}, words) : words,
  );

function blockNode(block) {
  switch (block.type) {
    case 'heading':
      return h(`h${block.level + 2}`, {}, runNodes(block.text));
    case 'list':
      return h(
        block.ordered ? 'ol' : 'ul',
        block.ordered && block.start > 1 ? { start: block.start } : {},
        ...block.items.map((item) => h('li', { class: item.depth ? 'is-nested' : null }, runNodes(item.text))),
      );
    case 'table':
      return h(
        'div',
        { class: 'coach-md-table' },
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, ...block.head.map((cell) => h('th', {}, runNodes(cell))))),
          h('tbody', {}, ...block.rows.map((row) => h('tr', {}, ...row.map((cell) => h('td', {}, runNodes(cell)))))),
        ),
      );
    case 'quote':
      return h('blockquote', {}, runNodes(block.text));
    case 'rule':
      return h('hr');
    default:
      return h('p', {}, runNodes(block.text));
  }
}

/**
 * createTyper for a Markdown answer: the same handle, revealing the text a few
 * words at a time and redrawing only the blocks that changed.
 */
function createMarkdownTyper(node) {
  const caret = h('span', { class: 'coach-caret', 'aria-hidden': 'true' });
  node.append(caret);
  let drawn = [];
  let target = '';
  let final = false;
  let shown = 0;
  let last = 0;
  let raf = 0;
  let resolveDone;
  const finished = new Promise((resolve) => (resolveDone = resolve));

  const draw = () => {
    const blocks = markdownBlocks(target.slice(0, shown));
    const next = blocks.map((block, i) => {
      const key = JSON.stringify(block);
      return drawn[i]?.key === key ? drawn[i] : { key, node: blockNode(block) };
    });
    caret.remove();
    node.replaceChildren(...next.map((d) => d.node));
    drawn = next;
    const tail = drawn.at(-1)?.node ?? node;
    (tail.querySelector('li:last-child, tr:last-child td:last-child') ?? tail).append(caret);
  };
  /** How far the text may be shown: whole words, so none is drawn half-written. */
  const ready = () => (final ? target.length : Math.max(shown, target.search(/\s\S*$/) + 1));
  const tick = (now) => {
    raf = 0;
    const limit = ready();
    if (limit > shown && now - last >= 32) {
      const backlog = limit - shown;
      const word = /^\s*\S+/.exec(target.slice(shown, limit))?.[0].length ?? backlog;
      shown = reducedMotion() ? limit : Math.min(limit, shown + Math.max(word, Math.ceil(backlog / 14)));
      last = now;
      draw();
      grow();
    }
    if (shown < ready()) raf = requestAnimationFrame(tick);
    else if (final) resolveDone();
  };
  const kick = () => {
    if (!raf) raf = requestAnimationFrame(tick);
  };
  return {
    get started() {
      return target.trim().length > 0;
    },
    get shown() {
      return shown;
    },
    push(chunk) {
      target += chunk;
      kick();
    },
    end(full) {
      if (full != null) target = full;
      final = true;
      kick();
      return finished;
    },
    halt() {
      cancelAnimationFrame(raf);
      raf = 0;
      caret.remove();
      resolveDone();
    },
  };
}

/** Reads an answer out with the phone's own voice; a second call stops it. */
let speakingTurn = null;
function stopSpeaking() {
  if (!canSpeak || !speakingTurn) return;
  speakingTurn = null;
  window.speechSynthesis.cancel();
}
function speak(turn) {
  const again = speakingTurn === turn;
  stopSpeaking();
  activeSheet?.repaintTools();
  if (again) return;
  const words = new window.SpeechSynthesisUtterance(plainText(turn.text).slice(0, 4000));
  words.lang = DEVANAGARI.test(turn.text) ? 'hi-IN' : 'en-IN';
  const ended = () => {
    if (speakingTurn !== turn) return;
    speakingTurn = null;
    activeSheet?.repaintTools();
  };
  words.onend = ended;
  words.onerror = ended;
  speakingTurn = turn;
  window.speechSynthesis.speak(words);
  activeSheet?.repaintTools();
}
const DEVANAGARI = /[\u0900-\u097f]/;

/** Today's four macros as rings, eaten against target, under a diet answer. */
function macroRings(diet) {
  const R = 27;
  const C = 2 * Math.PI * R;
  const cards = RINGS.filter(([key]) => Number(diet?.targets?.[key]) > 0).map(([key, label, icon, unit]) => {
    const eaten = Math.round(Number(diet.eaten?.[key]) || 0);
    const target = Math.round(diet.targets[key]);
    const left = C * (1 - Math.min(1, eaten / target));
    return h(
      'div',
      { class: `coach-ring is-${key.replace('_g', '')}` },
      h(
        'div',
        { class: 'coach-ring-dial' },
        svg(
          'svg',
          { viewBox: '0 0 64 64', 'aria-hidden': 'true' },
          svg('circle', { cx: 32, cy: 32, r: R, class: 'coach-ring-track' }),
          svg('circle', { cx: 32, cy: 32, r: R, class: 'coach-ring-bar', 'stroke-dasharray': C, 'stroke-dashoffset': left, style: `--full: ${C}` }),
        ),
        h(
          'div',
          { class: 'coach-ring-mid' },
          renderIcon(icon, { size: 15, stroke: 2 }),
          h('strong', {}, unit === 'g' ? `${eaten}g` : eaten.toLocaleString()),
        ),
      ),
      h('span', { class: 'coach-ring-label' }, label),
      // The target sits under the label, not inside the dial: "/ 3,280 kcal" is
      // wider than the ring's inner chord and ran over the stroke.
      h('small', { class: 'coach-ring-goal' }, `of ${unit === 'g' ? `${target}g` : `${target.toLocaleString()} kcal`}`),
    );
  });
  return cards.length ? h('div', { class: 'coach-rings', role: 'img', 'aria-label': 'Today’s macros against your targets' }, ...cards) : null;
}

/* ── Meal plans ───────────────────────────────────────────────────────── */

const MEAL_LABELS = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
  pre_workout: 'Pre-workout',
  post_workout: 'Post-workout',
};
const mealLabel = (meal) => MEAL_LABELS[meal.meal_type] ?? 'Meal';
const mealKcal = (meal) => meal.items.reduce((sum, item) => sum + item.calories, 0);
const grams = (n) => `${Math.round(n)}g`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The plan as plain text, for pasting into notes or a chat with a trainer. */
export function mealPlanText(plan) {
  const t = plan.totals;
  const lines = [plan.name, `${t.calories} kcal · ${grams(t.protein_g)} protein · ${grams(t.carbs_g)} carbs · ${grams(t.fats_g)} fats`];
  for (const meal of plan.meals) {
    lines.push('', `${mealLabel(meal)}${meal.name ? ` — ${meal.name}` : ''} (${mealKcal(meal)} kcal)`);
    for (const item of meal.items) {
      lines.push(`• ${item.food_name}, ${item.portion} — ${item.calories} kcal, ${grams(item.protein_g)} protein`);
    }
  }
  return lines.join('\n');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No async clipboard (plain http on a LAN, older WebViews): the old way.
    const area = h('textarea', { class: 'mplan-copy-area', 'aria-hidden': 'true' });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    area.remove();
    return ok;
  }
}

/**
 * A meal plan as a card under a coach reply: totals and each meal with its
 * foods, then what to do with it — save it, track it, or copy it as text.
 *
 * There is no "log it all" here on purpose: the coach's figures are
 * estimates, so a plan is tracked food by food from Quick track's My plans
 * tab, where each food is looked up in the food library or online and logged
 * at the amount actually eaten. "Track foods" saves the plan (once) and opens
 * it there.
 *
 * @param {object} plan {name, meals, totals} as the server sends it
 * @param {object} [opts]
 * @param {(saved: object) => void} [opts.onTrackPlan] opens the saved plan in Quick track; no button without it
 */
export function mealPlanCard(plan, { onTrackPlan } = {}) {
  /** The saved copy, so Save and Track foods never save it twice. */
  let saved = null;
  let saving = null;
  const save = () => {
    saving ??= api.portal.saveMealPlan({ name: plan.name, meals: plan.meals }).then(
      (row) => {
        saved = row;
        saveBtn.disabled = true;
        saveBtn.replaceChildren(renderIcon('check', { size: 15, stroke: 2.4 }), h('span', {}, 'Saved'));
        return row;
      },
      (err) => {
        saving = null;
        throw err;
      },
    );
    return saving;
  };

  const saveBtn = h(
    'button',
    {
      class: `mplan-btn${onTrackPlan ? '' : ' is-primary'}`,
      type: 'button',
      onclick: async () => {
        saveBtn.disabled = true;
        try {
          await save();
          toast('Saved — find it in Track food → My plans');
        } catch (err) {
          saveBtn.disabled = false;
          toast(err.message || 'Could not save that plan', 'error');
        }
      },
    },
    renderIcon('save', { size: 15, stroke: 2.2 }),
    h('span', {}, 'Save'),
  );

  const trackBtn = onTrackPlan
    ? h(
        'button',
        {
          class: 'mplan-btn is-primary',
          type: 'button',
          onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              onTrackPlan(saved ?? (await save()));
            } catch (err) {
              toast(err.message || 'Could not save that plan', 'error');
            } finally {
              button.disabled = false;
            }
          },
        },
        renderIcon('search', { size: 15, stroke: 2.4 }),
        h('span', {}, 'Track foods'),
      )
    : null;

  const copyBtn = h(
    'button',
    {
      class: 'mplan-btn is-icon',
      type: 'button',
      'aria-label': 'Copy plan as text',
      title: 'Copy plan as text',
      onclick: async () => toast(...((await copyText(mealPlanText(plan))) ? ['Meal plan copied'] : ['Could not copy on this device', 'error'])),
    },
    renderIcon('copy', { size: 16, stroke: 2.2 }),
  );

  const t = plan.totals;
  const foods = plan.meals.flatMap((meal) => meal.items);
  const usual = foods.filter((item) => item.usual).length;
  return h(
    'section',
    { class: 'mplan', 'aria-label': plan.name },
    h(
      'div',
      { class: 'mplan-head' },
      h('span', { class: 'mplan-ico' }, renderIcon('utensils', { size: 18, stroke: 2.2 })),
      h(
        'div',
        { class: 'mplan-title' },
        h('strong', {}, plan.name),
        h(
          'small',
          {},
          usual
            ? `${plural(plan.meals.length, 'meal')} · ${usual} of ${plural(foods.length, 'food')} you already eat`
            : `${plural(plan.meals.length, 'meal')} · track each food from the food library`,
        ),
      ),
    ),
    h(
      'div',
      { class: 'mplan-macros' },
      h('span', { class: 'is-kcal' }, h('strong', {}, t.calories.toLocaleString()), ' kcal'),
      h('span', { class: 'is-protein' }, h('strong', {}, grams(t.protein_g)), ' protein'),
      h('span', { class: 'is-carbs' }, h('strong', {}, grams(t.carbs_g)), ' carbs'),
      h('span', { class: 'is-fats' }, h('strong', {}, grams(t.fats_g)), ' fats'),
    ),
    ...plan.meals.map((meal) =>
      h(
        'div',
        { class: 'mplan-meal' },
        h(
          'div',
          { class: 'mplan-meal-head' },
          h('div', { class: 'mplan-meal-name' }, h('strong', {}, mealLabel(meal)), meal.name ? h('small', {}, meal.name) : null),
          h('span', { class: 'mplan-meal-kcal' }, `${mealKcal(meal)} kcal`),
        ),
        h(
          'ul',
          { class: 'mplan-items' },
          ...meal.items.map((item) =>
            h(
              'li',
              {},
              h(
                'span',
                { class: 'mplan-food' },
                h('span', {}, item.food_name, item.usual ? h('em', { class: 'mplan-usual', title: 'You eat this often' }, 'Usual') : null),
                h('small', {}, item.portion),
              ),
              h('span', { class: 'mplan-food-num' }, `${item.calories} kcal`, h('small', {}, `${grams(item.protein_g)} protein`)),
            ),
          ),
        ),
      ),
    ),
    h('div', { class: 'mplan-actions' }, trackBtn, saveBtn, copyBtn),
  );
}

/**
 * One coach reply, live from the moment the question is sent. Its methods
 * are fed the stream's events; the turn object keeps what it ends up saying.
 * `plan` is the plan editor's { getPlan, onAdd, onReplace }, for the rating
 * and the suggestion cards under a plan answer; without it this is the chat,
 * whose answers are Markdown with cards (coachCards.js) under them.
 */
function createCoachView(turn, { plan, weightLabel = (kg) => `${kg} kg` } = {}) {
  const isChat = !plan;
  const startedAt = performance.now();
  let thoughtFor = 0;
  let userToggled = false;
  let thoughtRaw = '';
  let stepQueue = [];
  let stepTimer = 0;

  const label = h('span', { class: 'coach-think-label' }, 'Reading your data');
  const head = h(
    'button',
    { type: 'button', class: 'coach-think-head', 'aria-expanded': 'true' },
    label,
    renderIcon('chevronDown', { size: 14, stroke: 2.2 }),
  );
  const steps = h('ol', { class: 'coach-steps' });
  const thoughts = h('div', { class: 'coach-thoughts' });
  const think = h(
    'div',
    { class: 'coach-think is-open is-live' },
    head,
    h('div', { class: 'coach-think-body' }, h('div', { class: 'coach-think-inner' }, steps, thoughts)),
  );
  const answer = h('div', { class: `coach-answer${isChat ? ' coach-md' : ''}` });
  const actions = h('div', { class: 'coach-actions' });
  const bubble = h('div', { class: 'coach-msg-text is-empty' }, answer, isChat ? null : actions);
  const extras = h('div', { class: 'coach-extras' });
  const row = h(
    'div',
    { class: 'coach-msg is-coach is-live', 'aria-busy': 'true' },
    coachAvatar(),
    h('div', { class: 'coach-msg-body' }, think, bubble),
  );
  // In the chat the tools sit under the cards, at the very end of the answer.
  const node = h('div', { class: 'coach-turn' }, row, extras, isChat ? actions : null);
  const typer = isChat ? createMarkdownTyper(answer) : createTyper(answer);

  /** The chat's answer as it stays: its text, its cards. */
  const settleChat = (reply) => {
    Object.assign(turn, {
      live: false,
      text: reply.answer,
      id: reply.turn_id ?? reply.id ?? null,
      cards: reply.cards ?? [],
      followUps: reply.follow_ups ?? [],
      feedback: reply.feedback ?? null,
    });
    answer.replaceChildren(...markdownBlocks(reply.answer).map(blockNode));
    const nodes = turn.cards.map((card, index) =>
      coachCard(card, {
        weightLabel,
        sheet: () => activeSheet,
        markDone: () => {
          if (turn.id) api.portal.coachCardDone(turn.id, index).catch(() => {});
        },
        mealPlan: (mealPlan) =>
          mealPlanCard(mealPlan, {
            onTrackPlan: activeSheet?.onTrackPlan ? (saved) => activeSheet?.onTrackPlan?.(saved) : undefined,
          }),
      }),
    );
    extras.replaceChildren(...nodes.filter(Boolean));
    const rings = reply.diet ? macroRings(reply.diet) : null;
    if (rings) extras.append(rings);
  };

  const setOpen = (open) => {
    think.classList.toggle('is-open', open);
    head.setAttribute('aria-expanded', String(open));
  };
  head.addEventListener('click', () => {
    userToggled = true;
    setOpen(!think.classList.contains('is-open'));
    grow();
  });

  const addStep = (text) => {
    steps.lastElementChild?.classList.replace('is-active', 'is-done');
    steps.append(
      h(
        'li',
        { class: 'coach-step is-active' },
        h('span', { class: 'coach-step-dot' }, renderIcon('check', { size: 10, stroke: 3.2 })),
        h('span', {}, text),
      ),
    );
    grow();
  };
  const revealStep = () => {
    stepTimer = 0;
    if (stepQueue.length) addStep(stepQueue.shift());
    if (stepQueue.length) stepTimer = setTimeout(revealStep, STEP_MS);
  };
  /** Everything read: put the rest of the lines up at once and tick them all. */
  const finishSteps = () => {
    clearTimeout(stepTimer);
    stepTimer = 0;
    for (const text of stepQueue) addStep(text);
    stepQueue = [];
    for (const li of steps.children) li.classList.replace('is-active', 'is-done');
  };

  /** The thinking is over: say for how long and fold it away. */
  const stopThinking = () => {
    if (thoughtFor) return;
    finishSteps();
    thoughtFor = Math.max(1, Math.round((performance.now() - startedAt) / 1000));
    turn.seconds = thoughtFor;
    think.classList.remove('is-live');
    label.textContent = `Thought for ${thoughtFor}s`;
    if (!userToggled) setOpen(false);
  };
  const settle = () => {
    if (!turn.steps.length && !turn.thoughts) think.remove();
    row.classList.remove('is-live');
    row.removeAttribute('aria-busy');
  };

  return {
    node,

    step(text) {
      turn.steps.push(text);
      stepQueue.push(text);
      if (!stepTimer) stepTimer = setTimeout(revealStep, steps.children.length ? STEP_MS : 0);
    },

    thought(text) {
      finishSteps();
      thoughtRaw += text;
      turn.thoughts = thoughtRaw;
      const sections = thoughtSections(thoughtRaw);
      sections.forEach((section, i) => {
        let el = thoughts.children[i];
        if (!el) {
          el = h('div', { class: 'coach-thought' }, h('strong', {}), h('p', {}));
          thoughts.append(el);
        }
        el.firstChild.textContent = section.title;
        el.lastChild.textContent = section.body;
      });
      if (!thoughtFor) label.textContent = sections.findLast((section) => section.title)?.title || 'Thinking';
      grow();
    },

    answer(text) {
      if (!typer.started && text.trim()) {
        stopThinking();
        bubble.classList.remove('is-empty');
      }
      typer.push(text);
    },

    /** The reply is in: type whatever is left, then settle into the final text. */
    async finish(reply) {
      if (turn.stopped) return;
      stopThinking();
      bubble.classList.remove('is-empty');
      await typer.end(reply.answer);
      // Stopped while the last of it was still being typed.
      if (turn.stopped) return;
      if (isChat) {
        settle();
        settleChat(reply);
        activeSheet?.repaintTools();
        grow();
        return;
      }
      Object.assign(turn, {
        live: false,
        text: reply.answer,
        suggestion: reply.suggestion ?? null,
        swap: reply.swap ?? null,
        mealPlan: reply.meal_plan ?? null,
      });
      settle();
      answer.replaceChildren(...answerTokens(reply.answer).map((token) => tokenNode(token, false)));
      // A plan answer: the score, volume and fixes, and exercises to add,
      // each card changing the plan in the editor behind the sheet.
      if (plan && reply.weekly_sets) {
        const parts = planReplyExtras(reply, plan);
        if (parts.length) extras.append(h('div', { class: 'coach-plan-extras' }, ...parts));
      } else if (reply.meal_plan) {
        // A meal plan is the answer itself, so it takes the rings' place: the
        // reply already says how it sits against what is left.
        extras.append(
          mealPlanCard(reply.meal_plan, {
            // Through whichever sheet is open when tapped: this one may have
            // been closed and opened again since.
            onTrackPlan: activeSheet?.onTrackPlan ? (saved) => activeSheet?.onTrackPlan?.(saved) : undefined,
          }),
        );
      } else {
        const rings = reply.diet ? macroRings(reply.diet) : null;
        if (rings) extras.append(rings);
      }
      activeSheet?.paintActions(turn);
      grow();
    },

    /** An answer from a conversation opened again: no typing, no thinking. */
    restore(reply) {
      think.remove();
      typer.halt();
      row.classList.remove('is-live');
      row.removeAttribute('aria-busy');
      bubble.classList.remove('is-empty');
      settleChat(reply);
    },

    fail(message) {
      stopThinking();
      Object.assign(turn, { live: false, error: true, text: message });
      if (turn.steps.length || turn.thoughts) label.textContent = 'Stopped';
      settle();
      answer.replaceChildren(message);
      bubble.classList.remove('is-empty');
      row.classList.add('is-error');
      grow();
    },

    /** The member tapped Stop: keep whatever was already typed, and say so. */
    stop() {
      if (!turn.live) return;
      stopThinking();
      typer.halt();
      // An error turn, so a half answer is not sent back as history.
      Object.assign(turn, { live: false, error: true, stopped: true, text: 'Stopped' });
      if (turn.steps.length || turn.thoughts) label.textContent = 'Stopped';
      settle();
      bubble.classList.remove('is-empty');
      if (typer.shown) answer.append(h('span', { class: 'coach-stopped' }, 'Stopped'));
      else answer.replaceChildren(h('span', { class: 'coach-stopped' }, 'You stopped this answer'));
      grow();
    },

    setActions(...children) {
      actions.replaceChildren(...children.filter(Boolean));
    },
  };
}

/**
 * @param {object} opts
 * @param {'home'|'workout'|'diet'|'plan'} opts.screen
 * @param {() => object|null} [opts.getSession] the live workout, read at send time
 * @param {(suggestion: {exercise: string, weight_kg: number, reps: number}) => boolean} [opts.onApply]
 *   fills the next set; returns false when no exercise in the session matches
 * @param {(swap: {from: string, to: string, muscle_group: string|null}) => Promise<string|false>} [opts.onSwap]
 *   replaces `from` with `to` in the workout; resolves to the toast to show, or
 *   false when `from` is no longer in the session
 * @param {string} [opts.initialQuestion] sent as soon as the sheet opens
 * @param {'kg'|'lb'} [opts.unit]
 * @param {(kg: number) => string} [opts.weightLabel] how the member reads a weight
 * @param {(saved: object) => void} [opts.onTrackPlan] opens a saved meal plan in Quick track
 * @param {() => Promise<Array<{label: string, items: Array<{name: string, muscle_group?: string}>}>>} [opts.getExercises]
 *   what typing "@" lists: this workout's exercises and the rest of the plan's
 * @param {{getPlan: () => object, onAdd: Function, onReplace: Function}} [opts.plan]
 *   with screen 'plan', the plan editor's draft and how to put a suggested
 *   exercise in it (see openPlanCoach in planCoach.js)
 * @param {(card: {name: string, exercises: object[]}) => Promise<boolean>|boolean} [opts.onStartWorkout]
 *   starts a workout the coach built; false when it could not
 * @param {(plan: object) => boolean|void} [opts.onOpenPlan] opens its plan in the plan builder
 * @param {() => void} [opts.onChanged] a card logged something
 * @param {boolean} [opts.scan] opens straight into picking a photo of a meal
 */
export function openCoachSheet({
  screen,
  getSession,
  onApply,
  onSwap,
  initialQuestion,
  unit = 'kg',
  weightLabel = (kg) => `${kg} kg`,
  onTrackPlan,
  getExercises,
  plan,
  onStartWorkout,
  onOpenPlan,
  onChanged,
  scan = false,
}) {
  const isChat = screen !== 'plan';
  const slot = isChat ? 'chat' : 'plan';
  const thread = threads[slot];
  const maxQuestion = isChat ? MAX_CHAT_QUESTION : MAX_QUESTION;
  const counts = countsFor(screen);
  // Follow the reply down as it grows, unless the member scrolled up to reread.
  let stick = true;

  const list = h('div', { class: 'coach-thread', 'aria-live': 'polite' });
  const remainingNode = h('span', { class: 'coach-remaining' });
  const placeholder =
    screen === 'home'
      ? 'Ask your coach anything…'
      : screen === 'diet'
      ? 'Ask about food, macros, your goal…'
      : screen === 'plan'
        ? getExercises
          ? 'Ask about this plan, or @ an exercise…'
          : 'Ask about this plan…'
        : getExercises
          ? 'Ask, or @ an exercise…'
          : 'Ask about this workout…';
  const input = h('textarea', {
    class: 'coach-input',
    rows: 1,
    maxlength: maxQuestion,
    placeholder,
    'aria-label': 'Ask the coach',
  });
  const sendBtn = h(
    'button',
    { class: 'coach-send', type: 'button', 'aria-label': 'Send', title: 'Send' },
    renderIcon('send', { size: 22, stroke: 2.2 }),
  );
  // Takes the mic's (and Send's) place while an answer is coming.
  const stopBtn = h(
    'button',
    {
      class: 'coach-stop',
      type: 'button',
      'aria-label': 'Stop answering',
      title: 'Stop',
      hidden: true,
      onclick: () => inFlight[slot]?.abort(),
    },
    h('span', { class: 'coach-stop-square', 'aria-hidden': 'true' }),
  );
  const mentions = getExercises
    ? createMentionPicker({
        input,
        load: getExercises,
        onPick: () => {
          growInput();
          paintCompose();
        },
      })
    : null;
  const mentionBtn = mentions
    ? h(
        'button',
        {
          class: 'coach-at',
          type: 'button',
          'aria-label': 'Pick an exercise',
          title: 'Pick an exercise',
          // Keeps the focus (and the phone's keyboard) in the box.
          onpointerdown: (event) => event.preventDefault(),
          onclick: () => mentions.start(),
        },
        '@',
      )
    : null;
  /* A photo to ask about: a meal, a label, a machine. It rides on the next
     message and is not kept after it. */
  let photo = null; // { url, mime_type, data }
  let spoken = false;
  const photoInput = h('input', {
    type: 'file',
    accept: 'image/*',
    hidden: true,
    onchange: async () => {
      const file = photoInput.files?.[0];
      photoInput.value = '';
      if (!file) return;
      try {
        const url = await fitImage(file, { maxSide: 1280, maxChars: 1_300_000 });
        const [, mime, data] = /^data:([^;]+);base64,(.+)$/.exec(url) ?? [];
        if (!data) throw new Error('That picture could not be read');
        photo = { url, mime_type: mime, data };
        paintPhoto();
        input.focus();
      } catch (err) {
        toast(err.message || 'That picture could not be read', 'error');
      }
    },
  });
  const photoBtn = isChat
    ? h(
        'button',
        { class: 'coach-photo-btn', type: 'button', 'aria-label': 'Add a photo', title: 'Add a photo', onclick: () => photoInput.click() },
        renderIcon('camera', { size: 19, stroke: 2 }),
      )
    : null;
  const attached = h('div', { class: 'coach-attached', hidden: true });
  /** Editing an earlier question: sending replaces it and what came after. */
  let editing = null;
  function paintPhoto() {
    attached.hidden = !photo && !editing;
    attached.replaceChildren(
      ...[
        editing
          ? h(
              'span',
              { class: 'coach-editing' },
              renderIcon('edit', { size: 14 }),
              'Editing your question',
              h('button', { type: 'button', onclick: () => stopEditing() }, 'Cancel'),
            )
          : null,
        photo
          ? h(
              'span',
              { class: 'coach-attached-photo' },
              h('img', { src: photo.url, alt: 'Your photo' }),
              h(
                'button',
                {
                  type: 'button',
                  'aria-label': 'Remove photo',
                  onclick: () => {
                    photo = null;
                    paintPhoto();
                  },
                },
                renderIcon('close', { size: 13, stroke: 2.6 }),
              ),
            )
          : null,
      ].filter(Boolean),
    );
    paintCompose();
  }
  function stopEditing() {
    editing = null;
    photo = null;
    input.value = '';
    input.style.height = '';
    paintPhoto();
  }
  const scanMeal = () => {
    if (!input.value.trim()) input.value = 'Log this meal for me';
    photoInput.click();
  };

  // A div: a label would send a tap on the camera to the box as well.
  const field = h(
    isChat ? 'div' : 'label',
    { class: 'coach-field' },
    photoBtn ?? h('span', { class: 'coach-field-ico' }, renderIcon('sparkle', { size: 18, stroke: 2 })),
    input,
    mentionBtn,
  );
  // Voice: WhatsApp's pattern — the mic sits where Send is while the box is
  // empty. Tapping it listens (the field becomes a recording bar), ✓ stops
  // and the words land in the box to check before sending, since a misheard
  // question would still use one of the day's questions.
  //
  // Two engines, picked by the language switch under the composer. English
  // goes to the browser's own speech recognition — free, and the words appear
  // as they are spoken. Hinglish and every other language are recorded and
  // written down by Gemini (POST /coach/transcribe), which is billed but is
  // the one that writes Hinglish in Roman letters and detects the language.
  const canRecord = voiceSupported();
  const canRecognise = Boolean(SpeechRecognitionApi) && window.isSecureContext;
  const voiceOn = canRecord || canRecognise;
  let voiceLang = canRecord && canRecognise ? readVoiceLang() : canRecognise ? 'en' : 'any';
  let voiceState = 'idle'; // 'recording' | 'writing'
  let recording = null;
  const micBtn = h(
    'button',
    { class: 'coach-mic', type: 'button', 'aria-label': 'Ask by voice', title: 'Ask by voice' },
    renderIcon('mic', { size: 22, stroke: 2.2 }),
  );
  const recClock = h('span', { class: 'coach-rec-time' }, '0:00');
  const recHint = h('span', { class: 'coach-rec-hint' });
  const recBar = h(
    'div',
    { class: 'coach-rec', hidden: true },
    h(
      'button',
      { class: 'coach-rec-cancel', type: 'button', 'aria-label': 'Cancel recording', title: 'Cancel', onclick: () => endVoice(false) },
      renderIcon('trash', { size: 18 }),
    ),
    h('span', { class: 'coach-rec-dot' }),
    recClock,
    recHint,
  );

  // The switch only shows when both engines are there to choose between.
  const langButtons = VOICE_LANGS.map(([value, label]) =>
    h('button', { class: 'coach-lang-opt', type: 'button', 'data-lang': value, onclick: () => setVoiceLang(value) }, label),
  );
  const langSwitch =
    canRecord && canRecognise
      ? h('div', { class: 'coach-lang', role: 'group', 'aria-label': 'Voice language' }, renderIcon('mic', { size: 13, stroke: 2.2 }), ...langButtons)
      : null;
  function setVoiceLang(value) {
    voiceLang = value;
    saveVoiceLang(value);
    for (const button of langButtons) button.setAttribute('aria-pressed', String(button.dataset.lang === value));
  }
  setVoiceLang(voiceLang);

  /** Which of the composer's controls show for the box and the mic's state. */
  function paintCompose() {
    const recordingNow = voiceState === 'recording';
    field.hidden = recordingNow;
    recBar.hidden = !recordingNow;
    input.disabled = voiceState === 'writing';
    input.placeholder = voiceState === 'writing' ? 'Writing down what you said…' : placeholder;
    if (mentionBtn) mentionBtn.disabled = voiceState !== 'idle';
    if (langSwitch) for (const button of langButtons) button.disabled = voiceState !== 'idle';
    const busy = Boolean(inFlight[slot]);
    stopBtn.hidden = !busy;
    if (!voiceOn) {
      sendBtn.hidden = busy;
      return;
    }
    const typed = input.value.trim() !== '' || photo !== null;
    sendBtn.hidden = busy || voiceState !== 'idle' || !typed;
    micBtn.hidden = busy || (voiceState === 'idle' && typed);
    if (photoBtn) photoBtn.disabled = voiceState !== 'idle';
    micBtn.classList.toggle('is-recording', recordingNow);
    micBtn.classList.toggle('is-writing', voiceState === 'writing');
    micBtn.disabled = voiceState === 'writing';
    micBtn.setAttribute('aria-label', recordingNow ? 'Done — write it down' : 'Ask by voice');
    micBtn.title = micBtn.getAttribute('aria-label');
    micBtn.replaceChildren(renderIcon(recordingNow ? 'check' : 'mic', { size: 22, stroke: recordingNow ? 2.6 : 2.2 }));
  }

  /** Spoken words into the box, after anything already typed, so a question
   * can be part typed, part spoken. */
  function insertSpoken(text) {
    const typed = input.value.trim();
    input.value = (typed ? `${typed} ${text}` : text).slice(0, maxQuestion);
    spoken = true;
    growInput();
  }

  async function startVoice() {
    if (!navigator.onLine) {
      toast('Voice questions need a connection', 'error');
      return;
    }
    if (status && status[counts.left] <= 0) {
      toast(`That's your ${status[counts.limit]} coach questions for today`, 'error');
      return;
    }
    const free = voiceLang === 'en' && canRecognise;
    try {
      recording = free
        ? recogniseSpeech({
            lang: 'en-IN',
            // The latest words, which is what the member is checking as they talk.
            onText: (text) => (recHint.textContent = !text ? 'Listening — English' : text.length > 24 ? `…${text.slice(-24)}` : text),
          })
        : await recordVoice({ onLevel: (level) => recBar.style.setProperty('--level', level.toFixed(2)) });
    } catch (err) {
      toast(
        err?.name === 'NotAllowedError' ? 'Allow the microphone for this app to ask by voice' : 'Could not start the microphone',
        'error',
      );
      return;
    }
    voiceState = 'recording';
    recClock.textContent = '0:00';
    recHint.textContent = free ? 'Listening — English' : 'Listening — any language';
    recBar.classList.toggle('is-live', free);
    recording.onTick = (ms) => {
      const seconds = Math.floor(ms / 1000);
      recClock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      if (ms >= VOICE_MAX_MS) endVoice(true);
    };
    // The browser can stop listening by itself (a long pause, a lost
    // connection, a refused mic): take what it heard as if ✓ was tapped.
    recording.onEnd = () => endVoice(true);
    paintCompose();
  }

  /** Stops listening: kept, the words go into the box; not, they are thrown away. */
  async function endVoice(keep) {
    if (voiceState !== 'recording') return;
    // Straight to the next state: the engine takes a moment to hand over.
    voiceState = keep ? 'writing' : 'idle';
    paintCompose();
    const handle = recording;
    recording = null;
    if (handle.kind === 'speech') return endSpeech(handle, keep);

    const clip = await (keep ? handle.stop() : handle.cancel());
    if (!clip || clip.size === 0 || handle.heardNothing) {
      voiceState = 'idle';
      paintCompose();
      if (keep && handle.heardNothing) {
        toast("Your microphone didn't pick up any sound — check it isn't muted, or that the right mic is selected", 'error');
      } else if (keep) {
        toast('Nothing was recorded — tap the mic and speak', 'error');
      }
      return;
    }
    voiceState = 'writing';
    paintCompose();
    try {
      // A plan question is a workout one, as far as writing it down goes.
      const { text } = await api.portal.coachTranscribe({
        audio: await blobBase64(clip),
        mime_type: clip.type,
        screen: screen === 'diet' ? 'diet' : 'workout',
      });
      if (text) insertSpoken(text);
      else toast("Didn't catch that — try again a little closer to the phone", 'error');
    } catch (err) {
      toast(err instanceof ApiError && err.message ? err.message : 'Could not make out that recording — try again', 'error');
    } finally {
      voiceState = 'idle';
      paintCompose();
    }
  }

  /** The browser's recogniser finishing: its words, or why there are none.
   * Where the browser has the API but no working service behind it, the
   * member is moved over to the Gemini engine for next time. */
  async function endSpeech(handle, keep) {
    try {
      const text = await (keep ? handle.stop() : handle.cancel());
      if (text) insertSpoken(text);
      // Some browsers' recognisers hear nothing without saying why; the
      // other engine is the way round that.
      else if (keep) toast("Didn't catch that — try again, or switch voice to Hinglish / any", 'error');
    } catch (err) {
      if (err.code === 'not-allowed') {
        toast('Allow the microphone for this app to ask by voice', 'error');
      } else if (err.code === 'offline') {
        toast('Voice questions need a connection', 'error');
      } else if (SPEECH_UNAVAILABLE.has(err.code) && canRecord) {
        setVoiceLang('any');
        toast("English voice isn't available in this browser — switched to Hinglish / any. Tap the mic again", 'error');
      } else {
        toast('Could not hear that — try again or type it', 'error');
      }
    } finally {
      voiceState = 'idle';
      paintCompose();
    }
  }

  const paintRemaining = () => {
    if (!status?.enabled) return;
    const left = status[counts.left];
    remainingNode.textContent = left > 0 ? `${left} question${left === 1 ? '' : 's'} left today` : 'No questions left today';
  };

  const applyButton = (turn) =>
    turn.suggestion && onApply && !turn.applied && !turn.live
      ? h(
          'button',
          {
            class: 'coach-apply',
            type: 'button',
            onclick: () => {
              if (onApply(turn.suggestion)) {
                turn.applied = true;
                closeModal();
                toast(`Next set: ${weightLabel(turn.suggestion.weight_kg)} × ${turn.suggestion.reps}`);
              } else {
                toast(`${turn.suggestion.exercise} isn't in this workout`, 'error');
              }
            },
          },
          renderIcon('check', { size: 15, stroke: 2.4 }),
          h('span', {}, `Use ${weightLabel(turn.suggestion.weight_kg)} × ${turn.suggestion.reps} for the next set`),
        )
      : null;

  /** The coach's swap as one tap: the exercise is replaced in the workout
   * (and the plan, where the member's own) by the logger's onSwap. */
  const swapButton = (turn) =>
    turn.swap && onSwap && !turn.swapped && !turn.live
      ? h(
          'button',
          {
            class: 'coach-apply is-swap',
            type: 'button',
            title: `Swap ${turn.swap.from} for ${turn.swap.to}`,
            onclick: async (event) => {
              const button = event.currentTarget;
              button.disabled = true;
              const done = await onSwap(turn.swap);
              if (done) {
                turn.swapped = true;
                closeModal();
                toast(done);
              } else {
                button.disabled = false;
                toast(`${turn.swap.from} isn't in this workout any more`, 'error');
              }
            },
          },
          renderIcon('refresh', { size: 15, stroke: 2.4 }),
          h('span', {}, `Swap to ${turn.swap.to}`),
        )
      : null;

  const actionButtons = (turn) => [swapButton(turn), applyButton(turn)];

  const tool = (icon, label, onclick, on = false) =>
    h(
      'button',
      { class: `coach-tool${on ? ' is-on' : ''}`, type: 'button', 'aria-label': label, title: label, 'aria-pressed': on ? 'true' : null, onclick },
      renderIcon(icon, { size: 16, stroke: 2 }),
    );
  const rate = (turn, value) => {
    turn.feedback = turn.feedback === value ? null : value;
    paintTools(turn);
    api.portal.coachFeedback(turn.id, turn.feedback).catch(() => {});
    if (turn.feedback === -1) toast('Thanks. Tell me what was off and I’ll fix it', 'info');
  };
  /** What sits under a chat answer once it is finished. */
  function chatTools(turn) {
    if (turn.live) return [];
    const isLast = thread.at(-1) === turn;
    if (turn.error) {
      const asked = thread[thread.indexOf(turn) - 1];
      return isLast && asked
        ? [h('button', { class: 'coach-retry', type: 'button', onclick: () => resend(asked) }, renderIcon('refresh', { size: 15, stroke: 2.2 }), 'Try again')]
        : [];
    }
    return [
      tool('copy', 'Copy', async () => toast(...((await copyText(plainText(turn.text))) ? ['Copied'] : ['Could not copy on this device', 'error']))),
      canSpeak ? tool(speakingTurn === turn ? 'volumeX' : 'volume', speakingTurn === turn ? 'Stop reading' : 'Read aloud', () => speak(turn), speakingTurn === turn) : null,
      turn.id ? tool('thumbUp', 'Good answer', () => rate(turn, 1), turn.feedback === 1) : null,
      turn.id ? tool('thumbDown', 'Bad answer', () => rate(turn, -1), turn.feedback === -1) : null,
      isLast && turn.id ? tool('refresh', 'Answer again', () => resend(thread[thread.indexOf(turn) - 1])) : null,
      navigator.share ? tool('send', 'Share', () => navigator.share({ text: plainText(turn.text) }).catch(() => {})) : null,
    ];
  }
  function paintTools(turn) {
    turn.view.setActions(...(isChat ? chatTools(turn) : actionButtons(turn)));
  }

  const turnNode = (turn) => {
    if (turn.role === 'user') {
      return h(
        'div',
        { class: 'coach-msg is-user' },
        isChat
          ? h(
              'button',
              {
                class: 'coach-edit',
                type: 'button',
                'aria-label': 'Edit this question',
                title: 'Edit',
                onclick: () => {
                  if (inFlight[slot]) return;
                  editing = turn;
                  photo = turn.photo ?? null;
                  input.value = turn.text;
                  growInput();
                  paintPhoto();
                  input.focus();
                },
              },
              renderIcon('edit', { size: 14 }),
            )
          : null,
        h(
          'div',
          { class: 'coach-msg-text' },
          turn.photo
            ? h('img', { class: 'coach-msg-photo', src: turn.photo.url, alt: 'Your photo' })
            : turn.hasPhoto
              ? h('span', { class: 'coach-msg-hadphoto' }, renderIcon('camera', { size: 14 }), 'Photo')
              : null,
          mentionText(turn.text, turn.mentions),
        ),
        isChat ? null : h('span', { class: 'coach-user-avatar' }, renderIcon('user', { size: 18, stroke: 2 })),
      );
    }
    paintTools(turn);
    return turn.view.node;
  };

  /** Follow-ups to the last answer, or somewhere to start. */
  const chipsRow = h('div', { class: 'coach-chips' });
  let prompts = QUICK_PROMPTS[screen];
  const markChips = () => {
    const asked = thread.findLast((turn) => turn.role === 'user')?.text;
    const last = thread.at(-1);
    const followUps = isChat && last?.role === 'coach' && !last.live && last.followUps?.length ? last.followUps.map((text) => ['sparkle', text]) : null;
    chipsRow.replaceChildren(
      ...(followUps ?? prompts).map(([icon, prompt]) =>
        h(
          'button',
          {
            class: `coach-chip${prompt === asked ? ' is-on' : ''}`,
            type: 'button',
            onclick: () => (prompt === SCAN_PROMPT ? scanMeal() : send(prompt)),
          },
          renderIcon(icon, { size: 16, stroke: 2.2 }),
          h('span', {}, prompt),
        ),
      ),
    );
    chipsRow.scrollLeft = 0;
  };

  const hint = h('div', { class: 'coach-start' }, h('p', { class: 'coach-empty' }, HINTS[screen]));
  /** The start of a chat: today's brief, with its own questions to tap. */
  async function loadBrief() {
    let data;
    try {
      data = await api.portal.coachBrief();
    } catch {
      return; // Offline: the hint and the stock questions still stand.
    }
    if (thread.length) return;
    if (screen === 'home' && data.brief.prompts.length) prompts = data.brief.prompts.map(({ icon, text }) => [icon, text]);
    hint.replaceChildren(briefNode(data, send, { onOpenChat: openChat }));
    markChips();
  }

  const notice = noticeSeen()
    ? null
    : h(
        'div',
        { class: 'coach-notice' },
        renderIcon('info', { size: 16 }),
        h('span', {}, 'The coach uses your profile and your workout and diet logs to answer. Questions and photos are processed by Google Gemini.'),
        h(
          'button',
          {
            class: 'coach-notice-ok',
            type: 'button',
            onclick: (event) => {
              markNoticeSeen();
              event.currentTarget.closest('.coach-notice')?.remove();
            },
          },
          'Got it',
        ),
      );

  const ideas =
    screen === 'diet'
      ? h(
          'section',
          { class: 'coach-ideas' },
          h(
            'div',
            { class: 'coach-ideas-head' },
            h('h3', {}, 'Recommended for you'),
            h('button', { class: 'coach-ideas-more', type: 'button', onclick: () => send(MORE_IDEAS) }, 'See more', renderIcon('arrowRight', { size: 16, stroke: 2.2 })),
          ),
          h(
            'div',
            { class: 'coach-ideas-row' },
            ...MEAL_IDEAS.map((idea, i) =>
              h(
                'button',
                { class: `coach-idea tone-${idea.tone}`, type: 'button', onclick: () => send(idea.ask) },
                h('span', { class: 'coach-idea-art', 'data-emoji': idea.emoji }, art(idea.art, { width: 64, height: 64, loading: 'lazy' })),
                h('span', { class: 'coach-idea-text' }, h('strong', {}, idea.title), h('small', {}, idea.sub)),
                h('span', { class: `coach-idea-go${i === 0 ? ' is-primary' : ''}` }, renderIcon('chevronRight', { size: 15, stroke: 2.4 })),
              ),
            ),
          ),
        )
      : screen === 'plan'
        ? // The plan's "Recommended for you": a muscle to get exercise picks for.
          h(
            'section',
            { class: 'coach-ideas' },
            h('div', { class: 'coach-ideas-head' }, h('h3', {}, 'Best exercises for')),
            h(
              'div',
              { class: 'coach-muscles' },
              ...MUSCLE_CHOICES.map(([label, words]) =>
                h('button', { class: 'coach-muscle', type: 'button', onclick: () => send(bestExercisesQuestion(words)) }, label),
              ),
            ),
          )
        : null;

  const downBtn = h(
    'button',
    {
      class: 'coach-down',
      type: 'button',
      'aria-label': 'Latest message',
      hidden: true,
      onclick: () => {
        stick = true;
        scroller.scrollTop = scroller.scrollHeight;
      },
    },
    renderIcon('arrowDown', { size: 18, stroke: 2.2 }),
  );
  const scroller = h(
    'div',
    { class: 'coach-scroll' },
    isChat
      ? null
      : h(
          'div',
          { class: 'coach-pills' },
          ...FEATURES[screen].map(([icon, first, second, tone]) =>
            h(
              'div',
              { class: `coach-pill tone-${tone}` },
              h('span', { class: 'coach-pill-ico' }, renderIcon(icon, { size: 15, stroke: 2.2 })),
              h('span', {}, first, h('br'), second),
            ),
          ),
        ),
    isChat
      ? null
      : h(
          'div',
          { class: 'coach-hero' },
          h('p', { class: 'coach-hero-bubble' }, HERO[screen]),
          art('coach-hero', { class: 'coach-hero-art', width: 180, height: 200 }),
        ),
    h('div', { class: 'coach-card' }, notice, hint, list, ideas),
  );
  scroller.addEventListener('scroll', () => {
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    downBtn.hidden = stick || !thread.length;
  });

  const scrollDown = () => {
    if (stick) scroller.scrollTop = scroller.scrollHeight;
  };

  const paintThread = () => {
    hint.hidden = thread.length > 0;
    if (ideas && isChat) ideas.hidden = thread.length > 0;
    list.replaceChildren(...thread.map(turnNode));
    markChips();
    stick = true;
    // Opened fresh: start at the top, with the hero. Opened mid-chat: the latest reply.
    if (thread.length) {
      const toEnd = () => scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'instant' });
      toEnd();
      // Again once the sheet has its size: opened mid-chat, it had none yet.
      requestAnimationFrame(toEnd);
    }
  };

  const sheet = {
    onGrow: scrollDown,
    onTrackPlan,
    onApply,
    onSwap,
    onStartWorkout,
    onOpenPlan,
    onChanged,
    close: closeModal,
    paintActions: paintTools,
    repaintTools: () => {
      for (const turn of thread) if (turn.role === 'coach') paintTools(turn);
      markChips();
      paintTitle();
    },
    // Repaints for this screen's own question, whichever screen's just ended.
    setBusy: () => {
      paintCompose();
      // The muscle and meal picks would only start another question; they come back with the answer.
      if (ideas) ideas.hidden = Boolean(inFlight[slot]) || (isChat && thread.length > 0);
    },
    paintRemaining,
  };
  activeSheet = sheet;

  /* ── Conversations ── */

  let titleNode = null;
  function paintTitle() {
    if (titleNode) titleNode.textContent = chat.title || 'Your AI fitness coach';
  }
  /** Empties the thread for another conversation. An answer still coming stops. */
  function leaveChat() {
    inFlight.chat?.abort();
    inFlight.chat = null;
    stopSpeaking();
    thread.length = 0;
    Object.assign(chat, { id: null, title: null, replace: null });
    stopEditing();
  }
  function newChat() {
    leaveChat();
    paintTitle();
    paintThread();
    sheet.setBusy();
    scroller.scrollTop = 0;
    loadBrief();
  }
  async function openChat(id) {
    if (id === chat.id) return;
    let data;
    try {
      data = await api.portal.coachChat(id);
    } catch (err) {
      toast(err.message || 'Could not open that chat', 'error');
      return;
    }
    leaveChat();
    Object.assign(chat, { id: data.id, title: data.title });
    for (const saved of data.turns) {
      const turn = { role: 'coach', steps: [], thoughts: '', text: saved.answer };
      turn.view = createCoachView(turn, { weightLabel });
      turn.view.restore(saved);
      thread.push({ role: 'user', text: saved.question, hasPhoto: saved.has_photo, turnId: saved.id }, turn);
    }
    paintTitle();
    paintThread();
    sheet.setBusy();
  }

  /** Asks a question again, in place of the answer it had (if it had one). */
  function resend(asked) {
    if (!asked || inFlight[slot]) return;
    if (asked.hasPhoto && !asked.photo && !asked.text) {
      toast('That photo is no longer here. Add it again to ask about it', 'info');
      return;
    }
    send(asked.text, { from: asked, withPhoto: asked.photo ?? null });
  }

  /**
   * @param {string} question
   * @param {object} [again] asking an earlier question again: `from` its turn,
   *   `withPhoto` its photo
   */
  async function send(question, again = null) {
    const text = String(question ?? '').trim();
    const sentPhoto = again ? again.withPhoto : photo;
    if ((!text && !sentPhoto) || inFlight[slot]) return;
    if (!navigator.onLine) {
      toast('The coach needs a connection — your workout is still saved on this phone', 'error');
      return;
    }
    if (status && status[counts.left] <= 0) {
      toast(`That's your ${status[counts.limit]} coach questions for today`, 'error');
      return;
    }
    // A rating needs something to rate; the server would refuse it anyway.
    const mode = screen === 'plan' && text === RATE_PROMPT ? 'rate' : 'ask';
    const draft = plan?.getPlan();
    if (mode === 'rate' && !draft?.days?.some((day) => day.exercises.length)) {
      toast('Add a few exercises first — there is nothing to rate yet', 'error');
      return;
    }
    // The plan coach is told what was said before; Ask Coach reads it on the server.
    const history = screen === 'plan' ? planHistory(thread) : undefined;
    const stopper = new AbortController();
    inFlight[slot] = stopper;
    const bySpeech = spoken && !again;
    spoken = false;
    stopSpeaking();
    // The question being asked again, and everything after it, makes way.
    const from = again?.from ?? editing;
    const at = from ? thread.indexOf(from) : -1;
    if (at !== -1) {
      // Kept until it is answered: one that fails or is stopped leaves the
      // saved answer behind, and the next question still has to replace it.
      chat.replace ??= thread.slice(at).find((earlier) => earlier.turnId)?.turnId ?? null;
      thread.length = at;
      list.replaceChildren(...thread.map(turnNode));
    }
    editing = null;
    photo = null;
    attached.hidden = true;
    attached.replaceChildren();
    const picked = mentions?.mentionsIn(text) ?? [];
    input.value = '';
    input.style.height = '';
    mentions?.close();
    paintCompose();
    const turn = { role: 'coach', live: true, steps: [], thoughts: '', text: '' };
    turn.view = createCoachView(turn, { plan, weightLabel });
    const asked = { role: 'user', text, mentions: picked, photo: sentPhoto ?? undefined };
    thread.push(asked, turn);
    sheet.setBusy();
    // Appended rather than repainted, so earlier bubbles don't replay their entrance.
    hint.hidden = true;
    list.append(turnNode(thread.at(-2)), turnNode(turn));
    markChips();
    stick = true;
    scrollDown();
    // Cuts the reply short even while its last words are still being typed.
    stopper.signal.addEventListener('abort', () => turn.view.stop());

    let done = null;
    let failure = null;
    try {
      const onEvent = (event, data) => {
        if (event === 'step') turn.view.step(data.text);
        else if (event === 'thought') turn.view.thought(data.text);
        else if (event === 'answer') turn.view.answer(data.text);
        else if (event === 'done') done = data;
        else if (event === 'error') failure = new ApiError(502, data.error, { code: data.code });
      };
      const plain =
        screen === 'plan'
          ? await api.portal.coachPlanReviewStream({ question: text, mode, plan: draft, history }, onEvent, { signal: stopper.signal })
          : await api.portal.coachChatStream(
              {
                question: text,
                screen,
                unit,
                chat_id: chat.id ?? undefined,
                replace_turn_id: chat.replace ?? undefined,
                photo: sentPhoto ? { mime_type: sentPhoto.mime_type, data: sentPhoto.data } : undefined,
                session: getSession?.() ?? undefined,
                mentions: picked.length ? picked : undefined,
              },
              onEvent,
              { signal: stopper.signal },
            );
      if (failure) throw failure;
      // A server that answered with plain JSON hands back the whole reply at once.
      const reply = done ?? plain;
      if (!reply?.answer) throw new ApiError(502, UNAVAILABLE);
      if (status) status[counts.left] = reply.remaining_today;
      if (isChat && !stopper.signal.aborted) {
        Object.assign(chat, { id: reply.chat_id, title: reply.title, replace: null });
        asked.turnId = reply.turn_id;
      }
      await turn.view.finish(reply);
      if (isChat && bySpeech && canSpeak && readsAloud() && !turn.stopped) speak(turn);
    } catch (err) {
      // Stopped: the abort listener has already said so, and the server
      // does not count a question it never finished.
      if (stopper.signal.aborted) return;
      turn.view.fail(err instanceof ApiError && err.message ? err.message : UNAVAILABLE);
      if (err instanceof ApiError && err.details?.code === counts.capped && status) status[counts.left] = 0;
    } finally {
      // Unless another conversation was opened meanwhile and is asking now.
      if (inFlight[slot] === stopper) inFlight[slot] = null;
      // Whichever sheet is open now, which may not be the one that asked.
      (activeSheet ?? sheet).repaintTools();
      (activeSheet ?? sheet).setBusy();
      (activeSheet ?? sheet).paintRemaining();
    }
  }

  sendBtn.addEventListener('click', () => send(input.value));
  input.addEventListener('keydown', (event) => {
    if (mentions?.handleKey(event)) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send(input.value);
    }
  });
  // Grow with the question, up to a few lines.
  function growInput() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  }
  input.addEventListener('input', () => {
    growInput();
    paintCompose();
  });
  micBtn.addEventListener('click', () => (voiceState === 'recording' ? endVoice(true) : startVoice()));

  const body = h('div', { class: 'coach-sheet' });
  const backdrop = openModal({
    title: 'Ask Coach',
    subtitle: isChat ? chat.title || 'Your AI fitness coach' : 'Your AI coach for this plan',
    icon: 'sparkle',
    className: `coach-chat-modal${isChat ? ' is-chat' : ''}`,
    // Focusing (then blurring) the box flashed the phone's keyboard, which
    // resized the screen mid-slide and made the sheet judder open.
    autofocus: false,
    body: append(body, [
      scroller,
      h('div', { class: 'coach-down-wrap' }, downBtn),
      h(
        'div',
        { class: 'coach-dock' },
        mentions?.node,
        chipsRow,
        attached,
        photoInput,
        h(
          'div',
          { class: 'coach-compose' },
          field,
          recBar,
          voiceOn ? micBtn : null,
          sendBtn,
          stopBtn,
        ),
        h('div', { class: 'coach-dock-foot' }, langSwitch, remainingNode),
      ),
    ]),
    onClose: () => {
      stopSpeaking();
      if (activeSheet === sheet) activeSheet = null;
      // Never leave the mic on behind a closed sheet.
      recording?.cancel();
    },
  });
  if (isChat) {
    titleNode = backdrop.querySelector('.modal-head-text p');
    const headButton = (icon, label, onclick) =>
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick }, renderIcon(icon, { size: 18 }));
    backdrop.querySelector('.modal-head .spacer').after(
      headButton('plus', 'New chat', newChat),
      headButton('history', 'Your chats', () =>
        openHistoryPanel(body, {
          currentId: () => chat.id,
          onOpen: openChat,
          onNew: newChat,
          onDeleted: (id) => {
            if (id === null || id === chat.id) newChat();
          },
          onRenamed: (id, title) => {
            if (id !== chat.id) return;
            chat.title = title;
            paintTitle();
          },
        }),
      ),
      headButton('settings', 'Coach settings', () => openSettingsPanel(body, { canSpeak })),
    );
  }
  paintThread();
  paintCompose();
  sheet.setBusy();
  coachStatus().then(paintRemaining);
  if (isChat && !thread.length && !initialQuestion) loadBrief();
  if (initialQuestion) send(initialQuestion);
  else if (scan) scanMeal();
}

/* ── @ exercise picker ── */

/** The @mention the caret is in: the text after an "@" that starts a word,
 * up to the caret, or null. */
function mentionAt(input) {
  const before = input.value.slice(0, input.selectionStart ?? input.value.length);
  const match = /(^|\s)@([^@\n]{0,40})$/.exec(before);
  return match ? { start: before.length - match[2].length - 1, query: match[2] } : null;
}

/** Every word typed after the @ appears in the exercise's name or muscle group. */
const mentionMatches = (item, query) => {
  const haystack = `${item.name} ${item.muscle_group ?? ''}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
};

/**
 * Typing "@" in the composer lists the exercises in this workout and the rest
 * of the plan; picking one writes "@Name " into the question, so a long plan
 * doesn't have to be spelled out from memory. ↑/↓ and Enter pick from the
 * keyboard, Esc closes. `load()` resolves to [{ label, items: [{ name,
 * muscle_group }] }], asked for once, the first time the list opens.
 */
function createMentionPicker({ input, load, onPick }) {
  let groups = null;
  let loading = null;
  let open = null; // { start, query } while the list shows
  let options = [];
  let active = 0;

  const box = h('div', { class: 'coach-mentions', id: 'coach-mentions', role: 'listbox', 'aria-label': 'Exercises', hidden: true });
  // Taps on the list keep the focus (and the phone's keyboard) in the box.
  box.addEventListener('pointerdown', (event) => event.preventDefault());
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', box.id);
  input.setAttribute('aria-expanded', 'false');

  const names = () => (groups ?? []).flatMap((group) => group.items.map((item) => item.name));

  function close() {
    open = null;
    box.hidden = true;
    box.scrollTop = 0;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function paintActive() {
    options.forEach((option, i) => option.node.setAttribute('aria-selected', String(i === active)));
    const current = options[active]?.node;
    if (current) {
      input.setAttribute('aria-activedescendant', current.id);
      current.scrollIntoView({ block: 'nearest' });
    }
  }

  function paint() {
    if (!open) return;
    if (!groups) {
      options = [];
      box.replaceChildren(h('div', { class: 'coach-mentions-note' }, 'Loading your plan…'));
    } else {
      // A finished mention ("@Leg Press ") is just part of the question now.
      const query = open.query;
      const done = names().some((name) => query.toLowerCase().startsWith(`${name.toLowerCase()} `));
      options = [];
      const sections = done
        ? []
        : groups
            .map((group) => {
              const items = group.items.filter((item) => mentionMatches(item, query));
              if (!items.length) return null;
              return h(
                'div',
                { class: 'coach-mentions-group', role: 'group', 'aria-label': group.label },
                h('div', { class: 'coach-mentions-label' }, group.label),
                ...items.map((item) => {
                  const index = options.length;
                  const node = h(
                    'div',
                    { class: 'coach-mention', id: `coach-mention-${index}`, role: 'option', onclick: () => pick(index) },
                    h('span', { class: 'coach-mention-at' }, '@'),
                    h('span', { class: 'coach-mention-name' }, item.name),
                    item.muscle_group ? h('span', { class: 'coach-mention-muscle' }, item.muscle_group) : null,
                  );
                  options.push({ item, node });
                  return node;
                }),
              );
            })
            .filter(Boolean);
      if (!options.length) {
        // Typing on past every match is just typing: get out of the way.
        if (query.trim()) return close();
        box.replaceChildren(h('div', { class: 'coach-mentions-note' }, 'No exercises in this workout or plan yet'));
      } else {
        box.replaceChildren(...sections);
        active = Math.min(active, options.length - 1);
      }
    }
    box.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    // Once shown: a hidden list can't scroll its active row into view.
    if (options.length) paintActive();
  }

  /** Re-reads the caret's mention after every keystroke or tap in the box. */
  function update() {
    const found = mentionAt(input);
    if (!found) return close();
    if (!open || open.query !== found.query) active = 0;
    open = found;
    if (!groups && !loading) {
      loading = Promise.resolve()
        .then(load)
        .catch(() => [])
        .then((loaded) => {
          groups = (loaded ?? []).filter((group) => group.items?.length);
          paint();
        });
    }
    paint();
  }

  function pick(index) {
    const option = options[index];
    if (!open || !option) return;
    const caret = input.selectionStart ?? input.value.length;
    const text = `@${option.item.name} `;
    input.value = (input.value.slice(0, open.start) + text + input.value.slice(caret)).slice(0, input.maxLength);
    const at = Math.min(open.start + text.length, input.value.length);
    input.setSelectionRange(at, at);
    input.focus();
    close();
    onPick();
  }

  /** The list's keys, ahead of the composer's own. True when it used the key. */
  function handleKey(event) {
    if (!open || box.hidden || !options.length) {
      if (open && event.key === 'Escape') {
        close();
        return true;
      }
      return false;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      paintActive();
    } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      pick(active);
    } else if (event.key === 'Escape') {
      close();
    } else {
      return false;
    }
    event.preventDefault();
    return true;
  }

  /** Starts a mention from the @ button, for keyboards that hide the @. */
  function start() {
    const caret = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, caret);
    const text = before && !/\s$/.test(before) ? ' @' : '@';
    input.value = (before + text + input.value.slice(caret)).slice(0, input.maxLength);
    const at = Math.min(caret + text.length, input.value.length);
    input.focus();
    input.setSelectionRange(at, at);
    onPick();
    update();
  }

  /** The exercises a question names with @, longest names first so
   * "@Incline Bench Press" isn't read as "@Bench Press". */
  function mentionsIn(text) {
    const lower = text.toLowerCase();
    return [...new Set(names())]
      .sort((a, b) => b.length - a.length)
      .filter((name) => lower.includes(`@${name.toLowerCase()}`));
  }

  input.addEventListener('input', update);
  input.addEventListener('click', update);
  input.addEventListener('blur', close);

  return { node: box, handleKey, start, close, mentionsIn };
}

/** A question with its @exercises picked out, for the member's bubble. */
function mentionText(text, mentions) {
  if (!mentions?.length) return text;
  const escaped = mentions.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(@(?:${escaped.join('|')}))`, 'gi');
  return text.split(pattern).map((part, i) => (i % 2 ? h('span', { class: 'coach-msg-mention' }, part) : part));
}

/* ── AI workout generator ─────────────────────────────────────────────── */

/** Each choice as [value, label, icon?, hint?]. Values are the server's keys. */
const PLAN_CHOICES = {
  goal: [
    ['muscle_gain', 'Build muscle', 'bicep', '8–12 reps, more size'],
    ['fat_loss', 'Lose fat', 'flame', 'Higher reps + cardio'],
    ['strength', 'Get stronger', 'barbell', 'Heavy 3–6 rep sets'],
    ['endurance', 'Endurance', 'heartPulse', 'Light, fast, high reps'],
    ['general_fitness', 'General fitness', 'activity', 'A bit of everything, done well'],
  ],
  level: [
    ['beginner', 'Beginner', 1, 'New, or under 6 months of steady training. Simpler moves, more machines.'],
    ['intermediate', 'Intermediate', 2, '6 months to 2 years in. Comfortable with the main lifts.'],
    ['advanced', 'Advanced', 3, '2+ years of serious training. More volume, harder sets.'],
  ],
  days_per_week: [2, 3, 4, 5, 6].map((n) => [n, String(n)]),
  // The exercise counts are the ones the server's prompt asks the model for.
  minutes: [
    [30, '30', '~4 moves'],
    [45, '45', '5–6 moves'],
    [60, '60', '5–6 moves'],
    [90, '90', '6–8 moves'],
  ],
  equipment: [
    ['full_gym', 'Full gym', 'barbell', 'Everything on the floor'],
    ['machines', 'Machines & cables', 'equipment', 'Guided, joint-friendly'],
    ['dumbbells', 'Dumbbells', 'weight', 'Free weights only'],
    ['bodyweight', 'Bodyweight', 'yoga', 'No kit needed'],
  ],
  split: [
    ['auto', 'Smart pick', 'sparkle'],
    ['full_body', 'Full body'],
    ['upper_lower', 'Upper / Lower'],
    ['ppl', 'Push / Pull / Legs'],
    ['body_part', 'Body part'],
    ['custom', 'My own days', 'edit'],
  ],
  focus: [
    ['balanced', 'Balanced', 'target'],
    ['upper_body', 'Upper body', 'muscleShoulders'],
    ['lower_body', 'Lower body', 'muscleLeg'],
    ['chest_back', 'Chest & back', 'muscleBack'],
    ['arms_shoulders', 'Arms & shoulders', 'muscleArm'],
    ['glutes_legs', 'Glutes & legs', 'muscleLeg'],
    ['core', 'Core', 'muscleCore'],
  ],
};

const SPLIT_NAMES = {
  full_body: 'Full body',
  upper_lower: 'Upper / Lower',
  ppl: 'Push / Pull / Legs',
  body_part: 'Body part',
  custom: 'Your own days',
};

/** The split the server's prompt picks when the member leaves it to the AI. */
const autoSplit = (days) => (days <= 3 ? 'full_body' : days === 4 ? 'upper_lower' : 'ppl');

/** Which weekdays light up on the week strip (Mon = 0): a resting rhythm,
 * only a picture — the member trains whichever days they like. */
const WEEK_RHYTHM = {
  2: [0, 3],
  3: [0, 2, 4],
  4: [0, 1, 3, 4],
  5: [0, 1, 2, 4, 5],
  6: [0, 1, 2, 3, 4, 5],
};

/** Placeholders for "My own days", so the boxes show what to write. */
const DAY_EXAMPLES = ['Chest & triceps', 'Back & biceps', 'Legs', 'Shoulders & forearms', 'Arms & abs', 'Full body'];

/** One-tap notes. Each becomes a line in the notes the coach reads. */
const PLAN_TAGS = [
  ['Knee pain', 'knee pain — go easy on knees'],
  ['Lower-back pain', 'lower-back pain — no heavy spinal loading'],
  ['Shoulder injury', 'shoulder injury — avoid painful pressing'],
  ['No barbell lifts', 'no barbell lifts'],
  ['Add cardio', 'add a short cardio finisher'],
  ['Abs every session', 'include an ab exercise every session'],
];

const PLAN_NOTES_MAX = 600;
const PLAN_CHOICE_KEY = 'gymbook.aiPlanChoice.v1';

function readPlanChoice() {
  try {
    return JSON.parse(localStorage.getItem(PLAN_CHOICE_KEY) || 'null') || {};
  } catch {
    return {};
  }
}

function savePlanChoice(value) {
  try {
    localStorage.setItem(PLAN_CHOICE_KEY, JSON.stringify(value));
  } catch {
    // Private mode or full storage: next time starts from the defaults.
  }
}

/** A saved value only if it is still one of the choices. */
const validChoice = (key, value) => PLAN_CHOICES[key].some(([v]) => v === value);

/**
 * The "Create with AI" sheet: a few taps (goal, experience, week, session
 * length, kit, split, focus) and optional notes or one-tap tags about
 * injuries. The server builds a week from the gym's own exercise library and
 * `onPlan(plan)` gets the draft — the Workout tab opens it in the plan
 * builder, so nothing is saved until the member has looked it over and
 * tapped Save. The last choices come back next time.
 */
export function openPlanGenerator({ onPlan }) {
  const defaults = status?.plan_defaults ?? {};
  const saved = readPlanChoice();
  const pick = (key, fallback) => (validChoice(key, saved[key]) ? saved[key] : fallback);
  const choice = {
    goal: pick('goal', validChoice('goal', defaults.goal) ? defaults.goal : 'muscle_gain'),
    level: pick('level', 'beginner'),
    days_per_week: pick('days_per_week', validChoice('days_per_week', defaults.days_per_week) ? defaults.days_per_week : 3),
    minutes: pick('minutes', 60),
    equipment: pick('equipment', 'full_gym'),
    split: pick('split', 'auto'),
    focus: pick('focus', 'balanced'),
  };
  const dayTexts = Array.from({ length: 6 }, (_, i) => String(saved.days?.[i] ?? '').slice(0, 40));
  const tags = new Set((saved.tags ?? []).filter((tag) => PLAN_TAGS.some(([label]) => label === tag)));

  const repaints = [];
  const set = (key, value) => {
    choice[key] = value;
    for (const paint of repaints) paint();
  };

  /** A numbered step: a title, the live pick on the right, then its control. */
  const step = (n, title, valueOf, ...body) => {
    const value = h('span', { class: 'gen-step-value' });
    if (valueOf) repaints.push(() => (value.textContent = valueOf()));
    return h(
      'section',
      { class: 'gen-step' },
      h(
        'div',
        { class: 'gen-step-head' },
        h('span', { class: 'gen-step-num', 'aria-hidden': 'true' }, String(n)),
        h('h3', { class: 'gen-step-title' }, title),
        value,
      ),
      ...body,
    );
  };

  /** A radiogroup whose options repaint on every change. */
  const radios = (key, label, className, option) => {
    const row = h('div', { class: className, role: 'radiogroup', 'aria-label': label });
    const items = PLAN_CHOICES[key].map((entry) => {
      const btn = option(entry);
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.addEventListener('click', () => set(key, entry[0]));
      return { btn, value: entry[0] };
    });
    row.append(...items.map((item) => item.btn));
    // Arrow keys move along the group, as in a native radio group.
    row.addEventListener('keydown', (event) => {
      const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!delta) return;
      const at = items.findIndex((item) => item.value === choice[key]);
      const next = items[(at + delta + items.length) % items.length];
      event.preventDefault();
      set(key, next.value);
      next.btn.focus();
    });
    repaints.push(() => {
      for (const { btn, value } of items) {
        const on = choice[key] === value;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-checked', on ? 'true' : 'false');
        btn.tabIndex = on ? 0 : -1;
      }
    });
    return row;
  };

  const labelOf = (key, value = choice[key]) => PLAN_CHOICES[key].find(([v]) => v === value)?.[1] ?? '';
  const splitFor = () => (choice.split === 'auto' ? autoSplit(choice.days_per_week) : choice.split);

  // 1 · Goal: big cards, the one the whole plan is built around.
  const goal = radios('goal', 'Goal', 'gen-cards is-goal', ([, text, icon, hint]) =>
    h(
      'button',
      { class: 'gen-card' },
      h('span', { class: 'gen-card-ico' }, renderIcon(icon, { size: 22, stroke: 2 })),
      h('span', { class: 'gen-card-text' }, h('strong', {}, text), h('small', {}, hint)),
      h('span', { class: 'gen-card-tick', 'aria-hidden': 'true' }, renderIcon('check', { size: 12, stroke: 3 })),
    ),
  );

  // 2 · Experience: a segmented control with signal bars, and what it means.
  const level = radios('level', 'Experience', 'gen-seg is-level', ([, text, bars]) =>
    h(
      'button',
      { class: 'gen-seg-btn' },
      h('span', { class: 'gen-bars', 'aria-hidden': 'true', dataset: { bars: String(bars) } }, h('i'), h('i'), h('i')),
      h('span', {}, text),
    ),
  );
  const levelHint = h('p', { class: 'gen-hint' });
  repaints.push(() => (levelHint.textContent = PLAN_CHOICES.level.find(([v]) => v === choice.level)[3]));

  // 3 · Your week: days a week, a picture of the week, and session length.
  const days = radios('days_per_week', 'Days a week', 'gen-days', ([, text]) =>
    h('button', { class: 'gen-day', 'aria-label': `${text} days a week` }, text),
  );
  const weekCells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('span', { class: 'gen-week-cell' }, h('b', {}, d), h('i')));
  const weekNote = h('span', { class: 'gen-week-note' });
  const week = h('div', { class: 'gen-week', 'aria-hidden': 'true' }, h('div', { class: 'gen-week-cells' }, ...weekCells), weekNote);
  repaints.push(() => {
    const lit = WEEK_RHYTHM[choice.days_per_week] ?? [];
    weekCells.forEach((cell, i) => cell.classList.toggle('on', lit.includes(i)));
    const rest = 7 - choice.days_per_week;
    weekNote.textContent = `${choice.days_per_week} training · ${rest} rest day${rest === 1 ? '' : 's'}`;
  });
  const minutes = radios('minutes', 'Time per workout', 'gen-seg is-time', ([, text, hint]) =>
    h('button', { class: 'gen-seg-btn' }, h('strong', {}, text, h('small', {}, ' min')), h('span', { class: 'gen-seg-sub' }, hint)),
  );

  // 4 · Equipment: what this member can actually reach.
  const equipment = radios('equipment', 'Equipment', 'gen-cards is-kit', ([, text, icon, hint]) =>
    h(
      'button',
      { class: 'gen-card' },
      h('span', { class: 'gen-card-ico' }, renderIcon(icon, { size: 20, stroke: 2 })),
      h('span', { class: 'gen-card-text' }, h('strong', {}, text), h('small', {}, hint)),
      h('span', { class: 'gen-card-tick', 'aria-hidden': 'true' }, renderIcon('check', { size: 12, stroke: 3 })),
    ),
  );

  // 5 · Split: left to the AI, a classic one, or the member's own days.
  const split = radios('split', 'Training split', 'gen-chips', ([, text, icon]) =>
    h('button', { class: 'gen-chip' }, icon ? renderIcon(icon, { size: 14, stroke: 2.2 }) : null, h('span', {}, text)),
  );
  const splitHint = h('p', { class: 'gen-hint' });
  const dayInputs = dayTexts.map((text, i) =>
    h('input', {
      class: 'gen-dayplan-input',
      type: 'text',
      maxlength: 40,
      value: text,
      placeholder: `e.g. ${DAY_EXAMPLES[i]}`,
      'aria-label': `What day ${i + 1} trains`,
      enterkeyhint: 'next',
      oninput: (event) => (dayTexts[i] = event.target.value),
      onkeydown: (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const next = dayInputs[i + 1];
        if (next && i + 1 < choice.days_per_week) next.focus();
        else event.target.blur();
      },
    }),
  );
  const dayRows = dayInputs.map((input, i) =>
    h('label', { class: 'gen-dayplan-row' }, h('span', { class: 'gen-dayplan-num' }, `Day ${i + 1}`), input),
  );
  const dayPlan = h('div', { class: 'gen-dayplan' }, ...dayRows);
  repaints.push(() => {
    const custom = choice.split === 'custom';
    dayPlan.hidden = !custom;
    dayRows.forEach((row, i) => (row.hidden = i >= choice.days_per_week));
    splitHint.textContent =
      choice.split === 'auto'
        ? `For ${choice.days_per_week} days the AI will run ${SPLIT_NAMES[autoSplit(choice.days_per_week)]}.`
        : custom
          ? 'Say what each day trains — the AI fills in the exercises, sets and reps.'
          : `Every week is laid out as ${SPLIT_NAMES[choice.split]}.`;
  });

  // 6 · Focus: which muscles get the extra volume.
  const focus = radios('focus', 'Focus', 'gen-chips', ([, text, icon]) =>
    h('button', { class: 'gen-chip' }, renderIcon(icon, { size: 15, stroke: 2 }), h('span', {}, text)),
  );

  // 7 · Notes: one-tap tags plus free text.
  const tagRow = h(
    'div',
    { class: 'gen-tags' },
    ...PLAN_TAGS.map(([label]) => {
      const btn = h(
        'button',
        {
          class: `gen-tag${tags.has(label) ? ' on' : ''}`,
          type: 'button',
          'aria-pressed': tags.has(label) ? 'true' : 'false',
        },
        renderIcon(tags.has(label) ? 'check' : 'plus', { size: 13, stroke: 2.6 }),
        h('span', {}, label),
      );
      btn.addEventListener('click', () => {
        if (tags.has(label)) tags.delete(label);
        else tags.add(label);
        const on = tags.has(label);
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.firstChild.replaceWith(renderIcon(on ? 'check' : 'plus', { size: 13, stroke: 2.6 }));
      });
      return btn;
    }),
  );
  const notes = h('textarea', {
    class: 'gen-notes',
    rows: 3,
    maxlength: 300,
    placeholder: 'Anything else? e.g. “bad left knee, no deadlifts”, “I train at home on Sundays”',
    'aria-label': 'Anything the coach should know',
  });
  const notesCount = h('span', { class: 'gen-count' });
  const paintCount = () => {
    const n = notes.value.length;
    notesCount.textContent = n ? `${n}/300` : '';
  };
  notes.addEventListener('input', paintCount);

  // Footer: a one-line summary of the plan, the button, the daily allowance.
  const summary = h('div', { class: 'gen-summary', 'aria-live': 'polite' });
  repaints.push(() => {
    summary.replaceChildren(
      ...[
        labelOf('goal'),
        `${choice.days_per_week}× a week`,
        `${choice.minutes} min`,
        SPLIT_NAMES[splitFor()],
      ].map((text) => h('span', {}, text)),
    );
  });

  const left = status?.plans_remaining_today;
  const outOfPlans = left != null && left <= 0;
  const remaining = h(
    'div',
    { class: `gen-remaining${outOfPlans ? ' is-out' : ''}` },
    left == null
      ? ''
      : outOfPlans
        ? 'You’ve used today’s AI plans — new ones tomorrow'
        : [renderIcon('zap', { size: 12, stroke: 2.4 }), ` ${left} AI plan${left === 1 ? '' : 's'} left today`],
  );
  const goLabel = h('span', {}, 'Create my plan');
  const go = h(
    'button',
    { class: 'btn primary gen-go', type: 'button', disabled: outOfPlans },
    renderIcon('sparkle', { size: 18, stroke: 2.2 }),
    goLabel,
  );

  const form = h(
    'div',
    { class: 'gen-form' },
    step(1, 'Your goal', null, goal),
    step(2, 'Experience', () => labelOf('level'), level, levelHint),
    step(3, 'Your week', () => `${choice.days_per_week} days · ${choice.minutes} min`, days, week, h('div', { class: 'gen-sub-label' }, 'Time per workout'), minutes),
    step(4, 'Equipment', null, equipment),
    step(5, 'Training split', () => SPLIT_NAMES[splitFor()], split, splitHint, dayPlan),
    step(6, 'Extra focus', () => labelOf('focus'), focus),
    step(
      7,
      'Anything we should know?',
      null,
      tagRow,
      h('div', { class: 'gen-notes-wrap' }, notes, notesCount),
    ),
  );
  const building = h('div', { class: 'gen-building', hidden: true, role: 'status', 'aria-live': 'polite' });
  const sheet = h('div', { class: 'gen-sheet' }, form, building);
  for (const paint of repaints) paint();

  /** What the member asked for, as the notes the server's model reads. */
  const composeNotes = () => {
    const lines = [];
    if (choice.split === 'custom') {
      const week = dayTexts
        .slice(0, choice.days_per_week)
        .map((text, i) => `Day ${i + 1}: ${text.trim()}`)
        .join('; ');
      lines.push(`My split — ${week}`);
    }
    for (const [label, line] of PLAN_TAGS) if (tags.has(label)) lines.push(line);
    const free = notes.value.trim();
    if (free) lines.push(free);
    return lines.join('\n').slice(0, PLAN_NOTES_MAX) || undefined;
  };

  /** The "building your plan" screen: steps that tick off while the AI works. */
  let ticker = null;
  const showBuilding = () => {
    const stepsText = [
      'Reading your profile and recent training',
      'Picking exercises from this gym’s library',
      choice.split === 'custom'
        ? `Laying out your ${choice.days_per_week} days as you wrote them`
        : `Laying out ${choice.days_per_week} days of ${SPLIT_NAMES[splitFor()]}`,
      `Setting sets, reps and rest to ${labelOf('goal').toLowerCase()}`,
      tags.size || notes.value.trim() ? 'Working around your notes' : 'Balancing muscles and recovery',
      'Final check',
    ];
    const rows = stepsText.map((text) =>
      h(
        'li',
        { class: 'gen-build-step' },
        h('span', { class: 'gen-build-dot' }, renderIcon('check', { size: 12, stroke: 3 })),
        h('span', {}, text),
      ),
    );
    const bar = h('span', { class: 'gen-build-bar-fill' });
    building.replaceChildren(
      h(
        'div',
        { class: 'gen-orb', 'aria-hidden': 'true' },
        h('span', { class: 'gen-orb-ring' }),
        h('span', { class: 'gen-orb-ring is-2' }),
        h('span', { class: 'gen-orb-core' }, renderIcon('sparkle', { size: 34, stroke: 2 })),
      ),
      h('h3', { class: 'gen-build-title' }, 'Building your plan'),
      h('p', { class: 'gen-build-sub' }, 'Your AI coach is designing every day around you. Usually 15–30 seconds.'),
      h('div', { class: 'gen-build-bar' }, bar),
      h('ol', { class: 'gen-build-steps' }, ...rows),
    );
    form.hidden = true;
    building.hidden = false;
    backdrop.classList.add('is-building');
    sheet.closest('.modal-body')?.scrollTo?.({ top: 0 });
    let at = 0;
    const advance = () => {
      rows.forEach((row, i) => {
        row.classList.toggle('done', i < at);
        row.classList.toggle('now', i === at);
      });
      // Eases toward 92%: the last stretch waits for the real answer.
      bar.style.width = `${Math.min(92, 8 + at * 16)}%`;
      if (at < rows.length - 1) at++;
    };
    advance();
    ticker = setInterval(advance, 3200);
    return {
      finish() {
        clearInterval(ticker);
        rows.forEach((row) => {
          row.classList.add('done');
          row.classList.remove('now');
        });
        bar.style.width = '100%';
        building.classList.add('is-done');
        building.querySelector('.gen-build-title').textContent = 'Your plan is ready';
        building.querySelector('.gen-build-sub').textContent = 'Opening it so you can look it over and save.';
      },
      cancel() {
        clearInterval(ticker);
        building.hidden = true;
        building.classList.remove('is-done');
        backdrop.classList.remove('is-building');
        form.hidden = false;
      },
    };
  };

  go.addEventListener('click', async () => {
    if (!navigator.onLine) {
      toast('Creating a plan needs a connection', 'error');
      return;
    }
    if (choice.split === 'custom') {
      const blank = dayInputs.slice(0, choice.days_per_week).findIndex((input) => !input.value.trim());
      if (blank !== -1) {
        toast(`Say what day ${blank + 1} trains, or pick another split`, 'error');
        dayInputs[blank].focus();
        return;
      }
    }
    savePlanChoice({ ...choice, days: dayTexts, tags: [...tags] });
    go.disabled = true;
    go.classList.add('is-busy');
    goLabel.textContent = 'Building your plan…';
    const screen = showBuilding();
    try {
      const res = await api.portal.coachPlan({ ...choice, notes: composeNotes() });
      if (status) status.plans_remaining_today = res.plans_remaining_today;
      screen.finish();
      // A beat on "ready" so the finish registers, unless motion is off.
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      await new Promise((resolve) => setTimeout(resolve, reduce ? 0 : 700));
      if (backdrop.isConnected) closeModal();
      onPlan(res.plan, res);
    } catch (err) {
      screen.cancel();
      toast(err instanceof ApiError && err.message ? err.message : 'Could not build a plan just now — try again', 'error');
      go.disabled = false;
      go.classList.remove('is-busy');
      goLabel.textContent = 'Create my plan';
    }
  });

  const backdrop = openModal({
    title: 'Build my plan with AI',
    subtitle: 'A full week from your gym’s own exercises',
    icon: 'sparkle',
    className: 'coach-modal gen-modal',
    autofocus: false,
    body: sheet,
    footer: [h('div', { class: 'gen-foot' }, summary, go, remaining)],
    onClose: () => clearInterval(ticker),
  });
}
