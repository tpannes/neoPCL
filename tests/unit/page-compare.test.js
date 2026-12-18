/**
 * Page comparison: changed pixels, the boxes around them, the overlay colors, pages of other
 * sizes and missing pages.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes, comparePages, diffImages } from '../../src/lib/index.js';
import { job, cmd } from '../helpers/pcl-builder.js';

/**
 * A white RGBA image with black squares.
 * @param {number} w Width.
 * @param {number} h Height.
 * @param {number[][]} squares [x, y, size] of each black square.
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray}} Image.
 */
function image(w, h, squares = []) {
  const pixels = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const [x0, y0, s] of squares) {
    for (let y = y0; y < y0 + s; y++) for (let x = x0; x < x0 + s; x++) pixels.fill(0, (y * w + x) * 4, (y * w + x) * 4 + 3);
  }
  return { width: w, height: h, pixels };
}

/**
 * Color of a pixel.
 * @param {Uint8ClampedArray} px RGBA pixels.
 * @param {number} w Width.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {number[]} RGB.
 */
const at = (px, w, x, y) => [...px.slice((y * w + x) * 4, (y * w + x) * 4 + 3)];

test('equal images have no changes, changed areas become boxes', () => {
  const a = image(200, 300, [[20, 20, 10]]);
  assert.deepEqual(diffImages(a, image(200, 300, [[20, 20, 10]])), { width: 200, height: 300, changed: 0, total: 60000, boxes: [] });
  // one square moved, one added far below
  const d = diffImages(a, image(200, 300, [[24, 20, 10], [150, 250, 8]]));
  assert.equal(d.changed, 4 * 10 * 2 + 64);
  assert.equal(d.boxes.length, 2);
  const [top, bottom] = d.boxes;
  assert.ok(top.x <= 20 / 200 && top.x + top.w >= 34 / 200 && top.y <= 20 / 300 && top.y + top.h >= 30 / 300);
  assert.ok(bottom.x <= 150 / 200 && bottom.y <= 250 / 300 && bottom.y > 0.5);
});

test('the overlay shows ink of the left page red, of the right green, shared ink gray', () => {
  const d = diffImages(image(40, 40, [[0, 0, 10], [20, 20, 10]]), image(40, 40, [[0, 0, 10], [20, 0, 10]]), { overlay: true });
  const [r1, g1] = at(d.overlay, 40, 25, 25); // only left
  assert.ok(r1 > 150 && g1 < 100);
  const [r2, g2] = at(d.overlay, 40, 25, 5); // only right
  assert.ok(g2 > r2 + 50);
  const [r3, g3, b3] = at(d.overlay, 40, 5, 5); // both
  assert.ok(r3 === g3 && g3 === b3 && r3 > 150 && r3 < 255);
});

test('pages of other sizes are compared on the larger frame; a missing page is white', () => {
  const d = diffImages(image(10, 10, [[0, 0, 2]]), image(20, 30, [[0, 0, 2]]));
  assert.deepEqual([d.width, d.height, d.changed], [20, 30, 0]);
  const missing = diffImages(image(10, 10, [[2, 2, 3]]), null);
  assert.equal(missing.changed, 9);
});

test('comparePages compares the pages of two jobs', async () => {
  const left = await openJob(fromBytes(job('Hello', cmd('*p', 300, 'x', 900, 'Y'), cmd('*c', 100, 'a', 100, 'b', 0, 'P'), '\f', 'Two')));
  const right = await openJob(fromBytes(job('Hello', cmd('*p', 300, 'x', 1500, 'Y'), cmd('*c', 100, 'a', 100, 'b', 0, 'P'))));
  try {
    const same = await comparePages({ job: left, page: 1 }, { job: left, page: 1 });
    assert.equal(same.changed, 0);
    const moved = await comparePages({ job: left, page: 1 }, { job: right, page: 1 }, { images: true });
    assert.equal(moved.boxes.length, 2);
    // the text at the top is the same: both boxes lie lower on the page
    assert.ok(moved.boxes.every((b) => b.y > 0.2));
    assert.equal(moved.left.width, moved.width);
    assert.equal(moved.overlay.pixels.length, moved.width * moved.height * 4);
    const only = await comparePages({ job: left, page: 2 }, null, { dpi: 50 });
    assert.ok(only.changed > 0);
    assert.equal(only.boxes.length, 1);
  } finally {
    await left.close();
    await right.close();
  }
});
