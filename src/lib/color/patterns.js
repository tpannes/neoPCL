/**
 * Area fill patterns: shading levels, the six cross-hatch patterns and user-defined patterns
 * (IG chapter 16, "Pattern" and "Rectangular area fill").
 *
 * A pattern is described for the rasterizer as a "texture": the foreground color, the share of
 * dots it covers (`density`, 0–1) and, for cross-hatch and user patterns, the dot image itself
 * so that enlarged views can show the structure. Shading is drawn as an even mix of the
 * foreground color and white of the given percentage instead of a printer halftone (research R7).
 */

import { paletteColor } from './color.js';

/** Shading percentages the reference defines (`Esc*c#G` with pattern type 2, IG 16-12). */
const SHADING_LEVELS = [
  [1, 2, 2], [3, 10, 10], [11, 20, 15], [21, 35, 30], [36, 55, 45], [56, 80, 70], [81, 99, 90], [100, 100, 100],
];

/**
 * Maps a requested shading value to the printed percentage (IG 16-12: ranges map to 2, 10, 15,
 * 30, 45, 70, 90 and 100 %).
 * @param {number} v Requested percentage.
 * @returns {number|null} Printed percentage, or null outside 1–100: there is no such shade (IG
 *   16-16).
 */
export function shadingPercent(v) {
  for (const [lo, hi, pct] of SHADING_LEVELS) if (v >= lo && v <= hi) return pct;
  return null;
}

/**
 * Builds the 16 × 16 cross-hatch patterns at 300 dpi (IG 16-13: 1 horizontal, 2 vertical,
 * 3 diagonal "/", 4 diagonal "\", 5 square grid, 6 diagonal grid).
 * @param {number} n Pattern number 1–6.
 * @returns {{width: number, height: number, bits: Uint8Array, stride: number}|null} 1-bit image.
 */
export function crossHatch(n) {
  if (n < 1 || n > 6) return null;
  const size = 16;
  const bits = new Uint8Array(2 * size);
  const set = (x, y) => {
    bits[y * 2 + (x >> 3)] |= 0x80 >> (x & 7);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = y % 16 < 2;
      const v = x % 16 < 2;
      const d1 = (x + y) % 16 < 2;
      const d2 = (x - y + 16) % 16 < 2;
      const on = n === 1 ? h : n === 2 ? v : n === 3 ? d1 : n === 4 ? d2 : n === 5 ? h || v : d1 || d2;
      if (on) set(x, y);
    }
  }
  return { width: size, height: size, bits, stride: 2, resolution: 300 };
}

/**
 * Decodes a user-defined pattern (`Esc*c#W`, IG 16-18): header of 8 bytes (format, continuation,
 * pixel encoding, reserved, height, width) followed by rows; format 20 adds the resolutions
 * across and down, which should be equal (IG 16-19).
 * @param {Uint8Array} d Pattern data.
 * @returns {{pattern: object|null, error: string|null}} Pattern image or error.
 */
export function decodeUserPattern(d) {
  if (d.length < 8) return { pattern: null, error: `pattern too short (${d.length} bytes)` };
  const format = d[0];
  const bpp = format === 1 ? d[2] & 0x0f : 1;
  const height = (d[4] << 8) | d[5];
  const width = (d[6] << 8) | d[7];
  let res = 300;
  let resY = 300;
  let start = 8;
  if (format !== 0 && format !== 1 && format !== 20) return { pattern: null, error: `unknown pattern format ${format}` };
  if (format === 20) {
    if (d.length < 12) return { pattern: null, error: `pattern too short (${d.length} bytes)` };
    res = ((d[8] << 8) | d[9]) || 300;
    resY = ((d[10] << 8) | d[11]) || res;
    start = 12;
  }
  if (bpp !== 1 && bpp !== 8) return { pattern: null, error: `a pattern pixel cannot have ${bpp} bits` };
  if (width === 0 || height === 0 || width > 4096 || height > 4096) return { pattern: null, error: `invalid pattern size ${width} × ${height}` };
  const stride = Math.ceil((width * bpp) / 8);
  const rows = d.subarray(start, start + stride * height);
  const bits = new Uint8Array(stride * height);
  bits.set(rows);
  return { pattern: { width, height, stride, bits, bitsPerPixel: bpp, resolution: res, resolutionY: resY, colored: format === 1 }, error: null };
}

/** @type {WeakMap<object, {key: string, texels: object}>} Colors of patterns in their last palette. */
const PATTERN_COLORS = new WeakMap();

/**
 * Pixels of a pattern with colors of its own (format 1) in a palette: its values are indices
 * into the current palette, modulo the palette size (IG 16-19), or around the pens of an HP-GL/2
 * palette (see paletteColor()).
 * @param {{width: number, height: number, stride: number, bits: Uint8Array, bitsPerPixel: number}} img Pattern.
 * @param {{colors: number[][], hpgl?: boolean, unlocked?: boolean}} palette Palette in force when
 *   the pattern is drawn.
 * @returns {{rgb: Uint8Array, width: number, height: number, average: number[]}} Pixels and
 *   their average color, for views too small to show them.
 */
export function patternColors(img, palette) {
  const key = `${palette.hpgl || palette.unlocked ? 'pens' : ''}|${palette.colors.join(';')}`;
  const last = PATTERN_COLORS.get(img);
  if (last?.key === key) return last.texels;
  const { width, height, stride, bits } = img;
  const rgb = new Uint8Array(width * height * 3);
  const sum = [0, 0, 0];
  for (let y = 0, o = 0; y < height; y++) {
    for (let x = 0; x < width; x++, o += 3) {
      const v = img.bitsPerPixel === 8 ? bits[y * stride + x] : (bits[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
      const c = paletteColor(palette, v);
      for (let i = 0; i < 3; i++) {
        rgb[o + i] = c[i];
        sum[i] += c[i];
      }
    }
  }
  const texels = { rgb, width, height, average: sum.map((v) => Math.round(v / (width * height))) };
  PATTERN_COLORS.set(img, { key, texels });
  return texels;
}

/**
 * Share of set dots in a 1-bit pattern image.
 * @param {{width: number, height: number, stride: number, bits: Uint8Array}} img Pattern.
 * @returns {number} 0–1.
 */
export function density(img) {
  let on = 0;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) if (img.bits[y * img.stride + (x >> 3)] & (0x80 >> (x & 7))) on++;
  }
  return on / (img.width * img.height);
}
