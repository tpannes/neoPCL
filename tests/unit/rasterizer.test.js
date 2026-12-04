/**
 * Rasterizer tests: ROP3 against the reference definition (PCL 5 Color TRM chapter 5), the
 * transparency modes and scaling down with coverage.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rop3, renderMarks } from '../../src/lib/render/rasterizer.js';

/**
 * Reference ROP3 for one bit: bit (T·4 + S·2 + D) of the code.
 * @param {number} code ROP3 code.
 * @param {number} s Source byte.
 * @param {number} t Texture byte.
 * @param {number} d Destination byte.
 * @returns {number} Result byte.
 */
function reference(code, s, t, d) {
  let r = 0;
  for (let bit = 0; bit < 8; bit++) {
    const idx = (((t >> bit) & 1) << 2) | (((s >> bit) & 1) << 1) | ((d >> bit) & 1);
    if ((code >> idx) & 1) r |= 1 << bit;
  }
  return r;
}

test('ROP3 matches the reference for all 256 codes', () => {
  const samples = [0x00, 0xff, 0x0f, 0xf0, 0x55, 0xaa, 0x3c, 0x81];
  for (let code = 0; code < 256; code++) {
    for (const s of samples) for (const t of samples) for (const d of samples) {
      assert.equal(rop3(code, s, t, d), reference(code, s, t, d), `code ${code} s ${s} t ${t} d ${d}`);
    }
  }
});

const black = { color: [0, 0, 0], density: 1, image: null, rop: 252, st: false, pt: false };

/**
 * Pixel color at x, y.
 * @param {{width: number, pixels: Uint8ClampedArray}} img Image.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {number[]} RGB.
 */
const px = (img, x, y) => [...img.pixels.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];

test('black rectangle at full scale', () => {
  const img = renderMarks([{ t: 'rect', x: 2, y: 2, w: 4, h: 3, paint: black }], { width: 10, height: 10 }, { scale: 1 });
  assert.deepEqual(px(img, 2, 2), [0, 0, 0]);
  assert.deepEqual(px(img, 5, 4), [0, 0, 0]);
  assert.deepEqual(px(img, 6, 4), [255, 255, 255]);
  assert.deepEqual(px(img, 1, 2), [255, 255, 255]);
});

test('scaling down averages coverage', () => {
  // a 1-dot-wide black line in a 2×2 output cell covers half of it
  const img = renderMarks([{ t: 'rect', x: 0, y: 0, w: 1, h: 2, paint: black }], { width: 4, height: 4 }, { scale: 0.5 });
  const [r] = px(img, 0, 0);
  assert.ok(r > 100 && r < 160, `half coverage gives mid gray, got ${r}`);
});

test('white fill over black (texture white, default ROP 252)', () => {
  const white = { ...black, color: [255, 255, 255] };
  const img = renderMarks([
    { t: 'rect', x: 0, y: 0, w: 10, h: 10, paint: black },
    { t: 'rect', x: 2, y: 2, w: 2, h: 2, paint: white },
  ], { width: 10, height: 10 }, { scale: 1 });
  assert.deepEqual(px(img, 3, 3), [255, 255, 255]);
  assert.deepEqual(px(img, 5, 5), [0, 0, 0]);
});

test('ROP 204 (source only) prints the black rectangle shape whatever the texture', () => {
  const white = { ...black, color: [255, 255, 255], rop: 204 };
  const img = renderMarks([
    { t: 'rect', x: 0, y: 0, w: 10, h: 10, paint: black },
    { t: 'rect', x: 2, y: 2, w: 2, h: 2, paint: white },
  ], { width: 10, height: 10 }, { scale: 1 });
  assert.deepEqual(px(img, 3, 3), [0, 0, 0]);
});

test('region renders a part of the page', () => {
  const img = renderMarks([{ t: 'rect', x: 5, y: 5, w: 2, h: 2, paint: black }], { width: 10, height: 10 },
    { scale: 1, region: { x: 4, y: 4, width: 4, height: 4 } });
  assert.equal(img.width, 4);
  assert.deepEqual(px(img, 1, 1), [0, 0, 0]);
  assert.deepEqual(px(img, 0, 0), [255, 255, 255]);
});
