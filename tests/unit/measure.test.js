/**
 * Measuring on the pages (FR-033 to FR-036): geometry of the rectangles in device dots and the
 * sizes shown in millimetres.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rectBetween, moveRect, resizeRect, dotsToMm, formatMm, MeasureLayer } from '../../src/viewer/views/measure.js';

/** An A4 page at 600 dpi. */
const PAGE = { w: 4960, h: 7016 };
const R = { x: 1000, y: 2000, w: 600, h: 300 };

test('a rectangle can be drawn in every direction and ends at the edge of the sheet', () => {
  const corners = [[{ x: 1000, y: 2000 }, { x: 1600, y: 2300 }], [{ x: 1600, y: 2000 }, { x: 1000, y: 2300 }]];
  for (const [a, b] of corners) {
    assert.deepEqual(rectBetween(a, b, PAGE), R);
    assert.deepEqual(rectBetween(b, a, PAGE), R);
  }
  assert.deepEqual(rectBetween({ x: 4900, y: 100 }, { x: 9000, y: -50 }, PAGE), { x: 4900, y: 0, w: 60, h: 100 });
  // as thin as a line
  assert.deepEqual(rectBetween({ x: 10, y: 50 }, { x: 400, y: 50 }, PAGE), { x: 10, y: 50, w: 390, h: 0 });
});

test('a moved rectangle keeps its size, also at the edges of the sheet', () => {
  assert.deepEqual(moveRect(R, 25, -40, PAGE), { x: 1025, y: 1960, w: 600, h: 300 });
  assert.deepEqual(moveRect(R, -5000, -5000, PAGE), { x: 0, y: 0, w: 600, h: 300 });
  assert.deepEqual(moveRect(R, 9000, 9000, PAGE), { x: 4360, y: 6716, w: 600, h: 300 });
});

test('only the edges dragged move, past the opposite edge the rectangle turns over', () => {
  assert.deepEqual(resizeRect(R, 'e', 50, 70, PAGE), { x: 1000, y: 2000, w: 650, h: 300 });
  assert.deepEqual(resizeRect(R, 'n', 50, 70, PAGE), { x: 1000, y: 2070, w: 600, h: 230 });
  assert.deepEqual(resizeRect(R, 'nw', -100, -100, PAGE), { x: 900, y: 1900, w: 700, h: 400 });
  assert.deepEqual(resizeRect(R, 'se', 9000, 9000, PAGE), { x: 1000, y: 2000, w: 3960, h: 5016 });
  assert.deepEqual(resizeRect(R, 'w', 700, 0, PAGE), { x: 1600, y: 2000, w: 100, h: 300 });
});

test('sizes are shown in millimetres with one decimal in the format of the language', () => {
  assert.equal(dotsToMm(600, 600), 25.4);
  assert.equal(formatMm(dotsToMm(PAGE.w, 600), 'en'), '210.0');
  assert.equal(formatMm(dotsToMm(PAGE.w, 600), 'de'), '210,0');
  assert.equal(formatMm(dotsToMm(1000, 600), 'de'), '42,3');
  assert.equal(formatMm(0, 'en'), '0.0');
});

test('measurements on pages the job no longer has are dropped', () => {
  const target = { addEventListener: () => {} };
  globalThis.document = target;
  try {
    const layer = new MeasureLayer({ element: target, pageOf: () => null, scale: () => 1, dpi: () => 600 });
    layer.setJob(1, 3);
    layer.byPage.set(1, [{ ...R }]);
    layer.byPage.set(3, [{ ...R }, { ...R }]);
    assert.equal(layer.count, 3);
    layer.setJob(2, 1);
    assert.equal(layer.count, 0);
    layer.setJob(1, 3);
    assert.equal(layer.count, 3);
    layer.setJob(1, 2);
    assert.equal(layer.count, 1);
  } finally {
    delete globalThis.document;
  }
});
