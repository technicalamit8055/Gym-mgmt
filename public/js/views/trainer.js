import { api, session } from '../api.js';
import {
  buildForm,
  clear,
  closeModal,
  confirmDialog,
  emptyState,
  fullName,
  h,
  initials,
  openModal,
  renderIcon,
  toast,
} from '../ui.js';
import { workoutDetailBody } from '../workoutDetail.js';

/**
 * The trainer app: three phone-first screens for a trainer on the gym floor.
 *
 *   #/trainer              Today — who is in, my classes, who needs a nudge,
 *                          what my clients just trained
 *   #/trainer/clients      My clients, searchable and filtered by what needs doing
 *   #/trainer/clients/:id  One client: attendance, plan, workouts, food, weight,
 *                          health notes, and call / WhatsApp / check in
 *
 * Built for a 390px screen held in one hand: one column, big tap targets, the
 * actions a trainer repeats all day one thumb away. On a desk it is the same
 * column, centred. Styles in css/trainer.css (.tr-*).
 */

/* ── Small pieces ──────────────────────────────────────────────────────── */

const firstName = (person) => person.first_name || fullName(person) || 'Member';

function avatar(person, { size = 'md', ring = false, live = false } = {}) {
  const inner = person.photo_url
    ? h('img', { src: person.photo_url, alt: '', loading: 'lazy' })
    : h('span', {}, initials(person.first_name, person.last_name));
  return h(
    'span',
    { class: `tr-avatar is-${size}${ring ? ' has-ring' : ''}` },
    inner,
    live ? h('span', { class: 'tr-live-dot', title: 'In the gym' }) : null,
  );
}

const DAY_MS = 86_400_000;
const localToday = () => new Date().toLocaleDateString('en-CA');

/** "today", "yesterday", "3d ago", "5w ago" — for a YYYY-MM-DD. */
function ago(isoDate) {
  if (!isoDate) return null;
  const days = Math.round((Date.parse(`${localToday()}T00:00:00`) - Date.parse(`${String(isoDate).slice(0, 10)}T00:00:00`)) / DAY_MS);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days}d ago`;
  if (days < 60) return `${Math.round(days / 7)}w ago`;
  return `${Math.round(days / 30)}mo ago`;
}

/** "18:42:00" or "2026-12-03 18:42:00" → "6:42 pm". */
function clockTime(value) {
  const match = /(\d{1,2}):(\d{2})/.exec(String(value || ''));
  if (!match) return '';
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'am' : 'pm'}`;
}

/** Minutes since a UTC "YYYY-MM-DD HH:MM:SS" instant. */
function minutesSince(utc) {
  const start = Date.parse(`${String(utc).replace(' ', 'T')}Z`);
  return Number.isNaN(start) ? null : Math.max(0, Math.round((Date.now() - start) / 60_000));
}

const minutesLabel = (seconds) => `${Math.max(1, Math.round((Number(seconds) || 0) / 60))} min`;

function volumeLabel(kg) {
  const value = Number(kg) || 0;
  return value >= 1000 ? `${(value / 1000).toFixed(1)} t` : `${Math.round(value)} kg`;
}

const chip = (flag) => h('span', { class: 'tr-chip', dataset: { tone: flag.tone } }, flag.label);

