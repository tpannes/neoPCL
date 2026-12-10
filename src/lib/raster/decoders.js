/**
 * Raster row decompression (IG 13-13, Compression Method `Esc*b#M`): method 0 unencoded, 1 run
 * length, 2 TIFF PackBits, 3 delta row, 5 adaptive (several rows per block), 9 compressed
 * replacement delta row (PCL 5 Color) and 10, the near-lossless RGB replacement delta row of HP
 * inkjet printers (24-bit RGB rows, as CUPS rastertopclx writes them).
 *
 * Every decoder writes into a "seed row": the previous row, which methods 3, 5 and 9 modify
 * and methods 0, 1 and 2 replace (bytes not sent are zero = white).
 */

/** Compression methods this module decodes. */
export const SUPPORTED_METHODS = Object.freeze([0, 1, 2, 3, 5, 9, 10]);

/**
 * Decodes one row into the seed row.
 * @param {number} method Compression method (0, 1, 2, 3, 9 or 10; use decodeAdaptive for 5).
 * @param {Uint8Array} data Row data.
 * @param {Uint8Array} seed Seed row of the raster width in bytes; updated in place.
 * @returns {boolean} False if the method is not supported.
 */
export function decodeRow(method, data, seed) {
  switch (method) {
    case 0:
      seed.fill(0);
      seed.set(data.subarray(0, seed.length));
      return true;
    case 1:
      seed.fill(0);
      runLength(data, seed);
      return true;
    case 2:
      seed.fill(0);
      packBits(data, 0, data.length, seed, 0);
      return true;
    case 3:
      if (data.length > 0) deltaRow(data, seed);
      return true;
    case 9:
      if (data.length > 0) replacementDelta(data, seed);
      return true;
    case 10:
      if (data.length > 0) rgbDelta(data, seed);
      return true;
    default:
      return false;
  }
}

/**
 * Method 10: runs of RGB pixels (3 bytes) replacing those of the seed row. A command byte holds
 * CMD (bit 7: 0 literal pixels, 1 a repeated pixel), SRC (bits 6-5: where the first pixel comes
 * from: 0 the data, 1 the pixel to the left, 2 the seed row pixel to the upper right, 3 the last
 * pixel read from the data), an offset in pixels (bits 4-3; 3 is followed by bytes added to it,
 * 255 meaning another follows) and a count (bits 2-0: literal runs have count + 1 pixels,
 * repeated ones count + 2; the highest value is followed by bytes added in the same way: for a
 * literal run after its first 8 pixels and then after every further 255, for a repeated one after
 * its pixel). A pixel from the data
 * is either a difference to the seed row pixel above (2 bytes, bit 7 set: red and green −16 to
 * 15, blue −16 to 15 in steps of 2) or a 23-bit color (3 bytes: 7 bits red, 8 green, 8 blue
 * with the lowest bit of blue not sent).
 * @param {Uint8Array} d Data.
 * @param {Uint8Array} seed Seed row (RGB); updated.
 * @returns {void}
 */
