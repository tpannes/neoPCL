/**
 * Soft fonts: fonts a job downloads into the printer with a font header (`Esc)s#W`) followed by
 * one character descriptor per character (`Esc*c#E` sets the code, `Esc(s#W` carries the data).
 *
 * References: font header formats, IG chapter 10 (format 0 "PCL bitmap" p. 10-4, format 20
 * "resolution-specified bitmap" p. 10-31, formats 10/11 Intellifont, 15/16 TrueType);
 * character descriptors, IG chapter 11.
 */

import { decodeCharDescriptor, bitmapAdvance } from './bitmap.js';

/** Header format names (IG 10-5, byte 2). */
export const HEADER_FORMATS = Object.freeze({
  0: 'PCL bitmap', 10: 'Intellifont bound scalable', 11: 'Intellifont unbound scalable',
  15: 'TrueType scalable', 16: 'Universal', 20: 'Resolution-specified bitmap',
});

/**
 * @typedef {object} FontHeader
 * @property {number} size Font descriptor size in bytes.
 * @property {number} format Header format (see HEADER_FORMATS).
 * @property {number} fontType 0 = 7-bit (codes 32–127), 1 = 8-bit (32–127, 160–255),
 *   2 = PC-8 (all codes except 0, 7–15, 27), 10/11 = unbound.
 * @property {number} style Style word (posture, width, structure).
 * @property {number} baseline Baseline position in dots.
 * @property {number} cellWidth Cell width in dots.
 * @property {number} cellHeight Cell height in dots.
 * @property {number} orientation 0 = portrait, 1 = landscape, 2/3 = reverse.
 * @property {number} spacing 0 = fixed, 1 = proportional.
 * @property {number} symbolSet Symbol set value (number × 32 + letter − 64).
 * @property {string} symbolSetName Symbol set as written in a selection, e.g. "8U".
 * @property {number} pitch Pitch in quarter dots (default HMI).
 * @property {number} height Height in quarter dots.
 * @property {number} xHeight x-height in quarter dots.
 * @property {number} widthType Width type (signed).
 * @property {number} strokeWeight Stroke weight (signed, −7 … 7).
 * @property {number} typeface Typeface family number (LSB + MSB).
 * @property {number} serifStyle Serif style.
 * @property {number} quality Quality.
 * @property {number} placement Placement (signed).
 * @property {number} underlinePosition Underline distance from baseline in dots (signed).
 * @property {number} underlineThickness Underline thickness in dots.
 * @property {number} textHeight Text height in quarter dots.
 * @property {number} textWidth Text width in quarter dots.
 * @property {number} firstCode First code.
 * @property {number} lastCode Last code (or number of characters).
 * @property {number} pitchExtended Pitch extension (1/1024 quarter dots).
 * @property {number} heightExtended Height extension.
 * @property {number} capHeight Cap height.
 * @property {number} fontNumber Font number.
 * @property {string} name Font name (16 characters, trailing blanks removed).
 * @property {number} xResolution Resolution in dots per inch (300 for format 0).
 * @property {number} yResolution Resolution in dots per inch.
 * @property {{position: number, thickness: number}|null} masterUnderline Underline of a TrueType
 *   header in ems: position relative to the baseline (negative = below) and thickness.
 * @property {boolean} scalable True for Intellifont and TrueType headers.
 * @property {boolean} bitmap True for bitmap formats 0 and 20.
 */

/**
 * Decodes a font header.
 * @param {Uint8Array} d Data block of `Esc)s#W`.
 * @returns {{header: FontHeader|null, error: string|null}} The header, or an error text if the
 *   block is too short or of an unknown format.
 */