function waLink(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const number = digits.length <= 10 ? `91${digits}` : digits;
  return `https://wa.me/${number}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

/** A round icon button with a label under it — the client screen's action row. */
function actionButton({ icon, label, href, onClick, tone, disabled = false }) {
  const props = { class: 'tr-action', dataset: { tone: tone || '' } };
  const content = [h('span', { class: 'tr-action-icon' }, renderIcon(icon, { size: 20 })), h('span', {}, label)];
  if (href) {
    return h('a', { ...props, href, target: href.startsWith('http') ? '_blank' : null, rel: 'noopener' }, ...content);
  }
  return h('button', { ...props, type: 'button', disabled, onclick: onClick }, ...content);
}

function section(title, { action, id } = {}, ...children) {
  return h(
    'section',
    { class: 'tr-section', id },
    h('div', { class: 'tr-section-head' }, h('h2', {}, title), action || null),
    ...children,
  );
}

async function openWorkout(logId, person, memberId) {
  try {
    const full = await api.workoutLog(logId, memberId);
    openModal({ title: 'Workout', body: workoutDetailBody(full, { person }) });
  } catch (err) {
    toast(err.message || 'Could not open that workout', 'error');
  }
}

/** A refresh button for the topbar, spinning while `load` runs. */
function refreshButton(load) {
  const button = h(
    'button',
    { class: 'btn ghost icon-only', type: 'button', title: 'Refresh', 'aria-label': 'Refresh' },
    renderIcon('refreshCw'),
  );
  button.onclick = async () => {
    button.disabled = true;
    button.classList.add('is-spinning');
    try {
      await load();
    } finally {
      button.disabled = false;
      button.classList.remove('is-spinning');
    }
  };
  return button;
}

/* ── Today ─────────────────────────────────────────────────────────────── */

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export async function renderTrainerToday({ navigate }) {
  const root = h('div', { class: 'tr-page' });

  async function load() {
    const data = await api.trainerToday();
    clear(root).append(...todayBody(data, { navigate, reload: load, refresh: refreshButton(load) }));
  }

  await load();
  return root;
}

function todayBody(data, { navigate, reload, refresh }) {
  const { counts } = data;
  const name = (data.me?.name || session.user?.name || '').split(' ')[0];
  const when = new Date(`${data.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

  const tile = (value, label, { icon, tone, onClick, hint }) =>
    h(
      'button',
      { class: 'tr-tile', type: 'button', dataset: { tone }, onclick: onClick },
      h('span', { class: 'tr-tile-icon' }, renderIcon(icon, { size: 18 })),
      h('strong', {}, String(value)),
      h('span', {}, label),
      hint ? h('small', {}, hint) : null,
    );

  const hero = h(
    'div',
    { class: 'tr-hero' },
    h('div', { class: 'tr-hero-row' }, h('div', { class: 'tr-hero-text' }, h('p', {}, when), h('h2', {}, `${greeting()}${name ? `, ${name}` : ''}`)), refresh),
    h(
      'div',
      { class: 'tr-tiles' },
      tile(counts.in_gym, 'Clients in gym', {
        icon: 'mapPin',
        tone: 'green',
        hint: counts.in_gym_total ? `${counts.in_gym_total} on the floor` : null,
        onClick: () => document.getElementById('tr-floor')?.scrollIntoView({ behavior: 'smooth' }),
      }),
      tile(counts.trained_today, 'Trained today', { icon: 'dumbbell', tone: 'blue', onClick: () => navigate('/trainer/clients') }),
      tile(counts.attention, 'Need attention', {
        icon: 'alert',
        tone: counts.attention ? 'amber' : 'grey',
        onClick: () => navigate('/trainer/clients?filter=attention'),
      }),
      tile(counts.clients, 'My clients', {
        icon: 'users',
        tone: 'brand',
        hint: counts.clients ? `${counts.active_week} active this week` : null,
        onClick: () => navigate('/trainer/clients'),
      }),
    ),
  );

  const parts = [hero];

  if (!counts.clients) {
    parts.push(
      h(
        'div',
        { class: 'tr-card tr-onboard' },
        h('span', { class: 'tr-onboard-icon' }, renderIcon('userPlus', { size: 22 })),
        h('div', {}, h('strong', {}, 'Add the members you train'), h('p', {}, 'Your clients’ visits, workouts, food and weight will show up here, with a nudge when someone slips.')),
        h('button', { class: 'btn primary', type: 'button', onclick: () => openAddClients({ onChange: reload }) }, renderIcon('plus', { size: 16 }), 'Add clients'),
      ),
    );
  }

  // On the floor now: the trainer's own clients first, ringed.
  parts.push(
    section(
      'On the floor now',
      { id: 'tr-floor', action: data.in_gym.length ? h('span', { class: 'tr-count' }, String(data.in_gym.length)) : null },
      data.in_gym.length
        ? h(
            'div',
            { class: 'tr-floor' },
            ...data.in_gym.map((person) => {
              const mins = person.training_now ? minutesSince(person.training_since) : null;
              return h(
                'a',
                { class: `tr-floor-person${person.is_client ? ' is-client' : ''}`, href: `#/trainer/clients/${person.member_id}` },
                avatar(person, { size: 'lg', ring: person.is_client, live: true }),
                h('strong', {}, firstName(person)),
                h(
                  'span',
                  { class: person.training_now ? 'is-training' : '' },
                  person.training_now ? `${person.training_now}${mins !== null ? ` · ${mins}m` : ''}` : `in ${clockTime(person.check_in)}`,
                ),
              );
            }),
          )
        : h('p', { class: 'tr-quiet' }, 'Nobody is checked in right now.'),
    ),
  );

  if (data.classes.length) {
    parts.push(
      section(
        'Your classes today',
        {},
        h('div', { class: 'tr-list' }, ...data.classes.map((klass) => classCard(klass, data.date, { reload }))),
      ),
    );
  }

  if (data.attention.length) {
    parts.push(
      section(
        'Needs a nudge',
        {
          action: h('a', { class: 'tr-link', href: '#/trainer/clients?filter=attention' }, 'See all', renderIcon('chevronRight', { size: 15 })),
        },
        h('div', { class: 'tr-card tr-rows' }, ...data.attention.slice(0, 6).map((client) => clientRow(client, { nudge: true }))),
      ),
    );
  }

  parts.push(
    section(
      'Recent workouts',
      {},
      data.feed.length
        ? h('div', { class: 'tr-card tr-rows' }, ...data.feed.map((log) => feedRow(log)))
        : h('p', { class: 'tr-quiet' }, counts.clients ? 'No workouts logged by your clients in the last few days.' : 'Workouts your clients log in the app appear here.'),
    ),
  );

  return parts;
}

function feedRow(log) {
  const person = { first_name: log.first_name, last_name: log.last_name, photo_url: log.photo_url };
  return h(
    'button',
    { class: 'tr-row', type: 'button', onclick: () => openWorkout(log.id, person, log.member_id) },
    avatar(person),
    h(
      'span',
      { class: 'tr-row-main' },
      h('strong', {}, `${firstName(log)} · ${log.workout_name}`),
      h('span', {}, `${ago(log.log_date)} · ${minutesLabel(log.duration_seconds)} · ${log.total_sets} sets · ${volumeLabel(log.total_volume_kg)}`),
    ),
    log.prs ? h('span', { class: 'tr-pr' }, renderIcon('trophy', { size: 14 }), String(log.prs)) : renderIcon('chevronRight', { size: 16, class: 'tr-chev' }),
  );
}

/* ── Class attendance ──────────────────────────────────────────────────── */

function classCard(klass, classDate, { reload }) {
  const fill = Math.min(100, Math.round((klass.booked / Math.max(klass.capacity, 1)) * 100));
  const marked = klass.attended + klass.no_show;
  return h(
    'div',
    { class: 'tr-card tr-class' },
    h('div', { class: 'tr-class-time' }, h('strong', {}, clockTime(klass.start_time)), h('span', {}, `${klass.duration_min} min`)),
    h(
      'div',
      { class: 'tr-class-main' },
      h('strong', {}, klass.name),
      h('span', {}, [klass.room, `${klass.booked}/${klass.capacity} booked`].filter(Boolean).join(' · ')),
      h('span', { class: 'tr-bar' }, h('span', { style: `width:${fill}%` })),
    ),
    h(
      'button',
      {
        class: `btn sm ${marked >= klass.booked && klass.booked ? 'ghost' : 'primary'}`,
        type: 'button',
        disabled: !klass.booked,
        onclick: () => openAttendance(klass, classDate, { onDone: reload }),
      },
      klass.booked ? (marked ? `${klass.attended} present` : 'Take roll') : 'No bookings',
    ),
  );
}

async function openAttendance(klass, classDate, { onDone }) {
  let bookings;
  try {
    ({ items: bookings } = await api.bookings({ class_id: klass.id, date: classDate }));
  } catch (err) {
    toast(err.message || 'Could not load the bookings', 'error');
    return;
  }
  bookings = bookings.filter((b) => b.status !== 'cancelled');
  let changed = false;

  const list = h('div', { class: 'tr-roll' });
  const paint = () => {
    clear(list).append(
      ...bookings.map((booking) => {
        const set = async (status) => {
          const next = booking.status === status ? 'booked' : status;
          try {
            Object.assign(booking, await api.updateBooking(booking.id, { status: next }));
            changed = true;
            paint();
          } catch (err) {
            toast(err.message || 'Could not save that', 'error');
          }
        };
        return h(
          'div',
          { class: 'tr-roll-row' },
          avatar(booking, { size: 'sm' }),
          h('span', { class: 'tr-row-main' }, h('strong', {}, fullName(booking)), h('span', {}, booking.member_code || '')),
          h(
            'div',
            { class: 'tr-seg', role: 'group', 'aria-label': `Attendance for ${fullName(booking)}` },
            h('button', { type: 'button', class: booking.status === 'attended' ? 'is-on is-present' : '', 'aria-pressed': String(booking.status === 'attended'), onclick: () => set('attended') }, renderIcon('check', { size: 15 }), 'Here'),
            h('button', { type: 'button', class: booking.status === 'no_show' ? 'is-on is-absent' : '', 'aria-pressed': String(booking.status === 'no_show'), onclick: () => set('no_show') }, 'Absent'),
          ),
        );
      }),
    );
  };
  paint();

  const allHere = h('button', { class: 'btn ghost', type: 'button' }, renderIcon('checkCircle', { size: 16 }), 'Mark everyone here');
  allHere.onclick = async () => {
    allHere.disabled = true;
    try {
      for (const booking of bookings.filter((b) => b.status === 'booked')) {
        Object.assign(booking, await api.updateBooking(booking.id, { status: 'attended' }));
      }
      changed = true;
      paint();
    } catch (err) {
      toast(err.message || 'Could not save that', 'error');
    } finally {
      allHere.disabled = false;
    }
  };

  openModal({
    title: klass.name,
    subtitle: `${clockTime(klass.start_time)} · ${bookings.length} booked`,
    icon: 'calendarCheck',
    body: bookings.length ? list : emptyState('Nobody has booked this class.', { icon: 'calendar' }),
    footer: [allHere, h('button', { class: 'btn primary', type: 'button', onclick: closeModal }, 'Done')],
    onClose: () => {
      if (changed) onDone();
    },
  });
}

/* ── Clients ───────────────────────────────────────────────────────────── */

const FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'in_gym', label: 'In gym', test: (c) => c.in_gym },
  { key: 'attention', label: 'Needs attention', test: (c) => c.needs_attention },
  { key: 'no_plan', label: 'No plan', test: (c) => c.flags.some((f) => f.code === 'no_plan') },
  { key: 'expiring', label: 'Renewal due', test: (c) => c.flags.some((f) => f.code === 'expiring' || f.code === 'no_membership') },
  { key: 'pr', label: 'Hitting PRs', test: (c) => c.recent_prs > 0 },
];

