import { api } from '../api.js';
import { buildForm, clear, closeModal, confirmDialog, date, h, openModal, renderIcon, table, toast } from '../ui.js';

/**
 * Operator console → Users: everyone with a GymVym account of their own
 * (src/personal.js), managed apart from any gym. A gym's members stay on that
 * gym's desk; this is where the accounts themselves are looked after: find
 * one, correct its details, hand over a temporary password, sign it out,
 * block it, disconnect a gym or delete it. src/personalAdmin.js has the rules.
 */

const FILTERS = [
  ['all', 'All', 'total'],
  ['active', 'Active 7d', 'active_7d'],
  ['new', 'New 30d', 'new_30d'],
  ['linked', 'Linked to a gym', 'linked'],
  ['blocked', 'Blocked', 'blocked'],
];

const SORTS = [
  ['newest', 'Newest first'],
  ['oldest', 'Oldest first'],
  ['active', 'Recently active'],
  ['workouts', 'Most workouts'],
  ['name', 'Name A–Z'],
];

const ACCESS_LABEL = { free: 'Free', addon: 'Add-on', plan: 'Gym plan', trial: 'Trial' };

/** Section state survives a refresh of the console, like the gym list's. */
const state = { q: '', filter: 'all', sort: 'newest', offset: 0 };

const cardTitle = (icon, text, tone = 'blue') =>
  h('div', { class: `op-card-title tone-${tone}` }, h('span', { class: 'head-icon' }, renderIcon(icon, { size: 17 })), h('h3', {}, text));

const kv = (label, value) => [h('dt', {}, label), h('dd', {}, value ?? '—')];

/** "Today", "Yesterday", "5d ago", or the date once it is more than a month back. */
function ago(timestamp) {
  if (!timestamp) return 'Never';
  const iso = String(timestamp).includes('T') ? timestamp : `${String(timestamp).replace(' ', 'T')}Z`;
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return date(timestamp);
  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 31) return `${days}d ago`;
  return date(timestamp);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Copy is blocked here — select the text instead', 'error');
  }
}

/* ── Actions ───────────────────────────────────────────────────────────── */

function openEditModal(account, onSaved) {
  openModal({
    title: `${account.name} — edit details`,
    body: buildForm(
      [
        { name: 'first_name', label: 'First name', value: account.first_name, required: true },
        { name: 'last_name', label: 'Last name', value: account.last_name },
        { name: 'email', label: 'Email', type: 'email', value: account.email ?? '', required: true, full: true },
        { name: 'phone', label: 'Phone', type: 'tel', value: account.phone ?? '', required: true, full: true, hint: 'They sign in with this email or phone, so each must be theirs alone.' },
      ],
      {
        submitLabel: 'Save changes',
        onSubmit: async (values) => {
          await api.platformUpdateUser(account.id, values);
          closeModal();
          toast('Account updated');
          await onSaved();
        },
      },
    ),
  });
}

/** Issues the temporary password and shows it once, in place of the
 * confirmation that asked for it. */
async function issuePassword(account) {
  const result = await api.platformUserPassword(account.id);
  closeModal();
  const signIn = result.email || result.phone || result.code;
  const message = [
    `Hi ${account.first_name}, here is a temporary password for your GymVym account.`,
    '',
    `Sign in with: ${signIn}`,
    `Temporary password: ${result.password}`,
    '',
    'The app will ask you to choose your own password straight away.',
  ].join('\n');
  openModal({
    title: `Temporary password for ${account.name}`,
    subtitle: 'Shown once. Every device was signed out.',
    body: h(
      'div',
      { class: 'op-stack' },
      h(
        'div',
        { class: 'shp-password' },
        h('div', {}, h('div', { class: 'muted' }, signIn), h('code', {}, result.password)),
        h('button', { class: 'btn sm', type: 'button', onclick: () => copyText(result.password, 'Password') }, renderIcon('copy', { size: 14 }), 'Copy'),
      ),
      h('p', { class: 'sub' }, 'Send it over a channel you already trust. They choose their own password the first time they sign in.'),
    ),
    footer: [
      h('button', { class: 'btn ghost', onclick: closeModal }, 'Close'),
      h('button', { class: 'btn primary', onclick: () => copyText(message, 'Message') }, renderIcon('copy', { size: 15 }), 'Copy message'),
    ],
  });
}

