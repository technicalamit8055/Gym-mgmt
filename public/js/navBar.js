/**
 * The navigation bar: a row of tabs whose icons move when they are opened.
 *
 *   const bar = navBar({
 *     label: 'Main',
 *     tabs: [{ key: 'home', label: 'Home', icon: 'home' }, …],
 *     onSelect: (tab) => { … bar.setActive(tab.key); },
 *   });
 *   page.append(bar.node);
 *
 * A tab is { key, label, icon } with `icon` a name from navIcons.js, and may
 * carry a badge: `badge` (its text), with `badgeTone` or `badgeImage`.
 *
 * The bar never opens a tab by itself. A tap calls onSelect (for the tab
 * already open too) and the host answers with setActive(), so a screen reached
 * some other way — a notification, the back button — lights its tab through
 * the same call and gets the same motion.
 *
 * What moves, and what drives it:
 *   the highlight   one pill that slides to the open tab    CSS, off --i and --n
 *   icon and label  cross-fade, scale and colour shift      CSS, off .active
 *   the icon's own short vector sequence                    Web Animations, here
 *
 * The sequence is started from script, not a CSS animation on .active, so it
 * plays when a tab is chosen and only then: a CSS one would also replay on
 * first paint and every time the bar comes back from display: none (it hides
 * behind the keyboard). Idle tabs run nothing at all.
 *
 * Styles are under "navigation bar" in app.css. Where the bar sits (docked,
 * a sidebar) is the host's to say, through `class`.
 */
import { h, svg } from './ui.js';
import { NAV_ICONS } from './navIcons.js';

const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)');

/** Gradient ids are document-wide, so two bars must not share them. */
let gradients = 0;

function navIcon(name) {
  const def = NAV_ICONS[name];
  if (!def) throw new Error(`No navigation icon called "${name}" (see navIcons.js)`);
  const gradId = `navbar-grad-${++gradients}`;
  const paint = `url(#${gradId})`;
  const layer = (specs = [], attrs = {}) =>
    specs.map((spec) => {
      const { tag, part, ...own } = typeof spec === 'string' ? { tag: 'path', d: spec } : spec;
      return svg(tag, { ...own, ...attrs, ...(part ? { 'data-part': part, pathLength: 1 } : {}) });
    });
  return svg(
    'svg',
    {
      class: 'navbar-svg',
      viewBox: '0 0 24 24',
      width: 28,
      height: 28,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': def.thick ? 3.2 : 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    svg(
      'defs',
      {},
      // userSpaceOnUse, not the default bounding box: a straight line (the
      // dumbbell's bar) has a zero-height box and would not paint at all.
      svg(
        'linearGradient',
        { id: gradId, gradientUnits: 'userSpaceOnUse', x1: 6, y1: 2, x2: 18, y2: 22 },
        svg('stop', { class: 'navbar-stop-a', offset: '0' }),
        svg('stop', { class: 'navbar-stop-b', offset: '1' }),
      ),
    ),
    svg('g', { class: 'navbar-line' }, layer(def.line)),
    svg(
      'g',
      { class: 'navbar-fill' },
      layer(def.body, { fill: paint, stroke: paint }),
      layer(def.stroke, { stroke: paint }),
      layer(def.cut, { stroke: '#fff', 'stroke-width': 1.9 }),
    ),
  );
}

/** Plays an icon's sequence on its solid layer; returns the animations, so
 * leaving the tab midway can cancel them. */
function playIcon(icon, name) {
  const solid = icon.querySelector('.navbar-fill');
  return (NAV_ICONS[name].motion ?? []).flatMap(({ part, frames, origin, delay, duration, easing }) =>
    (part ? [...solid.querySelectorAll(`[data-part="${part}"]`)] : [solid]).map((el) => {
      el.style.transformOrigin = `${origin[0]}px ${origin[1]}px`;
      // fill backwards: a part waiting its turn holds its first frame.
      return el.animate(frames, { delay, duration, easing, fill: 'backwards' });
    }),
  );
}

/** A tab's badge: an uploaded sticker, or a pill of text. Also drawn on its
 * own by the console that pins them (views/navBadgesAdmin.js). */
export function navBadge({ text, tone, image, class: className }) {
  const base = `navbar-badge${className ? ` ${className}` : ''}`;
  if (image) return h('img', { class: `${base} is-image`, src: image, alt: text ?? '', decoding: 'async' });
  return h('span', { class: `${base}${tone && tone !== 'brand' ? ` tone-${tone}` : ''}` }, text);
}

export function navBar({ tabs, label, class: className, onSelect }) {
  let active = null;
  let playing = [];

  const items = new Map();
  tabs.forEach((tab, index) => {
    const icon = navIcon(tab.icon);
    const box = h(
      'span',
      { class: 'navbar-icon' },
      icon,
      tab.badge || tab.badgeImage ? navBadge({ text: tab.badge, tone: tab.badgeTone, image: tab.badgeImage }) : null,
    );
    const button = h(
      'button',
      {
        class: 'navbar-tab',
        type: 'button',
        'aria-label': tab.label,
        onclick: () => {
          ripple(box);
          onSelect?.(tab);
        },
      },
      box,
      h('span', { class: 'navbar-label' }, tab.label),
    );
    items.set(tab.key, { tab, index, icon, button });
  });

  const pillShape = h('span', { class: 'navbar-pill-shape' });
  const node = h(
    'nav',
    { class: `navbar${className ? ` ${className}` : ''}`, 'aria-label': label },
    h('span', { class: 'navbar-pill', 'aria-hidden': 'true' }, pillShape),
    [...items.values()].map(({ button }) => button),
  );
  node.style.setProperty('--n', items.size);

  function ripple(box) {
    if (calm?.matches) return;
    const wave = h('span', { class: 'navbar-ripple' });
    wave.addEventListener('animationend', () => wave.remove());
    box.append(wave);
  }

  /** The pill stretches along its way and settles, like something soft moved
   * quickly. The travel itself is the CSS transition on --i. */
  const stretchPill = () =>
    pillShape.animate([{ transform: 'none' }, { transform: 'scale(1.22, 0.86)', offset: 0.4 }, { transform: 'none' }], {
      duration: 420,
      easing: 'ease-out',
    });

  return {
    node,

    /** Lights `key`'s tab; null, or a key not on the bar, lights none. */
    setActive(key) {
      const next = items.get(key) ?? null;
      const nextKey = next?.tab.key ?? null;
      if (nextKey === active) return;
      for (const animation of playing) animation.cancel();
      playing = [];
      active = nextKey;

      for (const item of items.values()) {
        const on = item === next;
        item.button.classList.toggle('active', on);
        if (on) item.button.setAttribute('aria-current', 'page');
        else item.button.removeAttribute('aria-current');
      }
      node.classList.toggle('has-active', Boolean(next));
      if (!next) return;
      node.style.setProperty('--i', next.index);
      // A bar not on the page yet is being set up, not tapped.
      if (node.isConnected && !calm?.matches) playing = [...playIcon(next.icon, next.tab.icon), stretchPill()];
    },

    removeBadge(key) {
      items.get(key)?.button.querySelector('.navbar-badge')?.remove();
    },
  };
}
