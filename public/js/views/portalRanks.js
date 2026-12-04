import * as sound from '../sound.js';
import { h, openModal, renderIcon, svg } from '../ui.js';

/**
 * Muscle ranks in the member app: the Workout tab's summary card and the
 * screen behind it. Both draw what GET /api/portal/workouts/ranks returns (see
 * src/muscleRankEngine.js); the fetching and the screen chrome stay in
 * portal.js.
 *
 * Tier colours are the fixed --tier-* roles (dark-steel skill): text, the
 * emblem's outline and the thin progress fill use the tier itself, and any
 * fill behind text is its 16% tint (.rank-chip). The one key number, the
 * athlete's points, uses --num-accent; nothing else on the screen is accented
 * except the comeback boost, which is a live state.
 */

const pts = (n) => `${Math.max(0, Math.floor(n)).toLocaleString()} pts`;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const listOf = (names) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/* ── Pieces ───────────────────────────────────────────────────────────── */

const SHIELD = 'M20 2.5 36.5 8.5V21c0 10-7 17.4-16.5 20.5C10.5 38.4 3.5 31 3.5 21V8.5Z';
/** Where the chevrons sit for division I, II and III. */
const CHEVRONS = [[19], [15, 23], [11, 19, 27]];

/** The tier's shield with one to three chevrons for the division. */
export function rankEmblem(rank, { size = 40 } = {}) {
  return svg(
    'svg',
    {
      class: 'rk-emblem rk-tier',
      'data-tier': rank.tier,
      viewBox: '0 0 40 44',
      width: size,
      height: Math.round(size * 1.1),
      'aria-hidden': 'true',
    },
    svg('path', { class: 'rk-shield', d: SHIELD }),
    ...CHEVRONS[rank.index % 3].map((y) => svg('path', { class: 'rk-chev', d: `M13 ${y + 4}L20 ${y}L27 ${y + 4}` })),
  );
}

/**
 * Painted tier emblems, one per tier, at /images/ranks/<tier>.webp: square,
 * transparent, about 512 px (made from the user's artwork with the
 * art-requests skill). A tier listed here shows its picture wherever a rank is
 * drawn (the hero, the Workout tab card, pillar rows, the rank-up); the SVG
 * shield stands in for any tier not listed. The division is always spelled out
 * beside it ("Gold II"), so the art is per tier only.
 */