/** Its own dialog rather than confirmDialog, which closes the top modal once
 * its action returns — that would be the password, before anyone saw it. */
function openPasswordConfirm(account, onDone) {
  const issue = h('button', { class: 'btn primary' }, 'Issue password');
  issue.onclick = async () => {
    issue.disabled = true;
    try {
      await issuePassword(account);
      await onDone();
    } catch (err) {
      toast(err.message || 'Could not issue a password', 'error');
      issue.disabled = false;
    }
  };
  openModal({
    title: `Issue a temporary password for ${account.name}?`,
    body: h('p', { class: 'sub' }, 'Their current password stops working and every device is signed out. You get a password to pass on.'),
    footer: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), issue],
  });
}

function openSignOutConfirm(account, onDone) {
  confirmDialog({
    title: `Sign ${account.name} out everywhere?`,
    message: 'Every phone and browser they use is signed out. Their password keeps working.',
    confirmLabel: 'Sign out everywhere',
    onConfirm: async () => {
      const result = await api.platformSignOutUser(account.id);
      toast(`Signed out of ${plural(result.signed_out, 'device')}`);
      await onDone();
    },
  });
}

function openBlockModal(account, onDone) {
  const reason = h('textarea', { rows: 3, maxlength: 300, placeholder: 'For your records — they are not shown this' });
  const block = h('button', { class: 'btn danger' }, 'Block account');
  block.onclick = async () => {
    block.disabled = true;
    try {
      const result = await api.platformBlockUser(account.id, { blocked: true, reason: reason.value.trim() });
      closeModal();
      toast(`Account blocked · signed out of ${plural(result.signed_out, 'device')}`);
      await onDone();
    } catch (err) {
      toast(err.message || 'Could not block this account', 'error');
      block.disabled = false;
    }
  };
  openModal({
    title: `Block ${account.name}?`,
    body: h(
      'div',
      { class: 'op-stack' },
      h(
        'p',
        { class: 'sub' },
        'They are signed out of every device and cannot sign in until you unblock them. Gym logins linked to this account keep their gym’s screens but lose access to the account’s workouts and diet. Nothing is deleted.',
      ),
      h('label', { class: 'field full' }, h('span', {}, 'Reason (optional)'), reason),
    ),
    footer: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), block],
  });
}

function openUnblockConfirm(account, onDone) {
  confirmDialog({
    title: `Unblock ${account.name}?`,
    message: 'They can sign in again with their current password.',
    confirmLabel: 'Unblock',
    onConfirm: async () => {
      await api.platformBlockUser(account.id, { blocked: false });
      toast('Account unblocked');
      await onDone();
    },
  });
}

function openDisconnectConfirm(account, gym, onDone) {
  confirmDialog({
    title: `Disconnect ${gym.gym_name}?`,
    message: `${account.first_name}’s login at ${gym.gym_name} goes back to keeping its own history, and the gym drops off their account. Their workouts and diet logs stay on the account. Their membership at the gym is not touched.`,
    confirmLabel: 'Disconnect',
    danger: true,
    onConfirm: async () => {
      await api.platformDisconnectUserGym(account.id, gym.tenant_slug);
      toast(`Disconnected from ${gym.gym_name}`);
      await onDone();
    },
  });
}

function openDeleteModal(account, onDeleted) {
  const confirmInput = h('input', { class: 'input', placeholder: account.code, autocomplete: 'off', 'aria-label': `Type ${account.code} to confirm` });
  const remove = h('button', { class: 'btn danger', disabled: true }, 'Delete permanently');
  confirmInput.addEventListener('input', () => {
    remove.disabled = confirmInput.value.trim().toUpperCase() !== account.code.toUpperCase();
  });
  remove.onclick = async () => {
    remove.disabled = true;
    try {
      await api.platformDeleteUser(account.id, { confirm_code: confirmInput.value.trim() });
      closeModal();
      toast('Account deleted');
      await onDeleted();
    } catch (err) {
      toast(err.message || 'Could not delete this account', 'error');
      remove.disabled = false;
    }
  };
  openModal({
    title: `Delete ${account.name}’s account?`,
    body: h(
      'div',
      { class: 'op-stack' },
      h(
        'p',
        { class: 'sub' },
        'Deletes their workouts, diet and weight logs, coach chats, photos and devices, the same as Delete account in the app. Gyms they were linked to keep their own member, now unlinked. Store payments stay, anonymised, for the accounts. This cannot be undone.',
      ),
      h('label', { class: 'field full' }, h('span', {}, `Type ${account.code} to confirm`), confirmInput),
    ),
    footer: [h('button', { class: 'btn ghost', onclick: closeModal }, 'Cancel'), remove],
  });
}