function clientRow(client, { nudge = false } = {}) {
  const lastSeen = [client.last_visit_on, client.last_workout_on].filter(Boolean).sort().pop();
  const plan = client.own_plan_name || client.workout_plan_name;
  const sub = client.training_now
    ? `Training now · ${client.training_now}`
    : [client.last_workout_on ? `Trained ${ago(client.last_workout_on)}` : lastSeen ? `Visited ${ago(lastSeen)}` : 'No visits yet', plan].filter(Boolean).join(' · ');
  const urgent = client.flags.filter((f) => f.tone === 'red' || f.tone === 'amber');
  const shown = (nudge ? urgent : client.flags).slice(0, 2);
  const wa = nudge && client.phone ? waLink(client.phone, `Hi ${firstName(client)}, missed you at the gym! When are you coming in next?`) : null;

  return h(
    'div',
    { class: 'tr-row-wrap' },
    h(
      'a',
      { class: 'tr-row', href: `#/trainer/clients/${client.id}` },
      avatar(client, { live: client.in_gym }),
      h(
        'span',
        { class: 'tr-row-main' },
        h('strong', {}, fullName(client), client.has_health_notes ? h('span', { class: 'tr-health', title: 'Has health notes' }, renderIcon('heartPulse', { size: 13 })) : null),
        h('span', { class: client.training_now ? 'is-training' : '' }, sub),
        shown.length ? h('span', { class: 'tr-chips' }, ...shown.map(chip)) : null,
      ),
      nudge ? null : h('span', { class: 'tr-week', title: 'Workouts in the last 7 days' }, h('strong', {}, String(client.workouts_7d)), h('small', {}, 'this wk')),
    ),
    wa
      ? h('a', { class: 'tr-row-action', href: wa, target: '_blank', rel: 'noopener', title: `WhatsApp ${firstName(client)}`, 'aria-label': `WhatsApp ${firstName(client)}` }, renderIcon('whatsapp', { size: 18 }))
      : null,
  );
}

