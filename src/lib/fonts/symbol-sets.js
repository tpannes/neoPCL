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
 * @returns {Uint16Array|null} 256 code points (0xFFFF = not mapped), or null if unknown.
 */
export function unicodeTable(value) {
  const t = TABLES[value];
  if (t) return t[2];
  if (SYMBOL_FONTS[value]) {
    const a = new Uint16Array(256).fill(0xffff);
    for (let c = 0x20; c < 256; c++) a[c] = 0xf000 + c;
    return a;
  }
  return null;
}

/**
 * Name of a symbol set, if known.
 * @param {number} value Symbol set value.
 * @returns {string|null} Name, e.g. "HP Roman-8".
 */
export function symbolSetLabel(value) {
  return TABLES[value]?.[0] ?? SYMBOL_FONTS[value] ?? null;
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
