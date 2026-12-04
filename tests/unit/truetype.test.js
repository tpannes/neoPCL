/**
 * TrueType tests: outline rasterizer (non-zero winding, quadratic curves), composite glyphs,
 * cmap lookup and the substitute fonts.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TrueTypeFont, rasterizeOutline } from '../../src/lib/fonts/truetype.js';
import { assetFont } from '../helpers/pcl-builder.js';
import { unicodeTable, symbolSetValue } from '../../src/lib/fonts/symbol-sets.js';
import { typefaceInfo } from '../../src/lib/fonts/typefaces.js';
import { substituteFile } from '../../src/lib/fonts/substitutes.js';

/**
 * Dot at x, y of a glyph image.
 * @param {object} g Glyph.
 * @param {number} x X.
 * @param {number} y Y (0 = top row).
 * @returns {boolean} Set.
 */
const dot = (g, x, y) => (g.bits[y * g.stride + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
const square = (x0, y0, x1, y1) => ({ x: [x0, x1, x1, x0], y: [y0, y0, y1, y1], on: [true, true, true, true] });
const reversed = (k) => ({ x: [...k.x].reverse(), y: [...k.y].reverse(), on: k.on });

test('square fills exactly its dots', () => {
  const g = rasterizeOutline([square(0, 0, 10, 10)], 1, 1, 12, 600);
  assert.equal(g.width, 10);
  assert.equal(g.height, 10);
  assert.equal(g.top, 10);
  assert.ok(dot(g, 0, 0) && dot(g, 9, 9));
  assert.equal(g.deltaX, 48);
});

test('non-zero winding: same direction fills, opposite direction cuts a hole', () => {
  const outer = square(0, 0, 20, 20);
  const inner = square(5, 5, 15, 15);
  const same = rasterizeOutline([outer, inner], 1, 1, 20, 600);
  assert.ok(dot(same, 10, 10));
  const hole = rasterizeOutline([outer, reversed(inner)], 1, 1, 20, 600);
  assert.ok(!dot(hole, 10, 10));
  assert.ok(dot(hole, 2, 10));
});

test('quadratic curve bulges between its on-curve points', () => {
  // triangle-like shape whose top edge is a curve through an off-curve control point
  const k = { x: [0, 20, 10], y: [0, 0, 40], on: [true, true, false] };
  const g = rasterizeOutline([k], 1, 1, 20, 600);
  // the curve peaks at y = 20 (half the control point height)
  assert.ok(g.height >= 19 && g.height <= 21, `height ${g.height}`);
  assert.ok(dot(g, 10, g.height - 2));
});

test('Liberation Sans: cmap, advance and composite glyph', () => {
  const f = TrueTypeFont.fromFile(assetFont('LiberationSans-Regular.ttf'));
  assert.equal(f.unitsPerEm, 2048);
  const a = f.glyphIndex(0x41);
  const ae = f.glyphIndex(0xc4);
  assert.ok(a > 0 && ae > 0);
  assert.equal(f.advance(a), f.advance(ae));
  // Ä is a composite: its outline has the contours of A plus the two dots
  assert.equal(f.outline(ae).length, f.outline(a).length + 2);
  assert.equal(f.glyphIndex(0x10ffff), 0);
});

test('glyph at 12 pt and 600 dpi has the expected size', () => {
  const f = TrueTypeFont.fromFile(assetFont('LiberationSerif-Regular.ttf'));
  const gid = f.glyphIndex(0x48); // H, cap height 1341/2048 em
  const s = 100 / f.unitsPerEm; // 12 pt at 600 dpi = 100 dots per em
  const g = rasterizeOutline(f.outline(gid), s, s, f.advance(gid) * s, 600);
  assert.ok(Math.abs(g.height - 66) <= 1, `height ${g.height}`);
});

test('symbol sets, typefaces and substitutes', () => {
  assert.equal(symbolSetValue('8U'), 277);
  assert.equal(String.fromCharCode(unicodeTable(277)[0xcc]), 'ä');
  assert.equal(String.fromCharCode(unicodeTable(341)[0x84]), 'ä');
  assert.equal(unicodeTable(621)[0x41], 0xf041);
  assert.equal(unicodeTable(9999), null);
  assert.deepEqual([typefaceInfo(4101).name, typefaceInfo(4101).cls], ['CG Times', 'serif']);
  assert.equal(typefaceInfo(4148).cls, 'sans');
  assert.equal(typefaceInfo(0).cls, 'mono');
  assert.equal(typefaceInfo(12345).name, null);
  assert.equal(substituteFile('serif', true, true), 'LiberationSerif-BoldItalic.ttf');
});

test('CFF OpenType fonts are rejected with a message', () => {
  const otto = new Uint8Array(64);
  otto.set([0x4f, 0x54, 0x54, 0x4f]);
  assert.throws(() => TrueTypeFont.fromFile(otto), /CFF/);
});
