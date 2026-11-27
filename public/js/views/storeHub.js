import { api } from '../api.js';
import { barcodeInput, openProductScanner } from '../productScanner.js';
import { append, buildForm, clear, closeModal, confirmDialog, date, fullName, h, money, openModal, renderIcon, table, toast } from '../ui.js';

/** Replaces an element's children. ui.js's append, not the DOM's: the DOM's
 * would print a conditional child that came out null as the text "null". */
const fill = (el, ...children) => append(clear(el), children);

/**
 * Billing → Store & Commissions: what the gym earns beyond memberships, in
 * two kinds.
 *
 *  - Platform products (affiliate cut): the gym's commission on what its
 *    members bought from the platform's store, and on in-app Diet & Workout
 *    purchases. A statement, not something the gym edits.
 *  - Our gym products (direct sales): the gym's own shelf — tees, shakers,
 *    bars, drinks — with stock, and every rupee the gym's own.
 */

const CATEGORY_LABEL = {
  apparel: 'Apparel', accessories: 'Accessories', drinks: 'Drinks', snacks: 'Snacks', supplements: 'Supplements', other: 'Other',
};
const METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
  { value: 'bank', label: 'Bank transfer' },
  { value: 'online', label: 'Online' },
];
const COMMISSION_STATUS = {
  pending: ['amber', 'clock', 'Awaiting delivery'],
  approved: ['blue', 'wallet', 'Payable'],
  paid: ['green', 'checkCircle', 'Paid'],
  void: ['grey', 'xCircle', 'Cancelled'],
};

const iconBadge = (tone, icon, text) =>
  h('span', { class: `badge ${tone} bill-badge` }, renderIcon(icon, { size: 13, stroke: 2.4 }), text);

/* ── Our gym products: forms ──────────────────────────────────────────── */

/** `prefill`: a new product's starting values, from a scanned barcode. */
function openProductForm(product, onSaved, { prefill = null } = {}) {
  const isNew = !product;
  const p = product ?? { category: 'apparel', stock_quantity: 0, low_stock_at: 5, ...prefill };
  const form = buildForm(
    [
      { name: 'name', label: 'Product name', value: p.name ?? '', required: true, full: true, placeholder: 'Iron Works dry-fit tee' },
      { name: 'category', label: 'Category', type: 'select', value: p.category, options: Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label })) },
      { name: 'sku', label: 'SKU / size', value: p.sku ?? '', placeholder: 'TEE-BLK-M' },
      { name: 'barcode', label: 'Barcode', value: p.barcode ?? '', placeholder: 'Scan or type the pack’s code' },
      { name: 'price', label: 'Selling price', type: 'number', step: '0.01', min: 0, value: p.price ?? '', required: true },
      { name: 'cost_price', label: 'Cost price', type: 'number', step: '0.01', min: 0, value: p.cost_price ?? '', hint: 'Optional — for your own margin.' },
      isNew
        ? { name: 'stock_quantity', label: 'Opening stock', type: 'number', min: 0, step: '1', value: p.stock_quantity }
        : null,
      { name: 'low_stock_at', label: 'Warn when stock falls to', type: 'number', min: 0, step: '1', value: p.low_stock_at },
      { name: 'description', label: 'Description', type: 'textarea', value: p.description ?? '', full: true },
    ],
    {
      submitLabel: isNew ? 'Add product' : 'Save changes',
      onSubmit: async (values) => {
        const payload = {
          name: values.name,
          category: values.category,
          sku: values.sku.trim() || null,
          barcode: values.barcode.trim() || null,
          price: Number(values.price),
          cost_price: values.cost_price === '' ? null : Number(values.cost_price),
          low_stock_at: Number(values.low_stock_at || 0),
          description: values.description.trim() || null,
        };
        if (isNew) payload.stock_quantity = Number(values.stock_quantity || 0);
        if (isNew) await api.storeHub.createProduct(payload);
        else await api.storeHub.updateProduct(product.id, payload);
        closeModal();
        toast(isNew ? 'Product added' : 'Product saved');
        await onSaved();
      },
    },
  );
  // The barcode box gets its own scan button beside it.
  const code = form.querySelector('input[name="barcode"]');
  code.setAttribute('inputmode', 'numeric');
  const after = code.nextSibling;
  const holder = code.parentNode;
  holder.insertBefore(barcodeInput(code), after);
  openModal({ title: isNew ? 'Add a gym product' : `Edit · ${product.name}`, icon: 'bag', body: form });
}

