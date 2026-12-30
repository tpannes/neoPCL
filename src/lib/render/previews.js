/**
 * Pictures for the inspector (FR-052): a downloaded character as its glyph, a raster image, a
 * user pattern. All results are RGBA images `{width, height, pixels}` at the resolution of the
 * source (glyphs, patterns) or reduced to a manageable size (raster images).
 */

import { trueTypeSoftFont } from '../fonts/text-font.js';
import { rasterizeOutline } from '../fonts/truetype.js';
import { parseFontHeader, parseChar, XlTrueType } from '../pclxl/fonts.js';
import { charKey } from '../pclxl/xl-index.js';
import { decodeUserPattern } from '../color/patterns.js';

/** Longest side of a raster preview in pixels. */
export const MAX_PREVIEW = 1200;

/** Size of a TrueType glyph preview: em height in pixels. */
const TT_EM = 160;

/**
 * Converts a 1-bit image to RGBA (set dots black).
 * @param {{width: number, height: number, stride: number, bits: Uint8Array}} g Image.
 * @param {number[]} [on] Color of set dots.
 * @param {number[]} [off] Color of clear dots.
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray}} RGBA image.
 */
export function bitsToImage(g, on = [0, 0, 0], off = [255, 255, 255]) {
  const w = Math.max(1, g.width);
  const h = Math.max(1, g.height);
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const set = y < g.height && x < g.width && (g.bits[y * g.stride + (x >> 3)] & (0x80 >> (x & 7))) !== 0;
      const c = set ? on : off;
      const i = (y * w + x) * 4;
      pixels[i] = c[0];
      pixels[i + 1] = c[1];
      pixels[i + 2] = c[2];
      pixels[i + 3] = 255;
    }
  }
  return { width: w, height: h, pixels };
}

/**
 * The image of a downloaded character as the job defines it at an offset.
 * @param {import('../pcl/resource-store.js').ResourceStore} store Resources of the job.
 * @param {number|string} fontId Soft font ID (PCL 5) or font name (PCL XL).
 * @param {number} code Character code.
 * @param {number} at Byte offset (the character as defined before it).
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray, resolution: number}|null}
 *   RGBA image, or null if the font or character does not exist or is empty.
 */
export function glyphImage(store, fontId, code, at) {
  if (typeof fontId === 'string') return xlGlyphImage(store, fontId, code, at);
  const soft = store.get('font', fontId, at) ?? store.version('font', fontId, at - 1)?.value ?? null;
  if (!soft?.header) return null;
  if (soft.header.bitmap) {
    const g = soft.glyph(code, at);
    if (!g || !g.width || !g.height) return null;
    return { ...bitsToImage(g), resolution: g.resolution ?? soft.header.xResolution };
  }
  if (soft.header.format === 15 || soft.header.format === 16) {
    const tt = trueTypeSoftFont(soft, at);
    const gid = tt.codeToGid(code, at);
    if (!tt.ttf || gid === null) return null;
    const s = TT_EM / tt.ttf.unitsPerEm;
    const g = rasterizeOutline(tt.ttf.outline(gid), s, s, tt.ttf.advance(gid) * s, 300);
    if (!g.width || !g.height) return null;
    return { ...bitsToImage(g), resolution: 300 };
  }
  return null;
}

/**
 * The image of a character downloaded to a PCL XL font (XL20 §5.8; FDL §4): bitmap rows at the
 * font's resolution or the TrueType outline at 300 dpi.
 * @param {import('../pcl/resource-store.js').ResourceStore} store Resources of the job.
 * @param {string} name Font name.
 * @param {number} code Character code.
 * @param {number} at Byte offset (the character as defined before it).
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray, resolution: number}|null}
 *   RGBA image, or null if the font or character does not exist or is empty.
 */