function rgbDelta(d, seed) {
  const n = Math.floor(seed.length / 3);
  const prev = seed.slice();
  let i = 0;
  let x = 0;
  let cache = [255, 255, 255];
  const extra = (base) => {
    let v = base;
    let b = 255;
    while (b === 255 && i < d.length) {
      b = d[i++];
      v += b;
    }
    return v;
  };
  // a pixel from the data, relative to the seed row pixel at x
  const read = (px) => {
    if (i >= d.length) return null;
    const b0 = d[i];
    const o = px * 3;
    if (b0 & 0x80) {
      if (i + 1 >= d.length) return null;
      const b1 = d[i + 1];
      i += 2;
      const sx = (v) => (v & 0x10 ? v - 32 : v);
      const r = sx((b0 >> 2) & 0x1f);
      const g = sx(((b0 & 3) << 3) | (b1 >> 5));
      const b = sx(b1 & 0x1f);
      const p = [prev[o] + r, prev[o + 1] + g, prev[o + 2] + 2 * b].map((v) => Math.max(0, Math.min(255, v)));
      cache = p;
      return p;
    }
    if (i + 2 >= d.length) return null;
    const b1 = d[i + 1];
    const b2 = d[i + 2];
    i += 3;
    const blue = (b2 & 0x7f) << 1;
    const p = [(b0 << 1) | (b1 >> 7), ((b1 & 0x7f) << 1) | (b2 >> 7), blue | (blue >> 7)];
    cache = p;
    return p;
  };
  const source = (src, px) => {
    if (src === 1) return px > 0 ? [seed[px * 3 - 3], seed[px * 3 - 2], seed[px * 3 - 1]] : [255, 255, 255];
    if (src === 2) return px + 1 < n ? [prev[px * 3 + 3], prev[px * 3 + 4], prev[px * 3 + 5]] : [255, 255, 255];
    if (src === 3) return cache;
    return read(px);
  };
  const put = (px, p) => {
    if (px < n) seed.set(p, px * 3);
  };
  while (i < d.length && x < n) {
    const c = d[i++];
    const rle = (c & 0x80) !== 0;
    const src = (c >> 5) & 3;
    let off = (c >> 3) & 3;
    if (off === 3) off = extra(3);
    x += off;
    const cnt = c & 7;
    if (rle) {
      const p = source(src, x);
      if (!p) return;
      const count = cnt === 7 ? extra(9) : cnt + 2;
      for (let k = 0; k < count; k++) put(x + k, p);
      x += count;
      continue;
    }
    let count = cnt + 1;
    // a long literal run: a count byte follows its first 8 pixels, and while it is 255 another
    // one follows each further 255 pixels
    let check = cnt === 7 ? 7 : -1;
    for (let k = 0; k < count; k++) {
      const p = k === 0 ? source(src, x) : read(x);
      if (!p) return;
      put(x, p);
      x++;
      if (k === check && i < d.length) {
        const b = d[i++];
        count += b;
        check = b === 255 ? k + 255 : -1;
      }
    }
  }
}

/**
 * Method 1: pairs of (repeat count − 1, byte).
 * @param {Uint8Array} d Data.
 * @param {Uint8Array} out Output row.
 * @returns {void}
 */
function runLength(d, out) {
  let o = 0;
  for (let i = 0; i + 1 < d.length && o < out.length; i += 2) {
    const n = d[i] + 1;
    const v = d[i + 1];
    const end = Math.min(out.length, o + n);
    out.fill(v, o, end);
    o += n;
  }
}

/**
 * Method 2 (TIFF PackBits): control byte n; 0…127 → n + 1 literal bytes follow; −1…−127 → the
 * next byte repeats 1 − n times; −128 is ignored.
 * @param {Uint8Array} d Data.
 * @param {number} start First byte.
 * @param {number} end End of data.
 * @param {Uint8Array} out Output row.
 * @param {number} o Output start.
 * @returns {number} Output position after decoding.
 */
export function packBits(d, start, end, out, o) {
  let i = start;
  const max = out.length;
  while (i < end) {
    const c = (d[i++] << 24) >> 24;
    if (c >= 0) {
      const n = c + 1;
      for (let k = 0; k < n && i < end; k++, i++) {
        if (o < max) out[o] = d[i];
        o++;
      }
    } else if (c !== -128) {
      const n = 1 - c;
      if (i >= end) break;
      const v = d[i++];
      const stop = Math.min(max, o + n);
      if (o < stop) out.fill(v, o, stop);
      o += n;
    }
  }
  return o;
}

/**
 * Method 3 (delta row, IG 13-17): command byte = (count − 1) in bits 7–5 and offset in bits 4–0;
 * offset 31 continues in the following bytes while they are 255. The offset counts from the
 * byte after the previous replacement.
 * @param {Uint8Array} d Data.
 * @param {Uint8Array} seed Seed row.
 * @returns {void}
 */
function deltaRow(d, seed) {
  let i = 0;
  let pos = 0;
  while (i < d.length) {
    const cmd = d[i++];
    const count = (cmd >> 5) + 1;
    let offset = cmd & 31;
    if (offset === 31) {
      let b;
      do {
        if (i >= d.length) return;
        b = d[i++];
        offset += b;
      } while (b === 255);
    }
    pos += offset;
    for (let k = 0; k < count && i < d.length; k++, i++, pos++) if (pos < seed.length) seed[pos] = d[i];
  }
}