/**
 * The desk scans a pack. One the gym already stocks offers what the desk
 * usually came to do — sell it, restock it — and a new one opens "Add a gym
 * product" with what is known about it, and its barcode, filled in.
 */
function scanGymProduct(products, onSaved) {
  openProductScanner({
    title: 'Scan a product',
    subtitle: 'Sell or restock what you stock, or add a new product from its barcode',
    resolve: (code) => api.storeHub.barcode(code),
    onDone: (res) => {
      const found = res.existing;
      if (!found) {
        const s = res.suggestion;
        toast(
          s
            ? `Filled in from ${res.source === 'catalogue' ? 'an existing listing' : 'Open Food Facts'} — check it and set your price`
            : res.lookup_error
              ? `${res.lookup_error} — add the details by hand`
              : `New barcode ${res.barcode} — add its details`,
        );
        openProductForm(null, onSaved, { prefill: { ...(s ?? {}), barcode: res.barcode } });
        return;
      }
      const listed = products.find((x) => x.id === found.id) ?? found;
      const go = (fn) => () => {
        closeModal();
        fn();
      };
      openModal({
        title: found.name,
        subtitle: found.active ? `${found.stock_quantity} in stock · ${money(found.price)}` : 'Retired — no longer on sale',
        icon: 'bag',
        body: h('p', { class: 'muted', style: 'margin:0' }, `Barcode ${res.barcode} is this product.`),
        footer: [
          h('button', { class: 'btn ghost', onclick: go(() => openProductForm(listed, onSaved)) }, 'Edit'),
          found.active ? h('button', { class: 'btn', onclick: go(() => openRestockForm(listed, onSaved)) }, renderIcon('package', { size: 15 }), 'Restock') : null,
          found.active && found.stock_quantity > 0
            ? h('button', { class: 'btn primary', onclick: go(() => openSaleForm(products, listed, onSaved)) }, renderIcon('cart', { size: 15 }), 'Sell')
            : null,
        ].filter(Boolean),
      });
    },
  });
}

function openRestockForm(product, onSaved, { suggested = 10 } = {}) {
  openModal({
    title: `Restock · ${product.name}`,
    subtitle: `${product.stock_quantity} on the shelf now`,
    icon: 'package',
    body: buildForm(
      [{ name: 'quantity', label: 'Units received', type: 'number', min: 1, step: '1', value: Math.max(1, suggested), required: true, full: true }],
      {
        submitLabel: 'Add to stock',
        onSubmit: async (values) => {
          const updated = await api.storeHub.restock(product.id, Number(values.quantity));
          closeModal();
          toast(`${product.name}: ${updated.stock_quantity} in stock`);
          await onSaved();
        },
      },
    ),
  });
}

function openSaleForm(products, preselect, onSaved) {
  const sellable = products.filter((p) => p.stock_quantity > 0);
  if (!sellable.length) return toast('Nothing in stock to sell — restock a product first', 'error');
  const first = preselect && preselect.stock_quantity > 0 ? preselect : sellable[0];
  const form = buildForm(
    [
      {
        name: 'product_id',
        label: 'Product',
        type: 'select',
        value: first.id,
        full: true,
        options: sellable.map((p) => ({ value: p.id, label: `${p.name} — ${money(p.price)} (${p.stock_quantity} left)` })),
      },
      { name: 'quantity', label: 'Quantity', type: 'number', min: 1, step: '1', value: 1, required: true },
      { name: 'unit_price', label: 'Price each', type: 'number', min: 0, step: '0.01', value: first.price, hint: 'Change it for a one-off discount.' },
      { name: 'method', label: 'Paid by', type: 'select', value: 'cash', options: METHODS },
      { name: 'note', label: 'Note', full: true, placeholder: 'Optional' },
    ],
    {
      submitLabel: 'Record sale',
      onSubmit: async (values) => {
        const res = await api.storeHub.sell({
          product_id: Number(values.product_id),
          quantity: Number(values.quantity),
          unit_price: values.unit_price === '' ? undefined : Number(values.unit_price),
          method: values.method,
          note: values.note.trim() || undefined,
        });
        closeModal();
        toast(`Sold ${res.sale.quantity} × ${res.sale.product_name} for ${money(res.sale.total)}`);
        await onSaved();
      },
    },
  );
  // Picking another product brings its shelf price with it.
  const productSelect = form.querySelector('select[name="product_id"]');
  const priceInput = form.querySelector('input[name="unit_price"]');
  productSelect.addEventListener('change', () => {
    const picked = sellable.find((p) => String(p.id) === productSelect.value);
    if (picked) priceInput.value = picked.price;
  });
  openModal({ title: 'Record a sale', subtitle: 'Takes it off the shelf and counts it in this month’s revenue', icon: 'cart', body: form });
}