function xlGlyphImage(store, name, code, at) {
  const font = store.get('xlfont', name, at) ?? store.version('xlfont', name, at - 1)?.value ?? null;
  const key = charKey(name, code);
  const data = store.get('xlchar', key, at) ?? store.version('xlchar', key, at - 1)?.value ?? null;
  if (!font || !data) return null;
  const header = parseFontHeader(font.header);
  const c = parseChar(data.data);
  if (!c) return null;
  if (c.kind === 'bitmap') return c.width && c.height ? { ...bitsToImage(c), resolution: header.resolution } : null;
  if (header.bitmap || !header.tables) return null;
  // the parts of a composite glyph may be downloaded after it
  const tt = new XlTrueType(header, [...(font.chars ?? []), { at: Infinity, data: data.data }]);
  tt.sync(Infinity);
  const s = TT_EM / tt.ttf.unitsPerEm;
  const g = rasterizeOutline(tt.ttf.outline(c.gid), s, s, (c.advance ?? tt.ttf.advance(c.gid)) * s, 300);
  return g.width && g.height ? { ...bitsToImage(g), resolution: 300 } : null;
}

/**
 * The picture of a raster image mark, reduced so that its longer side is at most MAX_PREVIEW.
 * @param {object} m Raster mark (interpreter display list).
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray, sourceWidth: number,
 *   sourceHeight: number}|null} RGBA image, or null for an image without rows or columns.
 */
export function rasterImage(m) {
  if (!(m.width > 0 && m.height > 0)) return null;
  const k = Math.min(1, MAX_PREVIEW / Math.max(m.width, m.height));
  const w = Math.max(1, Math.round(m.width * k));
  const h = Math.max(1, Math.round(m.height * k));
  const pixels = new Uint8ClampedArray(w * h * 4);
  const pal = m.palette?.length ? m.palette : [[255, 255, 255], [0, 0, 0]];
  for (let y = 0; y < h; y++) {
    const j = Math.min(m.height - 1, Math.floor(y / k));
    for (let x = 0; x < w; x++) {
      const i = Math.min(m.width - 1, Math.floor(x / k));
      let c;
      if (m.kind === 'bits') {
        const set = (m.data[j * m.stride + (i >> 3)] & (0x80 >> (i & 7))) !== 0;
        c = set ? pal[1] ?? [0, 0, 0] : pal[0] ?? [255, 255, 255];
      } else if (m.kind === 'index') {
        c = pal[m.data[j * m.stride + i] % pal.length];
      } else {
        const o = j * m.stride + i * 3;
        c = [m.data[o], m.data[o + 1], m.data[o + 2]];
      }
      c ??= [255, 255, 255]; // an index beyond a damaged palette
      const p = (y * w + x) * 4;
      pixels[p] = c[0];
      pixels[p + 1] = c[1];
      pixels[p + 2] = c[2];
      pixels[p + 3] = 255;
    }
  }
  return { width: w, height: h, pixels, sourceWidth: m.width, sourceHeight: m.height };
}

/**
 * The picture of a user pattern (1-bit patterns only; colored patterns as gray levels).
 * @param {Uint8Array} data Pattern data block (`Esc*c#W`).
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray}|null} RGBA image.
 */
export function patternImage(data) {
  const { pattern } = decodeUserPattern(data);
  if (!pattern) return null;
  if (!pattern.colored || pattern.bitsPerPixel === 1) return bitsToImage(pattern);
  const { width: w, height: h, bitsPerPixel: bpp } = pattern;
  const pixels = new Uint8ClampedArray(w * h * 4);
  const max = (1 << bpp) - 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bit = x * bpp;
      const byte = pattern.bits[y * pattern.stride + (bit >> 3)];
      const v = (byte >> (8 - bpp - (bit & 7))) & max;
      const g = 255 - Math.round((v * 255) / max);
      const p = (y * w + x) * 4;
      pixels[p] = g;
      pixels[p + 1] = g;
      pixels[p + 2] = g;
      pixels[p + 3] = 255;
    }
  }
  return { width: w, height: h, pixels };
}