export async function renderTrainerClients() {
  const wanted = new URLSearchParams(window.location.hash.split('?')[1] || '').get('filter');
  let filter = FILTERS.some((f) => f.key === wanted) ? wanted : 'all';
  let search = '';
  let clients = [];
  const role = session.user?.role;
  const canSwitch = role === 'admin' || role === 'manager';
  let viewing = null; // another trainer's id, for an owner looking over a list

  const chips = h('div', { class: 'tr-filters', role: 'tablist' });
  const list = h('div', { class: 'tr-card tr-rows' });
  const searchBox = h('input', {
    type: 'search',
    class: 'tr-search-input',
    placeholder: 'Search your clients',
    'aria-label': 'Search your clients',
    oninput: (event) => {
      search = event.target.value.trim().toLowerCase();
      paint();
    },
  });

  const addButton = h('button', { class: 'btn primary sm tr-add-btn', type: 'button', onclick: () => openAddClients({ onChange: load, trainerId: viewing }) }, renderIcon('userPlus', { size: 16 }), 'Add');

  function paint() {
    const matches = (c) =>
      !search || fullName(c).toLowerCase().includes(search) || String(c.code || '').toLowerCase().includes(search) || String(c.phone || '').includes(search);
    clear(chips).append(
      ...FILTERS.map((f) => {
        const n = clients.filter(f.test).length;
        if (f.key !== 'all' && f.key !== filter && !n) return null;
        return h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `tr-filter${f.key === filter ? ' is-on' : ''}`,
            'aria-selected': String(f.key === filter),
            onclick: () => {
              filter = f.key;
              history.replaceState(null, '', `#/trainer/clients${f.key === 'all' ? '' : `?filter=${f.key}`}`);
              paint();
            },
          },
          f.label,
          h('span', {}, String(n)),
        );
      }),
    );

    const test = FILTERS.find((f) => f.key === filter).test;
    const shown = clients
      .filter((c) => test(c) && matches(c))
      .sort((a, b) => (filter === 'attention' ? a.urgency - b.urgency : 0) || Number(b.in_gym) - Number(a.in_gym) || fullName(a).localeCompare(fullName(b)));

    clear(list);
    if (!clients.length) {
      list.append(
        emptyState('Add the members you train to keep an eye on their visits, workouts and food.', {
          icon: 'users',
          title: 'No clients yet',
          action: h('button', { class: 'btn primary', type: 'button', onclick: () => openAddClients({ onChange: load, trainerId: viewing }) }, renderIcon('userPlus', { size: 16 }), 'Add clients'),
        }),
      );
    } else if (!shown.length) {
      list.append(emptyState(search ? `No client matches “${search}”.` : 'Nobody here — nice.', { icon: search ? 'search' : 'checkCircle' }));
    } else {
      list.append(...shown.map((c) => clientRow(c)));
    }
  }

  async function load() {
    const { items } = await api.trainerClients(viewing ? { trainer_id: viewing } : undefined);
    clients = items;
    paint();
  }

  let switcher = null;
  if (canSwitch) {
    const trainers = await api.staff({ role: 'trainer', active: 'true' }).then((r) => r.items).catch(() => []);
    if (trainers.length) {
      switcher = h(
        'select',
        {
          class: 'tr-switch',
          'aria-label': 'Whose clients',
          onchange: async (event) => {
            viewing = event.target.value ? Number(event.target.value) : null;
            searchBox.placeholder = viewing ? 'Search their clients' : 'Search your clients';
            await load();
          },
        },
        h('option', { value: '' }, 'My clients'),
        ...trainers.filter((t) => t.id !== session.user?.id).map((t) => h('option', { value: t.id }, `${t.name}’s clients`)),
      );
    }
  }

  await load();
  return h(
    'div',
    { class: 'tr-page' },
    h('div', { class: 'tr-sticky' }, h('div', { class: 'tr-search-row' }, h('div', { class: 'tr-search' }, renderIcon('search', { size: 17 }), searchBox, switcher), addButton), chips),
    list,
  );
}

