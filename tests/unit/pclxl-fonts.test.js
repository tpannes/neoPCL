/**
 * Tests of PCL XL font data (XL20 App. L, App. P; FDL §3, §4): font header segments, bitmap and
 * TrueType characters of classes 0–2, and the printer-resident font names with their substitutes
 * and style hints for unknown names.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFontHeader, parseChar, residentFont, XlTrueType } from '../../src/lib/pclxl/fonts.js';
import { fontHeader, bitmapChar, brSegment, gtSegment, trueTypeChar } from '../helpers/pxl-builder.js';
import { assetFont } from '../helpers/pcl-builder.js';

const ttf = assetFont('LiberationSans-Regular.ttf');

test('bitmap font header with a BR segment', () => {
  const h = parseFontHeader(fontHeader({ scaling: 'bitmap', chars: 3, symbolSet: 629, segments: [brSegment(600)] }));
  assert.equal(h.error, null);
  assert.equal(h.bitmap, true);
  assert.equal(h.chars, 3);
  assert.equal(h.symbolSet, 629);
  assert.equal(h.resolution, 600);
});

test('TrueType font header reads the GT table directory', () => {
  const h = parseFontHeader(fontHeader({ scaling: 'truetype', segments: [gtSegment(ttf)] }));
  assert.equal(h.error, null);
  assert.deepEqual([...h.tables.keys()].sort(), ['head', 'hhea', 'hmtx', 'maxp']);
  const tt = new XlTrueType(h);
  assert.equal(tt.ttf.unitsPerEm, 2048);
});

test('malformed font headers are reported, not thrown', () => {
  assert.match(parseFontHeader(Uint8Array.of(0, 0, 2)).error, /shorter/);
  assert.match(parseFontHeader(fontHeader({ scaling: 'bitmap', segments: [] })).error, /BR/);
  assert.match(parseFontHeader(fontHeader({ scaling: 'truetype', segments: [] })).error, /GT/);
  const long = fontHeader({ scaling: 'bitmap', segments: [brSegment(300)] });
  assert.match(parseFontHeader(long.subarray(0, 16)).error, /longer/);
  assert.match(parseFontHeader(long.subarray(0, 12)).error, /cut off/);
});

test('bitmap characters keep offsets and rows', () => {
  const c = parseChar(bitmapChar({ left: -2, top: 9, width: 10, height: 2, rows: [[1, 0, 0, 0, 0, 0, 0, 0, 0, 1], [0, 1]] }));
  assert.equal(c.kind, 'bitmap');
  assert.deepEqual([c.left, c.top, c.width, c.height, c.stride], [-2, 9, 10, 2, 2]);
  assert.deepEqual([...c.bits], [0x80, 0x40, 0x40, 0x00]);
});

test('TrueType characters of classes 0, 1 and 2', () => {
  const c0 = parseChar(trueTypeChar(ttf, 43));
  assert.deepEqual([c0.kind, c0.cls, c0.gid, c0.advance], ['truetype', 0, 43, null]);
  const c1 = parseChar(trueTypeChar(ttf, 40, { cls: 1, lsb: 5, advance: 1366 }));
  assert.deepEqual([c1.cls, c1.gid, c1.advance], [1, 40, 1366]);
  const c2 = parseChar(trueTypeChar(ttf, 47, { cls: 2, advance: 1139, tsb: 7 }));
  assert.deepEqual([c2.cls, c2.gid, c2.advance], [2, 47, 1139]);
  assert.equal(c0.data.length + 6, trueTypeChar(ttf, 43).length);
  assert.equal(parseChar(Uint8Array.of(1, 7, 0, 2)), null);
  assert.equal(parseChar(Uint8Array.of(9, 0)), null);
});

test('resident font names: base name, enhancement and substitute', () => {
  const cases = [
    ['Arial         Bd', 'Arial', 'LiberationSans-Bold.ttf'],
    ['TimeNewRmn    BdIt', 'TimeNewRmn', 'LiberationSerif-BoldItalic.ttf'],
    ['Garamond Krsv', 'Garamond', 'LiberationSerif-Italic.ttf'],
    ['Courier         ', 'Courier', 'LiberationMono-Regular.ttf'],
    ['LetterGothic  Bd', 'LetterGothic', 'LiberationMono-Bold.ttf'],
    ['CG Times      It', 'CG Times', 'LiberationSerif-Italic.ttf'],
    ['Univers     MdCd', 'Univers', 'LiberationSans-Regular.ttf'],
  ];
  for (const [name, base, file] of cases) {
    const r = residentFont(name);
    assert.equal(r.known, true, name);
    assert.equal(r.base, base, name);
    assert.equal(r.file, file, name);
  }
});

test('unknown font names get a substitute by their style', () => {
  assert.deepEqual(pick(residentFont('FancyScript Roman')), [false, 'serif', 'LiberationSerif-Regular.ttf']);
  assert.deepEqual(pick(residentFont('Some Mono Font')), [false, 'mono', 'LiberationMono-Regular.ttf']);
  assert.deepEqual(pick(residentFont('Corporate Bold Italic')), [false, 'sans', 'LiberationSans-BoldItalic.ttf']);
});

/**
 * The fields of a resident font a style hint decides.
 * @param {object} r Resident font.
 * @returns {Array} known, class, file.
 */
function pick(r) {
  return [r.known, r.cls, r.file];
}
