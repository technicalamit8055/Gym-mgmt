import test from 'node:test';
import assert from 'node:assert/strict';
import { RANKED_MUSCLES } from '../src/muscleRankEngine.js';
import { anatomyRenderer, muscleNames } from '../public/js/anatomy3d.js';

test('every ranked muscle is selectable on the rotating anatomy model', () => {
  const canvas = {
    getContext: () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
    }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: canvas.width, height: canvas.height }),
  };
  const model = anatomyRenderer(canvas);
  const found = new Set();
  for (const angle of [0, Math.PI, Math.PI / 2]) {
    model.draw(angle, () => [100, 150, 200]);
    for (let y = 0; y < canvas.height; y += 4) {
      for (let x = 0; x < canvas.width; x += 4) {
        const muscle = model.hit({ clientX: x, clientY: y });
        if (muscle) found.add(muscle);
      }
    }
  }
  assert.deepEqual(muscleNames, [...RANKED_MUSCLES].sort());
  assert.deepEqual([...found].sort(), muscleNames);
});