/* ── Detail ────────────────────────────────────────────────────────────── */

function accessLabel(access) {
  if (!access.source) return h('span', { class: 'badge grey' }, 'No access');
  const label = ACCESS_LABEL[access.source] ?? access.source;
  return access.valid_until ? `${label} until ${date(access.valid_until)}` : label;
}

function deviceName(device) {
  if (device.device_name) return device.device_name;
  const ua = device.user_agent || '';
  if (/android/i.test(ua)) return 'Android';
  if (/iphone|ipad/i.test(ua)) return 'iPhone';
  if (/windows/i.test(ua)) return 'Windows browser';
  if (/mac os/i.test(ua)) return 'Mac browser';
  return ua ? 'Browser' : 'Unknown device';
}

async function drawDetail(id, bodyNode, onChanged) {
  let data;
  try {
    data = await api.platformUser(id);
  } catch (err) {
    clear(bodyNode).append(h('div', { class: 'empty' }, err.message || 'Could not load this account'));
    return;
  }
  const { account, access, activity, gyms, trials, devices } = data;

  // The header follows an edit to the name or contact details.
  const head = bodyNode.closest('.modal')?.querySelector('.modal-head-text');
  if (head) {
    head.querySelector('h2').textContent = account.name;
    head.querySelector('p').textContent = [account.code, account.email, account.phone].filter(Boolean).join(' · ');
  }

  // Actions open on top of this view; once one is done the view redraws in
  // place and the list behind it catches up.
  const redraw = async () => {
    await drawDetail(id, bodyNode, onChanged);
    await onChanged();
  };
  const deleted = async () => {
    closeModal();
    await onChanged();
  };
  const action = (icon, text, open, { disabled = false } = {}) =>
    h('button', { class: 'btn sm', type: 'button', disabled, onclick: open }, renderIcon(icon, { size: 15 }), text);

  clear(bodyNode).append(
    h(
      'div',
      { class: 'op-detail-actions' },
      action('edit', 'Edit details', () => openEditModal(account, redraw)),
      action('key', 'Temporary password', () => openPasswordConfirm(account, redraw)),
      action('logout', 'Sign out everywhere', () => openSignOutConfirm(account, redraw), { disabled: !devices.length }),
      account.blocked
        ? action('unlock', 'Unblock', () => openUnblockConfirm(account, redraw))
        : action('ban', 'Block', () => openBlockModal(account, redraw)),
    ),

    account.blocked
      ? h(
        'div',
        { class: 'op-callout is-red' },
        renderIcon('ban', { size: 17 }),
        h(
          'div',
          {},
          h('strong', {}, `Blocked ${date(account.blocked_at)}`),
          account.blocked_reason ? h('div', { class: 'muted' }, account.blocked_reason) : null,
        ),
      )
      : null,

    h(
      'div',
      { class: 'grid cols-2' },
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, cardTitle('idCard', 'Account', 'blue')),
        h(
          'dl',
          { class: 'kv' },
          ...kv('Account number', h('span', { class: 'us-code' }, account.code)),
          ...kv('Email', account.email),
          ...kv('Phone', account.phone),
          ...kv('Joined', date(account.created_at)),
          ...kv('Last active', ago(account.last_active_at)),
          ...kv('Last sign-in', account.last_sign_in_at ? date(account.last_sign_in_at, { withTime: true }) : 'Never'),
          ...kv(
            'Password',
            !account.has_password
              ? h('span', { class: 'badge amber' }, 'Not set')
              : account.password_temporary
                ? h('span', { class: 'badge amber' }, 'Temporary')
                : `Set ${date(account.password_set_at)}`,
          ),
          ...kv('Diet & Workout', accessLabel(access)),
          ...kv('Timezone', account.timezone || h('span', { class: 'muted' }, 'Not set')),
        ),
      ),

      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, cardTitle('activity', 'Activity', 'green')),
        h(
          'dl',
          { class: 'kv' },
          ...kv('Workouts', h('span', { class: 'us-num' }, activity.workouts)),
          ...kv('Last workout', activity.last_workout_on ? date(activity.last_workout_on) : 'None yet'),
          ...kv('Diet days', h('span', { class: 'us-num' }, activity.diet_days)),
          ...kv('Weigh-ins', h('span', { class: 'us-num' }, activity.weigh_ins)),
          ...kv('Coach chats', h('span', { class: 'us-num' }, activity.coach_chats)),
        ),
      ),

      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, cardTitle('building', `Gyms (${gyms.length})`, 'purple')),
        table(
          [
            {
              label: 'Gym',
              render: (g) =>
                h(
                  'div',
                  {},
                  h('div', {}, g.gym_name),
                  h('div', { class: 'muted us-sub' }, `/g/${g.tenant_slug} · linked ${date(g.linked_at)}`),
                ),
            },
            {
              label: 'Status',
              render: (g) => h('span', { class: `badge ${g.gym_status === 'active' ? 'green' : g.gym_status === 'trial' ? 'blue' : 'grey'}` }, g.gym_status),
            },
            {
              label: '',
              align: 'right',
              render: (g) =>
                h('button', { class: 'btn sm ghost', type: 'button', onclick: () => openDisconnectConfirm(account, g, redraw) }, 'Disconnect'),
            },
          ],
          gyms,
          { empty: 'Not linked to any gym' },
        ),
      ),

      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-head' }, cardTitle('smartphone', `Signed-in devices (${devices.length})`, 'amber')),
        table(
          [
            { label: 'Device', render: (d) => deviceName(d) },
            { label: 'Signed in', render: (d) => h('span', { class: 'muted op-nowrap' }, date(d.created_at)) },
            { label: 'Last seen', align: 'right', render: (d) => h('span', { class: 'op-nowrap' }, ago(d.last_seen_at)) },
          ],
          devices,
          { empty: 'Not signed in anywhere' },
        ),
      ),

      // Only once they have booked one: most accounts never will.
      trials.length
        ? h(
          'div',
          { class: 'card' },
          h('div', { class: 'card-head' }, cardTitle('ticket', 'Trial passes', 'blue')),
          table(
            [
              { label: 'Gym', render: (t) => t.gym_name || t.tenant_slug },
              { label: 'Code', render: (t) => h('span', { class: 'us-code' }, t.code) },
              { label: 'Valid', align: 'right', render: (t) => h('span', { class: 'op-nowrap' }, `${date(t.valid_from)} – ${date(t.valid_until)}`) },
            ],
            trials,
          ),
        )
        : null,
    ),

    h(
      'div',
      { class: 'op-danger' },
      h(
        'div',
        {},
        h('div', { class: 'op-danger-title' }, 'Delete this account'),
        h('div', { class: 'muted' }, 'Removes their history and frees their email and phone. Linked gyms keep their own member.'),
      ),
      h(
        'button',
        { class: 'btn sm danger', type: 'button', onclick: () => openDeleteModal(account, deleted) },
        renderIcon('trash', { size: 15 }),
        'Delete account',
      ),
    ),
  );
}

