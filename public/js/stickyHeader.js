/**
 * Pinned headers: the part of every screen that stays put while it scrolls.
 *
 * The pinning itself is CSS (position: sticky — see "Pinned headers" at the
 * foot of app.css), so it never lags the finger. What CSS can't know is
 * whether something is pinned *right now*, and that is all this does: one
 * capture-phase scroll listener, throttled to a frame, that marks
 *
 *   .is-scrolled  on whatever scrolled (body, for the page itself)
 *   .is-stuck     on a pinned bar that has reached its resting place
 *   .is-past      on a pinned bar once the block named by pinAfter() is gone
 *   .shows-page   on the member app's top bar, once the page's own big
 *                 heading has scrolled under it
 *   .bar-compact  on body, while a phone's staff screen is scrolled down
 *
 * It listens at the document, so a screen painted later needs no wiring.
 */

const SCROLLERS = '.portal-content, .modal-backdrop, .bk-page';
const PINS = '.pin-top, .pin-under, .modal-head, .toolbar.pin-on';

/** Blocks whose leaving the screen a pinned bar reports as .is-past. */
const pinnedAfter = new WeakMap();
export function pinAfter(bar, block) {
  pinnedAfter.set(bar, block);
}

const pageEl = () => document.documentElement;

/** Reads and marks one scroller. Exported for a screen that swaps its content
 * without the scroll position moving, which fires no scroll event. */
export function syncPins(scroller = document) {
  const page = scroller === document;
  const box = page ? pageEl() : scroller;
  if (!box.isConnected) return;
  const top = box.scrollTop;
  const host = page ? document.body : box;
  const edge = page ? 0 : box.getBoundingClientRect().top;
  host.classList.toggle('is-scrolled', top > 2);

  if (page) {
    preparePagePins();
    compactStaffBar(top);
    const head = document.querySelector('.op-page-head');
    document.querySelector('.op-pinbar')?.classList.toggle('is-on', Boolean(head) && head.getBoundingClientRect().bottom < 44);
  }

  for (const bar of host.querySelectorAll(PINS)) {
    // A sheet's head belongs to its backdrop, not to the page under it.
    if (page && bar.closest(SCROLLERS)) continue;
    const style = getComputedStyle(bar);
    if (style.position !== 'sticky') continue;
    // Sticky rests inside the scroller's own padding.
    const padding = page ? 0 : parseFloat(getComputedStyle(box).paddingTop) || 0;
    const rest = edge + padding + (parseFloat(style.top) || 0);
    const rect = bar.getBoundingClientRect();
    bar.classList.toggle('is-stuck', top > 2 && rect.top <= rest + 1);
    const block = pinnedAfter.get(bar);
    if (block) bar.classList.toggle('is-past', block.isConnected && block.getBoundingClientRect().bottom < rect.bottom);
  }

  if (!page && box.classList.contains('portal-content')) showPageName(box, edge);
}

/* ---------------------------------------------------------- member app */

/** The page's big heading, once it has scrolled away, takes the gym's name's
 * place in the top bar. */
function showPageName(content, edge) {
  const topbar = content.closest('.portal-app')?.querySelector('.portal-topbar');
  const slot = topbar?.querySelector('.portal-topbar-page');
  if (!slot) return;
  const heading = content.querySelector('.portal-tab-body > .portal-page-head h2, .portal-tab-body > .portal-tab-title');
  const gone = Boolean(heading) && content.scrollTop > 2 && heading.getBoundingClientRect().bottom < edge + 6;
  // Left as it was on the way out, so the name doesn't blank mid-fade.
  if (gone && slot.textContent !== heading.textContent) slot.textContent = heading.textContent;
  topbar.classList.toggle('shows-page', gone);
}

/* ----------------------------------------------------------- staff app */

const ROOMY = window.matchMedia('(min-width: 901px)');
const PHONE = window.matchMedia('(max-width: 700px)');

/** An ancestor that clips or scrolls would become what the bar sticks to —
 * and, never scrolling, would leave it pushed down inside its own box. */
function canStick(el, boundary) {
  for (let node = el.parentElement; node && node !== boundary; node = node.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if ([overflowX, overflowY].some((v) => v !== 'visible' && v !== 'clip')) return false;
  }
  return true;
}

/** Picks what else pins under the staff top bar: a page's filter bar when it
 * is a single row, and the headings of a table that fits without its sideways
 * scroll (a scrolling wrapper can't hand its headings to the page). */
function preparePagePins() {
  const content = document.querySelector('.shell .content');
  if (!content) return;
  const bars = [];
  for (const bar of content.querySelectorAll('.toolbar')) {
    const on = !bar.closest('.card, .modal') && bar.offsetHeight > 0 && bar.offsetHeight <= 72 && canStick(bar, content);
    bar.classList.toggle('pin-on', on);
    if (on) bars.push(bar);
  }
  for (const wrap of content.querySelectorAll('.table-wrap')) {
    const fits = ROOMY.matches && wrap.scrollWidth <= wrap.clientWidth + 1 && canStick(wrap, content);
    wrap.classList.toggle('pin-heads', fits);
    if (!fits) continue;
    const bar = bars.find((b) => b.parentElement.contains(wrap));
    wrap.style.setProperty('--pin-h', bar ? `${bar.offsetHeight + 16}px` : '0px');
  }
}

let lastTop = 0;
/** On a phone the top bar's row of buttons is most of what stays pinned. It
 * steps aside while reading down and is back with the first flick up. */
function compactStaffBar(top) {
  const body = document.body;
  if (!PHONE.matches || top < 120) {
    body.classList.remove('bar-compact');
    lastTop = top;
    return;
  }
  const bottomed = top + window.innerHeight >= pageEl().scrollHeight - 4;
  if (top > lastTop + 6) body.classList.add('bar-compact');
  else if (top < lastTop - 6 && !bottomed) body.classList.remove('bar-compact');
  else return;
  lastTop = top;
}

/** Publishes the staff top bar's height, which everything under it pins below,
 * and how much of it is the phone layout's row of buttons. */
export function measureTopbar(bar) {
  const actions = bar.querySelector(':scope > .row');
  const measure = () => {
    const row = PHONE.matches && actions?.offsetHeight ? actions.offsetHeight + 8 : 0;
    pageEl().style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
    pageEl().style.setProperty('--topbar-row', `${row}px`);
  };
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(() => (bar.isConnected ? measure() : observer.disconnect()));
    observer.observe(bar);
    if (actions) observer.observe(actions);
  }
  requestAnimationFrame(measure);
}

let installed = false;
/** Once per page: boot() runs again after signing in or reconnecting. */
export function installStickyHeaders() {
  if (installed) return;
  installed = true;
  const queued = new Set();
  let frame = 0;
  document.addEventListener(
    'scroll',
    (event) => {
      const target = event.target;
      if (target !== document && !target.matches?.(SCROLLERS)) return;
      queued.add(target);
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        const due = [...queued];
        queued.clear();
        due.forEach((scroller) => syncPins(scroller));
      });
    },
    { capture: true, passive: true },
  );
}
