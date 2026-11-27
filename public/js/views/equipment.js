import { api, session } from '../api.js';
import {
  buildForm,
  clear,
  closeModal,
  confirmDialog,
  date,
  emptyState,
  h,
  money,
  openModal,
  renderIcon,
  statusBadge,
  table,
  toast,
  today,
} from '../ui.js';

/* ── Add / edit ───────────────────────────────────────────────────────── */

function openEquipmentForm({ item, onSaved }) {
  const editing = Boolean(item);
  const form = buildForm(
    [
      { name: 'name', label: 'Name', required: true, value: item?.name },
      { name: 'category', label: 'Category', value: item?.category, placeholder: 'Cardio, Machines, Free Weights…' },
      { name: 'serial_no', label: 'Serial number', value: item?.serial_no },
      { name: 'quantity', label: 'Quantity (stations)', type: 'number', min: 1, value: item?.quantity ?? 1 },
      { name: 'purchased_on', label: 'Purchased on', type: 'date', value: item?.purchased_on },
      { name: 'cost', label: 'Cost', type: 'number', min: 0, step: '0.01', value: item?.cost },
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        value: item?.status || 'operational',
        options: [
          { value: 'operational', label: 'Operational' },
          { value: 'maintenance', label: 'In maintenance' },
          { value: 'retired', label: 'Retired' },
        ],
      },
      { name: 'last_service_on', label: 'Last serviced', type: 'date', value: item?.last_service_on },
      { name: 'next_service_on', label: 'Next service due', type: 'date', value: item?.next_service_on },
      {
        name: 'exercises',
        label: 'Exercises done on it',
        type: 'textarea',
        full: true,
        value: (item?.exercises ?? []).join(', '),
        placeholder: 'Barbell Bench Press, Close-Grip Bench Press',
        hint: 'Comma-separated. This is what the QR sticker shows members, and what ties logged sets to this kit in Floor demand. Left empty, it’s guessed from the name.',
      },
      { name: 'notes', label: 'Notes', type: 'textarea', full: true, value: item?.notes },
    ],
    {
      submitLabel: editing ? 'Save' : 'Add equipment',
      onSubmit: async (values) => {
        if (editing) await api.updateEquipment(item.id, values);
        else await api.createEquipment(values);
        closeModal();
        toast(editing ? 'Equipment updated' : 'Equipment added');
        await onSaved?.();
      },
    },
  );

  // Suggestions under the exercise box, from the name as typed.
  const box = form.querySelector('textarea[name="exercises"]');
  const nameInput = form.querySelector('input[name="name"]');
  const chips = h('div', { class: 'eq-suggest' });
  const current = () => box.value.split(',').map((s) => s.trim()).filter(Boolean);
  async function refreshSuggestions() {
    const name = nameInput.value.trim();
    if (name.length < 3) return clear(chips);
    try {
      const { suggested } = await api.equipmentExerciseOptions({ name });
      const have = new Set(current().map((s) => s.toLowerCase()));
      const fresh = suggested.filter((s) => !have.has(s.toLowerCase()));
      clear(chips).append(
        ...(fresh.length
          ? [
              h('span', { class: 'muted' }, 'Suggested:'),
              ...fresh.slice(0, 12).map((s) =>
                h('button', { type: 'button', class: 'eq-chip', onclick: (e) => { box.value = [...current(), s].join(', '); e.currentTarget.remove(); } }, renderIcon('plus', { size: 12 }), s),
              ),
            ]
          : []),
      );
    } catch {
      /* suggestions are a nicety */
    }
  }
  let timer;
  nameInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(refreshSuggestions, 300);
  });
  box.after(chips);
  refreshSuggestions();

  openModal({ title: editing ? `Edit ${item.name}` : 'Add equipment', wide: true, body: form });
}

/* ── QR stickers ──────────────────────────────────────────────────────── */