export function decodeFontHeader(d) {
  if (d.length < 64) return { header: null, error: `font header too short (${d.length} bytes, at least 64 needed)` };
  const u16 = (i) => (d[i] << 8) | d[i + 1];
  const s8 = (i) => (d[i] << 24) >> 24;
  const format = d[2];
  if (!(format in HEADER_FORMATS)) return { header: null, error: `unknown font header format ${format}` };
  const symbolSet = u16(14);
  let name = '';
  for (let i = 48; i < 64; i++) name += String.fromCharCode(d[i]);
  let xRes = 300;
  let yRes = 300;
  if (format === 20 && d.length >= 68) {
    xRes = u16(64);
    yRes = u16(66);
    if (!xRes || !yRes) return { header: null, error: `font header with a resolution of ${xRes} × ${yRes} dpi` };
  }
  // formats 15 and 16: underline on the design grid, whose size is the scale factor (IG 10-5)
  const tt = (format === 15 || format === 16) && d.length >= 70 && u16(64) > 0;
  const header = {
    size: u16(0),
    format,
    fontType: d[3],
    style: (d[4] << 8) | d[23],
    baseline: u16(6),
    cellWidth: u16(8),
    cellHeight: u16(10),
    orientation: d[12],
    spacing: d[13],
    symbolSet,
    symbolSetName: symbolSetName(symbolSet),
    pitch: u16(16),
    height: u16(18),
    xHeight: u16(20),
    widthType: s8(22),
    strokeWeight: s8(24),
    typeface: (d[26] << 8) | d[25],
    serifStyle: d[27],
    quality: d[28],
    placement: s8(29),
    underlinePosition: s8(30),
    underlineThickness: d[31],
    textHeight: u16(32),
    textWidth: u16(34),
    firstCode: u16(36),
    lastCode: u16(38),
    pitchExtended: d[40],
    heightExtended: d[41],
    capHeight: u16(42),
    fontNumber: ((d[44] << 24) | (d[45] << 16) | (d[46] << 8) | d[47]) >>> 0,
    name: name.replace(/[\s\0]+$/, ''),
    xResolution: xRes,
    yResolution: yRes,
    masterUnderline: tt ? { position: ((u16(66) << 16) >> 16) / u16(64), thickness: u16(68) / u16(64) } : null,
    scalable: format === 10 || format === 11 || format === 15 || format === 16,
    bitmap: format === 0 || format === 20,
  };
  return { header, error: null };
}

/**
 * Writes a symbol set value the way a selection command names it (IG 10-11: value =
 * number × 32 + (letter − 64)).
 * @param {number} v Symbol set value.
 * @returns {string} E.g. 277 → "8U".
 */
export function symbolSetName(v) {
  const letter = v % 32;
  const num = Math.floor(v / 32);
  return letter >= 1 && letter <= 26 ? `${num}${String.fromCharCode(64 + letter)}` : `${v}`;
}

/**
 * True if a font is unbound: its characters are selected through the symbol set in force (symbol
 * set 1X = 56, IG 10-11, or font type 10 and 11, IG 10-7).
 * @param {FontHeader} h Font header.
 * @returns {boolean} Unbound.
 */
export function isUnbound(h) {
  return h.scalable && (h.symbolSet === 56 || h.fontType >= 10);
}

/**
 * True if a font of this type prints a character code (IG 10-7, font type).
 * @param {number} fontType Font type from the header.
 * @param {number} code Character code.
 * @returns {boolean} True if the code is printable.
 */
export function isPrintable(fontType, code) {
  if (fontType === 0) return code >= 32 && code <= 127;
  if (fontType === 1) return (code >= 32 && code <= 127) || (code >= 160 && code <= 255);
  if (fontType === 2) return code <= 255 && !(code === 0 || (code >= 7 && code <= 15) || code === 27);
  if (fontType === 3) return !(code === 0 || (code >= 7 && code <= 15) || code === 27 || code === 65279 || code === 65534 || code === 65535);
  return true;
}

/**
 * One downloaded soft font. Characters are kept as they arrive, each with the byte offset of
 * its descriptor, so a page drawn later uses the characters that existed when it was printed.
 */
export class SoftFont {
  /**
   * @param {number} id Font ID (`Esc*c#D`).
   * @param {FontHeader} header Decoded header.
   * @param {number} definedAt Offset of the header command.
   */
  constructor(id, header, definedAt) {
    this.id = id;
    this.header = header;
    this.definedAt = definedAt;
    /** @type {Map<number, {at: number, raw: Uint8Array, glyph: object|null}[]>} */
    this.chars = new Map();
    this.permanent = false;
    this.charBytes = 0;
    /** Changes with every character added, continued or deleted. */
    this.changes = 0;
  }