/** The "Add clients" sheet: search the whole gym, tap to take someone on. */
function openAddClients({ onChange, trainerId = null }) {
  const results = h('div', { class: 'tr-rows' }, h('p', { class: 'tr-quiet' }, 'Loading members…'));
  let added = 0;
  let timer;

  async function search(q) {
    try {
      const { items } = await api.trainerMemberSearch(q);
      clear(results);
      if (!items.length) {
        results.append(emptyState(q ? `No member matches “${q}”.` : 'No active members yet.', { icon: 'search' }));
        return;
      }
      const me = trainerId || session.user?.id;
      results.append(
        ...items.map((member) => {
          const mine = member.trainer_id === me;
          const button = h(
            'button',
            { class: `btn sm ${mine ? 'ghost' : 'primary'}`, type: 'button', disabled: mine },
            mine ? 'Added' : member.trainer_id ? 'Take over' : 'Add',
          );
          button.onclick = async () => {
            button.disabled = true;
            try {
              await api.trainerAddClient(member.id, trainerId || undefined);
              added += 1;
              member.trainer_id = me;
              clear(button).append(renderIcon('check', { size: 15 }), 'Added');
              button.className = 'btn sm ghost';
            } catch (err) {
              button.disabled = false;
              toast(err.message || 'Could not add that member', 'error');
            }
          };
          return h(
            'div',
            { class: 'tr-row' },
            avatar(member, { size: 'sm' }),
            h(
              'span',
              { class: 'tr-row-main' },
              h('strong', {}, fullName(member)),
              h('span', {}, [member.code, member.trainer_name && !mine ? `with ${member.trainer_name}` : null, member.status !== 'active' ? member.status : null].filter(Boolean).join(' · ')),
            ),
            button,
          );
        }),
      );
    } catch (err) {
      clear(results).append(h('p', { class: 'tr-quiet' }, err.message || 'Could not search'));
    }
  }

  const input = h('input', {
    type: 'search',
    class: 'tr-search-input',
    placeholder: 'Name, member ID or phone',
    'aria-label': 'Search members',
    oninput: (event) => {
      clearTimeout(timer);
      timer = setTimeout(() => search(event.target.value.trim()), 220);
    },
  });

  openModal({
    title: 'Add clients',
    subtitle: 'Members without a trainer are listed first',
    icon: 'userPlus',
    className: 'tr-sheet',
    body: h('div', { class: 'tr-add' }, h('div', { class: 'tr-search' }, renderIcon('search', { size: 17 }), input), results),
    footer: [h('button', { class: 'btn primary', type: 'button', onclick: closeModal }, 'Done')],
    onClose: () => {
      clearTimeout(timer);
      if (added) onChange();
    },
  });
  search('');
}

/* ── One client ────────────────────────────────────────────────────────── */

export async function renderTrainerClient({ params, setTitle, navigate }) {
  const memberId = Number(params[0]);
  const root = h('div', { class: 'tr-page' });

  async function load() {
    const data = await api.trainerClient(memberId);
    setTitle(fullName(data.client));
    clear(root).append(...clientBody(data, { reload: load, navigate }));
  }

  await load();
  return root;
}

