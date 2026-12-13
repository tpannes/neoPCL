/**
 * Fonts as the text printer sees them: one interface over bitmap soft fonts, TrueType soft fonts,
 * user fonts and substitutes. Every font gives the advance of a character and its image at
 * device resolution (bitmap.js glyph format), so the interpreter does not care where the font
 * comes from.
 */

import { isPrintable } from './soft-font.js';
import { unicodeTable } from './symbol-sets.js';
import { rasterizeOutline, readSegments, readTrueTypeChar, TrueTypeFont } from './truetype.js';

/**
 * A bitmap soft font (IG 10, formats 0 and 20).
 */
export class BitmapTextFont {
  /**
   * @param {import('./soft-font.js').SoftFont} soft Soft font.
   * @param {number} U Internal units per inch.
   */
  constructor(soft, U) {
    this.soft = soft;
    this.id = soft.id;
    this.source = 'soft';
    this.fixed = soft.header.spacing === 0;
    this.uPerDot = U / soft.header.xResolution;
    this.underlinePosition = soft.header.underlinePosition ? -soft.header.underlinePosition * this.uPerDot : null;
    this.underlineThickness = Math.max(1, soft.header.underlineThickness || 3) * this.uPerDot;
    this.loaded = true;
    const h = soft.header;
    const em = Math.max(1, (h.height || h.cellHeight * 4) / 4) * this.uPerDot;
    /** What the page text needs (text-runs.js): font name, symbol set, code → Unicode. */
    this.textInfo = { name: h.name?.trim() || `Font ID ${soft.id}`, symbolSet: h.symbolSet, unicode: unicodeTable(h.symbolSet), ascent: em * 0.8, descent: em * 0.25 };
  }

  /**
   * True if the font prints a code (IG 10-7, font type).
   * @param {number} code Character code.
   * @returns {boolean} Printable.
   */
  printable(code) {
    return isPrintable(this.soft.header.fontType, code);
  }

  /**
   * Advance of a character.
   * @param {number} code Code.
   * @param {number} at Offset (characters defined later are not used).
   * @returns {number|null} Advance in U, or null if the character is not defined.
   */
  advanceU(code, at) {
    const dx = this.soft.advance(code, at);
    return dx === null ? null : (dx / 4) * this.uPerDot;
  }

  /**
   * Image of a character.
   * @param {number} code Code.
   * @param {number} at Offset.
   * @returns {object|null} Glyph (bitmap.js format), or null.
   */
  glyph(code, at) {
    return this.soft.glyph(code, at);
  }
}

/**
 * A scalable TrueType font at one size: a TrueType soft font, a user font or a substitute.
 */
export class ScalableTextFont {
  /**
   * @param {object} o Options.
   * @param {TrueTypeFont|null} o.ttf Font (null while a substitute is not loaded: index mode).
   * @param {'soft'|'user'|'substitute'} o.source Where the font comes from.
   * @param {number|null} o.id Soft font ID.
   * @param {boolean} o.fixed Fixed pitch.
   * @param {number} o.height Point size (proportional fonts).
   * @param {number} o.pitch Characters per inch (fixed-pitch fonts).
   * @param {Uint16Array|null} o.unicode Symbol set → Unicode table, or null for codes as is.
   * @param {number} [o.printType] Type of a downloaded symbol set (IG 12-7, see printable()).
   * @param {((code: number, at: number) => number|null)|null} [o.codeToGid] Downloaded
   *   character → glyph index (TrueType soft fonts).
   * @param {number} o.dpi Device resolution.
   * @param {number} o.U Internal units per inch.
   * @param {string} [o.name] Font name for the page text.
   * @param {number} [o.symbolSet] Symbol set value the font names (for the page text).
   */
  constructor(o) {
    this.ttf = o.ttf;
    this.source = o.source;
    this.id = o.id;
    this.fixed = o.fixed;
    this.unicode = o.unicode;
    this.printType = o.printType;
    this.codeToGid = o.codeToGid ?? null;
    this.dpi = o.dpi;
    this.uPerDot = o.U / o.dpi;
    this.loaded = o.ttf !== null;
    /** @type {Map<number, object>} */
    this.cache = new Map();
    const upem = o.ttf?.unitsPerEm ?? 2048;
    // em size in dots: from the point size, or for fixed pitch so that one advance is 1/pitch inch
    let emDots = (Math.max(0.25, o.height) / 72) * o.dpi;
    this.xScale = 1;
    if (o.fixed && o.ttf) {
      const space = o.ttf.advance(o.ttf.glyphIndex(0x20) || o.ttf.glyphIndex(0x4d)) || upem * 0.6;
      emDots = (o.dpi / Math.max(0.1, o.pitch)) * (upem / space);
    }
    this.scale = emDots / upem;
    this.emU = emDots * this.uPerDot;
    this.underlinePosition = null;
    this.underlineThickness = Math.max(1, Math.round(emDots / 20)) * this.uPerDot;
    /** What the page text needs (text-runs.js): font name, symbol set, code → Unicode. */
    this.textInfo = { name: o.name ?? 'Font', symbolSet: o.symbolSet ?? null, unicode: o.unicode, ascent: this.emU * 0.8, descent: this.emU * 0.2 };
  }

