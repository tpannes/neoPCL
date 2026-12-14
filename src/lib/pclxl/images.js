/**
 * PCL XL image and raster pattern data (XL20 §7.5, §7.6; XL21 §3, App. Q): BeginImage /
 * BeginRastPattern describe the pixels, ReadImage / ReadRastPattern blocks carry rows with no
 * compression, RLE (PackBits), JPEG or delta row compression. Rows are decoded into the pixel
 * formats of the rasterizer: `bits` (1 bit, two colors), `index` (one byte per pixel and a
 * palette) or `rgb` (three bytes per pixel).
 */

import { packBits, decodeRow } from '../raster/decoders.js';

/**
 * @typedef {object} ImageFormat
 * @property {number} width Source width in pixels.
 * @property {number} height Source height in pixels.
 * @property {number} bits Bits per component (1, 4 or 8).
 * @property {boolean} indexed Pixels index the palette (eIndexedPixel).
 * @property {number} comps Components per pixel (1 for gray or indexed, 3 for RGB).
 * @property {number[][]} palette Colors for indexed pixels (RGB).
 * @property {number} rowBytes Bytes of one row without padding.
 * @property {'bits'|'index'|'rgb'} kind Decoded pixel format.
 * @property {number} stride Bytes per decoded row.
 * @property {number[][]|null} outPalette Palette of the decoded rows (bits, index).
 */

/** Gray ramp for 8-bit gray pixels. */
const GRAY256 = Array.from({ length: 256 }, (_, v) => [v, v, v]);

/**
 * Palette entries of the color space as RGB colors.
 * @param {number} space 1 gray, 2 RGB.
 * @param {Uint8Array|null} data PaletteData.
 * @returns {number[][]} Colors.
 */
export function paletteColors(space, data) {
  if (!data) return [];
  const out = [];
  if (space === 2) for (let i = 0; i + 2 < data.length; i += 3) out.push([data[i], data[i + 1], data[i + 2]]);
  else for (const v of data) out.push([v, v, v]);
  return out;
}

/**
 * Describes the pixels of an image or raster pattern.
 * @param {{ColorMapping?: number, ColorDepth?: number, SourceWidth?: number, SourceHeight?: number}} a
 *   Attributes of BeginImage / BeginRastPattern.
 * @param {{space: number, palette: Uint8Array|null}} color Color space and palette in effect.
 * @returns {ImageFormat} Format.
 */
export function imageFormat(a, color) {
  const width = Math.max(0, a.SourceWidth ?? 0);
  const height = Math.max(0, a.SourceHeight ?? 0);
  const bits = [1, 4, 8][a.ColorDepth ?? 2] ?? 8;
  const indexed = a.ColorMapping === 1;
  const comps = indexed || color.space !== 2 ? 1 : 3;
  const rowBytes = Math.ceil((width * comps * bits) / 8);
  let palette = indexed ? paletteColors(color.space, color.palette) : [];
  if (indexed && !palette.length) palette = [[0, 0, 0], [255, 255, 255]];
  let kind;
  let outPalette = null;
  if (bits === 1 && comps === 1) {
    kind = 'bits';
    outPalette = indexed ? [palette[0] ?? [0, 0, 0], palette[1] ?? [255, 255, 255]] : [[0, 0, 0], [255, 255, 255]];
  } else if (comps === 1) {
    kind = 'index';
    outPalette = indexed ? palette : bits === 4 ? Array.from({ length: 16 }, (_, v) => [v * 17, v * 17, v * 17]) : GRAY256;
  } else kind = 'rgb';
  const stride = kind === 'bits' ? Math.ceil(width / 8) : kind === 'index' ? width : width * 3;
  return { width, height, bits, indexed, comps, palette, rowBytes, kind, stride, outPalette };
}

/**
 * Pixel buffer for decoded rows (white before any block arrives).
 * @param {ImageFormat} f Format.
 * @returns {Uint8Array} Buffer.
 */
export function newPixels(f) {
  const buf = new Uint8Array(f.stride * f.height);
  if (f.kind === 'rgb') buf.fill(255);
  else if (f.kind === 'bits') buf.fill(f.outPalette[1] && isWhite(f.outPalette[1]) ? 0xff : 0);
  else {
    // index of the lightest palette entry
    let best = 0;
    let bestSum = -1;
    f.outPalette.forEach((c, i) => {
      const s = c[0] + c[1] + c[2];
      if (s > bestSum) {
        bestSum = s;
        best = i;
      }
    });
    buf.fill(best);
  }
  return buf;
}

/**
 * True for white.
 * @param {number[]} c Color.
 * @returns {boolean} Result.
 */
function isWhite(c) {
  return c[0] === 255 && c[1] === 255 && c[2] === 255;
}

