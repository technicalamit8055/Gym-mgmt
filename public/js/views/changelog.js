import { api } from '../api.js';
import { marketingContent } from '../marketing.js';
import { closeModal, h, openModal, renderIcon } from '../ui.js';
import { isCoaching, isLibrary } from '../vertical.js';
import { landingFooter } from './landingSections.js';

/**
 * The product changelog: "What's new" inside the staff app, and the public
 * #/changelog page linked from the landing footer. Both read /api/changelog,
 * which serves changelog.json — kept up to date by the git hook in
 * .githooks/ (see scripts/changelog.js), so nothing here is written by hand.
 *
 * Every entry lists the products it belongs to. The staff app shows only its
 * own product's; the public page has a tab per product (#/changelog?product=).
 */

const TYPES = {
  new: { label: 'New', tone: 'green', icon: 'sparkle' },
  improved: { label: 'Improved', tone: 'blue', icon: 'zap' },
  fixed: { label: 'Fixed', tone: 'amber', icon: 'check' },
};

/** Keyed by vertical. */
const PRODUCTS = {
  gym: { name: 'GymBook', icon: 'dumbbell' },
  library: { name: 'SeatBook', icon: 'book' },
  coaching: { name: 'CoachBook', icon: 'graduation' },
};
const ALL_PRODUCTS = Object.keys(PRODUCTS);

const currentProduct = () => (isCoaching() ? 'coaching' : isLibrary() ? 'library' : 'gym');
const forProduct = (entries, product) => entries.filter((entry) => (entry.products || ALL_PRODUCTS).includes(product));

// Per product: a gym and an institute open in the same browser have separate news.
const seenKey = (product) => `gymvym.changelog.seen.${product}`;
const readSeen = (product) => {
  try {
    return localStorage.getItem(seenKey(product)) || '';
  } catch {
    return '';
  }
};
const writeSeen = (product, key) => {
  try {
    localStorage.setItem(seenKey(product), key);
  } catch {
    // Private mode / blocked storage: the dot just shows again next time.
  }
};

let pending = null;
/** One request per page load, shared by the sidebar dot and the page itself. */
function loadEntries({ fresh = false } = {}) {
  if (!pending || fresh) {
    pending = api.changelog().then((res) => res.entries || []);
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}

/** Entries listed above the `seen` key — newer releases. None if it is gone. */
function newerThan(entries, seen) {
  if (!seen) return [];
  const index = entries.findIndex((entry) => entry.key === seen);
  // The seen entry was hidden or removed since: report nothing rather than everything.
  return index === -1 ? [] : entries.slice(0, index);
}

/**
 * This product's releases since this browser last saw "What's new". A
 * first-ever visit counts as seen — no one needs a popup for a year of old
 * entries.
 */
export async function unseenChanges() {
  const product = currentProduct();
  const entries = forProduct(await loadEntries(), product);
  if (!entries[0]) return [];
  const seen = readSeen(product);
  if (!seen) {
    writeSeen(product, entries[0].key);
    return [];
  }
  return newerThan(entries, seen);
}

function markAllSeen(entries) {
  if (entries[0]) writeSeen(currentProduct(), entries[0].key);
  document.querySelector('.nav-link[data-path="/whats-new"]')?.classList.remove('has-unseen');
}

/**
 * The "what's new" card shown once after an update: the top few releases,
 * then a link to the full page. Showing it counts as seen, so it never repeats.
 */
export function showWhatsNewPopup(unseen, { navigate }) {
  const product = currentProduct();
  const top = unseen.slice(0, 3);
  const more = unseen.length - top.length;
  markAllSeen(unseen);
  openModal({
    title: "What's new",
    subtitle: `${unseen.length} update${unseen.length === 1 ? '' : 's'} to ${PRODUCTS[product].name} since you last looked`,
    icon: 'sparkle',
    className: 'cl-popup',
    body: h(
      'ol',
      { class: 'cl-group' },
      top.map((entry) => entryRow(entry, { unseen: false, showProducts: false })),
      more > 0 ? h('li', { class: 'cl-more muted' }, `and ${more} more`) : null,
    ),
    footer: [
      h('button', { class: 'btn ghost', onclick: closeModal }, 'Got it'),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: () => {
            closeModal();
            navigate('/whats-new');
          },
        },
        'See all updates',
      ),
    ],
  });
}

