/**
 * Code page decoding: turns the bytes of a text run into Unicode when the user has said which
 * code page a font's text is in (FR-060; Papyrus jobs often print EBCDIC text through soft fonts
 * with private symbol sets). The tables are generated from ICU / Python codecs (SOURCE.md).
 */

import * as e273 from './tables/ebcdic-273.js';
import * as e1141 from './tables/ebcdic-1141.js';
import * as e500 from './tables/ebcdic-500.js';
import * as ibm850 from './tables/ibm-850.js';
import * as win1252 from './tables/windows-1252.js';
import * as iso885915 from './tables/iso-8859-15.js';

/** Selectable code pages: id → table module and an English label. */
const PAGES = {
  'ebcdic-273': { table: e273, label: 'EBCDIC 273 (Germany/Austria)' },
  'ebcdic-1141': { table: e1141, label: 'EBCDIC 1141 (Germany/Austria, euro)' },
  'ebcdic-500': { table: e500, label: 'EBCDIC 500 (International)' },
  'ibm-850': { table: ibm850, label: 'IBM 850 (DOS Latin 1)' },
  'windows-1252': { table: win1252, label: 'Windows-1252' },
  'iso-8859-15': { table: iso885915, label: 'ISO 8859-15 (Latin 9)' },
};

/**
 * Lists the selectable code pages.
 * @returns {{id: string, ccsid: number, label: string}[]} Code pages.
 */
export function codePages() {
  return Object.entries(PAGES).map(([id, p]) => ({ id, ccsid: p.table.ccsid, label: p.label }));
}

/**
 * Decodes bytes in a code page. Bytes without a mapping become U+FFFD.
 * @param {Uint8Array} bytes Bytes.
 * @param {string} codePage Code page id (see codePages()); 'latin1' maps bytes 1:1.
 * @returns {string} Text.
 */
export function decode(bytes, codePage) {
  if (codePage === 'latin1') {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return s;
  }
  const p = PAGES[codePage];
  if (!p) throw new RangeError(`unknown code page ${codePage}`);
  const t = p.table.sbcs;
  let s = '';
  for (const b of bytes) {
    const u = t[b];
    s += u === 0xffff ? '�' : String.fromCharCode(u);
  }
  return s;
}

/**
 * The byte → Unicode table of a code page.
 * @param {string} codePage Code page id (see codePages()).
 * @returns {Uint16Array|number[]} 256 code points (0xFFFF = not mapped).
 */
export function codePageTable(codePage) {
  const p = PAGES[codePage];
  if (!p) throw new RangeError(`unknown code page ${codePage}`);
  return p.table.sbcs;
}