  /**
   * Adds a character descriptor block (format 4 with continuation, IG 11-5).
   * @param {number} code Character code (`Esc*c#E`).
   * @param {Uint8Array} data Descriptor bytes (copied).
   * @param {number} at Offset of the command.
   * @returns {string|null} Error text, or null.
   */
  addChar(code, data, at) {
    if (data.length < 2) return 'character descriptor too short';
    if (data[1] !== 0) {
      const list = this.chars.get(code);
      const last = list?.[list.length - 1];
      // also after the character was deleted (IG 11-7)
      if (!last?.raw) return 'continuation block without a character';
      const merged = new Uint8Array(last.raw.length + data.length - 2);
      merged.set(last.raw);
      merged.set(data.subarray(2), last.raw.length);
      last.raw = merged;
      last.glyph = null;
      this.changes++;
      this.charBytes += data.length - 2;
      return null;
    }
    // characters turned differently than the font are discarded (IG 11-11)
    if (this.header.bitmap && data[0] === 4 && data.length > 4 && data[4] !== this.header.orientation) {
      return `character orientation ${data[4]} differs from the font's orientation ${this.header.orientation}`;
    }
    let list = this.chars.get(code);
    if (!list) this.chars.set(code, (list = []));
    this.changes++;
    list.push({ at, raw: data.slice(), glyph: null });
    this.charBytes += data.length;
    return null;
  }

  /**
   * Copy of the font with its characters at an offset (font control 6, IG 10-39): later changes
   * of one font leave the other as it is.
   * @param {number} id Font ID of the copy.
   * @param {number} at Offset of the command.
   * @returns {SoftFont} Temporary font.
   */
  copy(id, at) {
    const f = new SoftFont(id, this.header, at);
    f.headerBytes = this.headerBytes;
    f.headerOffset = this.headerOffset;
    for (const [code, list] of this.chars) {
      // a TrueType font keeps every glyph sent under a code: the components of a composite
      // character may be sent under the code of the composite (IG 11-15, 11-17)
      if (!this.header.bitmap) {
        const sent = list.filter((c) => c.at < at);
        if (!sent.some((c) => c.raw)) continue;
        f.chars.set(code, sent.map((c) => ({ ...c })));
        for (const c of sent) f.charBytes += c.raw?.length ?? 0;
        continue;
      }
      const e = list.findLast((c) => c.at < at);
      if (!e?.raw) continue;
      f.chars.set(code, [{ ...e }]);
      f.charBytes += e.raw.length;
    }
    return f;
  }

  /**
   * Removes a character (font control 3).
   * @param {number} code Character code.
   * @param {number} at Offset of the command.
   * @returns {void}
   */
  deleteChar(code, at) {
    let list = this.chars.get(code);
    if (!list) this.chars.set(code, (list = []));
    this.changes++;
    list.push({ at, raw: null, glyph: null });
  }

  /**
   * Finds a character as it existed at an offset.
   * @param {number} code Character code.
   * @param {number} [at] Byte offset (default: the latest definition).
   * @returns {object|null} Decoded glyph (see bitmap.js), or null if not defined.
   */
  glyph(code, at = Infinity) {
    const list = this.chars.get(code);
    if (!list) return null;
    let e = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].at < at) {
        e = list[i];
        break;
      }
    }
    if (!e || !e.raw) return null;
    if (!e.glyph) e.glyph = decodeCharDescriptor(e.raw, this.header);
    return e.glyph.error ? null : e.glyph;
  }

  /**
   * Finds the descriptor bytes of a character as it existed at an offset.
   * @param {number} code Character code.
   * @param {number} at Byte offset.
   * @returns {Uint8Array|null} Descriptor, or null.
   */
  raw(code, at = Infinity) {
    const list = this.chars.get(code);
    if (!list) return null;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].at < at) return list[i].raw;
    return null;
  }

  /**
   * Advance of a character without decoding its image.
   * @param {number} code Character code.
   * @param {number} at Byte offset.
   * @returns {number|null} deltaX in quarter dots at the font resolution, or null if undefined.
   */
  advance(code, at = Infinity) {
    const r = this.raw(code, at);
    return r ? bitmapAdvance(r) : null;
  }

  /**
   * Number of characters defined (latest state).
   * @returns {number} Count.
   */
  get charCount() {
    let n = 0;
    for (const list of this.chars.values()) if (list[list.length - 1].raw) n++;
    return n;
  }
}