/**
 * Stores one raw row (packed components) into the pixel buffer.
 * @param {ImageFormat} f Format.
 * @param {Uint8Array} src Raw row bytes.
 * @param {number} s0 First byte of the row in src.
 * @param {Uint8Array} out Pixel buffer.
 * @param {number} y Row number.
 * @returns {void}
 */
function putRow(f, src, s0, out, y) {
  if (y < 0 || y >= f.height) return;
  const o = y * f.stride;
  if (f.kind === 'bits') {
    out.set(src.subarray(s0, s0 + f.stride), o);
    return;
  }
  if (f.bits === 8) {
    out.set(src.subarray(s0, s0 + f.stride), o);
    return;
  }
  // 4-bit (or 1-bit RGB) components: unpack to bytes
  const n = f.width * f.comps;
  for (let i = 0; i < n; i++) {
    let v;
    if (f.bits === 4) v = (src[s0 + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15;
    else v = (src[s0 + (i >> 3)] >> (7 - (i & 7))) & 1;
    if (f.kind === 'rgb') v = f.bits === 4 ? v * 17 : v * 255;
    out[o + i] = v;
  }
}

/**
 * Decodes one ReadImage / ReadRastPattern block into the pixel buffer.
 * @param {ImageFormat} f Format.
 * @param {{StartLine?: number, BlockHeight?: number, CompressMode?: number, PadBytesMultiple?: number}} a
 *   Block attributes.
 * @param {Uint8Array} data Block data (may be shorter than needed if truncated).
 * @param {Uint8Array} out Pixel buffer.
 * @param {{seed?: Uint8Array, next?: number}} st Decoding state across blocks (delta row seed,
 *   the line the next block must start at).
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}|null} [jpeg] Decoded JPEG
 *   pixels of this block (CompressMode eJPEGCompression).
 * @returns {{rows: number, complete: boolean, unsupported?: boolean, expectedStart: number, overrun: boolean}}
 *   Complete rows decoded, whether the data was long enough (a delta row shorter than its byte
 *   count is not), the line this block had to start at (XL20 ReadImage: 0, then the line after
 *   the last block), and whether BlockHeight goes past the last line.
 */
export function decodeBlock(f, a, data, out, st, jpeg = null) {
  const r = decodeRows(f, a, data, out, st, jpeg);
  const start = a.StartLine ?? 0;
  const declared = a.BlockHeight ?? f.height;
  const expectedStart = st.next ?? 0;
  st.next = start + Math.max(0, Math.min(declared, f.height - start));
  st.end = Math.max(st.end ?? 0, st.next);
  return { ...r, expectedStart, overrun: start + declared > f.height };
}

/**
 * What is wrong with a decoded image or raster pattern block (XL20 pp. 177-181, 187-188, App. K;
 * FR-061): the rows that could be decoded are kept.
 * @param {ImageFormat} f Format.
 * @param {{StartLine?: number, BlockHeight?: number, CompressMode?: number}} a Block attributes.
 * @param {{rows: number, complete: boolean, unsupported?: boolean, expectedStart: number, overrun: boolean}} r
 *   Result of decodeBlock.
 * @param {string} what 'image' or 'raster pattern'.
 * @param {boolean} [noJpeg] A JPEG block that could not be decoded (reported elsewhere).
 * @returns {{code: string, message: string, data: boolean}[]} Problems; `data` if the offset is the data block's.
 */
export function blockProblems(f, a, r, what, noJpeg = false) {
  const out = [];
  const start = a.StartLine ?? 0;
  if (start !== r.expectedStart) out.push({ code: 'xlAttribute', message: `IllegalAttributeValue: StartLine ${start}, expected ${r.expectedStart}`, data: false });
  if (r.overrun) out.push({ code: 'xlAttribute', message: `IllegalAttributeValue: BlockHeight ${a.BlockHeight} goes past the ${f.height} line(s) of the ${what}`, data: false });
  if (r.unsupported) out.push({ code: 'xlAttribute', message: `IllegalAttributeValue: CompressMode ${a.CompressMode}`, data: false });
  else if (!r.complete && !noJpeg) {
    const n = Math.max(0, Math.min(a.BlockHeight ?? f.height, f.height - start));
    out.push({ code: 'truncated', message: `MissingData: ${what} block has ${r.rows} complete row(s) of ${n}`, data: true });
  }
  return out;
}

/**
 * Lines of an image or raster pattern no block reached (XL20 p. 179: the blocks give every line).
 * @param {ImageFormat} f Format.
 * @param {{end?: number}} st Decoding state after the last block.
 * @param {string} what 'image' or 'raster pattern'.
 * @returns {{code: string, message: string}|null} Problem, or null.
 */
export function coverageProblem(f, st, what) {
  const end = st.end ?? 0;
  return end < f.height ? { code: 'truncated', message: `MissingData: ${what} has ${end} of ${f.height} line(s)` } : null;
}

/**
 * Decodes the rows of one block (see decodeBlock).
 * @param {ImageFormat} f Format.
 * @param {{StartLine?: number, BlockHeight?: number, CompressMode?: number, PadBytesMultiple?: number}} a
 *   Block attributes.
 * @param {Uint8Array} data Block data.
 * @param {Uint8Array} out Pixel buffer.
 * @param {{seed?: Uint8Array}} st Decoding state.
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}|null} jpeg Decoded JPEG pixels.
 * @returns {{rows: number, complete: boolean, unsupported?: boolean}} Rows decoded and completeness.
 */
function decodeRows(f, a, data, out, st, jpeg) {
  const start = a.StartLine ?? 0;
  const count = Math.max(0, Math.min(a.BlockHeight ?? f.height, f.height - start));
  const mode = a.CompressMode ?? 0;
  const pad = Math.max(1, a.PadBytesMultiple ?? 4);
  const padded = Math.ceil(f.rowBytes / pad) * pad;
  if (mode === 0 || mode === 1) {
    let src = data;
    if (mode === 1) {
      src = new Uint8Array(padded * count);
      const end = packBits(data, 0, data.length, src, 0);
      if (end < src.length) src = src.subarray(0, Math.max(0, end));
    }
    // an image without width has no row data
    const rows = padded ? Math.min(count, Math.floor(src.length / padded) + (src.length % padded >= f.rowBytes ? 1 : 0)) : count;
    for (let y = 0; y < rows; y++) putRow(f, src, y * padded, out, start + y);
    return { rows, complete: rows === count };
  }
  if (mode === 3) {
    // delta row (XL21 App. Q): uint16 byte count (low byte first) + PCL 5 delta row commands;
    // the seed row starts as zeros; a count of 0 repeats the last row
    if (!st.seed || st.seed.length !== f.rowBytes) st.seed = new Uint8Array(f.rowBytes);
    let p = 0;
    let rows = 0;
    let short = false;
    while (rows < count && p + 2 <= data.length) {
      const n = data[p] | (data[p + 1] << 8);
      p += 2;
      if (p + n > data.length) short = true;
      if (n > 0) {
        decodeRow(3, data.subarray(p, Math.min(data.length, p + n)), st.seed);
        p += n;
      }
      putRow(f, st.seed, 0, out, start + rows);
      rows++;
    }
    return { rows: short ? rows - 1 : rows, complete: rows === count && !short };
  }
  if (mode === 2) {
    if (!jpeg) return { rows: 0, complete: false };
    const rows = Math.min(count, jpeg.height);
    const w = Math.min(f.width, jpeg.width);
    for (let y = 0; y < rows; y++) {
      const o = (start + y) * f.stride;
      for (let x = 0; x < w; x++) {
        const s = (y * jpeg.width + x) * 4;
        if (f.kind === 'rgb') {
          out[o + x * 3] = jpeg.pixels[s];
          out[o + x * 3 + 1] = jpeg.pixels[s + 1];
          out[o + x * 3 + 2] = jpeg.pixels[s + 2];
        } else if (f.kind === 'index') {
          out[o + x] = jpeg.pixels[s]; // gray JPEG into a gray ramp
        }
      }
    }
    return { rows, complete: true };
  }
  return { rows: 0, complete: false, unsupported: true };
}

/**
 * RGB of every decoded pixel, row by row (raster patterns are tiled from these colors).
 * @param {ImageFormat} f Format.
 * @param {Uint8Array} px Pixels.
 * @returns {Uint8Array} Three bytes per pixel.
 */
export function pixelColors(f, px) {
  const out = new Uint8Array(f.width * f.height * 3);
  let o = 0;
  for (let y = 0; y < f.height; y++) {
    for (let x = 0; x < f.width; x++, o += 3) {
      let c;
      if (f.kind === 'rgb') {
        const i = y * f.stride + x * 3;
        c = [px[i], px[i + 1], px[i + 2]];
      } else if (f.kind === 'index') c = f.outPalette[px[y * f.stride + x] % f.outPalette.length] ?? [0, 0, 0];
      else c = f.outPalette[(px[y * f.stride + (x >> 3)] >> (7 - (x & 7))) & 1];
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
    }
  }
  return out;
}

/**
 * Average color of decoded pixels: a raster pattern seen from too far to show its dots is drawn
 * in this color, as PCL 5 patterns (research R7 of feature 001).
 * @param {ImageFormat} f Format.
 * @param {Uint8Array} px Pixels.
 * @returns {number[]} RGB.
 */
export function averageColor(f, px) {
  const n = f.width * f.height;
  if (!n) return [0, 0, 0];
  const rgb = pixelColors(f, px);
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    r += rgb[i];
    g += rgb[i + 1];
    b += rgb[i + 2];
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}
