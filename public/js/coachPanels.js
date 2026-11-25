import { api } from './api.js';
import { clear, confirmDialog, h, pushBackLayer, removeBackLayer, renderIcon, toast } from './ui.js';

/**
 * The panels that slide over the coach's chat: past conversations, and how the
 * member wants to be coached, with everything the coach remembers about them.
 * Also the daily brief, drawn at the start of a chat and on Home.
 */

/** A panel over `host`, closed by its arrow or the phone's back button. */
function openPanel(host, { title, body, action }) {
  const node = h(
    'div',
    { class: 'coach-panel', role: 'dialog', 'aria-label': title },
    h(
      'div',
      { class: 'coach-panel-head' },
      h('button', { class: 'coach-panel-back', type: 'button', 'aria-label': 'Back to chat', onclick: () => close() }, renderIcon('arrowLeft', { size: 20 })),
      h('h3', {}, title),
      action ?? null,
    ),
    h('div', { class: 'coach-panel-body' }, body),
  );
  let open = true;
  const layer = pushBackLayer(() => {
    if (!open || !node.isConnected) return false;
    open = false;
    node.remove();
  });
  function close() {
    if (!open) return;
    open = false;
    removeBackLayer(layer);
    node.remove();
  }
  host.append(node);
  return { close };
}

/* ── Past conversations ───────────────────────────────────────────────── */

const DAY = 86_400_000;
function whenGroup(utc) {
  const then = new Date(`${utc.replace(' ', 'T')}Z`);
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  if (then >= midnight) return 'Today';
  if (then >= midnight - DAY) return 'Yesterday';
  if (then >= midnight - 7 * DAY) return 'Last 7 days';
  if (then >= midnight - 30 * DAY) return 'Last 30 days';
  return 'Older';
}

/**
 * @param {HTMLElement} host
 * @param {object} opts
 * @param {() => number|null} opts.currentId the chat that is open
 * @param {(id: number) => void} opts.onOpen
 * @param {() => void} opts.onNew
 * @param {(id: number|null) => void} opts.onDeleted the one removed, or null for all of them
 * @param {(id: number, title: string) => void} opts.onRenamed
 */
export function openHistoryPanel(host, { currentId, onOpen, onNew, onDeleted, onRenamed }) {
  const list = h('div', { class: 'coach-history' }, h('p', { class: 'coach-panel-note' }, 'Loading…'));
  const search = h('input', { class: 'coach-search', type: 'search', placeholder: 'Search your chats', 'aria-label': 'Search your chats' });
  let asked = 0;

  const row = (chat) => {
    const title = h('span', { class: 'coach-history-title' }, chat.title);
    const node = h(
      'div',
      { class: `coach-history-row${chat.id === currentId() ? ' is-on' : ''}` },
      h('button', { class: 'coach-history-open', type: 'button', onclick: () => (panel.close(), onOpen(chat.id)) }, renderIcon('send', { size: 15, stroke: 2 }), title),
      h(
        'button',
        {
          class: 'coach-icon-btn',
          type: 'button',
          'aria-label': `Rename ${chat.title}`,
          title: 'Rename',
          onclick: () => {
            const input = h('input', { class: 'coach-history-edit', value: chat.title, maxlength: 60, 'aria-label': 'Chat name' });
            const save = async () => {
              const next = input.value.trim();
              input.replaceWith(title);
              if (!next || next === chat.title) return;
              try {
                await api.portal.coachRenameChat(chat.id, next);
                chat.title = next;
                title.textContent = next;
                onRenamed(chat.id, next);
              } catch (err) {
                toast(err.message || 'Could not rename that', 'error');
              }
            };
            input.addEventListener('click', (event) => event.stopPropagation());
            input.addEventListener('keydown', (event) => {
              event.stopPropagation();
              if (event.key === 'Enter') input.blur();
            });
            input.addEventListener('blur', save, { once: true });
            title.replaceWith(input);
            input.focus();
            input.select();
          },
        },
        renderIcon('edit', { size: 15 }),
      ),
      h(
        'button',
        {
          class: 'coach-icon-btn',
          type: 'button',
          'aria-label': `Delete ${chat.title}`,
          title: 'Delete',
          onclick: () =>
            confirmDialog({
              title: 'Delete this chat?',
              message: chat.title,
              confirmLabel: 'Delete',
              danger: true,
              onConfirm: async () => {
                await api.portal.coachDeleteChat(chat.id);
                onDeleted(chat.id);
                load();
              },
            }),
        },
        renderIcon('trash', { size: 15 }),
      ),
    );
    return node;
  };

  async function load() {
    const mine = ++asked;
    const q = search.value.trim();
    let items;
    try {
      ({ items } = await api.portal.coachChats(q ? { q } : undefined));
    } catch (err) {
      if (mine === asked) clear(list).append(h('p', { class: 'coach-panel-note' }, err.message || 'Could not load your chats'));
      return;
    }
    if (mine !== asked) return;
    if (!items.length) {
      clear(list).append(h('p', { class: 'coach-panel-note' }, q ? 'No chats match that.' : 'Your chats will be kept here.'));
      return;
    }
    const nodes = [];
    let group = null;
    for (const chat of items) {
      const when = whenGroup(chat.updated_at);
      if (when !== group) {
        group = when;
        nodes.push(h('h4', {}, when));
      }
      nodes.push(row(chat));
    }
    if (!q) {
      nodes.push(
        h(
          'button',
          {
            class: 'coach-text-btn is-danger',
            type: 'button',
            onclick: () =>
              confirmDialog({
                title: 'Delete every chat?',
                message: 'All your conversations with the coach are removed for good.',
                confirmLabel: 'Delete all',
                danger: true,
                onConfirm: async () => {
                  await api.portal.coachDeleteAllChats();
                  onDeleted(null);
                  load();
                },
              }),
          },
          'Delete all chats',
        ),
      );
    }
    clear(list).append(...nodes);
  }

  let timer = 0;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(load, 250);
  });
  const panel = openPanel(host, {
    title: 'Your chats',
    action: h('button', { class: 'coach-panel-action', type: 'button', onclick: () => (panel.close(), onNew()) }, renderIcon('plus', { size: 16, stroke: 2.4 }), 'New chat'),
    body: [search, list],
  });
  load();
}