/** The day an entry went live (older servers send only the commit date). */
const when = (entry) => entry.released || entry.date;
const monthLabel = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const dayLabel = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

/** "GymBook · CoachBook", or "All products" for a change every app got. */
function productTag(products = ALL_PRODUCTS) {
  const label = products.length >= ALL_PRODUCTS.length ? 'All products' : products.map((p) => PRODUCTS[p]?.name || p).join(' · ');
  return h('span', { class: 'cl-products' }, label);
}

function entryRow(entry, { unseen, showProducts }) {
  const type = TYPES[entry.type] || TYPES.improved;
  return h(
    'li',
    { class: 'cl-entry' },
    h('time', { class: 'cl-date', datetime: when(entry), title: 'Went live' }, dayLabel(when(entry))),
    h(
      'div',
      { class: 'cl-body' },
      h(
        'div',
        { class: 'cl-head' },
        h('span', { class: `badge ${type.tone}` }, renderIcon(type.icon, { size: 12 }), type.label),
        showProducts ? productTag(entry.products) : null,
        unseen ? h('span', { class: 'cl-new-dot', title: 'New since your last visit' }) : null,
      ),
      h('p', { class: 'cl-title' }, entry.title),
      entry.details ? h('p', { class: 'cl-details muted' }, entry.details) : null,
    ),
  );
}

/** A row of toggle chips; `onPick(value)` runs when one is chosen. */
function chipRow(options, selected, onPick, label) {
  const row = h('div', { class: 'cl-filters', role: 'tablist', 'aria-label': label });
  for (const option of options) {
    row.append(
      h(
        'button',
        {
          class: `btn sm ghost${option.value === selected ? ' active' : ''}`,
          role: 'tab',
          'aria-selected': String(option.value === selected),
          onclick: (event) => {
            for (const chip of row.children) {
              const on = chip === event.currentTarget;
              chip.classList.toggle('active', on);
              chip.setAttribute('aria-selected', String(on));
            }
            onPick(option.value);
          },
        },
        option.icon ? renderIcon(option.icon, { size: 14 }) : null,
        option.label,
        option.count === undefined ? null : h('span', { class: 'cl-count' }, String(option.count)),
      ),
    );
  }
  return row;
}

/**
 * Type filter plus the month-grouped list, redrawn by `update(entries)`.
 * `seen`: the newest key already seen — entries above it get a dot.
 */
function changelogList({ showProducts = false } = {}) {
  const chipsSlot = h('div');
  const list = h('div', { class: 'cl-list' });
  let entries = [];
  let unseen = new Set();
  let filter = 'all';

  const paint = () => {
    list.replaceChildren();
    const shown = entries.filter((entry) => filter === 'all' || (entry.type || 'improved') === filter);
    if (!shown.length) {
      list.append(h('div', { class: 'empty' }, renderIcon('sparkle'), h('p', {}, 'Nothing here yet.')));
      return;
    }
    let month = '';
    let group = null;
    for (const entry of shown) {
      const label = monthLabel(when(entry));
      if (label !== month) {
        month = label;
        group = h('ol', { class: 'cl-group' });
        list.append(h('section', { class: 'cl-month' }, h('h2', {}, label), group));
      }
      group.append(entryRow(entry, { unseen: unseen.has(entry.key), showProducts }));
    }
  };

  const update = (next, seen = '') => {
    entries = next;
    unseen = new Set(newerThan(entries, seen).map((entry) => entry.key));
    const counts = { all: entries.length };
    for (const entry of entries) counts[entry.type || 'improved'] = (counts[entry.type || 'improved'] || 0) + 1;
    if (filter !== 'all' && !counts[filter]) filter = 'all';
    const options = [
      { value: 'all', label: 'All changes', count: counts.all },
      ...Object.entries(TYPES).map(([value, type]) => ({ value, label: type.label, count: counts[value] || 0 })),
    ];
    chipsSlot.replaceChildren(
      chipRow(options, filter, (value) => {
        filter = value;
        paint();
      }, 'Filter by kind of change'),
    );
    paint();
  };

  return { node: h('div', { class: 'changelog' }, chipsSlot, list), update };
}