/* ── The tab ──────────────────────────────────────────────────────────── */

/**
 * `billStat` is the billing page's metric card, passed in so the hub's header
 * reads as part of the same page.
 */
/** The pickups tab's caption: how many parcels need the desk right now. */
function deskCount(items) {
  const waiting = items.filter((o) => o.fulfillment_status === 'ready').length;
  const coming = items.filter((o) => ['placed', 'packed', 'shipped'].includes(o.fulfillment_status)).length;
  if (waiting) return `${waiting} waiting at the desk`;
  if (coming) return `${coming} on the way`;
  return 'Member collections';
}

/* ── Member demand: the Diet tab, read as a shopping list ──────────────── */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listNames = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`);
const packTitle = (item) => item.name ?? `Unnamed pack · ${item.barcode}`;

/** "Stock it": a tracked pack onto the desk shelf, details already filled in. */
function openStockForm(item, onSaved) {
  const form = buildForm(
    [
      { name: 'name', label: 'Product name', value: item.name ?? '', required: true, full: true, placeholder: 'Scan the pack if it has no name yet' },
      {
        name: 'price',
        label: 'Selling price',
        type: 'number',
        step: '0.01',
        min: 0,
        value: item.mrp ?? '',
        required: true,
        hint: item.mrp ? `MRP on ${item.reference?.title ?? 'the platform listing'}` : 'No listing on the platform gives an MRP yet.',
      },
      { name: 'cost_price', label: 'Cost price', type: 'number', step: '0.01', min: 0, value: '', hint: 'Optional — what you pay your distributor.' },
      {
        name: 'stock_quantity',
        label: 'Opening stock',
        type: 'number',
        min: 0,
        step: '1',
        value: item.est_units_month,
        hint: 'About what your members would buy from the desk in a month.',
      },
    ],
    {
      submitLabel: 'Add to my shelf',
      onSubmit: async (values) => {
        const product = await api.storeHub.stockFromDemand({
          key: item.key,
          name: values.name.trim() || undefined,
          price: Number(values.price),
          cost_price: values.cost_price === '' ? undefined : Number(values.cost_price),
          stock_quantity: Number(values.stock_quantity || 0),
        });
        closeModal();
        toast(`${product.name} is on your shelf — members who log it will see it’s at the desk`);
        await onSaved();
      },
    },
  );
  openModal({
    title: `Stock ${item.name ?? 'this pack'}`,
    subtitle: `${plural(item.members, 'member')} tracked it ${plural(item.logs + item.scans, 'time')} this month`,
    icon: 'store',
    body: form,
  });
}

/** A hold the member is here to collect: one sale to them. */
function openCollectHold(hold, onSaved) {
  const form = buildForm(
    [
      { name: 'method', label: 'Paid by', type: 'select', value: 'cash', options: METHODS, full: true },
      { name: 'unit_price', label: 'Price each', type: 'number', min: 0, step: '0.01', value: hold.price, full: true },
    ],
    {
      submitLabel: `Sell ${hold.quantity} · ${money(hold.price * hold.quantity)}`,
      onSubmit: async (values) => {
        const res = await api.storeHub.collectHold(hold.id, { method: values.method, unit_price: Number(values.unit_price) });
        closeModal();
        toast(`Sold ${res.sale.quantity} × ${res.sale.product_name} to ${fullName(hold)}`);
        await onSaved();
      },
    },
  );
  openModal({ title: `${fullName(hold)} is collecting`, subtitle: `${hold.quantity} × ${hold.product_name}`, icon: 'cart', body: form });
}

const RESTOCK_STATUS = {
  out: ['red', 'alert', 'Out — members want it'],
  soon: ['amber', 'clock', 'Runs out soon'],
  low: ['amber', 'package', 'Low stock'],
  ok: ['green', 'checkCircle', 'Stocked'],
};

/** A UTC instant from SQLite ("2026-11-27 18:30:00") in the viewer's time. */
const localTime = (instant) =>
  new Date(`${String(instant).replace(' ', 'T')}Z`).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

export async function renderStoreHub({ billStat, startView = null }) {
  const state = { view: ['platform', 'local', 'demand', 'pickups'].includes(startView) ? startView : 'platform' };
  const root = h('div', { class: 'grid', style: 'gap:22px' });

  async function draw() {
    const [summary, ledger, products, sales, pickups, demand] = await Promise.all([
      api.storeHub.summary(),
      state.view === 'platform' ? api.storeHub.commissions() : null,
      state.view === 'local' ? api.storeHub.products() : null,
      state.view === 'local' ? api.storeHub.sales({ limit: 50 }) : null,
      // Always fetched: the tab shows how many parcels need the desk.
      api.storeHub.pickups(),
      state.view === 'demand' ? api.storeHub.demand() : null,
    ]);
    const p = summary.platform;
    const l = summary.local;
    const monthName = new Date(`${summary.month_start}T00:00:00`).toLocaleDateString(undefined, { month: 'long' });

    const views = h(
      'div',
      { class: 'hub-views', role: 'tablist' },
      ...[
        ['platform', 'Platform products', 'Affiliate cut', 'globe'],
        ['local', 'Our gym products', 'Direct sales', 'store'],
        ['demand', 'Member demand', 'From the Diet tab', 'flame'],
        ['pickups', 'Store pickups', deskCount(pickups.items), 'package'],
      ].map(([key, label, sub, icon]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `hub-view${state.view === key ? ' active' : ''}`,
            'aria-selected': String(state.view === key),
            onclick: async () => {
              if (state.view === key) return;
              state.view = key;
              await draw().catch((err) => toast(err.message, 'error'));
            },
          },
          h('span', { class: 'hub-view-icon' }, renderIcon(icon, { size: 18, stroke: 2 })),
          h('span', {}, h('strong', {}, label), h('small', {}, sub)),
        ),
      ),
    );

    fill(root, 
      h(
        'div',
        { class: 'bill-stats' },
        billStat({
          tone: 'violet',
          icon: 'globe',
          label: 'Passive platform commissions',
          value: money(p.month_total, { compact: true }),
          note: `Store ${money(p.month_store)} · Add-on ${money(p.month_addon)}`,
        }),
        billStat({
          tone: 'orange',
          icon: 'store',
          label: 'Local store revenue',
          value: money(l.revenue_month, { compact: true }),
          note: `${l.units_month} unit${l.units_month === 1 ? '' : 's'} sold in ${monthName}`,
        }),
        billStat({
          tone: 'green',
          icon: 'trendUp',
          label: 'Total monthly earnings',
          value: money(summary.total_month, { compact: true }),
          note: `Beyond memberships, ${monthName}`,
        }),
      ),
      views,
      state.view === 'platform'
        ? platformView(summary, ledger.items)
        : state.view === 'pickups'
          ? pickupsView(pickups.items)
          : state.view === 'demand'
            ? demandView(demand)
            : localView(products.items, sales.items, l),
    );
  }

  /**
   * What members log, scan and search in the Diet tab, as three jobs for the
   * desk: packs to start stocking (with what they are worth), packs that are
   * about to run out, and packs members asked the desk to keep for them.
   */
  function demandView({ shelf, restock, holds }) {
    const refresh = () => draw().catch((err) => toast(err.message, 'error'));
    const act = async (fn, message) => {
      try {
        await fn();
        toast(message);
        await refresh();
      } catch (err) {
        toast(err.message || 'Could not do that', 'error');
      }
    };
    const head = shelf.headline;
    const urgent = restock.filter((r) => r.status !== 'ok');
    return h(
      'div',
      { class: 'grid', style: 'gap:16px' },
      h(
        'div',
        { class: 'card hub-explainer hub-demand-hero' },
        h('span', { class: 'hub-explainer-icon' }, renderIcon('flame', { size: 22, stroke: 2 })),
        h(
          'div',
          {},
          head
            ? h(
                'strong',
                {},
                `${plural(head.members, 'member')} logged ${listNames(head.names)} ${plural(head.logs, 'time')} in the last ${shelf.window_days} days`,
                head.est_margin_month
                  ? ` — stock ${head.count === 1 ? 'it' : `these ${head.count} items`} on your desk shelf for ${head.priced < head.count ? 'at least ' : ''}~${money(head.est_margin_month)}/mo extra margin.`
                  : ` — ${head.count === 1 ? 'it is' : 'they are'} not on your desk shelf yet.`,
              )
            : h('strong', {}, 'Nothing your members track is missing from your shelf.'),
          h(
            'p',
            { class: 'muted' },
            `Counted from everything members log, scan and search in the Diet tab (milk, eggs, paneer, supplements… not kitchen staples like rice, dal or spices) — numbers only, never who. Margin assumes ${shelf.assumptions.capture_pct}% of what they get through is bought at your desk, at ${shelf.assumptions.margin_pct}% of MRP.`,
          ),
        ),
        holds.length
          ? h('div', { class: 'hub-payout' }, h('small', {}, 'Held at the desk'), h('strong', {}, String(holds.length)), h('small', {}, holds.length === 1 ? 'member coming to collect' : 'members coming to collect'))
          : null,
      ),
      holds.length
        ? h(
            'div',
            { class: 'card bill-table' },
            h(
              'div',
              { class: 'card-head', style: 'padding:14px 16px 0' },
              h('h3', {}, renderIcon('bell', { size: 17 }), 'Keep these at the desk'),
              h('span', { class: 'muted' }, 'Members asked from the Diet tab — each hold lasts a day.'),
            ),
            table(
              [
                { label: 'Member', render: (x) => h('div', {}, h('strong', {}, fullName(x)), h('div', { class: 'muted' }, [x.member_code, x.phone].filter(Boolean).join(' · '))) },
                { label: 'Product', render: (x) => h('div', {}, h('strong', {}, `${x.quantity} × ${x.product_name}`), h('div', { class: 'muted' }, `${x.stock_quantity} on the shelf`)) },
                { label: 'Held until', render: (x) => localTime(x.hold_until) },
                { label: 'Value', align: 'right', render: (x) => money(x.price * x.quantity) },
                {
                  label: '',
                  render: (x) =>
                    h(
                      'div',
                      { class: 'row', style: 'gap:4px;justify-content:flex-end;flex-wrap:nowrap' },
                      h('button', { class: 'btn sm primary', onclick: () => openCollectHold(x, refresh) }, 'Sell'),
                      h('button', { class: 'btn sm ghost', onclick: () => act(() => api.storeHub.releaseHold(x.id), 'Hold released') }, 'Release'),
                    ),
                },
              ],
              holds,
            ),
          )
        : null,
      h(
        'div',
        { class: 'card bill-table' },
        h(
          'div',
          { class: 'card-head', style: 'padding:14px 16px 0' },
          h('h3', {}, renderIcon('trendUp', { size: 17 }), 'High demand at your gym'),
          h('span', { class: 'muted' }, 'Tracked by your members, not on your shelf yet'),
        ),
        table(
          [
            {
              label: 'Pack',
              render: (i) =>
                h(
                  'div',
                  {},
                  h('strong', {}, packTitle(i)),
                  h('div', { class: 'muted' }, [i.pack_label, i.barcode ? `Barcode ${i.barcode}` : null].filter(Boolean).join(' · ') || '—'),
                ),
            },
            { label: 'Members', align: 'right', render: (i) => h('strong', {}, String(i.members)) },
            { label: 'Tracked', align: 'right', render: (i) => h('span', { title: `${i.logs} logs · ${i.scans} scans` }, String(i.logs + i.scans)) },
            { label: 'Est. sales', align: 'right', render: (i) => `${i.est_units_month}/mo` },
            {
              label: 'Est. margin',
              align: 'right',
              render: (i) =>
                i.est_margin_month
                  ? h('strong', { class: 'hub-money-up' }, `~${money(i.est_margin_month)}/mo`)
                  : h('span', { class: 'muted', title: 'No listing gives an MRP yet — set your price when you stock it' }, '—'),
            },
            { label: '', render: (i) => h('button', { class: 'btn sm primary', onclick: () => openStockForm(i, refresh) }, renderIcon('plus', { size: 14 }), 'Stock it') },
          ],
          shelf.items,
          { empty: 'Nothing your members track is missing from your shelf. As members log foods and scan packs in the Diet tab, the ones you don’t stock show up here.' },
        ),
      ),
      h(
        'div',
        { class: 'card bill-table' },
        h(
          'div',
          { class: 'card-head', style: 'padding:14px 16px 0' },
          h('h3', {}, renderIcon('refreshCw', { size: 17 }), 'Smart restock'),
          urgent.length ? iconBadge('amber', 'alert', `${urgent.length} to reorder`) : iconBadge('green', 'checkCircle', 'All stocked'),
          h('span', { class: 'muted' }, 'From this week’s and this month’s sales, and what members log'),
        ),
        table(
          [
            { label: 'Product', render: (r) => h('div', {}, h('strong', {}, r.name), r.demand_members ? h('div', { class: 'muted' }, `${plural(r.demand_members, 'member')} log this`) : null) },
            {
              label: 'Left',
              align: 'right',
              render: (r) => h('span', {}, String(r.available), r.held ? h('small', { class: 'muted' }, ` +${r.held} held`) : null),
            },
            { label: 'Selling', align: 'right', render: (r) => (r.per_week ? `${r.per_week}/wk` : '—') },
            { label: 'Runs out', render: (r) => (r.days_left === null ? '—' : r.days_left === 0 ? 'Today' : `In ${plural(r.days_left, 'day')}`) },
            {
              label: 'Status',
              render: (r) => {
                const [tone, icon, text] = RESTOCK_STATUS[r.status];
                return iconBadge(tone, icon, text);
              },
            },
            {
              label: '',
              render: (r) =>
                r.reorder_qty
                  ? h(
                      'button',
                      { class: 'btn sm', onclick: () => openRestockForm({ id: r.product_id, name: r.name, stock_quantity: r.stock_quantity }, refresh, { suggested: r.reorder_qty }) },
                      `Order ${r.reorder_qty}`,
                    )
                  : null,
            },
          ],
          restock,
          { empty: 'Nothing on your shelf yet — stock a pack above, or add products under Our gym products.' },
        ),
      ),
    );
  }

  function platformView(summary, rows) {
    const p = summary.platform;
    const storeNote = {
      live: 'The store is live in your members’ app.',
      coming_soon: 'The store opens in your members’ app soon — commissions start with the first order.',
      disabled: 'The store is currently switched off platform-wide.',
    }[p.store_status];
    return h(
      'div',
      { class: 'grid', style: 'gap:16px' },
      h(
        'div',
        { class: 'card hub-explainer' },
        h('span', { class: 'hub-explainer-icon' }, renderIcon('sparkle', { size: 22, stroke: 2 })),
        h(
          'div',
          {},
          h(
            'strong',
            {},
            p.store_commission_pct > 0
              ? `You earn ${p.store_commission_pct}% of every store order and ${p.addon_commission_pct}% of in-app Diet & Workout purchases by your members.`
              : `You earn ${p.addon_commission_pct}% of in-app Diet & Workout purchases by your members. Store orders at your gym carry no commission.`,
          ),
          h('p', { class: 'muted' }, `${storeNote} Store commissions become payable once the order is delivered; payouts go to your bank monthly.`),
        ),
        h(
          'div',
          { class: 'hub-payout' },
          h('small', {}, 'Payout balance'),
          h('strong', {}, money(p.payable)),
          h('small', {}, p.pending > 0 ? `+ ${money(p.pending)} on delivery` : `${money(p.paid)} paid so far`),
        ),
      ),
      h(
        'div',
        { class: 'card bill-table' },
        table(
          [
            { label: 'Date', render: (r) => date(r.earned_on) },
            {
              label: 'Sale',
              render: (r) =>
                r.source_type === 'store_order'
                  ? h('div', {}, h('strong', {}, `Store order ${r.order_code ?? ''}`), h('div', { class: 'muted' }, `${r.item_count} item${r.item_count === 1 ? '' : 's'}`))
                  : h('div', {}, h('strong', {}, 'Diet & Workout add-on'), h('div', { class: 'muted' }, r.description?.replace('Diet & Workout add-on · ', '') ?? '')),
            },
            { label: 'Member', render: (r) => r.member_name ?? '—' },
            { label: 'Order value', align: 'right', render: (r) => money(r.gross_amount) },
            { label: 'Rate', align: 'right', render: (r) => `${r.commission_pct}%` },
            { label: 'Your cut', align: 'right', render: (r) => h('strong', {}, money(r.amount)) },
            {
              label: 'Status',
              render: (r) => {
                const [tone, icon, text] = COMMISSION_STATUS[r.status] ?? COMMISSION_STATUS.pending;
                return h('span', { title: r.payout_ref ? `Payout ref ${r.payout_ref}` : '' }, iconBadge(tone, icon, text));
              },
            },
          ],
          rows,
          { empty: 'No commissions yet. They appear here as soon as a member buys from the store or unlocks Diet & Workout in the app.' },
        ),
      ),
    );
  }

  /**
   * Members who chose "pick up at my gym": the platform ships their order
   * here, the desk marks it arrived (the member gets a push), then hands it
   * over. Collected is what makes the gym's commission on it final.
   */
  function pickupsView(orders) {
    const refresh = () => draw().catch((err) => toast(err.message, 'error'));
    const act = async (fn, message) => {
      try {
        await fn();
        toast(message);
        await refresh();
      } catch (err) {
        toast(err.message || 'Could not update that order', 'error');
      }
    };
    const STATUS = {
      placed: ['blue', 'clock', 'Ordered'],
      packed: ['blue', 'package', 'Packed'],
      shipped: ['violet', 'truck', 'On its way here'],
      ready: ['amber', 'bell', 'Waiting at desk'],
      delivered: ['green', 'checkCircle', 'Collected'],
      cancelled: ['grey', 'xCircle', 'Cancelled'],
    };
    return h(
      'div',
      { class: 'card bill-table' },
      h(
        'div',
        { class: 'card-head', style: 'padding:14px 16px 0' },
        h('h3', {}, renderIcon('package', { size: 17 }), 'Store orders to hand over'),
        h('span', { class: 'muted' }, 'Mark a parcel arrived when it reaches the gym — the member is notified to collect it.'),
      ),
      table(
        [
          { label: 'Order', render: (o) => h('div', {}, h('strong', {}, o.order_code), h('div', { class: 'muted' }, date(o.paid_at || o.created_at))) },
          { label: 'Member', render: (o) => h('div', {}, h('strong', {}, o.shipping_name), h('div', { class: 'muted' }, o.shipping_phone)) },
          {
            label: 'Items',
            render: (o) =>
              h('div', { class: 'hub-pickup-items' }, ...o.items.map((i) => h('div', {}, `${i.quantity} × ${i.title}`, i.variant_label ? h('span', { class: 'muted' }, ` · ${i.variant_label}`) : null))),
          },
          {
            label: 'Status',
            render: (o) => {
              const [tone, icon, text] = STATUS[o.fulfillment_status] ?? STATUS.placed;
              return iconBadge(tone, icon, text);
            },
          },
          {
            label: '',
            render: (o) =>
              ['placed', 'packed', 'shipped'].includes(o.fulfillment_status)
                ? h('button', { class: 'btn sm', onclick: () => act(() => api.storeHub.pickupReceived(o.id), `${o.order_code} marked arrived — ${o.shipping_name} has been notified`) }, 'Parcel arrived')
                : o.fulfillment_status === 'ready'
                  ? h(
                      'button',
                      {
                        class: 'btn sm primary',
                        onclick: () =>
                          confirmDialog({
                            title: `Hand over ${o.order_code}?`,
                            message: `Check it is ${o.shipping_name} (${o.shipping_phone}) collecting.`,
                            confirmLabel: 'Handed over',
                            onConfirm: () => act(() => api.storeHub.pickupCollected(o.id), `${o.order_code} collected`),
                          }),
                      },
                      'Hand over',
                    )
                  : null,
          },
        ],
        orders,
        { empty: 'No pickup orders. When a member picks “Pick up at my gym” in the store, the order shows up here.' },
      ),
    );
  }

  function localView(products, sales, l) {
    const lowStock = products.filter((p) => p.stock_quantity <= p.low_stock_at);
    const refresh = () => draw().catch((err) => toast(err.message, 'error'));
    return h(
      'div',
      { class: 'grid', style: 'gap:16px' },
      h(
        'div',
        { class: 'card bill-table' },
        h(
          'div',
          { class: 'card-head', style: 'padding:14px 16px 0' },
          h('h3', {}, renderIcon('store', { size: 17 }), 'Products on your shelf'),
          lowStock.length ? iconBadge('amber', 'alert', `${lowStock.length} running low`) : null,
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn', onclick: () => openSaleForm(products, null, refresh) }, renderIcon('cart', { size: 16 }), 'Record sale'),
          h('button', { class: 'btn', onclick: () => scanGymProduct(products, refresh) }, renderIcon('scan', { size: 16 }), 'Scan barcode'),
          h('button', { class: 'btn primary', onclick: () => openProductForm(null, refresh) }, renderIcon('plus', { size: 16 }), 'Add product'),
        ),
        table(
          [
            {
              label: 'Product',
              render: (p) => h('div', {}, h('strong', {}, p.name), h('div', { class: 'muted' }, [CATEGORY_LABEL[p.category], p.sku].filter(Boolean).join(' · '))),
            },
            { label: 'Price', align: 'right', render: (p) => money(p.price) },
            {
              label: 'In stock',
              render: (p) =>
                p.stock_quantity === 0
                  ? iconBadge('red', 'alert', 'Sold out')
                  : p.stock_quantity <= p.low_stock_at
                    ? iconBadge('amber', 'clock', `${p.stock_quantity} left`)
                    : iconBadge('green', 'checkCircle', `${p.stock_quantity}`),
            },
            { label: 'Sold', align: 'right', render: (p) => p.units_sold },
            { label: 'Revenue', align: 'right', render: (p) => money(p.revenue) },
            {
              label: '',
              render: (p) =>
                h(
                  'div',
                  { class: 'row', style: 'gap:4px;justify-content:flex-end;flex-wrap:nowrap' },
                  h('button', { class: 'btn sm', disabled: p.stock_quantity === 0, onclick: () => openSaleForm(products, p, refresh) }, 'Sell'),
                  h('button', { class: 'btn sm ghost', onclick: () => openRestockForm(p, refresh) }, 'Restock'),
                  h('button', { class: 'btn sm ghost', onclick: () => openProductForm(p, refresh) }, 'Edit'),
                  h(
                    'button',
                    {
                      class: 'icon-btn',
                      title: 'Remove',
                      'aria-label': `Remove ${p.name}`,
                      onclick: () =>
                        confirmDialog({
                          title: `Remove ${p.name}?`,
                          message: 'A product with sales is retired instead, so this month’s revenue keeps its history.',
                          confirmLabel: 'Remove',
                          danger: true,
                          onConfirm: async () => {
                            const res = await api.storeHub.deleteProduct(p.id);
                            toast(res.retired ? 'Product retired' : 'Product removed');
                            await refresh();
                          },
                        }),
                    },
                    renderIcon('trash', { size: 15 }),
                  ),
                ),
            },
          ],
          products,
          { empty: 'Nothing on the shelf yet. Add your gym tees, shakers, protein bars or drinks to track stock and sales here.' },
        ),
      ),
      h(
        'div',
        { class: 'card bill-table' },
        h(
          'div',
          { class: 'card-head', style: 'padding:14px 16px 0' },
          h('h3', {}, renderIcon('receipt', { size: 17 }), 'Recent sales'),
          h('span', { class: 'muted' }, `${l.sales_month} this month · stock worth ${money(l.stock_value)}`),
        ),
        table(
          [
            { label: 'Date', render: (s) => date(s.sold_on) },
            { label: 'Product', render: (s) => h('div', {}, h('strong', {}, s.product_name), s.note ? h('div', { class: 'muted' }, s.note) : null) },
            { label: 'Member', render: (s) => (s.first_name ? fullName(s) : 'Walk-in') },
            { label: 'Qty', align: 'right', render: (s) => s.quantity },
            { label: 'Total', align: 'right', render: (s) => h('strong', {}, money(s.total)) },
            { label: 'Paid by', render: (s) => METHODS.find((m) => m.value === s.method)?.label ?? s.method },
            { label: 'Sold by', render: (s) => s.sold_by_name ?? '—' },
          ],
          sales,
          { empty: 'No sales recorded yet.' },
        ),
      ),
    );
  }

  await draw();
  return root;
}