function clientBody(data, { reload, navigate }) {
  const { client } = data;
  const me = session.user?.id;
  const isMine = client.trainer_id === me;

  const membership = client.membership_end
    ? (() => {
        const left = Math.round((Date.parse(`${client.membership_end}T00:00:00`) - Date.parse(`${localToday()}T00:00:00`)) / DAY_MS);
        return h('span', { class: 'tr-chip', dataset: { tone: left <= 7 ? 'amber' : 'green' } }, `${client.membership_plan || 'Membership'} · ${left <= 0 ? 'ends today' : `${left}d left`}`);
      })()
    : h('span', { class: 'tr-chip', dataset: { tone: 'red' } }, 'No active membership');

  const ownership = isMine
    ? h('button', { class: 'tr-owner is-mine', type: 'button', onclick: () => confirmRemove(client, navigate) }, renderIcon('checkCircle', { size: 14 }), 'Your client')
    : h(
        'button',
        {
          class: 'tr-owner',
          type: 'button',
          onclick: async () => {
            try {
              await api.trainerAddClient(client.id);
              toast(`${firstName(client)} is now your client`);
              await reload();
            } catch (err) {
              toast(err.message || 'Could not add', 'error');
            }
          },
        },
        renderIcon('userPlus', { size: 14 }),
        client.trainer_name ? `With ${client.trainer_name} · take over` : 'Add to my clients',
      );

  const meta = [client.code, client.age ? `${client.age} yrs` : null, client.gender ? client.gender[0].toUpperCase() + client.gender.slice(1) : null].filter(Boolean).join(' · ');

  const head = h(
    'div',
    { class: 'tr-card tr-profile' },
    avatar(client, { size: 'xl', live: client.in_gym }),
    h('div', { class: 'tr-profile-text' }, h('h2', {}, fullName(client)), h('p', {}, meta), h('div', { class: 'tr-chips' }, membership, ownership)),
  );

  const wa = waLink(client.phone);
  const actions = h(
    'div',
    { class: 'tr-actions' },
    actionButton({ icon: 'phone', label: 'Call', href: client.phone ? `tel:${client.phone}` : null, disabled: !client.phone, onClick: () => toast('No phone number on file', 'info') }),
    actionButton({ icon: 'whatsapp', label: 'WhatsApp', href: wa, tone: 'green', onClick: () => toast('No phone number on file', 'info') }),
    client.in_gym
      ? actionButton({ icon: 'logout', label: 'Check out', onClick: () => visit('check-out') })
      : actionButton({ icon: 'checkin', label: 'Check in', tone: 'brand', onClick: () => visit('check-in') }),
    actionButton({ icon: 'idCard', label: 'Profile', onClick: () => navigate(`/members/${client.id}`) }),
  );

  async function visit(kind) {
    try {
      if (kind === 'check-in') await api.checkIn({ member_id: client.id });
      else await api.checkOut({ member_id: client.id });
      toast(kind === 'check-in' ? `${firstName(client)} checked in` : `${firstName(client)} checked out`);
      await reload();
    } catch (err) {
      toast(err.message || 'Could not do that', 'error');
    }
  }

  const parts = [head, actions];

  if (client.training_now) {
    const mins = minutesSince(client.training_since);
    parts.push(
      h(
        'div',
        { class: 'tr-banner', dataset: { tone: 'green' } },
        h('i', { class: 'tr-pulse' }),
        h('span', {}, h('strong', {}, `Training now: ${client.training_now}`), mins !== null ? ` · started ${mins} min ago` : ''),
      ),
    );
  }

  // Health notes sit above everything else: an injury is the one thing a
  // trainer must not have to scroll for.
  parts.push(
    h(
      'button',
      { class: `tr-banner tr-health-note${client.health_notes ? '' : ' is-empty'}`, type: 'button', dataset: { tone: client.health_notes ? 'amber' : '' }, onclick: () => editHealthNotes(client, reload) },
      renderIcon('heartPulse', { size: 18 }),
      h('span', {}, client.health_notes ? h('span', {}, h('strong', {}, 'Health notes  '), client.health_notes) : 'Add injuries, conditions or limits'),
      renderIcon('edit', { size: 15, class: 'tr-chev' }),
    ),
  );

  const flags = client.flags.filter((f) => f.code !== 'no_membership' && f.code !== 'expiring');
  if (flags.length) parts.push(h('div', { class: 'tr-chips tr-flag-line' }, ...flags.map(chip)));

  // Consistency: two weeks at a glance, then the numbers behind it.
  const fortnight = h(
    'div',
    { class: 'tr-days', role: 'img', 'aria-label': `${data.fortnight.filter((d) => d.visited || d.trained).length} active days in the last 14` },
    ...data.fortnight.map((day) => {
      const d = new Date(`${day.date}T00:00:00`);
      return h(
        'span',
        { class: `tr-day${day.trained ? ' is-trained' : day.visited ? ' is-visited' : ''}${day.date === data.fortnight.at(-1).date ? ' is-today' : ''}`, title: `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}${day.trained ? ' · workout logged' : day.visited ? ' · visited' : ''}` },
        h('i', {}),
        h('small', {}, d.toLocaleDateString(undefined, { weekday: 'narrow' })),
      );
    }),
  );
  const stat = (value, label) => h('div', { class: 'tr-stat' }, h('strong', {}, String(value)), h('span', {}, label));
  parts.push(
    section(
      'Consistency',
      { action: h('span', { class: 'tr-legend' }, h('i', { class: 'is-trained' }), 'Workout', h('i', { class: 'is-visited' }), 'Visit') },
      h(
        'div',
        { class: 'tr-card' },
        fortnight,
        h(
          'div',
          { class: 'tr-stats' },
          stat(client.visits_30d, 'Visits · 30d'),
          stat(client.workouts_30d, 'Workouts · 30d'),
          stat(client.workouts_7d, 'This week'),
          stat(client.last_workout_on ? ago(client.last_workout_on) : '—', 'Last workout'),
        ),
      ),
    ),
  );

  parts.push(planSection(data, { reload }));

  parts.push(
    section(
      'Recent workouts',
      {},
      data.logs.length
        ? h(
            'div',
            { class: 'tr-card tr-rows' },
            ...data.logs.map((log) =>
              h(
                'button',
                { class: 'tr-row', type: 'button', onclick: () => openWorkout(log.id, client, client.id) },
                h('span', { class: 'tr-date' }, h('strong', {}, String(new Date(`${log.log_date}T00:00:00`).getDate())), h('small', {}, new Date(`${log.log_date}T00:00:00`).toLocaleDateString(undefined, { month: 'short' }))),
                h('span', { class: 'tr-row-main' }, h('strong', {}, log.workout_name), h('span', {}, `${minutesLabel(log.duration_seconds)} · ${log.total_sets} sets · ${volumeLabel(log.total_volume_kg)}`)),
                log.prs ? h('span', { class: 'tr-pr' }, renderIcon('trophy', { size: 14 }), String(log.prs)) : renderIcon('chevronRight', { size: 16, class: 'tr-chev' }),
              ),
            ),
          )
        : h('p', { class: 'tr-quiet' }, `${firstName(client)} has not logged a workout in the app yet.`),
    ),
  );

  if (data.prs.length) {
    parts.push(
      section(
        'Personal records',
        {},
        h(
          'div',
          { class: 'tr-prs' },
          ...data.prs.map((pr) =>
            h(
              'div',
              { class: 'tr-card tr-pr-card' },
              h('span', {}, pr.exercise_name),
              h('strong', {}, pr.max_weight_kg ? `${Math.round(pr.max_weight_kg * 10) / 10} kg` : `${pr.max_reps} reps`),
              h('small', {}, `${pr.est_1rm_kg ? `e1RM ${Math.round(pr.est_1rm_kg)} kg · ` : ''}${ago(String(pr.achieved_at).slice(0, 10))}`),
            ),
          ),
        ),
      ),
    );
  }

  parts.push(nutritionSection(data, { reload }));
  if (data.weights.length) parts.push(weightSection(data.weights));
  return parts;
}

