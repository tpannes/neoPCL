/**
 * PCL symbol sets → Unicode (IG 10-11 symbol set values; PCL 5 Comparison Guide, Appendix C).
 * Used to find the glyphs of unbound scalable fonts (substitutes, user fonts, unbound TrueType
 * soft fonts) through the font's Unicode `cmap`.
 *
 * Symbol and Wingdings are symbol fonts: their codes map into the Unicode private use area at
 * U+F000 + code, the way symbol TrueType fonts (cmap platform 3, encoding 0) store them.
 */

import { TABLES } from './symbol-set-tables.js';

/** Symbol set value of Symbol (19M) and Wingdings (579L). */
const SYMBOL_FONTS = { 621: 'Symbol', 18540: 'Wingdings' };
/** Symbol set value of Unicode (18N): character codes are Unicode code points (IG 9-6). */
export const UNICODE_SET = 590;
/** @type {Uint16Array|null} Code → code point table of 18N (the Basic Multilingual Plane). */
let identity = null;

/**
 * Symbol set value from its name.
 * @param {string} id E.g. "8U".
 * @returns {number} Value (number × 32 + letter − 64).
 */
export function symbolSetValue(id) {
  const m = /^(\d+)([A-Z])$/i.exec(id.trim());
  if (!m) throw new RangeError(`invalid symbol set ${id}`);
  return Number(m[1]) * 32 + m[2].toUpperCase().charCodeAt(0) - 64;
}

/**
 * Unicode table of a symbol set.
 * @param {number} value Symbol set value.
 * @returns {Uint16Array|null} 256 code points (0xFFFF = not mapped; 65536 for Unicode, whose
 *   codes are code points, e.g. from UTF-8 text), or null if unknown.
 */
export function unicodeTable(value) {
  const t = TABLES[value];
  if (t) return t[2];
  if (value === UNICODE_SET) {
    if (!identity) {
      identity = new Uint16Array(0x10000);
      for (let c = 0; c < 0x10000; c++) identity[c] = c;
      for (let c = 0; c < 0x20; c++) identity[c] = 0xffff;
      identity[0x7f] = 0xffff;
    }
    return identity;
  }
  if (SYMBOL_FONTS[value]) {
    const a = new Uint16Array(256).fill(0xffff);
    for (let c = 0x20; c < 256; c++) a[c] = 0xf000 + c;
    return a;
  }
  return null;
}

/**
 * Code point of a character code. Unicode codes beyond the Basic Multilingual Plane (four bytes
 * in UTF-8 text) are code points themselves.
 * @param {ArrayLike<number>} table Table of the symbol set.
 * @param {number} code Character code.
 * @returns {number} Code point, or 0xFFFF if the set does not map the code.
 */
export function codePoint(table, code) {
  if (code > 0xffff && code <= 0x10ffff && table === identity) return code;
  return table[code] ?? 0xffff;
}

/**
 * Name of a symbol set, if known.
 * @param {number} value Symbol set value.
 * @returns {string|null} Name, e.g. "HP Roman-8".
 */
export function symbolSetLabel(value) {
  return TABLES[value]?.[0] ?? SYMBOL_FONTS[value] ?? (value === UNICODE_SET ? 'Unicode' : null);
}

/**
 * Whether a symbol set is a symbol (non-text) set.
 * @param {number} value Symbol set value.
 * @returns {boolean} True for Symbol and Wingdings.
 */
export function isSymbolSet(value) {
  return value in SYMBOL_FONTS;
}

/**
 * Values of all symbol sets with a Unicode table.
 * @returns {number[]} Values.
 */
export function knownSymbolSets() {
  return [...Object.keys(TABLES).map(Number), ...Object.keys(SYMBOL_FONTS).map(Number)];
}
