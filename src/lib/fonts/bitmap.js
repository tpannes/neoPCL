/**
 * Bitmap character descriptors (IG chapter 11, format 4 "LaserJet family", p. 11-5): the image of
 * one character of a bitmap soft font, uncompressed (class 1) or run-length compressed
 * (class 2, p. 11-12).
 *
 * A decoded glyph is a 1-bit image, rows of `stride` bytes, most significant bit = leftmost dot,
 * at the font's resolution, together with its placement relative to the reference point on the
 * baseline:
 *   - `left`: dots from the reference point to the left edge of the image (signed);
 *   - `top`: dots from the baseline up to the top edge of the image (signed);
 *   - `deltaX`: advance in quarter dots.
 */

/**
 * @typedef {object} BitmapGlyph
 * @property {number} width Width in dots.
 * @property {number} height Height in dots.
 * @property {number} stride Bytes per row.
 * @property {Uint8Array} bits Rows of 1-bit dots.
 * @property {number} left Left offset in dots.
 * @property {number} top Top offset in dots.
 * @property {number} deltaX Advance in quarter dots.
 * @property {number} orientation Character orientation.
 * @property {number} resolution Dots per inch of the image, across.
 * @property {number} [resolutionY] Dots per inch down, if different.
 * @property {string|null} error Problem found while decoding, or null.
 */

/**
 * Reads only the advance of a bitmap character (cheap; used while indexing).
 * @param {Uint8Array} d Descriptor bytes.
 * @returns {number|null} deltaX in quarter dots, or null if the descriptor is not a bitmap one.
 */
export function bitmapAdvance(d) {
  if (d.length < 16 || d[0] !== 4) return null;
  // a negative escapement counts as 0 (IG 11-12)
  return Math.max(0, (((d[14] << 8) | d[15]) << 16) >> 16);
}

/**
 * Decodes a character descriptor of a bitmap font.
 * @param {Uint8Array} d Descriptor bytes including continuation data.
 * @param {{xResolution: number, yResolution: number, bitmap: boolean}} header Font header.
 * @returns {BitmapGlyph|{error: string}} The glyph, or an error.
 */
export function decodeCharDescriptor(d, header) {
  if (!header.bitmap) return { error: 'not a bitmap font' };
  if (d.length < 16) return { error: `character descriptor too short (${d.length} bytes)` };
  const format = d[0];
  if (format !== 4) return { error: `character descriptor format ${format} is not a bitmap format` };
  const size = d[2];
  const cls = d[3];
  const s16 = (i) => (((d[i] << 8) | d[i + 1]) << 16) >> 16;
  const u16 = (i) => (d[i] << 8) | d[i + 1];
  const width = u16(10);
  const height = u16(12);
  const glyph = {
    width,
    height,
    stride: (width + 7) >> 3,
    bits: null,
    left: s16(6),
    top: s16(8),
    deltaX: Math.max(0, s16(14)),
    orientation: d[4],
    resolution: header.xResolution,
    resolutionY: header.yResolution,
    error: null,
  };
  const start = Math.max(16, size + 2);
  const data = d.subarray(start);
  if (width === 0 || height === 0) {
    glyph.bits = new Uint8Array(0);
    return glyph;
  }
  if (width > 16384 || height > 16384) return { error: `character too large (${width} × ${height})` };
  if (cls === 1) {
    const need = glyph.stride * height;
    glyph.bits = new Uint8Array(need);
    glyph.bits.set(data.subarray(0, need));
    if (data.length < need) glyph.error = null; // short data: missing rows stay white
    return glyph;
  }
  if (cls === 2) {
    glyph.bits = decompressClass2(data, width, height, glyph.stride);
    return glyph;
  }
  return { error: `character descriptor class ${cls} is not supported` };
}

/**
 * Expands a class 2 compressed bitmap (IG 11-12): for every distinct row, a repeat count byte
 * (how many more times the row repeats) and then run lengths alternating white, black, white, …
 * that add up to the character width.
 * @param {Uint8Array} data Compressed data.
 * @param {number} width Width in dots.
 * @param {number} height Height in dots.
 * @param {number} stride Bytes per output row.
 * @returns {Uint8Array} 1-bit rows.
 */
export function decompressClass2(data, width, height, stride) {
  const out = new Uint8Array(stride * height);
  let p = 0;
  let y = 0;
  while (y < height && p < data.length) {
    const repeat = data[p++];
    const rowStart = y * stride;
    let x = 0;
    let black = false;
    while (x < width && p < data.length) {
      const run = data[p++];
      if (black) {
        const end = Math.min(width, x + run);
        for (let i = x; i < end; i++) out[rowStart + (i >> 3)] |= 0x80 >> (i & 7);
      }
      x += run;
      black = !black;
    }
    y++;
    for (let r = 0; r < repeat && y < height; r++, y++) {
      out.copyWithin(y * stride, rowStart, rowStart + stride);
    }
  }
  return out;
}