function confirmRemove(client, navigate) {
  confirmDialog({
    title: `Let ${firstName(client)} go?`,
    message: `${fullName(client)} will leave your client list. Their plans and history stay as they are.`,
    confirmLabel: 'Remove from my clients',
    danger: true,
    onConfirm: async () => {
      await api.trainerRemoveClient(client.id);
      toast(`${firstName(client)} removed from your clients`);
      navigate('/trainer/clients');
    },
  });
}

function editHealthNotes(client, reload) {
  openModal({
    title: 'Health notes',
    subtitle: `${fullName(client)} · seen by all staff`,
    icon: 'heartPulse',
    body: buildForm(
      [
        {
          name: 'health_notes',
          label: 'Injuries, conditions, medication, limits',
          type: 'textarea',
          full: true,
          value: client.health_notes || '',
          placeholder: 'e.g. Lower-back pain — no heavy deadlifts. Asthma, carries an inhaler.',
        },
      ],
      {
        submitLabel: 'Save notes',
        onSubmit: async (values) => {
          await api.updateMember(client.id, { health_notes: values.health_notes || '' });
          closeModal();
          toast('Health notes saved');
          await reload();
        },
      },
    ),
  });
}

const GOAL_LABEL = { muscle_gain: 'Muscle gain', fat_loss: 'Fat loss', strength: 'Strength', endurance: 'Endurance', general_fitness: 'General fitness' };