/**
 * Method 9 (compressed replacement delta row, PCL 5 Color TRM): command byte with bit 7 =
 * run-length flag.
 * - bit 7 = 0: offset in bits 6–3 (15 → more bytes), count − 1 in bits 2–0 (7 → more bytes),
 *   then count literal bytes;
 * - bit 7 = 1: offset in bits 6–5 (3 → more bytes), count − 2 in bits 4–0 (31 → more bytes),
 *   then one byte repeated count times.
 * @param {Uint8Array} d Data.
 * @param {Uint8Array} seed Seed row.
 * @returns {void}
 */
function replacementDelta(d, seed) {
  let i = 0;
  let pos = 0;
  const more = (v, max) => {
    if (v !== max) return v;
    let b;
    do {
      if (i >= d.length) return v;
      b = d[i++];
      v += b;
    } while (b === 255);
    return v;
  };
  while (i < d.length) {
    const cmd = d[i++];
    if ((cmd & 0x80) === 0) {
      const offset = more((cmd >> 3) & 15, 15);
      const count = more(cmd & 7, 7) + 1;
      pos += offset;
      for (let k = 0; k < count && i < d.length; k++, i++, pos++) if (pos < seed.length) seed[pos] = d[i];
    } else {
      const offset = more((cmd >> 5) & 3, 3);
      const count = more(cmd & 31, 31) + 2;
      pos += offset;
      if (i >= d.length) return;
      const v = d[i++];
      for (let k = 0; k < count; k++, pos++) if (pos < seed.length) seed[pos] = v;
    }
  }
}

/**
 * Number of rows in a method 5 block (IG 13-18/13-19): one per row command, `count` for commands
 * 4 (empty rows) and 5 (repeated seed rows); a block shorter than three bytes still moves the
 * cursor by one row.
 * @param {Uint8Array} d Block data.
 * @returns {number} Rows.
 */
export function adaptiveRows(d) {
  if (d.length < 3) return 1;
  let i = 0;
  let n = 0;
  while (i + 3 <= d.length) {
    const cmd = d[i];
    const count = (d[i + 1] << 8) | d[i + 2];
    i += 3;
    if (cmd <= 3) {
      i += count;
      n++;
    } else if (cmd === 4 || cmd === 5) n += count;
    else break;
  }
  return n;
}

/**
 * Method 5 (adaptive compression, IG 13-18/13-19): a block holds several rows, each introduced by
 * a command byte (0–3 = method of the row, 4 = empty rows, 5 = repeat the seed row) and a 16-bit
 * count (data bytes, or number of rows for 4 and 5). The usage guidelines of IG 13-18 apply:
 * a block shorter than three bytes moves the cursor by one row; method 1 rows of odd length are
 * skipped and rows of length 0 zero the seed; a method 2 row of length 1 zeroes the seed; method 3
 * rows of length 0 or 1 repeat the seed; empty and duplicate rows with a count of 0 only zero the
 * seed; an unknown command byte zeroes the seed and skips the rest of the block.
 * @param {Uint8Array} d Block data.
 * @param {Uint8Array} seed Seed row; updated.
 * @param {(row: Uint8Array) => void} onRow Called with the row after every decoded row.
 * @returns {void}
 */
export function decodeAdaptive(d, seed, onRow) {
  if (d.length < 3) {
    onRow(new Uint8Array(seed.length));
    return;
  }
  let i = 0;
  while (i + 3 <= d.length) {
    const cmd = d[i];
    const count = (d[i + 1] << 8) | d[i + 2];
    i += 3;
    if (cmd <= 3) {
      const end = Math.min(d.length, i + count);
      const n = end - i;
      if (cmd === 1 && n % 2 === 1) onRow(new Uint8Array(seed.length)); // skipped, seed unchanged
      else if ((cmd === 1 && n === 0) || (cmd === 2 && n === 1)) {
        seed.fill(0);
        onRow(seed);
      } else if (cmd === 3 && n <= 1) onRow(seed);
      else {
        decodeRow(cmd, d.subarray(i, end), seed);
        onRow(seed);
      }
      i = end;
    } else if (cmd === 4) {
      seed.fill(0);
      for (let k = 0; k < count; k++) onRow(seed);
    } else if (cmd === 5) {
      if (count === 0) seed.fill(0);
      for (let k = 0; k < count; k++) onRow(seed);
    } else {
      seed.fill(0);
      return;
    }
  }
}