const RANK_ART = new Set(['silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'radiant']);
const artSrc = (tier) => `/images/ranks/${tier}.webp`;

/** A rank picture: the painted emblem if there is one, else the shield. */
export function rankArt(rank, { size = 64 } = {}) {
  if (!RANK_ART.has(rank.tier)) return rankEmblem(rank, { size });
  return h('img', { class: 'rk-art', src: artSrc(rank.tier), alt: '', width: size, height: size, decoding: 'async' });
}

/** Waits briefly for the emblems a takeover shows, so none pops in mid-animation. */
function artReady(ranks, ms = 700) {
  const loads = ranks
    .filter((rank) => RANK_ART.has(rank.tier))
    .map((rank) => {
      const img = new Image();
      img.src = artSrc(rank.tier);
      return img.decode().catch(() => {});
    });
  return Promise.race([Promise.all(loads), new Promise((resolve) => setTimeout(resolve, ms))]);
}

const chip = (rank) => h('span', { class: 'rank-chip', 'data-tier': rank.tier }, rank.label);

/** Progress to the next step, filled in the tier's colour. */
function progressBar(rank, label) {
  return h(
    'span',
    {
      class: 'rk-bar rk-tier',
      'data-tier': rank.tier,
      role: 'progressbar',
      'aria-label': label,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(rank.progress * 100)),
      style: `--p:${rank.progress}`,
    },
    h('b'),
  );
}

const nextLine = (rank) => (rank.next ? `${pts(rank.next.left)} to ${rank.next.label}` : 'Top rank');

/** The pillars' display names, keyed for the strongest/weakest line. */
const pillarName = (ranks, key) => ranks.pillars.find((p) => p.pillar === key)?.label ?? key;

/** "Strongest Chest · Weakest Core", once there is something to compare. */
function balanceLine(ranks) {
  const { strongest, weakest } = ranks.athlete;
  if (!strongest || strongest === weakest) return null;
  return h(
    'p',
    { class: 'rk-balance' },
    h('span', {}, 'Strongest ', h('strong', {}, pillarName(ranks, strongest))),
    h('span', {}, 'Weakest ', h('strong', {}, pillarName(ranks, weakest))),
  );
}

const boostedMuscles = (ranks) => ranks.muscles.filter((m) => m.boost);

/* ── Workout tab card ─────────────────────────────────────────────────── */

/** The athlete rank at a glance; the whole card opens the screen. */
export function ranksCard({ ranks, onOpen }) {
  const { rank } = ranks.athlete;
  const boosted = boostedMuscles(ranks);
  return h(
    'div',
    { class: 'wo-block' },
    h('div', { class: 'wo-head' }, h('h3', {}, 'Muscle ranks')),
    h(
      'button',
      { class: 'wo-card rk-summary', type: 'button', onclick: onOpen, 'aria-label': `Athlete rank ${rank.label}, ${pts(rank.points)}. Open muscle ranks` },
      rankArt(rank, { size: 44 }),
      h(
        'span',
        { class: 'rk-summary-main' },
        h('span', { class: 'rk-summary-top' }, h('strong', { class: 'rk-tier-text rk-tier', 'data-tier': rank.tier }, rank.label), h('span', { class: 'rk-points' }, pts(rank.points))),
        progressBar(rank, `Progress to ${rank.next?.label ?? 'top rank'}`),
        h('small', {}, boosted.length ? `${ranks.rules.boost_multiplier}× points on ${plural(boosted.length, 'muscle')}` : nextLine(rank)),
      ),
      renderIcon('chevronRight', { size: 18, class: 'rk-summary-go' }),
    ),
  );
}

/* ── The screen ───────────────────────────────────────────────────────── */

function athleteHero(ranks) {
  const { rank } = ranks.athlete;
  const last = ranks.decay.recent[0];
  const recentDecay = last && last.points_lost > 0 && daysBetween(last.on, ranks.as_of) < 7 ? last : null;
  return h(
    'section',
    { class: 'rk-card rk-hero' },
    h(
      'div',
      { class: 'rk-hero-top' },
      rankArt(rank, { size: 64 }),
      h(
        'div',
        { class: 'rk-hero-id' },
        h('span', { class: 'rk-caption' }, 'Athlete rank'),
        h('strong', { class: 'rk-hero-label rk-tier-text rk-tier', 'data-tier': rank.tier }, rank.label),
        h('span', { class: 'rk-hero-points' }, rank.points.toLocaleString(), h('small', {}, 'pts')),
      ),
    ),
    progressBar(rank, `Progress to ${rank.next?.label ?? 'top rank'}`),
    h('div', { class: 'rk-hero-next' }, h('span', {}, nextLine(rank)), rank.next ? h('span', {}, `${Math.round(rank.progress * 100)}%`) : null),
    balanceLine(ranks),
    recentDecay
      ? h(
        'p',
        { class: 'rk-note' },
        `Last week: ${plural(recentDecay.missed, 'planned day')} missed, so your muscles lost up to ${Math.round((1 - (1 - ranks.decay.per_missed_day) ** recentDecay.missed) * 100)}% of their points.`,
      )
      : null,
  );
}

function boostNotice(ranks) {
  const boosted = boostedMuscles(ranks);
  if (!boosted.length) return null;
  return h(
    'section',
    { class: 'rk-card rk-boost' },
    h('span', { class: 'rk-boost-icon' }, renderIcon('zap', { size: 20 })),
    h(
      'div',
      {},
      h('strong', {}, `Comeback boost: ${ranks.rules.boost_multiplier}× points`),
      h('p', {}, `${listOf(boosted.map((m) => m.label))} ${boosted.length === 1 ? 'earns' : 'earn'} double until back at ${boosted.length === 1 ? 'its' : 'their'} peak rank.`),
    ),
  );
}

function muscleRow(muscle) {
  const { rank } = muscle;
  const meta = [
    muscle.sets ? plural(muscle.sets, 'set') : null,
    muscle.assist_sets ? `${muscle.assist_sets.toLocaleString()} assisting` : null,
    muscle.peak.index > rank.index && !muscle.boost ? `Peak ${muscle.peak.label}` : null,
  ].filter(Boolean);
  return h(
    'li',
    { class: 'rk-muscle' },
    h('span', { class: 'rk-muscle-name' }, h('span', {}, muscle.label), h('span', { class: 'rk-points' }, pts(rank.points))),
    chip(rank),
    progressBar(rank, `${muscle.label}: progress to ${rank.next?.label ?? 'top rank'}`),
    meta.length || muscle.boost
      ? h(
        'span',
        { class: 'rk-muscle-meta' },
        muscle.boost ? h('span', { class: 'rk-boost-tag' }, renderIcon('zap', { size: 12, stroke: 2.2 }), `${muscle.boost.multiplier}× until ${muscle.boost.until}`) : null,
        meta.length ? h('span', {}, meta.join(' · ')) : null,
      )
      : null,
  );
}

function pillarRow(pillar, muscles) {
  const { rank } = pillar;
  return h(
    'details',
    { class: 'rk-pillar' },
    h(
      'summary',
      {},
      rankArt(rank, { size: 32 }),
      h(
        'span',
        { class: 'rk-pillar-top' },
        h('strong', {}, pillar.label),
        pillar.boosted ? h('span', { class: 'rk-boost-dot', title: 'Comeback boost' }, renderIcon('zap', { size: 12, stroke: 2.2 })) : null,
        h('span', { class: 'rk-points' }, pts(rank.points)),
      ),
      chip(rank),
      renderIcon('chevronDown', { size: 18, class: 'rk-pillar-chevron' }),
      progressBar(rank, `${pillar.label}: progress to ${rank.next?.label ?? 'top rank'}`),
    ),
    h('ul', { class: 'rk-muscles' }, ...muscles.map(muscleRow)),
  );
}

/** The screen's body: athlete hero, any comeback boost, then the seven
 * pillars, each opening to its muscles. */
export function ranksScreen(ranks) {
  const byPillar = (key) => ranks.muscles.filter((m) => m.pillar === key);
  const fresh = ranks.athlete.rank.points === 0 && ranks.muscles.every((m) => !m.sets && !m.assist_sets);
  return h(
    'div',
    { class: 'rk' },
    athleteHero(ranks),
    fresh ? h('p', { class: 'rk-empty' }, 'Log a workout to start ranking your muscles. Every working set counts.') : null,
    boostNotice(ranks),
    h('h3', { class: 'rk-section' }, 'Pillars'),
    h('div', { class: 'rk-card rk-pillars' }, ...ranks.pillars.map((p) => pillarRow(p, byPillar(p.pillar)))),
  );
}

/* ── How ranks work ───────────────────────────────────────────────────── */

/** The rules and the ladder, from the same numbers the server ranks with. */
export function openRanksGuide(ranks) {
  const { rules, decay } = ranks;
  const section = (title, ...body) => h('section', { class: 'rk-guide-part' }, h('h4', {}, title), ...body);
  openModal({
    title: 'How ranks work',
    body: h(
      'div',
      { class: 'rk-guide' },
      section(
        'Earning points',
        h(
          'p',
          {},
          `Every completed working set earns ${rules.points_per_set} points for the muscle it targets and ${rules.secondary_points} for each muscle that assists it. Warm-up sets don't count.`,
        ),
      ),
      section(
        'Pillars and athlete rank',
        h('p', {}, 'Each pillar mixes the points of its muscles. Your athlete rank is the average of all seven pillars, so a weak pillar holds it back.'),
      ),
      section(
        'Missed days',
        h(
          'p',
          {},
          `When a week ends short of your weekly goal, every muscle loses ${Math.round(decay.per_missed_day * 100)}% of its points for each missed day. A muscle never drops below ${Math.round(decay.floor * 100)}% of its best, and a week you freeze doesn't count.`,
        ),
      ),
      section(
        'Comeback boost',
        h('p', {}, `A muscle that drops below its best rank earns ${rules.boost_multiplier}× points until it's back.`),
      ),
      section(
        'Ranks',
        h(
          'ol',
          { class: 'rk-ladder' },
          ...rules.ladder.map((tier) =>
            h(
              'li',
              {},
              h('span', { class: 'rank-chip', 'data-tier': tier.tier }, tier.label),
              h('span', { class: 'rk-points' }, `from ${pts(tier.divisions[0].at)}`),
            ),
          ),
        ),
        h('p', { class: 'rk-note' }, 'Each rank has three divisions, I to III.'),
      ),
    ),
  });
}

/* ── After a workout ──────────────────────────────────────────────────── */

const TIER_CONFETTI = ['silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'radiant'];
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** The one rank the moment is about: the athlete's if it moved; otherwise
 * the highest rank reached by a pillar or by a muscle that hit a new tier,
 * a new tier winning a tie, then a pillar over a muscle. */
function heroOf(changes) {
  if (changes.athlete.up) return { subject: 'Athlete rank', ...changes.athlete.up };
  const candidates = [
    ...changes.pillars.map((p) => ({ subject: `${p.label} pillar`, key: `p:${p.pillar}`, pillar: true, ...p })),
    ...changes.muscles.filter((m) => m.tier_up).map((m) => ({ subject: m.label, key: `m:${m.muscle}`, pillar: false, ...m })),
  ];
  candidates.sort((a, b) => b.to.index - a.to.index || Number(b.tier_up) - Number(a.tier_up) || Number(b.pillar) - Number(a.pillar));
  return candidates[0] ?? null;
}

/** Every other rank that moved, then any muscle back at its peak. The sole
 * muscle of a pillar (Chest, Shoulders, Core) is left out when its pillar
 * moved the same way: the pillar row already says it. */
function otherChanges(changes, hero) {
  const pillarMove = new Map(changes.pillars.map((p) => [p.pillar, `${p.from.index}-${p.to.index}`]));
  const echoes = (m) => m.sole && pillarMove.get(m.pillar) === `${m.from.index}-${m.to.index}`;
  const moved = changes.muscles.filter((m) => hero.key !== `m:${m.muscle}` && !echoes(m));
  const rows = [
    ...changes.pillars.filter((p) => hero.key !== `p:${p.pillar}`).map((p) => ({ label: `${p.label} pillar`, from: p.from, to: p.to })),
    ...moved.map((m) => ({ label: m.label, from: m.from, to: m.to })),
  ];
  // A muscle that moved up and got back to its peak in the same workout is
  // already listed with its new rank, so it doesn't get a second row.
  const listed = new Set(moved.map((m) => m.muscle));
  const comebacks = changes.comebacks.filter((c) => !listed.has(c.muscle)).map((c) => ({ label: c.label, comeback: c.rank }));
  return [...rows, ...comebacks];
}

function changeRow(row, i) {
  return h(
    'li',
    { style: `--i:${i}` },
    h('span', { class: 'rk-up-row-name' }, row.label),
    row.comeback
      ? h('span', { class: 'rk-up-row-change' }, h('span', { class: 'rk-up-back' }, 'Back at peak'), chip(row.comeback))
      : h('span', { class: 'rk-up-row-change' }, chip(row.from), renderIcon('arrowRight', { size: 14, class: 'rk-up-arrow' }), chip(row.to)),
  );
}

/**
 * The full-screen rank-up after a workout: the old emblem gives way to the
 * new one, the new rank is named, and everything else that moved is listed
 * beneath. Resolves once the member taps Continue (or presses Escape), so the
 * caller can open the workout summary next.
 */
export function celebrateRankUp(changes) {
  const hero = heroOf(changes);
  if (!hero) return Promise.resolve();
  const still = calm();
  const others = otherChanges(changes, hero);
  const shown = others.slice(0, 5);

  return artReady([hero.from, hero.to]).then(() => new Promise((resolve) => {
    sound.playRankUp({ tierUp: hero.tier_up });
    const confetti = hero.tier_up && !still
      ? h(
        'div',
        { class: 'rk-up-confetti', 'aria-hidden': 'true' },
        ...Array.from({ length: 44 }, (_, i) =>
          h('i', {
            style: [
              `--x:${Math.round(Math.random() * 100)}vw`,
              `--drift:${Math.round((Math.random() - 0.5) * 160)}px`,
              `--spin:${Math.round(360 + Math.random() * 720)}deg`,
              `--delay:${(0.85 + Math.random() * 0.5).toFixed(2)}s`,
              `--dur:${(2.2 + Math.random() * 1.6).toFixed(2)}s`,
              // Mostly the new tier's colour, with a few of the others.
              `--c:var(--tier-${i % 3 ? hero.to.tier : TIER_CONFETTI[i % TIER_CONFETTI.length]})`,
            ].join(';'),
          }),
        ),
      )
      : null;

    const done = h('button', { class: 'btn primary block', type: 'button', onclick: () => close() }, 'Continue');
    const overlay = h(
      'div',
      {
        class: `rk-up${hero.tier_up ? ' is-tier' : ''}${still ? ' is-still' : ''}`,
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'rk-up-title',
        'aria-describedby': 'rk-up-sub',
      },
      confetti,
      h(
        'div',
        { class: 'rk-up-card rk-tier', 'data-tier': hero.to.tier },
        h('span', { class: 'rk-up-kicker' }, hero.tier_up ? 'New tier' : 'Rank up'),
        h(
          'div',
          { class: 'rk-up-stage' },
          h('span', { class: 'rk-up-wave', 'aria-hidden': 'true' }),
          h('span', { class: 'rk-up-from' }, rankArt(hero.from, { size: 128 })),
          h('span', { class: 'rk-up-to' }, rankArt(hero.to, { size: 128 })),
        ),
        h('h2', { id: 'rk-up-title', class: 'rk-up-title rk-tier-text rk-tier', 'data-tier': hero.to.tier }, hero.to.label),
        h('p', { id: 'rk-up-sub', class: 'rk-up-sub' }, `${hero.subject} · up from ${hero.from.label}`),
        shown.length
          ? h(
            'ul',
            { class: 'rk-up-list' },
            ...shown.map(changeRow),
            others.length > shown.length ? h('li', { class: 'rk-up-more', style: `--i:${shown.length}` }, `and ${plural(others.length - shown.length, 'more rank')}`) : null,
          )
          : null,
        changes.earned ? h('p', { class: 'rk-up-earned' }, h('strong', {}, `+${changes.earned.toLocaleString()}`), ' rank points this workout') : null,
        done,
      ),
    );

    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    function close() {
      document.removeEventListener('keydown', onKey);
      overlay.classList.add('is-leaving');
      setTimeout(() => {
        overlay.remove();
        resolve();
      }, still ? 0 : 220);
    }
    document.addEventListener('keydown', onKey);
    document.body.append(overlay);
    done.focus({ preventScroll: true });
  }));
}

/**
 * The workout summary's rank block: the points this session earned, the
 * muscles that earned most, and any of them that moved up a rank.
 */
export function rankProgressBlock(changes) {
  if (!changes?.earned) return null;
  const movedTo = new Map(changes.muscles.map((m) => [m.muscle, m.to]));
  const top = changes.gains.slice(0, 3);
  return h(
    'section',
    { class: 'rk-gain' },
    h(
      'div',
      { class: 'rk-gain-head' },
      h('span', { class: 'rk-gain-total' }, h('strong', {}, `+${changes.earned.toLocaleString()}`), h('small', {}, 'rank points')),
      h('span', { class: 'rk-gain-athlete' }, h('small', {}, 'Athlete'), chip(changes.athlete.rank)),
    ),
    h(
      'ul',
      { class: 'rk-gain-list' },
      ...top.map((gain) => {
        const moved = movedTo.get(gain.muscle);
        return h(
          'li',
          {},
          h('span', { class: 'rk-gain-name' }, gain.label),
          h(
            'span',
            { class: 'rk-gain-pts' },
            `+${gain.points.toLocaleString()}`,
            gain.bonus > 0 ? h('span', { class: 'rk-boost-tag' }, renderIcon('zap', { size: 12, stroke: 2.2 }), `${changes.boost_multiplier}×`) : null,
          ),
          h(
            'span',
            { class: 'rk-gain-rank' },
            moved ? h('span', { class: 'rk-gain-up rk-tier-text rk-tier', 'data-tier': moved.tier, title: 'Ranked up' }, renderIcon('arrowUp', { size: 14, stroke: 2.4 })) : null,
            chip(gain.rank),
          ),
        );
      }),
    ),
    changes.gains.length > top.length ? h('p', { class: 'rk-note' }, `+${plural(changes.gains.length - top.length, 'more muscle')} trained`) : null,
  );
}
