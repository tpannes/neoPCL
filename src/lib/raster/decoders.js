/**
 * Raster row decompression (IG 13-13, Compression Method `Esc*b#M`): method 0 unencoded, 1 run
 * length, 2 TIFF PackBits, 3 delta row, 5 adaptive (several rows per block) and 9 compressed
 * replacement delta row (PCL 5 Color).
 *
 * Every decoder writes into a "seed row": the previous row, which methods 3, 5 and 9 modify
 * and methods 0, 1 and 2 replace (bytes not sent are zero = white).
 */

/** Compression methods this module decodes. */
export const SUPPORTED_METHODS = Object.freeze([0, 1, 2, 3, 5, 9]);

/**
 * Decodes one row into the seed row.
 * @param {number} method Compression method (0, 1, 2, 3 or 9; use decodeAdaptive for 5).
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
    default:
      return false;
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