/* ── Settings and memory ──────────────────────────────────────────────── */

const STYLES = [
  ['friendly', 'Friendly', 'Warm and encouraging'],
  ['tough', 'Straight', 'Direct, high standards'],
  ['calm', 'Calm', 'Gentle, small steps'],
  ['expert', 'Expert', 'The why and the numbers'],
];
const LENGTHS = [
  ['short', 'Short'],
  ['balanced', 'Balanced'],
  ['detailed', 'Detailed'],
];

const READ_KEY = 'gymbook.coach.readAloud';
/** Whether an answer to a spoken question is read out, on this phone. */
export function readsAloud() {
  try {
    return localStorage.getItem(READ_KEY) === '1';
  } catch {
    return false;
  }
}
function saveReadsAloud(on) {
  try {
    localStorage.setItem(READ_KEY, on ? '1' : '0');
  } catch {}
}

/** @param {{ canSpeak: boolean }} opts whether this device can read text out */
export async function openSettingsPanel(host, { canSpeak }) {
  const body = h('div', { class: 'coach-settings' }, h('p', { class: 'coach-panel-note' }, 'Loading…'));
  openPanel(host, { title: 'Coach settings', body });
  let state;
  try {
    state = await api.portal.coachSettings();
  } catch (err) {
    clear(body).append(h('p', { class: 'coach-panel-note' }, err.message || 'Could not load your settings'));
    return;
  }

  const save = async (patch) => {
    const before = state;
    state = { ...state, settings: { ...state.settings, ...patch } };
    paint();
    try {
      state = await api.portal.coachSaveSettings(patch);
    } catch (err) {
      state = before;
      toast(err.message || 'Could not save that', 'error');
    }
    paint();
  };
  const choice = (key, options, className) =>
    h(
      'div',
      { class: `coach-choices ${className ?? ''}`, role: 'radiogroup' },
      ...options.map(([value, label, note]) =>
        h(
          'button',
          {
            class: `coach-choice${state.settings[key] === value ? ' is-on' : ''}`,
            type: 'button',
            role: 'radio',
            'aria-checked': String(state.settings[key] === value),
            onclick: () => save({ [key]: value }),
          },
          h('strong', {}, label),
          note ? h('small', {}, note) : null,
        ),
      ),
    );
  const toggle = (label, note, on, onChange) =>
    h(
      'label',
      { class: 'coach-toggle' },
      h('span', {}, h('strong', {}, label), h('small', {}, note)),
      h('input', { type: 'checkbox', role: 'switch', checked: on, onchange: (event) => onChange(event.currentTarget.checked) }),
    );

  function memorySection() {
    const input = h('input', { class: 'coach-search', maxlength: 160, placeholder: 'Add something, e.g. “I train at 6 am”', 'aria-label': 'Something to remember' });
    const add = async () => {
      const fact = input.value.trim();
      if (fact.length < 2) return;
      try {
        state = { ...state, ...(await api.portal.coachRemember(fact)) };
        paint();
      } catch (err) {
        toast(err.message || 'Could not save that', 'error');
      }
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') add();
    });
    return [
      h('h4', {}, 'What I remember'),
      h('p', { class: 'coach-panel-note is-left' }, 'Used to make every answer fit you. Only you see this list.'),
      ...state.memories.map((memory) =>
        h(
          'div',
          { class: 'coach-memory' },
          h('span', {}, memory.fact),
          h(
            'button',
            {
              class: 'coach-icon-btn',
              type: 'button',
              'aria-label': `Forget: ${memory.fact}`,
              title: 'Forget',
              onclick: async (event) => {
                event.currentTarget.disabled = true;
                try {
                  state = { ...state, ...(await api.portal.coachForget(memory.id)) };
                } catch (err) {
                  toast(err.message || 'Could not remove that', 'error');
                }
                paint();
              },
            },
            renderIcon('close', { size: 15 }),
          ),
        ),
      ),
      h('div', { class: 'coach-memory-add' }, input, h('button', { class: 'coach-panel-action', type: 'button', onclick: add }, 'Add')),
    ];
  }

  function paint() {
    const s = state.settings;
    clear(body).append(
      h('h4', {}, 'Coaching style'),
      choice('style', STYLES, 'is-grid'),
      h('h4', {}, 'Answer length'),
      choice('length', LENGTHS),
      h('h4', {}, 'Daily check-in'),
      toggle('Send me a check-in', 'One notification a day: what to train and where your food stands', s.daily_checkin, (on) => save({ daily_checkin: on })),
      s.daily_checkin
        ? h(
            'label',
            { class: 'coach-toggle' },
            h('span', {}, h('strong', {}, 'At'), h('small', {}, 'Needs notifications on for this app')),
            h('input', { class: 'coach-time', type: 'time', value: s.checkin_time, onchange: (event) => event.currentTarget.value && save({ checkin_time: event.currentTarget.value }) }),
          )
        : '',
      canSpeak
        ? toggle('Read answers aloud', 'When you ask by voice, on this phone', readsAloud(), (on) => saveReadsAloud(on))
        : '',
      ...memorySection(),
      h('p', { class: 'coach-panel-note is-left' }, 'Your questions, photos and the logs they need are processed by Google Gemini to answer you. Photos are not kept. The coach is an AI and can be wrong; it is not medical advice.'),
    );
  }
  paint();
}

