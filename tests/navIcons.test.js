import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_MOTION_MS, NAV_ICONS } from '../public/js/navIcons.js';

const solidShapes = (def) => [...(def.body ?? []), ...(def.stroke ?? []), ...(def.cut ?? [])];

for (const [name, def] of Object.entries(NAV_ICONS)) {
  test(`${name}: has an idle outline, a solid drawing and a motion`, () => {
    assert.ok(def.line?.length, 'no idle outline');
    assert.ok(solidShapes(def).length, 'no solid drawing');
    assert.ok(def.motion?.length, 'no motion');
  });

  test(`${name}: every step moves a part that exists, and every part moves`, () => {
    const drawn = new Set(solidShapes(def).map((shape) => shape.part).filter(Boolean));
    const moved = new Set(def.motion.map((step) => step.part).filter(Boolean));
    assert.deepEqual([...moved].sort(), [...drawn].sort());
  });

  test(`${name}: each part is moved by one step only`, () => {
    // Two steps on one part would fight over its transform and its origin.
    const parts = def.motion.map((step) => step.part);
    assert.equal(new Set(parts).size, parts.length);
  });

  test(`${name}: the sequence is over within ${MAX_MOTION_MS} ms`, () => {
    for (const step of def.motion) assert.ok(step.delay + step.duration <= MAX_MOTION_MS, `${step.part ?? 'whole icon'} runs past it`);
  });

  test(`${name}: each step ends where the still icon rests`, () => {
    for (const { part, frames } of def.motion) {
      const last = frames.at(-1);
      // A part hidden at rest (the home icon's door) has to end out of sight.
      const hidden = solidShapes(def).some((shape) => shape.part === part && shape.opacity === 0);
      if (hidden) assert.match(last.transform, /scale[XY]?\(0\)/);
      else if (last.transform) assert.match(last.transform, /^(none|rotate\(-?0deg\))$/);
      if ('strokeDashoffset' in last) assert.equal(last.strokeDashoffset, '0');
    }
  });
}