/** "What's new" inside the staff app: this product's changes only. Opening it marks them seen. */
export async function renderWhatsNew() {
  const product = currentProduct();
  const entries = forProduct(await loadEntries({ fresh: true }), product);
  const seen = readSeen(product);
  markAllSeen(entries);

  if (!entries.length) {
    return h('div', { class: 'card' }, h('div', { class: 'empty' }, renderIcon('sparkle'), h('p', {}, 'No updates published yet.')));
  }
  const view = changelogList();
  view.update(entries, seen);
  return h('div', { class: 'card' }, view.node);
}

/** `?product=` from the hash route, if it names a product. */
function productFromHash() {
  const query = window.location.hash.split('?')[1] || '';
  const product = new URLSearchParams(query).get('product');
  return PRODUCTS[product] ? product : 'all';
}

/** The public #/changelog page: full-page, in the landing page's frame, a tab per product. */
export async function renderPublicChangelog() {
  let product = productFromHash();
  // The header and footer follow the marketing site the visitor came from.
  const content = marketingContent(product === 'library' ? 'library' : 'gym');

  let all = null;
  try {
    all = await loadEntries();
  } catch {
    // Shown below.
  }

  const lede = h('p', { class: 'muted' });
  const setLede = () => {
    lede.textContent =
      product === 'all'
        ? 'Everything new, improved and fixed in GymBook, SeatBook and CoachBook, newest first.'
        : `Everything new, improved and fixed in ${PRODUCTS[product].name}, newest first.`;
  };
  setLede();

  let body;
  let productTabs = null;
  if (!all) {
    body = h('div', { class: 'empty' }, renderIcon('info'), h('p', {}, 'The changelog could not be loaded. Try again in a moment.'));
  } else {
    const view = changelogList({ showProducts: true });
    const show = () => view.update(product === 'all' ? all : forProduct(all, product));
    productTabs = chipRow(
      [
        { value: 'all', label: 'All products', count: all.length },
        ...ALL_PRODUCTS.map((value) => ({
          value,
          label: PRODUCTS[value].name,
          icon: PRODUCTS[value].icon,
          count: forProduct(all, value).length,
        })),
      ],
      product,
      (value) => {
        product = value;
        // Kept in the address so a product's changelog can be linked to directly.
        history.replaceState(null, '', value === 'all' ? '#/changelog' : `#/changelog?product=${value}`);
        setLede();
        show();
      },
      'Choose a product',
    );
    productTabs.classList.add('cl-products-tabs');
    show();
    body = view.node;
  }

  return h(
    'div',
    { class: 'landing cl-page', 'data-brand': content.brand === 'library' ? 'library' : null },
    h(
      'header',
      { class: 'landing-top' },
      h('a', { class: 'brand', href: content.path }, h('div', { class: 'logo' }, renderIcon(content.icon, { size: 18 })), content.name),
      h('div', { class: 'spacer' }),
      h('a', { class: 'btn sm ghost', href: '#/signup' }, 'Start free'),
    ),
    h('section', { class: 'cl-hero' }, h('h1', {}, 'Changelog'), lede),
    h('main', { class: 'cl-main' }, productTabs, body),
    landingFooter(content, 7),
  );
}
