/**
 * Fonts as the text printer sees them: one interface over bitmap soft fonts, TrueType soft fonts,
 * user fonts and substitutes. Every font gives the advance of a character and its image at
 * device resolution (bitmap.js glyph format), so the interpreter does not care where the font
 * comes from.
 */

import { isPrintable } from './soft-font.js';
import { codePoint, unicodeTable } from './symbol-sets.js';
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
    const h = soft.header;
    // heights use the resolution down the page (format 20 may have two, IG 10-31)
    const uPerDotY = U / h.yResolution;
    // 0 is an underline at the baseline (IG 10-19)
    this.underlinePosition = -h.underlinePosition * uPerDotY;
    this.underlineThickness = Math.max(1, h.underlineThickness || 3) * uPerDotY;
    this.loaded = true;
    const em = Math.max(1, (h.height || h.cellHeight * 4) / 4) * uPerDotY;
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
   * True if the space is a downloaded character: the HMI does not change its width (IG 7-14).
   * @param {number} at Offset.
   * @returns {boolean} Space character of its own.
   */
  ownSpace(at) {
    return this.advanceU(0x20, at) !== null;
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
   * @param {number} [o.definedAt] Offset at which the soft font was downloaded.
   * @param {boolean} o.fixed Fixed pitch.
   * @param {number} o.height Point size (proportional fonts).
   * @param {number} o.pitch Characters per inch (fixed-pitch fonts).
   * @param {Uint16Array|null} o.unicode Symbol set → Unicode table, or null for codes as is.
   * @param {boolean} [o.bound] Bound soft font: text codes are the codes of its characters.
   * @param {number} [o.printType] Type of a downloaded symbol set (IG 12-7) or of a bound soft
   *   font (IG 10-11), see printable().
   * @param {((code: number, at: number) => number|null)|null} [o.codeToGid] Downloaded
   *   character → glyph index (TrueType soft fonts).
   * @param {((at: number) => TrueTypeFont|null)|null} [o.ttfAt] The font with the glyphs a job had
   *   downloaded at an offset (TrueType soft fonts).
   * @param {{position: number, thickness: number}|null} [o.underline] Floating underline in ems.
   * @param {number} o.dpi Device resolution.
   * @param {number} o.U Internal units per inch.
   * @param {string} [o.name] Font name for the page text.
   * @param {number} [o.symbolSet] Symbol set value the font names (for the page text).
   */
  constructor(o) {
    this.ttf = o.ttf;
    this.source = o.source;
    this.id = o.id;
    this.definedAt = o.definedAt;
    this.fixed = o.fixed;
    this.unicode = o.unicode;
    /** Characters downloaded by code: the symbol set does not say which codes the font has. */
    this.bound = o.bound ?? false;
    this.printType = o.printType;
    this.codeToGid = o.codeToGid ?? null;
    this.ttfAt = o.ttfAt ?? null;
    this.dpi = o.dpi;
    this.uPerDot = o.U / o.dpi;
    this.loaded = o.ttf !== null;
    /** @type {WeakMap<TrueTypeFont, Map<number, object>>} Images by font (version) and glyph. */
    this.cache = new WeakMap();
    const upem = o.ttf?.unitsPerEm ?? 2048;
    // em size in dots: from the point size, or for fixed pitch so that one advance is 1/pitch inch
    let emDots = (Math.max(0.25, o.height) / 72) * o.dpi;
    this.xScale = 1;
    if (o.fixed && o.ttf) {
      const space = o.ttf.advance(this.#referenceGlyph()) || upem * 0.6;
      emDots = (o.dpi / Math.max(0.1, o.pitch)) * (upem / space);
    }
    this.scale = emDots / upem;
    this.emU = emDots * this.uPerDot;
    // floating underline: as the font says, otherwise at the place of a fixed one
    const under = o.underline ?? null;
    const position = under ? under.position : o.ttf?.underlinePosition ? o.ttf.underlinePosition / upem : null;
    this.underlinePosition = position === null ? null : -position * this.emU;
    this.underlineThickness = Math.max(1, Math.round(emDots * (under?.thickness || 1 / 20))) * this.uPerDot;
    /** What the page text needs (text-runs.js): font name, symbol set, code → Unicode. */
    this.textInfo = { name: o.name ?? 'Font', symbolSet: o.symbolSet ?? null, unicode: o.unicode, ascent: this.emU * 0.8, descent: this.emU * 0.2 };
  }

  /**
   * Glyph whose width is the pitch of a fixed-pitch font: the space, the M or any character the
   * font has.
   * @returns {number} Glyph index (0 if there is none).
   */
  #referenceGlyph() {
    if (this.codeToGid) {
      for (const c of [0x20, 0x4d]) {
        const g = this.codeToGid(c, Infinity);
        if (g) return g;
      }
    }
    const g = this.ttf.glyphIndex(0x20) || this.ttf.glyphIndex(0x4d);
    if (g || !this.codeToGid) return g;
    for (let c = 0x21; c < 0x100; c++) {
      const other = this.codeToGid(c, Infinity);
      if (other) return other;
    }
    return 0;
  }

  /**
   * True if the font prints a code: everything except the control ranges 0x00-0x1F, 0x7F and
   * 0x80-0x9F, whose codes print only in symbol sets that have characters there (IG 5-9, 5-10;
   * of the PC-8 type only 0x00, 0x07-0x0F and Esc do not print; those never reach the font as
   * text).
   * @param {number} code Character code.
   * @returns {boolean} Printable.
   */
  printable(code) {
    // a downloaded symbol set or bound font says by its type which codes print (IG 10-11, 12-7);
    // types 0 to 2 have no codes above 255
    if (this.printType !== undefined) return isPrintable(this.printType, code);
    // nor has a built-in 8-bit symbol set: such a code is out of range and nothing happens (IG 5-18)
    if (code > 0xff && this.unicode && this.unicode.length <= 256) return false;
    const control = code < 0x20 || code === 0x7f || (code >= 0x80 && code < 0xa0 && !!this.unicode && !this.bound);
    if (!control) return true;
    return !!this.unicode && this.unicode[code] !== 0xffff;
  }

  /**
   * Glyph index of a code.
   * @param {number} code Code.
   * @param {number} at Offset.
   * @returns {number} Glyph index (0 = none).
   */
  gid(code, at) {
    // a soft font has the characters downloaded (and not deleted) so far, whatever a character map
    // in its header says
    if (this.codeToGid) return this.codeToGid(code, at) ?? 0;
    if (!this.ttf) return 0;
    const cp = this.unicode ? codePoint(this.unicode, code) : code;
    if (cp === 0xffff) return 0;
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
   * True if the space is a downloaded character: the HMI does not change its width (IG 7-14).
   * @param {number} at Offset.
   * @returns {boolean} Space character of its own.
   */
  ownSpace(at) {
    return !!this.codeToGid?.(0x20, at);
  }

  /**
   * Image of a character at device resolution.
   * @param {number} code Code.
   * @param {number} at Offset.
   * @returns {object|null} Glyph (bitmap.js format), or null.
   */
  glyph(code, at) {
    const ttf = this.ttfAt ? this.ttfAt(at) : this.ttf;
    if (!ttf) return null;
    const g = this.gid(code, at);
    if (!g) return null;
    let images = this.cache.get(ttf);
    if (!images) this.cache.set(ttf, (images = new Map()));
    let img = images.get(g);
    if (!img) {
      img = rasterizeOutline(ttf.outline(g), this.scale * this.xScale, this.scale, ttf.advance(g) * this.scale, this.dpi);
      images.set(g, img);
    }
    return img;
  }
}

/**
 * The TrueType font of a TrueType soft font as of an offset: its tables come from the Global
 * TrueType segment of the header, its glyphs from the downloaded characters. Every downloaded
 * glyph counts, also the parts of composite glyphs, which drivers send one after the other under
 * one code. A font whose glyphs are sent anew has a version for every state; versions are built
 * once and again only after the job downloads or deletes a character.
 * @param {import('./soft-font.js').SoftFont} soft Soft font with a format 15/16 header.
 * @param {number} [at] Offset (default: the latest state).
 * @returns {{ttf: TrueTypeFont|null, codeToGid: (code: number, at: number) => number|null, error: string|null}}
 *   Font, code lookup and a problem if the font cannot be used.
 */
export function trueTypeSoftFont(soft, at = Infinity) {
  if (soft.tt?.changes !== soft.changes) soft.tt = { changes: soft.changes, ...collectGlyphs(soft), versions: new Map() };
  const { glyphs, replaced, versions } = soft.tt;
  let v = replaced.length;
  while (v > 0 && replaced[v - 1] >= at) v--;
  let tt = versions.get(v);
  if (!tt) {
    const until = v ? replaced[v - 1] : -Infinity;
    versions.set(v, (tt = buildSoftFont(soft, (gid) => {
      const list = glyphs.get(gid);
      if (!list) return null;
      // the last definition of this state. A glyph first sent later counts too: gid() does not
      // give it for a character, but it may be a part of a composite one
      let d = list[0];
      for (const g of list) if (g.at <= until) d = g;
      return d.data;
    })));
  }
  return tt;
}

/**
 * The glyphs of a TrueType soft font by glyph index, in the order they were sent.
 * @param {import('./soft-font.js').SoftFont} soft Soft font.
 * @returns {{glyphs: Map<number, {at: number, data: Uint8Array}[]>, replaced: number[]}} Glyphs,
 *   and the offsets (ascending) at which a glyph sent before was replaced by another one.
 */
function collectGlyphs(soft) {
  const sent = [];
  for (const list of soft.chars.values()) {
    for (const e of list) {
      const c = e.raw && readTrueTypeChar(e.raw);
      if (c) sent.push({ at: e.at, gid: c.gid, data: c.data });
    }
  }
  sent.sort((a, b) => a.at - b.at);
  const glyphs = new Map();
  const replaced = [];
  for (const g of sent) {
    const list = glyphs.get(g.gid);
    if (!list) glyphs.set(g.gid, [g]);
    else if (!sameBytes(list[list.length - 1].data, g.data)) {
      list.push(g);
      if (replaced[replaced.length - 1] !== g.at) replaced.push(g.at);
    }
  }
  return { glyphs, replaced };
}

/**
 * Compares two byte arrays.
 * @param {Uint8Array} a First.
 * @param {Uint8Array} b Second.
 * @returns {boolean} True if they are equal.
 */
function sameBytes(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Builds the TrueType font of a soft font header with a source of glyph data.
 * @param {import('./soft-font.js').SoftFont} soft Soft font.
 * @param {(gid: number) => Uint8Array|null} glyphData Glyph data by glyph index.
 * @returns {{ttf: TrueTypeFont|null, codeToGid: (code: number, at: number) => number|null, error: string|null}}
 *   See trueTypeSoftFont.
 */
function buildSoftFont(soft, glyphData) {
  const codeToGid = (code, at) => {
    const raw = soft.raw(code, at);
    if (!raw) return null;
    return readTrueTypeChar(raw)?.gid ?? null;
  };
  const { tables, error } = readSegments(soft.headerBytes ?? new Uint8Array(0), soft.header.format);
  if (!tables) return { ttf: null, codeToGid, error };
  try {
    return { ttf: new TrueTypeFont(tables, { name: soft.header.name, glyphData }), codeToGid, error: null };
  } catch (e) {
    return { ttf: null, codeToGid, error: e.message };
  }
}