async function printStickers(ids) {
  let sheet;
  try {
    sheet = await api.equipmentStickers(ids);
  } catch (err) {
    return toast(err.message || 'Could not make the stickers', 'error');
  }
  if (!sheet.items.length) return toast('Add equipment first', 'error');
  const root = document.getElementById('print-root');
  if (!root) return undefined;

  // One sticker per station: three benches get three stickers.
  const stickers = sheet.items.flatMap((item) => Array.from({ length: Math.min(item.quantity || 1, 20) }, () => item));
  clear(root).append(
    ...stickers.map((item) =>
      h(
        'div',
        { class: 'eq-sticker' },
        h(
          'div',
          { class: 'eq-sticker-head' },
          sheet.logo_url ? h('img', { src: sheet.logo_url, alt: '' }) : null,
          h('span', {}, sheet.gym_name),
        ),
        h('div', { class: 'eq-sticker-qr', html: item.svg }),
        h('div', { class: 'eq-sticker-name' }, item.name),
        h('div', { class: 'eq-sticker-hint' }, 'Scan for the form demo, your last sets & PR — or to report a problem'),
        h('div', { class: 'eq-sticker-code' }, item.code),
      ),
    ),
  );
  document.body.classList.add('printing');
  const cleanup = () => {
    document.body.classList.remove('printing');
    clear(root);
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  requestAnimationFrame(() => {
    window.print();
    setTimeout(cleanup, 1000);
  });
  return undefined;
}

/* ── The page ─────────────────────────────────────────────────────────── */

export async function renderEquipment({ setActions, reload, params = [] }) {
  const state = { tab: params[0] === 'issues' ? 'issues' : params[0] === 'floor' ? 'floor' : 'inventory' };
  const { items, open_issues: openIssues } = await api.equipment({});

  setActions(
    h('button', { class: 'btn', onclick: () => printStickers([]) }, renderIcon('qrCode', { size: 16 }), 'Print QR stickers'),
    session.managesBilling
      ? h('button', { class: 'btn primary', onclick: () => openEquipmentForm({ onSaved: reload }) }, renderIcon('plus', { size: 16 }), 'Add equipment')
      : null,
  );

  const body = h('div', { class: 'grid', style: 'gap:16px' });
  const tabs = h(
    'div',
    { class: 'bill-tabs', role: 'tablist' },
    ...[
      ['inventory', 'Inventory', 'equipment'],
      ['issues', openIssues ? `Reported issues (${openIssues})` : 'Reported issues', 'alert'],
      ['floor', 'Floor demand', 'barChart'],
    ].map(([key, label, icon]) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: `bill-tab${state.tab === key ? ' active' : ''}`,
          'aria-selected': String(state.tab === key),
          dataset: { tab: key },
          onclick: () => {
            state.tab = key;
            for (const button of tabs.children) {
              const active = button.dataset.tab === key;
              button.classList.toggle('active', active);
              button.setAttribute('aria-selected', String(active));
            }
            history.replaceState(null, '', `#/equipment${key === 'inventory' ? '' : `/${key}`}`);
            paint();
          },
        },
        renderIcon(icon, { size: 18 }),
        label,
      ),
    ),
  );

  async function paint() {
    clear(body).append(h('div', { class: 'muted', style: 'padding:24px' }, 'Loading…'));
    try {
      const node =
        state.tab === 'issues' ? await issuesView(reload) : state.tab === 'floor' ? await floorView(reload, items) : inventoryView(items, reload);
      clear(body).append(node);
    } catch (err) {
      clear(body).append(emptyState(err.message || 'Could not load this', { icon: 'alert' }));
    }
  }
  paint();

  return h('div', { class: 'grid', style: 'gap:16px' }, tabs, body);
}

