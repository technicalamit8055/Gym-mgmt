import { h, renderIcon } from '../ui.js';
import { anatomyRenderer, muscleNames } from '../anatomy3d.js';
import { rankArt } from './portalRanks.js';

const rear = new Set(['triceps', 'traps', 'upper_back', 'lower_back', 'lats', 'glutes', 'hamstrings', 'calves']);
const label = name => name[0].toUpperCase() + name.slice(1).replaceAll('_', ' ');
const count = n => n + (n === 1 ? ' set' : ' sets');

export function muscleQuest(rows, ranks, toggle) {
  const sets = Object.fromEntries(rows.map(m => [m.group, m.sets]));
  const details = new Map(ranks?.muscles.map(m => [m.muscle, m]));
  // Full-body sets warm the map like the statistics view, but only targeted
  // sets unlock a pillar. This challenge never modifies athlete points.
  const heat = name => (sets[name] || 0) + (sets.full_body || 0);
  const peak = Math.max(1, ...muscleNames.map(heat));
  const goals = ranks ? ranks.pillars.map(p => ({
    label: p.label,
    muscles: ranks.muscles.filter(m => m.pillar === p.pillar).map(m => m.muscle),
  })) : muscleNames.map(name => ({ label: label(name), muscles: [name] }));
  const earned = goals.filter(g => g.muscles.some(name => sets[name])).length;
  const complete = earned === goals.length;
  const canvas = h('canvas', { role: 'img', 'aria-label': 'Male muscle map. Drag to rotate or choose a muscle below.' });
  const model = anatomyRenderer(canvas);
  const info = h('div', { class: 'mq-info', 'aria-live': 'polite' });
  const picker = h('select', { 'aria-label': 'Inspect muscle', onchange: () => choose(picker.value) },
    h('option', { value: '' }, 'All muscles'),
    muscleNames.map(name => h('option', { value: name }, label(name) + ' · ' + count(sets[name] || 0))));
  let angle = 0;
  let selected = '';
  function draw() {
    model.draw(angle, name => {
      if (!name) return [93,110,132];
      if (name === selected) return [255,191,70];
      const t = heat(name) / peak;
      return t ? [40,156+86*t,184+58*t] : [128,149,172];
    });
  }
  function choose(name, rotate = true) {
    selected = name;
    picker.value = name;
    if (rotate) angle = rear.has(name) ? Math.PI : 0;
    const rank = details.get(name)?.rank;
    const text = name ? count(sets[name] || 0) + ' targeted' :
      sets.full_body ? count(sets.full_body) + ' full body' : 'Tap a muscle';
    info.replaceChildren(...[
      h('strong', {}, name ? label(name) : 'Muscle map'),
      h('span', {}, text),
      rank ? h('div', { class: 'mq-rank' }, rankArt(rank, { size: 32 }),
        h('div', {}, rank.label, h('small', {}, rank.points + ' pts')),
      ) : null,
      rank ? h('small', {}, rank.next ? rank.next.left + ' pts to ' + rank.next.label : 'Max rank') : null,
    ].filter(Boolean));
    draw();
  }
  let drag, frame;
  canvas.onpointerdown = e => {
    if (!e.isPrimary) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, angle, moved: false };
  };
  canvas.onpointermove = e => {
    if (!drag || !e.isPrimary) return;
    const delta = e.clientX - drag.x;
    if (!drag.moved && Math.abs(delta) < 4) return;
    drag.moved = true;
    angle = drag.angle + delta * Math.PI / canvas.clientWidth;
    if (!frame) frame = requestAnimationFrame(() => { frame = null; draw(); });
  };
  canvas.onpointercancel = () => { drag = null; };
  canvas.onpointerup = e => {
    if (!drag || !e.isPrimary) return;
    if (!drag.moved) {
      const hit = model.hit(e);
      choose(hit === selected ? '' : hit, false);
    }
    drag = null;
  };
  const turn = (text, target) => h('button', { type: 'button', onclick: () => { angle = target; draw(); } }, text);
  choose('');
  return h('section', { class: 'mq' },
    h('div', { class: 'mq-header' }, renderIcon('trophy', { size: 18 }),
      h('strong', {}, complete ? 'Quest complete' : 'Balance quest'), earned + '/' + goals.length, toggle),
    h('div', { class: 'mq-track' }, goals.map(g => {
      const done = g.muscles.some(name => sets[name]);
      return h('i', { class: done ? 'earned' : '', title: g.label + (done ? ' trained' : '') });
    })),
    h('small', {}, complete ? 'All groups trained in this period.' :
      'Log a targeted set for each group. Missing ' + goals.filter(g => !g.muscles.some(name => sets[name])).map(g => g.label).join(', ') + '.'),
    h('div', { class: 'mq-stage' },
      h('div', { class: 'mq-figure' }, canvas, h('small', {}, '↔ Drag to rotate')),
      h('div', { class: 'mq-side' }, info,
        h('div', { class: 'mq-key' }, h('span', {}, 'Trained'), h('span', {}, 'Selected')),
        h('div', { class: 'mq-turn' }, turn('Front', 0), turn('Back', Math.PI)))),
    picker,
  );
}