/** Opens one account on top of the list. `row` is its list row, for the
 * header while the full record loads. */
function openDetail(row, onChanged) {
  const bodyNode = h('div', {}, h('div', { class: 'empty' }, 'Loading…'));
  openModal({
    title: row.name,
    subtitle: [row.code, row.email, row.phone].filter(Boolean).join(' · '),
    icon: 'user',
    className: 'op-detail',
    body: bodyNode,
    wide: true,
  });
  drawDetail(row.id, bodyNode, onChanged);
}

/* ── The list ──────────────────────────────────────────────────────────── */

export function renderUsersSection({ onExpired } = {}) {
  const countNode = h('span', { class: 'badge grey' });
  const tabs = h('div', { class: 'filter-tabs op-status-tabs', role: 'tablist', 'aria-label': 'Filter accounts' });
  const tableNode = h('div', {}, h('div', { class: 'empty' }, 'Loading accounts…'));
  const pager = h('div', { class: 'pagination us-pager' });
  let overview = null;
  let requestId = 0;

  const columns = [
    {
      label: 'Account',
      render: (row) =>
        h(
          'div',
          { class: 'op-gym-text' },
          h('div', { class: 'op-gym-name' }, row.name, row.blocked ? h('span', { class: 'badge red us-flag' }, 'Blocked') : null),
          h('div', { class: 'op-gym-meta' }, h('span', { class: 'us-code' }, row.code), row.email ? h('span', {}, row.email) : null),
        ),
    },
    { label: 'Phone', render: (row) => h('span', { class: 'op-nowrap' }, row.phone || '—') },
    {
      label: 'Gyms',
      align: 'right',
      render: (row) => (row.gyms ? row.gyms : h('span', { class: 'muted' }, '—')),
    },
    { label: 'Workouts', align: 'right', render: (row) => row.workouts },
    { label: 'Last active', render: (row) => h('span', { class: 'op-nowrap' }, ago(row.last_active_at)) },
    { label: 'Joined', render: (row) => h('span', { class: 'muted op-nowrap' }, date(row.created_at)) },
    { label: '', align: 'right', render: () => renderIcon('chevronRight', { size: 16, class: 'op-row-chevron' }) },
  ];

  const drawTabs = () => {
    clear(tabs).append(
      ...FILTERS.map(([value, text, key]) =>
        h(
          'button',
          {
            class: `filter-tab${state.filter === value ? ' active' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': String(state.filter === value),
            onclick: () => {
              state.filter = value;
              state.offset = 0;
              load();
            },
          },
          text,
          overview ? h('span', { class: 'op-tab-count' }, overview[key]) : null,
        ),
      ),
    );
  };

  async function load() {
    const mine = ++requestId;
    drawTabs();
    let data;
    try {
      data = await api.platformUsers({ q: state.q, filter: state.filter, sort: state.sort, offset: state.offset || undefined });
    } catch (err) {
      if ((err.status === 401 || err.status === 403) && onExpired) return onExpired();
      clear(tableNode).append(h('div', { class: 'empty' }, err.message || 'Could not load the accounts'));
      return;
    }
    // A slower, older search must not overwrite a newer one.
    if (mine !== requestId) return;
    overview = data.overview;
    drawTabs();

    countNode.textContent = String(data.total);
    const filtered = state.q || state.filter !== 'all';
    clear(tableNode).append(
      table(columns, data.items, {
        onRowClick: (row) => openDetail(row, load),
        empty: filtered ? 'No account matches those filters' : 'Nobody has made a GymVym account yet',
      }),
    );

    const from = data.total ? data.offset + 1 : 0;
    const to = data.offset + data.items.length;
    const page = (offset) => () => {
      state.offset = Math.max(0, offset);
      load();
    };
    clear(pager);
    pager.hidden = data.total <= data.page_size;
    pager.append(
      h('span', { class: 'muted' }, `${from}–${to} of ${data.total}`),
      h('button', { class: 'btn sm', type: 'button', disabled: data.offset === 0, onclick: page(data.offset - data.page_size) }, renderIcon('chevronLeft', { size: 15 }), 'Previous'),
      h('button', { class: 'btn sm', type: 'button', disabled: to >= data.total, onclick: page(data.offset + data.page_size) }, 'Next', renderIcon('chevronRight', { size: 15 })),
    );
  }

  const search = h('input', {
    class: 'search',
    type: 'search',
    value: state.q,
    placeholder: 'Search name, email, phone or account number…',
    'aria-label': 'Search accounts',
  });
  let debounce;
  search.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      state.q = search.value.trim();
      state.offset = 0;
      load();
    }, 250);
  });

  const sortSelect = h(
    'select',
    {
      'aria-label': 'Sort',
      onchange: (e) => {
        state.sort = e.target.value;
        state.offset = 0;
        load();
      },
    },
    ...SORTS.map(([value, text]) => h('option', { value, selected: state.sort === value }, text)),
  );

  load();

  return h(
    'div',
    { class: 'op-stack' },
    h(
      'div',
      { class: 'card op-table-card' },
      h('div', { class: 'op-table-head' }, cardTitle('users', 'GymVym accounts', 'blue'), countNode, h('div', { class: 'spacer' }), tabs),
      h('div', { class: 'op-table-tools' }, search, sortSelect),
      tableNode,
      pager,
    ),
  );
}
