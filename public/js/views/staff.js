import { api, session } from '../api.js';
import { buildForm, closeModal, date, h, openModal, renderIcon, table, toast } from '../ui.js';

const ROLES = [
  { value: 'admin', label: 'Admin — full access' },
  { value: 'manager', label: 'Manager — billing and operations' },
  { value: 'trainer', label: 'Trainer — classes and members' },
  { value: 'staff', label: 'Front desk — check-ins and members' },
];

/**
 * The money permissions the owner hands out per account (src/auth.js). An
 * admin always holds both, so the fields only matter for the other roles.
 */
const PERMISSION_FIELDS = [
  {
    perm: 'finance',
    label: 'Revenue & collections',
    on: 'Can see: revenue, payments, reports, expenses',
    off: 'Hidden',
  },
  {
    perm: 'fees',
    label: 'Collect fees',
    on: 'Yes: record payments and sell memberships',
    off: 'No',
  },
];

/** What a new account of `role` starts with, mirroring the server's default. */
const roleDefault = (role) => role === 'admin' || role === 'manager';

function permissionValue(person, perm) {
  if (person?.permissions) return person.permissions[perm];
  return roleDefault(person?.role || 'staff');
}

/** "Full access" / "Revenue · Collects fees" / "No money access". */
function moneyAccess(row) {
  if (row.role === 'admin') return h('span', { class: 'badge green' }, 'Full access');
  const parts = [row.permissions?.finance ? 'Sees revenue' : null, row.permissions?.fees ? 'Collects fees' : null].filter(Boolean);
  return parts.length
    ? h('div', { class: 'row', style: 'gap:4px;flex-wrap:wrap' }, ...parts.map((text) => h('span', { class: 'badge blue' }, text)))
    : h('span', { class: 'badge grey' }, 'No money access');
}

function openStaffForm({ person, onSaved }) {
  const editing = Boolean(person);
  const form = buildForm(
    [
      { name: 'name', label: 'Name', required: true, value: person?.name },
      { name: 'email', label: 'Email', type: 'email', required: true, value: person?.email },
      { name: 'phone', label: 'Phone', value: person?.phone },
      { name: 'role', label: 'Role', type: 'select', value: person?.role || 'staff', options: ROLES },
      {
        name: 'password',
        label: editing ? 'New password' : 'Password',
        type: 'password',
        required: !editing,
        hint: editing ? 'Leave blank to keep the current password' : 'At least 8 characters',
      },
      editing
        ? {
            name: 'active',
            label: 'Account status',
            type: 'select',
            value: String(person.active),
            options: [
              { value: '1', label: 'Active' },
              { value: '0', label: 'Disabled' },
            ],
          }
        : null,
      ...PERMISSION_FIELDS.map((field, i) => ({
        name: `perm_${field.perm}`,
        label: field.label,
        type: 'select',
        value: permissionValue(person, field.perm) ? '1' : '0',
        options: [
          { value: '1', label: field.on },
          { value: '0', label: field.off },
        ],
        hint: i === 0 ? 'Admins always have full access. Changes apply the next time this person opens the app.' : null,
      })),
    ],
    {
      submitLabel: editing ? 'Save' : 'Create account',
      onSubmit: async (values) => {
        const payload = { ...values, permissions: {} };
        for (const { perm } of PERMISSION_FIELDS) {
          payload.permissions[perm] = payload[`perm_${perm}`] === '1';
          delete payload[`perm_${perm}`];
        }
        if (!payload.password) delete payload.password;
        if (editing) await api.updateStaff(person.id, payload);
        else await api.createStaff(payload);
        closeModal();
        toast(editing ? 'Staff account updated' : 'Staff account created');
        await onSaved?.();
      },
    },
  );

  // Picking a role on a new account presets the money fields to what that role
  // starts with (a manager both, a trainer or front desk neither); the owner
  // can still change them before saving. An existing account keeps its own.
  const roleSelect = form.querySelector('[name=role]');
  const permSelects = PERMISSION_FIELDS.map(({ perm }) => form.querySelector(`[name=perm_${perm}]`));
  const syncAdmin = () => {
    const admin = roleSelect.value === 'admin';
    for (const select of permSelects) {
      if (admin) select.value = '1';
      select.disabled = admin;
    }
  };
  roleSelect.addEventListener('change', () => {
    if (!editing) for (const select of permSelects) select.value = roleDefault(roleSelect.value) ? '1' : '0';
    syncAdmin();
  });
  syncAdmin();

  openModal({ title: editing ? `Edit ${person.name}` : 'Add a staff account', body: form });
}

export async function renderStaff({ setActions, reload }) {
  const [{ items }, { items: classes }] = await Promise.all([api.staff({}), api.classes({})]);
  const isAdmin = session.can('admin');

  if (isAdmin) {
    setActions(h('button', { class: 'btn primary', onclick: () => openStaffForm({ onSaved: reload }) }, renderIcon('plus', { size: 16 }), 'Add staff'));
  }

  const classesByTrainer = classes.reduce((acc, klass) => {
    if (klass.trainer_id) acc[klass.trainer_id] = (acc[klass.trainer_id] || 0) + 1;
    return acc;
  }, {});

  return h(
    'div',
    { class: 'grid', style: 'gap:16px' },
    h(
      'div',
      { class: 'card', style: 'padding:6px 6px 14px' },
      table(
        [
          { label: 'Name', render: (row) => h('div', {}, h('div', { style: 'font-weight:600' }, row.name), h('div', { class: 'muted', style: 'font-size:12px' }, row.email)) },
          { label: 'Role', render: (row) => h('span', { class: 'badge violet', style: 'text-transform:capitalize' }, row.role) },
          { label: 'Money access', render: moneyAccess },
          { label: 'Phone', render: (row) => row.phone || '—' },
          { label: 'Classes', align: 'right', render: (row) => classesByTrainer[row.id] || 0 },
          { label: 'Joined', render: (row) => date(row.created_at) },
          { label: 'Status', render: (row) => (row.active ? h('span', { class: 'badge green' }, 'Active') : h('span', { class: 'badge grey' }, 'Disabled')) },
          {
            label: '',
            render: (row) =>
              isAdmin ? h('button', { class: 'btn sm', onclick: () => openStaffForm({ person: row, onSaved: reload }) }, 'Edit') : null,
          },
        ],
        items,
        { empty: 'No staff accounts' },
      ),
    ),
    !isAdmin
      ? h('div', { class: 'card muted', style: 'font-size:13px' }, 'Only admins can add or edit staff accounts.')
      : null,
  );
}