  /**
   * True if the font prints a code: everything except the control range, whose codes print only
   * in symbol sets of the PC-8 type (IG 5-10: only 0x00, 0x07-0x0F and Esc do not print there;
   * those never reach the font as text).
   * @param {number} code Character code.
   * @returns {boolean} Printable.
   */
  printable(code) {
    // a downloaded symbol set says by its type which codes print (IG 12-7)
    if (this.printType !== undefined && code < 256) return isPrintable(this.printType, code);
    if (code >= 0x20 && code !== 0x7f) return true;
    return !!this.unicode && this.unicode[code] !== 0xffff;
  }

  /**
   * Glyph index of a code.
   * @param {number} code Code.
   * @param {number} at Offset.
   * @returns {number} Glyph index (0 = none).
   */
  gid(code, at) {
    if (this.codeToGid) {
      const g = this.codeToGid(code, at);
      if (g !== null) return g;
    }
    if (!this.ttf) return 0;
    const cp = this.unicode ? this.unicode[code] : code;
    if (cp === undefined || cp === 0xffff) return 0;
    return this.ttf.glyphIndex(cp);
  }

  /**
   * Advance of a character.
   * @param {number} code Code.
   * @param {number} at Offset.
   * @returns {number|null} Advance in U, or null if the font has no glyph for it.
   */
  advanceU(code, at) {
    if (!this.ttf) return this.emU * 0.5; // index mode before the substitute is loaded
    const g = this.gid(code, at);
    if (!g && code !== 0x20) return null;
    return this.ttf.advance(g) * this.scale * this.uPerDot;
  }

  /**
   * Image of a character at device resolution.
   * @param {number} code Code.
   * @param {number} at Offset.
   * @returns {object|null} Glyph (bitmap.js format), or null.
   */
  glyph(code, at) {
    if (!this.ttf) return null;
    const g = this.gid(code, at);
    if (!g) return null;
    let img = this.cache.get(g);
    if (!img) {
      img = rasterizeOutline(this.ttf.outline(g), this.scale * this.xScale, this.scale, this.ttf.advance(g) * this.scale, this.dpi);
      this.cache.set(g, img);
    }
    return img;
  }
}

/**
 * Builds (once) the TrueType font of a TrueType soft font: its tables come from the Global
 * TrueType segment of the header, its glyphs from the downloaded characters.
 * @param {import('./soft-font.js').SoftFont} soft Soft font with a format 15/16 header.
 * @returns {{ttf: TrueTypeFont|null, codeToGid: (code: number, at: number) => number|null, error: string|null}}
 *   Font, code lookup and a problem if the font cannot be used.
 */
export function trueTypeSoftFont(soft) {
  if (soft.tt && soft.tt.chars === soft.charBytes) return soft.tt;
  const codeToGid = (code, at) => {
    const raw = soft.raw(code, at);
    if (!raw) return null;
    return readTrueTypeChar(raw)?.gid ?? null;
  };
  let ttf = null;
  let error = null;
  const { tables, error: segError } = readSegments(soft.headerBytes ?? new Uint8Array(0), soft.header.format);
  if (tables) {
    const byGid = new Map();
    for (const list of soft.chars.values()) {
      const last = list[list.length - 1];
      if (!last.raw) continue;
      const c = readTrueTypeChar(last.raw);
      if (c) byGid.set(c.gid, c.data);
    }
    try {
      ttf = new TrueTypeFont(tables, { name: soft.header.name, glyphData: (gid) => byGid.get(gid) ?? null });
    } catch (e) {
      error = e.message;
    }
  } else error = segError;
  soft.tt = { ttf, codeToGid, error, chars: soft.charBytes };
  return soft.tt;
}