function inventoryView(items, reload) {
  const counts = items.reduce(
    (acc, item) => {
      acc[item.status] = (acc[item.status] || 0) + 1;
      acc.value += (item.cost || 0) * item.quantity;
      acc.units += item.quantity;
      return acc;
    },
    { value: 0, units: 0 },
  );
  const dueSoon = items.filter((item) => item.next_service_on && item.next_service_on <= addDaysIso(today(), 30));

  return h(
    'div',
    { class: 'grid', style: 'gap:16px' },
    h(
      'div',
      { class: 'grid cols-4' },
      h('div', { class: 'card stat accent' }, h('div', { class: 'label' }, 'Units on the floor'), h('div', { class: 'value' }, counts.units), h('div', { class: 'hint' }, `${items.length} line items`)),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Asset value'), h('div', { class: 'value' }, money(counts.value, { compact: true }))),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'In maintenance'), h('div', { class: 'value', style: counts.maintenance ? 'color:var(--amber)' : '' }, counts.maintenance || 0)),
      h('div', { class: 'card stat' }, h('div', { class: 'label' }, 'Service due in 30 days'), h('div', { class: 'value' }, dueSoon.length)),
    ),
    h(
      'div',
      { class: 'card', style: 'padding:6px 6px 14px' },
      table(
        [
          {
            label: 'Equipment',
            render: (row) =>
              h(
                'div',
                {},
                h('div', { style: 'font-weight:600' }, row.name, row.open_issues ? h('span', { class: 'badge red', style: 'margin-left:8px' }, `${row.open_issues} reported`) : null),
                h('div', { class: 'muted', style: 'font-size:12px' }, row.exercises.length ? `${row.exercises.length} exercise${row.exercises.length === 1 ? '' : 's'} linked` : 'Exercises guessed from name', row.serial_no ? ` · ${row.serial_no}` : ''),
              ),
          },
          { label: 'Category', render: (row) => row.category || '—' },
          { label: 'Qty', align: 'right', render: (row) => row.quantity },
          { label: 'Cost', align: 'right', render: (row) => (row.cost ? money(row.cost) : '—') },
          { label: 'Purchased', render: (row) => (row.purchased_on ? date(row.purchased_on) : '—') },
          {
            label: 'Next service',
            render: (row) => {
              if (!row.next_service_on) return h('span', { class: 'muted' }, '—');
              const overdue = row.next_service_on < today();
              return h('span', { class: `badge ${overdue ? 'red' : 'blue'}` }, date(row.next_service_on));
            },
          },
          { label: 'Status', render: (row) => statusBadge(row.status) },
          {
            label: '',
            render: (row) =>
              h(
                'div',
                { class: 'row', style: 'gap:6px' },
                h('button', { class: 'btn sm', title: 'Print this machine’s QR sticker', onclick: () => printStickers([row.id]) }, renderIcon('qrCode', { size: 14 }), 'QR'),
                session.managesBilling ? h('button', { class: 'btn sm', onclick: () => openEquipmentForm({ item: row, onSaved: reload }) }, 'Edit') : null,
                session.managesBilling
                  ? row.status === 'maintenance'
                    ? h(
                        'button',
                        {
                          class: 'btn sm',
                          onclick: async () => {
                            await api.updateEquipment(row.id, { status: 'operational', last_service_on: today(), next_service_on: addDaysIso(today(), 180) });
                            toast(`${row.name} marked serviced`);
                            await reload();
                          },
                        },
                        'Mark serviced',
                      )
                    : h(
                        'button',
                        {
                          class: 'btn sm',
                          onclick: async () => {
                            await api.updateEquipment(row.id, { status: 'maintenance' });
                            toast(`${row.name} sent to maintenance`);
                            await reload();
                          },
                        },
                        'Maintenance',
                      )
                  : null,
                session.managesBilling
                  ? h(
                      'button',
                      {
                        class: 'btn sm danger',
                        onclick: () =>
                          confirmDialog({
                            title: `Delete ${row.name}?`,
                            message: 'This removes the equipment record, its stickers stop working, and its reports go with it.',
                            confirmLabel: 'Delete',
                            danger: true,
                            onConfirm: async () => {
                              await api.deleteEquipment(row.id);
                              toast('Equipment deleted');
                              await reload();
                            },
                          }),
                      },
                      'Delete',
                    )
                  : null,
              ),
          },
        ],
        items,
        { empty: 'No equipment recorded yet' },
      ),
    ),
  );
}

/* ── Reported issues ──────────────────────────────────────────────────── */

const ISSUE_TONE = { open: 'red', in_progress: 'amber', resolved: 'green' };
const ISSUE_LABEL = { open: 'Open', in_progress: 'Being fixed', resolved: 'Resolved' };

