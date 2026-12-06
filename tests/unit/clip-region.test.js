/**
 * Clip regions (research X6): spans of interior and exterior parts, and the clipped depositor.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClipRegion, clipDepositor } from '../../src/lib/render/clip-region.js';

const square = (x0, y0, x1, y1) => [x0, y0, x1, y0, x1, y1, x0, y1];

test('interior and exterior parts intersect', () => {
  const r = new ClipRegion([
    { polys: [square(0, 0, 100, 100)], rule: 'nonzero', exterior: false },
    { polys: [square(40, 40, 60, 60)], rule: 'nonzero', exterior: true },
  ]);
  assert.ok(r.contains(10, 50));
  assert.ok(!r.contains(50, 50));
  assert.ok(!r.contains(150, 50));
  assert.deepEqual(r.bounds(), [0, 0, 100, 100]);
});

test('the clipped depositor ends on strip boundaries that rounding moves (scale 1/30)', () => {
  const r = new ClipRegion([{ polys: [square(0, 0, 10000, 10000)], rule: 'nonzero', exterior: false }]);
  for (const scale of [0.0333, 0.05, 0.1296, 1 / 3]) {
    const step = 1 / (4 * scale);
    let h = 0;
    const dep = clipDepositor(r, step, (x0, y0, x1, y1) => { h += y1 - y0; });
    for (let k = 0; k < 200; k++) dep(0, k * step, 10, k * step + 3 * step, 0, 0, 0);
    assert.ok(Math.abs(h - 200 * 3 * step) < 1e-6, `scale ${scale}`);
  }
});
