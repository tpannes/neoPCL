/**
 * Monochrome print mode (PCL 5 Color TRM 4-18, IG 14-51, `Esc&b1M`): every color of a page mark
 * becomes its gray equivalent.
 */

/** @type {WeakMap<object, object>} Pixels of colored patterns → their gray copy. */
const GRAY_TEXELS = new WeakMap();

/**
 * Gray equivalent of a color (luminance of the NTSC weights).
 * @param {ArrayLike<number>} c Red, green and blue.
 * @param {number} [o] Offset of the red value.
 * @returns {number} Gray level, 0–255.
 */
function grayOf(c, o = 0) {
  return Math.round(0.299 * c[o] + 0.587 * c[o + 1] + 0.114 * c[o + 2]);
}

/**
 * Gray copy of a color.
 * @param {number[]} c Red, green and blue.
 * @returns {number[]} The gray level three times.
 */
function grayColor(c) {
  const g = grayOf(c);
  return [g, g, g];
}

/**
 * Gray copy of RGB pixels.
 * @param {Uint8Array} rgb Pixels, three bytes each.
 * @returns {Uint8Array} Pixels.
 */
function grayPixels(rgb) {
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i + 2 < rgb.length; i += 3) out[i] = out[i + 1] = out[i + 2] = grayOf(rgb, i);
  return out;
}

/**
 * Gray copy of the pixels of a colored pattern.
 * @param {{rgb: Uint8Array, average: number[]}} t Pixels (patterns.js).
 * @returns {object} Copy, the same one for the same pixels.
 */
function grayTexels(t) {
  let g = GRAY_TEXELS.get(t);
  if (!g) GRAY_TEXELS.set(t, (g = { ...t, rgb: grayPixels(t.rgb), average: grayColor(t.average) }));
  return g;
}

/**
 * Replaces the colors of a mark by their gray equivalents. What other marks may share (paint,
 * palette, pixels) is copied.
 * @param {object} m Mark of the display list.
 * @returns {object} The mark.
 */
export function grayMark(m) {
  m.paint = { ...m.paint, color: grayColor(m.paint.color) };
  if (m.paint.texels) m.paint.texels = grayTexels(m.paint.texels);
  if (m.palette) m.palette = m.palette.map(grayColor);
  if (m.kind === 'rgb') m.data = grayPixels(m.data);
  return m;
}