/* ── The daily brief ──────────────────────────────────────────────────── */

/** This week's training days as dots, done against the member's own number. */
export function weekDots(week) {
  return h(
    'div',
    { class: 'coach-week', role: 'img', 'aria-label': `${week.done} of ${week.goal} workouts this week` },
    ...Array.from({ length: Math.max(week.goal, Math.min(7, week.done)) }, (_, i) => h('i', { class: i < week.done ? 'is-done' : null })),
  );
}

const stat = (value, label) => h('div', { class: 'coach-brief-stat' }, value instanceof Node ? value : h('strong', {}, value), h('small', {}, label));

/**
 * @param {object} data the /coach/brief reply
 * @param {(question: string) => void} ask
 * @param {{ onOpenChat?: (id: number) => void }} [opts]
 */
export function briefNode(data, ask, { onOpenChat } = {}) {
  const { brief, recent } = data;
  const { food, week } = brief;
  return h(
    'div',
    { class: 'coach-brief' },
    h('h3', {}, brief.greeting),
    h('p', { class: 'coach-brief-head' }, brief.headline),
    h(
      'div',
      { class: 'coach-brief-stats' },
      stat(weekDots(week), week.weeks > 1 ? `${week.weeks} weeks on target` : `${week.done} of ${week.goal} this week`),
      food.target_calories ? stat(Math.abs(food.calories_left).toLocaleString(), food.calories_left >= 0 ? 'kcal left' : 'kcal over') : null,
      food.target_protein_g ? stat(`${food.protein_left}g`, 'protein left') : null,
    ),
    ...brief.insights.map((insight) =>
      h(
        'button',
        { class: 'coach-insight', type: 'button', onclick: () => ask(insight.ask) },
        h('span', { class: 'coach-insight-ico' }, renderIcon(insight.icon, { size: 18, stroke: 2.1 })),
        h('span', { class: 'coach-insight-text' }, h('strong', {}, insight.title), h('small', {}, insight.text)),
        renderIcon('chevronRight', { size: 16, stroke: 2.2 }),
      ),
    ),
    recent?.length && onOpenChat
      ? h(
          'div',
          { class: 'coach-recent' },
          h('h4', {}, 'Pick up where you left off'),
          ...recent.map((chat) => h('button', { type: 'button', onclick: () => onOpenChat(chat.id) }, renderIcon('history', { size: 15 }), h('span', {}, chat.title))),
        )
      : null,
  );
}
