/**
 * PCL XL media: paper sizes of the MediaSize enumeration and of MediaSize names, the mapping to
 * the PCL 5 page size codes neoPCL already shows, and the page facts of BeginPage (XL20 §5.3,
 * App. G; XL21 §3).
 */

import { pageSize, U } from '../pcl/state.js';

const MM = U / 25.4;

/**
 * MediaSize enumeration (App. G) → [PCL 5 page size code or 0, width mm, length mm]. Sizes with
 * a PCL 5 code use that code's dimensions; the others use the millimetres given here (ISO 216,
 * JIS P 0138).
 */
const BY_ENUM = {
  0: [2], 1: [3], 2: [26], 3: [1], 4: [6], 5: [27], 6: [81], 7: [80], 8: [91], 9: [90], 10: [46], 11: [45],
  12: [100], 13: [0, 176, 250], 14: [71], 15: [72], 16: [25], 17: [0, 105, 148], 18: [0, 128, 182],
  19: [0, 260, 368], 20: [0, 184, 260], 21: [0, 216, 330],
};

/** MediaSize names (XL21 §3: a case-sensitive string naming a printer paper size) → enumeration. */
const BY_NAME = {
  LETTER: 0, LEGAL: 1, A4: 2, EXEC: 3, EXECUTIVE: 3, LEDGER: 4, TABLOID: 4, A3: 5, COM10: 6, MONARCH: 7,
  C5: 8, DL: 9, JB4: 10, B4: 10, JISB4: 10, JB5: 11, JISB5: 11, B5ENV: 12, B5ENVELOPE: 12, B5: 13, ISOB5: 13,
  JPOST: 14, POSTCARD: 14, HAGAKI: 14, JPOSTD: 15, DOUBLEPOSTCARD: 15, OUFUKUHAGAKI: 15, A5: 16, A6: 17,
  JB6: 18, JISB6: 18, '8K': 19, JIS8K: 19, '16K': 20, JIS16K: 20, JISEXEC: 21,
};

/**
 * Physical size of a PCL XL media size.
 * @param {number|string|null|undefined} media MediaSize value: an enumeration number or a name.
 * @returns {{code: number, name: string, width: number, length: number}|null} PCL 5 page size
 *   code (0 if none), name and portrait size in U; null if unknown.
 */
export function mediaSize(media) {
  let e = typeof media === 'number' ? media : null;
  if (typeof media === 'string') e = BY_NAME[media.toUpperCase().replace(/[^A-Z0-9]/g, '')] ?? null;
  if (e === null || !BY_ENUM[e]) return null;
  const [code, w, l] = BY_ENUM[e];
  if (code) {
    const s = pageSize(code);
    return { code, name: s.name, width: s.width, length: s.length };
  }
  return { code: 0, name: typeof media === 'string' ? media : `${w} × ${l} mm`, width: w * MM, length: l * MM };
}

/**
 * Size of a custom medium (CustomMediaSize with CustomMediaSizeUnits).
 * @param {number[]} xy Width and length.
 * @param {number} units Measure enumeration (0 inch, 1 mm, 2 tenths of a mm).
 * @returns {{code: number, name: string, width: number, length: number}} Size in U.
 */
export function customSize(xy, units) {
  const k = units === 1 ? MM : units === 2 ? MM / 10 : U;
  return { code: 0, name: 'custom', width: xy[0] * k, length: xy[1] * k };
}

/**
 * Size of one unit of a Measure enumeration value (App. G: inch, mm, 1/10 mm).
 * @param {number} measure Measure enumeration value.
 * @returns {number} Size in U.
 */
export function measureUnit(measure) {
  return measure === 1 ? MM : measure === 2 ? MM / 10 : U;
}

/**
 * Duplex mode of a page in PCL 5 terms (0 simplex, 1 long edge, 2 short edge) and the side
 * (0 next, 1 front, 2 back): eDuplexVerticalBinding binds the long edge of a portrait page
 * (book) and the short edge of a landscape page, eDuplexHorizontalBinding the other edge
 * (XL20 App. G, §5.3, p. 54).
 * @param {{duplexMode?: number, duplexSide?: number, simplex?: boolean, orientation?: number}} p
 *   BeginPage values; orientation 1 and 3 are landscape.
 * @returns {{duplex: number, side: number}} Duplex and side.
 */
export function duplexOf(p) {
  if (p.duplexMode === undefined || p.simplex) return { duplex: 0, side: 0 };
  const longEdge = (p.duplexMode === 1) !== ((p.orientation ?? 0) % 2 === 1);
  return { duplex: longEdge ? 1 : 2, side: p.duplexSide === 1 ? 2 : p.duplexSide === 0 ? 1 : 0 };
}