async function issuesView(reload) {
  let filter = 'open';
  const wrap = h('div', { class: 'grid', style: 'gap:12px' });

  async function draw() {
    const { items } = await api.equipmentIssues({ status: filter });
    const filterBar = h(
      'div',
      { class: 'row', style: 'gap:8px' },
      ...[['open', 'Open'], ['resolved', 'Resolved'], ['all', 'All']].map(([key, label]) =>
        h('button', { class: `btn sm${filter === key ? ' primary' : ''}`, onclick: () => { filter = key; draw(); } }, label),
      ),
    );
    const update = async (issue, patch, message) => {
      try {
        await api.updateEquipmentIssue(issue.id, patch);
        toast(message);
        if (patch.equipment_status) await reload();
        else await draw();
      } catch (err) {
        toast(err.message || 'Could not update', 'error');
      }
    };
    clear(wrap).append(
      filterBar,
      items.length
        ? h(
            'div',
            { class: 'eq-issues' },
            ...items.map((issue) =>
              h(
                'div',
                { class: 'card eq-issue' },
                issue.photo_url
                  ? h('a', { href: issue.photo_url, target: '_blank', rel: 'noopener', class: 'eq-issue-photo' }, h('img', { src: issue.photo_url, alt: `Photo of ${issue.equipment_name}`, loading: 'lazy' }))
                  : h('div', { class: 'eq-issue-photo is-empty' }, renderIcon('wrench', { size: 26 })),
                h(
                  'div',
                  { class: 'eq-issue-main' },
                  h(
                    'div',
                    { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
                    h('strong', {}, issue.equipment_name),
                    h('span', { class: `badge ${ISSUE_TONE[issue.status]}` }, ISSUE_LABEL[issue.status]),
                    issue.equipment_status === 'maintenance' ? h('span', { class: 'badge amber' }, 'Out of service') : null,
                  ),
                  h('div', { style: 'font-weight:500' }, issue.kind_label),
                  issue.note ? h('div', { class: 'eq-issue-note' }, `“${issue.note}”`) : null,
                  h(
                    'div',
                    { class: 'muted', style: 'font-size:12px' },
                    `${issue.member_first_name ? `${issue.member_first_name} ${issue.member_last_name || ''}`.trim() + (issue.member_code ? ` (${issue.member_code})` : '') : issue.reported_by_name || 'Staff'} · ${date(issue.created_at, { withTime: true })}`,
                    issue.resolved_at ? ` · resolved ${date(issue.resolved_at)}${issue.resolved_by_name ? ` by ${issue.resolved_by_name}` : ''}` : '',
                  ),
                  issue.status === 'resolved'
                    ? h('div', { class: 'row', style: 'gap:6px' }, h('button', { class: 'btn sm', onclick: () => update(issue, { status: 'open' }, 'Reopened') }, 'Reopen'))
                    : h(
                        'div',
                        { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
                        issue.equipment_status !== 'maintenance'
                          ? h('button', { class: 'btn sm', onclick: () => update(issue, { status: 'in_progress', equipment_status: 'maintenance' }, `${issue.equipment_name} taken out of service`) }, renderIcon('ban', { size: 14 }), 'Take out of service')
                          : null,
                        issue.status === 'open' ? h('button', { class: 'btn sm', onclick: () => update(issue, { status: 'in_progress' }, 'Marked as being fixed') }, 'Being fixed') : null,
                        h(
                          'button',
                          {
                            class: 'btn sm primary',
                            onclick: () =>
                              update(
                                issue,
                                { status: 'resolved', ...(issue.equipment_status === 'maintenance' ? { equipment_status: 'operational' } : {}) },
                                issue.equipment_status === 'maintenance' ? `Fixed — ${issue.equipment_name} is back in service` : 'Resolved',
                              ),
                          },
                          renderIcon('check', { size: 14 }),
                          'Fixed',
                        ),
                      ),
                ),
              ),
            ),
          )
        : emptyState(filter === 'open' ? 'Nothing reported. When a member scans a machine’s sticker and reports a problem, it lands here and on everyone’s bell.' : 'No reports here', { icon: 'checkCircle', title: filter === 'open' ? 'All machines OK' : undefined }),
    );
  }
  await draw();
  return wrap;
}

/* ── Floor demand ─────────────────────────────────────────────────────── */

const VERDICT = {
  bottleneck: ['red', 'Bottleneck'],
  busy: ['amber', 'Busy'],
  healthy: ['green', 'Healthy'],
  underused: ['blue', 'Underused'],
  idle: ['grey', 'Unused'],
  unlinked: ['grey', 'Not linked'],
  out_of_service: ['amber', 'Out of service'],
};
const pct = (u) => `${Math.round(u * 100)}%`;
const hourLabel = (h24) => `${h24 % 12 === 0 ? 12 : h24 % 12}${h24 < 12 ? 'a' : 'p'}`;

/** Sequential, one hue: the brand colour, stronger with demand. Past 100%
 * (members queueing) it stays at full strength; the badge says "Bottleneck". */
function heatColor(u) {
  if (u <= 0) return 'transparent';
  const strength = Math.round(12 + Math.min(u, 1) * 80);
  return `color-mix(in srgb, var(--brand) ${strength}%, var(--surface, var(--bg)))`;
}

async function floorView(reload, items) {
  const prefs = { days: 28, scale: true };
  const wrap = h('div', { class: 'grid', style: 'gap:16px' });

  async function draw() {
    const report = await api.equipmentUtilization({ days: prefs.days, scale: prefs.scale ? undefined : 'false' });
    const { coverage, window: win } = report;
    const machines = [...report.machines].sort((a, b) => b.peak.utilization - a.peak.utilization || b.sets - a.sets);

    const controls = h(
      'div',
      { class: 'row', style: 'gap:12px;flex-wrap:wrap;align-items:center' },
      h(
        'select',
        { onchange: (e) => { prefs.days = Number(e.target.value); draw(); }, 'aria-label': 'Period', style: 'width:auto' },
        ...[14, 28, 60, 90].map((d) => h('option', { value: d, selected: d === prefs.days }, `Last ${d} days`)),
      ),
      h(
        'label',
        { class: 'row', style: 'gap:6px;font-size:14px' },
        h('input', { type: 'checkbox', checked: prefs.scale, onchange: (e) => { prefs.scale = e.target.checked; draw(); } }),
        'Scale up to everyone who checked in',
      ),
    );

    const coverageNote = h(
      'div',
      { class: 'muted', style: 'font-size:13px' },
      coverage.logging_members
        ? `From ${coverage.sets_placed.toLocaleString()} logged sets by ${coverage.logging_members} of ${coverage.visiting_members} members who came in (${pct(coverage.share)}) over ${win.open_days} open days.` +
            (coverage.scaled ? ` Demand is scaled ×${coverage.scale_factor} to stand for everyone on the floor — an estimate, not a head count.` : '')
        : 'No workouts logged in this period yet. Demand comes from the sets members log in the app.',
    );

    const insights = report.insights.length
      ? h(
          'div',
          { class: 'eq-insights' },
          ...report.insights.map((tip) =>
            h(
              'div',
              { class: `card eq-insight tone-${tip.tone}` },
              h('div', { class: 'eq-insight-title' }, tip.title),
              h('div', { class: 'eq-insight-body' }, tip.body),
            ),
          ),
        )
      : null;

    // Hours the gym actually sees traffic in, 5 AM–11 PM at the least.
    const used = machines.flatMap((m) => m.hourly.map((u, hour) => (u > 0 ? hour : null))).filter((x) => x !== null);
    const from = Math.min(5, ...used);
    const to = Math.max(22, ...used);
    const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i);

    const heat = machines.length
      ? h(
          'div',
          { class: 'card eq-heat-card' },
          h('div', { class: 'eq-heat-title' }, 'Demand by hour', h('span', { class: 'muted' }, ' — share of each machine’s stations in use, averaged over open days')),
          h(
            'div',
            { class: 'eq-heat-scroll' },
            h(
              'table',
              { class: 'eq-heat' },
              h('thead', {}, h('tr', {}, h('th', {}, ''), ...hours.map((hr) => h('th', {}, hourLabel(hr))))),
              h(
                'tbody',
                {},
                ...machines.map((m) =>
                  h(
                    'tr',
                    {},
                    h('th', { scope: 'row' }, h('span', {}, m.name), m.quantity > 1 ? h('span', { class: 'muted' }, ` ×${m.quantity}`) : null),
                    ...hours.map((hr) => {
                      const u = m.hourly[hr];
                      return h(
                        'td',
                        { title: `${m.name} · ${hourLabel(hr)} · ${pct(u)} of stations in use`, style: `background:${heatColor(u)}`, class: u >= report.thresholds.bottleneck ? 'is-hot' : '' },
                        u >= 0.5 ? pct(u) : '',
                      );
                    }),
                  ),
                ),
              ),
            ),
          ),
          h(
            'div',
            { class: 'eq-heat-legend' },
            h('span', {}, '0%'),
            ...[0.1, 0.3, 0.5, 0.7, 1].map((u) => h('i', { style: `background:${heatColor(u)}` })),
            h('span', {}, '100%+'),
          ),
        )
      : emptyState('Add equipment to see how busy it is.', { icon: 'equipment' });

    const rows = machines.length
      ? h(
          'div',
          { class: 'card', style: 'padding:6px 6px 14px' },
          table(
            [
              {
                label: 'Equipment',
                render: (m) =>
                  h(
                    'div',
                    {},
                    h('div', { style: 'font-weight:600' }, m.name),
                    h('div', { class: 'muted', style: 'font-size:12px', title: m.exercises.join(', ') }, m.exercises.length ? `${m.auto_matched ? 'Guessed: ' : ''}${m.exercises.slice(0, 3).join(', ')}${m.exercises.length > 3 ? ` +${m.exercises.length - 3}` : ''}` : 'No exercises linked'),
                  ),
              },
              { label: 'Units', align: 'right', render: (m) => m.quantity },
              { label: 'Busiest', render: (m) => (m.sets ? m.peak.label : '—') },
              {
                label: 'Peak demand',
                render: (m) =>
                  h(
                    'div',
                    { class: 'eq-bar', title: m.worst_slot ? `Worst single hour: ${m.worst_slot.label}, ${pct(m.worst_slot.utilization)}` : '' },
                    h('i', { style: `width:${Math.min(m.peak.utilization, 1) * 100}%` }),
                    h('span', {}, pct(m.peak.utilization)),
                  ),
              },
              { label: 'Sets', align: 'right', render: (m) => m.sets.toLocaleString() },
              { label: 'Members', align: 'right', render: (m) => m.members },
              { label: 'Scans', align: 'right', render: (m) => m.scans },
              {
                label: 'Verdict',
                render: (m) => {
                  const [tone, label] = VERDICT[m.verdict];
                  return h('span', { class: `badge ${tone}` }, label, m.add_units ? ` · add ${m.add_units}` : '');
                },
              },
              {
                label: '',
                render: (m) =>
                  session.managesBilling
                    ? h('button', { class: 'btn sm', onclick: () => openEquipmentForm({ item: items.find((i) => i.id === m.id), onSaved: reload }) }, m.auto_matched ? 'Link exercises' : 'Edit')
                    : null,
              },
            ],
            machines,
          ),
        )
      : null;

    const unlinked = report.unlinked_exercises.length
      ? h(
          'div',
          { class: 'card', style: 'padding:16px' },
          h('div', { style: 'font-weight:600;margin-bottom:4px' }, 'Logged, but not on any equipment'),
          h('div', { class: 'muted', style: 'font-size:13px;margin-bottom:10px' }, 'Add these to the right machine’s “Exercises done on it” so their demand counts.'),
          h('div', { class: 'eq-suggest' }, ...report.unlinked_exercises.map((e) => h('span', { class: 'eq-chip is-static' }, `${e.name} · ${e.sets} sets`))),
        )
      : null;

    clear(wrap).append(controls, coverageNote, insights, heat, rows, unlinked);
  }
  await draw();
  return wrap;
}

function addDaysIso(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
}