function planSection(data, { reload }) {
  const { client, workout_plan: plan } = data;
  const change = h(
    'button',
    { class: 'btn sm ghost', type: 'button', onclick: () => openAssign('workout', client, plan, reload) },
    renderIcon(plan ? 'refreshCw' : 'plus', { size: 15 }),
    plan ? 'Change' : 'Assign',
  );
  const body = plan
    ? h(
        'div',
        { class: 'tr-plan' },
        h('span', { class: 'tr-plan-icon' }, renderIcon('dumbbell', { size: 20 })),
        h(
          'div',
          { class: 'tr-row-main' },
          h('strong', {}, plan.name),
          h('span', {}, [`${plan.days_per_week} days/wk`, GOAL_LABEL[plan.goal], plan.level, plan.is_template ? 'shared template' : 'personal copy'].filter(Boolean).join(' · ')),
          h('span', {}, `Since ${new Date(`${plan.start_date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}${plan.assigned_by_name ? ` · by ${plan.assigned_by_name}` : ''}`),
        ),
      )
    : h('p', { class: 'tr-quiet' }, `No workout plan yet — ${firstName(client)} is training without a programme.`);
  const own = client.own_plan_name
    ? h('div', { class: 'tr-banner', dataset: { tone: 'blue' } }, renderIcon('info', { size: 16 }), h('span', {}, `${firstName(client)} switched to their own plan “${client.own_plan_name}” in the app.`))
    : null;
  return section('Workout plan', { action: change }, h('div', { class: 'tr-card' }, body, own));
}

function nutritionSection(data, { reload }) {
  const { client, diet, diet_plan: dietPlan } = data;
  const target = diet.targets.target_calories || 0;
  const proteinTarget = diet.targets.target_protein_g || 0;
  const logged = diet.week.filter((d) => d.logged);
  const avg = (key) => (logged.length ? Math.round(logged.reduce((sum, d) => sum + d[key], 0) / logged.length) : 0);
  const max = Math.max(target * 1.3, ...diet.week.map((d) => d.calories), 1);

  const bars = h(
    'div',
    { class: 'tr-bars', role: 'img', 'aria-label': `Calories logged on ${logged.length} of the last 7 days` },
    h('span', { class: 'tr-bars-target', style: `bottom:${(target / max) * 100}%`, title: `Target ${target} kcal` }),
    ...diet.week.map((day) => {
      const pct = (day.calories / max) * 100;
      const off = target && day.logged ? Math.abs(day.calories - target) / target : 0;
      const tone = !day.logged ? 'empty' : off <= 0.12 ? 'good' : off <= 0.25 ? 'near' : 'off';
      return h(
        'span',
        { class: 'tr-bar-col', title: `${new Date(`${day.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}: ${day.logged ? `${day.calories} kcal · ${day.protein_g} g protein` : 'nothing logged'}` },
        h('i', { dataset: { tone }, style: `height:${day.logged ? Math.max(pct, 4) : 4}%` }),
        h('small', {}, new Date(`${day.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'narrow' })),
      );
    }),
  );

  const change = h(
    'button',
    { class: 'btn sm ghost', type: 'button', onclick: () => openAssign('diet', client, dietPlan, reload) },
    renderIcon(dietPlan ? 'refreshCw' : 'plus', { size: 15 }),
    dietPlan ? 'Change diet' : 'Assign diet',
  );
  const source = { trainer: dietPlan ? `Diet: ${dietPlan.name}` : 'Trainer targets', own: 'Their own targets', default: 'Default targets' }[diet.source];

  return section(
    'Food this week',
    { action: change },
    h(
      'div',
      { class: 'tr-card' },
      h(
        'div',
        { class: 'tr-stats' },
        h('div', { class: 'tr-stat' }, h('strong', {}, `${diet.logged_days}/7`), h('span', {}, 'Days logged')),
        h('div', { class: 'tr-stat' }, h('strong', {}, logged.length ? avg('calories').toLocaleString() : '—'), h('span', {}, `Avg kcal · goal ${target.toLocaleString()}`)),
        h('div', { class: 'tr-stat' }, h('strong', {}, logged.length ? `${avg('protein_g')} g` : '—'), h('span', {}, `Avg protein · goal ${proteinTarget} g`)),
      ),
      bars,
      h('p', { class: 'tr-foot' }, source),
    ),
  );
}

function weightSection(weights) {
  const first = weights[0];
  const last = weights.at(-1);
  const change = Math.round((last.weight_kg - first.weight_kg) * 10) / 10;
  const min = Math.min(...weights.map((w) => w.weight_kg));
  const max = Math.max(...weights.map((w) => w.weight_kg));
  const span = Math.max(max - min, 0.5);
  const W = 300;
  const H = 70;
  const points = weights.map((w, i) => {
    const x = weights.length === 1 ? W / 2 : (i / (weights.length - 1)) * W;
    const y = H - 6 - ((w.weight_kg - min) / span) * (H - 12);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const svgNs = 'http://www.w3.org/2000/svg';
  const chart = document.createElementNS(svgNs, 'svg');
  chart.setAttribute('viewBox', `0 0 ${W} ${H}`);
  chart.setAttribute('preserveAspectRatio', 'none');
  chart.setAttribute('class', 'tr-spark');
  chart.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(svgNs, 'polyline');
  line.setAttribute('points', points.join(' '));
  chart.append(line);

  return section(
    'Body weight',
    {},
    h(
      'div',
      { class: 'tr-card tr-weight' },
      h(
        'div',
        { class: 'tr-stats' },
        h('div', { class: 'tr-stat' }, h('strong', {}, `${last.weight_kg} kg`), h('span', {}, `Latest · ${ago(last.log_date)}`)),
        weights.length > 1
          ? h('div', { class: 'tr-stat' }, h('strong', { dataset: { tone: change < 0 ? 'down' : change > 0 ? 'up' : '' } }, `${change > 0 ? '+' : ''}${change} kg`), h('span', {}, `Since ${new Date(`${first.log_date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`))
          : null,
      ),
      weights.length > 1 ? chart : null,
    ),
  );
}

/** Assign or change a workout or diet plan, from the gym's templates. */
async function openAssign(kind, client, current, reload) {
  const isWorkout = kind === 'workout';
  let templates;
  try {
    ({ items: templates } = isWorkout ? await api.workoutTemplates() : await api.dietTemplates());
  } catch (err) {
    toast(err.message || 'Could not load the plans', 'error');
    return;
  }
  if (!templates.length) {
    toast(`No ${isWorkout ? 'workout' : 'diet'} plans yet — create one under Workout & Diet plans`, 'info');
    return;
  }
  openModal({
    title: `${current ? 'Change' : 'Assign'} ${isWorkout ? 'workout plan' : 'diet'}`,
    subtitle: fullName(client),
    icon: isWorkout ? 'dumbbell' : 'utensils',
    body: buildForm(
      [
        {
          name: 'plan_id',
          label: isWorkout ? 'Routine' : 'Diet',
          type: 'select',
          required: true,
          full: true,
          options: templates.map((t) => ({
            value: t.id,
            label: isWorkout ? `${t.name} · ${t.day_count ?? t.days_per_week} days · ${t.level}` : `${t.name} · ${t.target_calories} kcal`,
          })),
        },
        {
          name: 'customise',
          label: 'Personalise it?',
          type: 'select',
          full: true,
          value: '1',
          options: [
            { value: '1', label: `Yes — a private copy for ${firstName(client)}` },
            { value: '0', label: 'No — use the shared template' },
          ],
          hint: 'A private copy can be tuned later without changing anyone else’s.',
        },
        { name: 'notes', label: `Note for ${firstName(client)}`, type: 'textarea', full: true },
      ],
      {
        submitLabel: current ? 'Change plan' : 'Assign plan',
        onSubmit: async (values) => {
          const payload = {
            member_id: client.id,
            plan_id: Number(values.plan_id),
            customise: values.customise === '1',
            notes: values.notes || undefined,
          };
          if (isWorkout) await api.assignWorkoutPlan(payload);
          else await api.assignDietPlan(payload);
          closeModal();
          toast(isWorkout ? 'Workout plan assigned' : 'Diet assigned');
          await reload();
        },
      },
    ),
  });
}
