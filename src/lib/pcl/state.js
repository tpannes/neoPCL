/**
 * The printer state of PCL 5: everything a command can change that later commands depend on
 * (page format, margins, cursor, fonts, print model, color, raster settings).
 *
 * Units: positions and lengths are kept in "internal units" of 1/7200 inch (U), which divide
 * exactly into every PCL unit of measure (300, 600, 1200, 7200 per inch) and decipoints
 * (1/720 inch = 10 U).
 *
 * References: IG chapter 7 (page control), chapter 8 (cursor), chapter 9 (font selection),
 * chapter 13 (raster), chapters 14/16 (color and print model).
 */

import { createGlState, defaultPictureFrame, frameChanged } from '../hpgl/state.js';

/** Internal units per inch. */
export const U = 7200;

/**
 * Physical page sizes and logical page dimensions in dots at 300 dpi, portrait.
 * [width, length, logical width, left offset]. Source: PCL 5 Comparison Guide, figure 1-1
 * (p. 1-37), which repeats the tables of the PCL 5 TRM.
 */
const PAGE_TABLE = {
  1: ['Executive', 2175, 3150, 2025, 75],
  2: ['Letter', 2550, 3300, 2400, 75],
  3: ['Legal', 2550, 4200, 2400, 75],
  6: ['Ledger', 3300, 5100, 3150, 75],
  25: ['A5', 1748, 2480, 1606, 71],
  26: ['A4', 2480, 3507, 2338, 71],
  27: ['A3', 3507, 4960, 3365, 71],
  45: ['JIS B5', 2149, 3035, 2007, 71],
  46: ['JIS B4', 3035, 4299, 2893, 71],
  71: ['Hagaki', 1181, 1748, 1039, 71],
  72: ['Oufuku-Hagaki', 1748, 2362, 1606, 71],
  80: ['Monarch', 1162, 2250, 1012, 75],
  81: ['Com-10', 1237, 2850, 1087, 75],
  90: ['DL', 1299, 2598, 1157, 71],
  91: ['C5', 1913, 2704, 1771, 71],
  100: ['B5 envelope', 2078, 2952, 1936, 71],
};

/**
 * Left offset of the logical page in landscape orientation, in dots at 300 dpi: 60 for
 * US sizes, 59 for ISO/JIS sizes (PCL 5 TRM, table "Landscape logical page"; source: oracle
 * for sizes the comparison guide does not list).
 * @param {number} portraitOffset Left offset in portrait, in dots at 300 dpi.
 * @returns {number} Offset in landscape, in dots at 300 dpi.
 */
function landscapeOffset(portraitOffset) {
  return portraitOffset === 75 ? 60 : 59;
}

/**
 * Describes a page size.
 * @param {number} code Page size code (`Esc&l#A`).
 * @returns {{code: number, name: string, width: number, length: number, logicalWidth: number,
 *   offset: number}|null} Size in U (portrait), or null if the code is unknown.
 */
export function pageSize(code) {
  const e = PAGE_TABLE[code];
  if (!e) return null;
  const k = U / 300;
  return { code, name: e[0], width: e[1] * k, length: e[2] * k, logicalWidth: e[3] * k, offset: e[4] * k };
}

/** Page size codes for PJL PAPER names. */
export const PJL_PAPER = Object.freeze({
  LETTER: 2, LEGAL: 3, EXECUTIVE: 1, LEDGER: 6, A5: 25, A4: 26, A3: 27, JISB5: 45, B5: 45, JISB4: 46,
  MONARCH: 80, COM10: 81, DL: 90, C5: 91,
});

/**
 * Creates the default printer state (IG 6-2: state after a reset).
 * @param {{pageSize?: number, deviceDpi?: number, orientation?: number}} [defaults] Job-level
 *   defaults (from PJL).
 * @returns {object} New state.
 */
export function createState(defaults = {}) {
  const s = {
    // page format
    pageSize: defaults.pageSize ?? 26, // printer default when the job sets none: A4 (European printers)
    orientation: defaults.orientation ?? 0, // 0 portrait, 1 landscape, 2 reverse portrait, 3 reverse landscape
    printDirection: 0, // degrees counter-clockwise (Esc&a#P), relative to the orientation
    paperSource: 1,
    duplex: 0, // 0 simplex, 1 long edge, 2 short edge
    side: 0, // duplex side request for the next page (0 next, 1 front, 2 back)
    copies: 1,
    // geometry, computed by applyFormat()
    // logW/logH: logical page in the current print direction; oriW/oriH: the same page in the
    // orientation alone (print direction 0)
    physW: 0, physH: 0, logW: 0, logH: 0, logX: 0, logY: 0, oriW: 0, oriH: 0,
    topMargin: 0, textLength: 0, leftMargin: 0, rightMargin: 0,
    vmi: U / 6, hmi: U / 10,
    unit: U / 300, // size of one PCL unit (Esc&u#D)
    lineTermination: 0,
    wrap: false,
    perforationSkip: true,
    // cursor in U, logical page coordinates (y measured from the top of the logical page)
    x: 0, y: 0,
    posStack: [],
    // fonts
    fontSel: [{ id: null, symbolSet: 277, spacing: 0, pitch: 10, height: 12, style: 0, weight: 0, typeface: 4099 },
      { id: null, symbolSet: 277, spacing: 0, pitch: 10, height: 12, style: 0, weight: 0, typeface: 4099 }],
    activeFont: 0, // 0 primary, 1 secondary
    hmiFont: null, // font the HMI was last taken from (IG 5-10)
    underline: 0, // 0 off, 1 fixed, 3 floating
    textParsing: 0,
    // font management
    fontId: 0, charCode: 0, symbolSetId: 0,
    // macros
    macroId: 0,
    overlay: null, // macro ID enabled as overlay
    // rectangle / pattern
    rectW: 0, rectH: 0,
    areaPattern: 0, // *c#G
    patternType: 0, // *v#T: 0 solid fg, 1 solid white, 2 shading, 3 cross-hatch, 4 user pattern
    patternId: 0, // value of the last *c#G used with *v#T
    patternRef: { x: 0, y: 0, rotate: 0 },
    userPatternId: 0,
    sourceTransparent: true, // *v#N: 0 = transparent (default)
    patternTransparent: true, // *v#O
    rop: 252,
    // color
    palette: null, // set by resetPalette
    paletteId: 0,
    paletteCtlId: 0,
    paletteStack: [],
    savedPalettes: {}, // id -> palette
    colorComponents: [0, 0, 0],
    fg: 0, // foreground palette index (resolved to RGB when set)
    fgRGB: [0, 0, 0],
    // raster graphics (IG 13)
    rasterRes: 75,
    rasterPresentation: 0,
    rasterSrcW: 0, rasterSrcH: 0,
    crd: null, // Configure Raster Data format 2 (IG 15), see raster/crd.js
    rasterCompression: 0,
    rasterDestW: 0, rasterDestH: 0, rasterScaling: false,
    rasterLeft: 0, // graphics left margin (U), set at start raster
    // HP-GL/2 (hpgl/state.js): picture frame and HP-GL/2 state, set by applyFormat
    pf: null,
    gl: null,
  };
  applyFormat(s);
  resetPalette(s, 1);
  homeCursor(s);
  return s;
}

/**
 * Recomputes the logical page and default margins after a change of page size or orientation
 * (IG 7-2: these commands reset margins, text length and the cursor).
 * @param {object} s State.
 * @returns {void}
 */
export function applyFormat(s) {
  const p = pageSize(s.pageSize) ?? pageSize(2);
  s.physW = p.width;
  s.physH = p.length;
  const landscape = (s.orientation & 1) === 1;
  if (!landscape) {
    s.logW = p.logicalWidth;
    s.logH = p.length;
    s.logX = p.offset;
  } else {
    const off = landscapeOffset(p.offset / (U / 300)) * (U / 300);
    s.logW = p.length - 2 * off;
    s.logH = p.width;
    s.logX = off;
  }
  s.logY = 0;
  s.oriW = s.logW;
  s.oriH = s.logH;
  s.printDirection = 0; // page size and orientation default the print direction (IG 7-4)
  s.topMargin = U / 2;
  s.textLength = Math.floor((s.logH - U) / s.vmi);
  s.leftMargin = 0;
  s.rightMargin = s.logW;
  // the picture frame, its anchor and the plot size default; P1/P2, the soft-clip window, the
  // polygon buffer and the pen follow (TRM 18-15); a reset also initializes HP-GL/2 (IN)
  s.pf = defaultPictureFrame(s);
  if (s.gl) frameChanged(s.gl, s.pf);
  else s.gl = createGlState(s.pf);
}

/**
 * Converts a position in the current print direction to the logical page in the orientation
 * alone (print direction 0). Print direction rotates the coordinate system counter-clockwise
 * about the logical page (IG 7-12, `Esc&a#P`): at 90° the origin is the lower left corner, X runs
 * up and Y to the right.
 * @param {number} dir Print direction (0, 90, 180, 270).
 * @param {number} x X in U.
 * @param {number} y Y in U.
 * @param {number} W Width of the logical page at print direction 0 (U).
 * @param {number} H Length of the logical page at print direction 0 (U).
 * @returns {[number, number]} Position at print direction 0.
 */
export function fromDirection(dir, x, y, W, H) {
  switch (dir) {
    case 90: return [y, H - x];
    case 180: return [W - x, H - y];
    case 270: return [W - y, x];
    default: return [x, y];
  }
}

/**
 * Inverse of fromDirection: a position at print direction 0 in the coordinates of a print
 * direction.
 * @param {number} dir Print direction (0, 90, 180, 270).
 * @param {number} x X at print direction 0 (U).
 * @param {number} y Y at print direction 0 (U).
 * @param {number} W Width of the logical page at print direction 0 (U).
 * @param {number} H Length of the logical page at print direction 0 (U).
 * @returns {[number, number]} Position in the print direction.
 */
export function toDirection(dir, x, y, W, H) {
  switch (dir) {
    case 90: return [H - y, x];
    case 180: return [W - x, H - y];
    case 270: return [y, W - x];
    default: return [x, y];
  }
}

/**
 * Changes the print direction (IG 7-12, `Esc&a#P`) without moving anything on the page: the
 * cursor and the positions on the cursor stack stay at the same place of the physical page and
 * the margins are carried over (the left margin becomes the top margin at 90°, and so on).
 * @param {object} s State.
 * @param {number} dir New print direction (0, 90, 180, 270).
 * @returns {void}
 */
export function setPrintDirection(s, dir) {
  const old = s.printDirection;
  if (dir === old) return;
  const W = s.oriW;
  const H = s.oriH;
  const move = (x, y) => {
    const [ox, oy] = fromDirection(old, x, y, W, H);
    return toDirection(dir, ox, oy, W, H);
  };
  // text area of the old direction, as two corners on the page
  const bottom = Math.min(s.logH, s.topMargin + s.textLength * s.vmi);
  const a = move(s.leftMargin, s.topMargin);
  const b = move(s.rightMargin, bottom);
  [s.x, s.y] = move(s.x, s.y);
  s.posStack = s.posStack.map(([x, y]) => move(x, y));
  s.printDirection = dir;
  const swap = dir === 90 || dir === 270;
  s.logW = swap ? H : W;
  s.logH = swap ? W : H;
  s.leftMargin = Math.max(0, Math.min(a[0], b[0]));
  s.rightMargin = Math.min(s.logW, Math.max(a[0], b[0]));
  s.topMargin = Math.max(0, Math.min(a[1], b[1]));
  const len = Math.max(a[1], b[1]) - s.topMargin;
  s.textLength = s.vmi > 0 ? Math.max(1, Math.floor(len / s.vmi + 1e-6)) : s.textLength;
}

/**
 * Moves the cursor to the first line of a new page (IG 8-2: left margin, at the baseline of the
 * first line, 3/4 of the VMI below the top margin).
 * @param {object} s State.
 * @returns {void}
 */
export function homeCursor(s) {
  s.x = s.leftMargin;
  s.y = s.topMargin + 0.75 * s.vmi;
}

/**
 * Sets the palette for a simple color space (IG 14-8, `Esc*r#U`) or the default black and white
 * palette.
 * @param {object} s State.
 * @param {number} mode 1 = black and white (K), 3 = RGB (8 colors), −3 = CMY (8 colors), −4 = KCMY
 *   (16 colors: plane 1 is the black pen, planes 2 to 4 the CMY pens, IG 14-14).
 * @returns {void}
 */
export function resetPalette(s, mode) {
  let colors;
  const cmy = [[255, 255, 255], [0, 255, 255], [255, 0, 255], [0, 0, 255], [255, 255, 0], [0, 255, 0], [255, 0, 0], [0, 0, 0]];
  if (mode === 3) {
    colors = [[0, 0, 0], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255]];
  } else if (mode === -3) {
    colors = cmy;
  } else if (mode === -4) {
    // index bit 0 is the black pen, bits 1 to 3 the CMY index; black covers any color pen
    colors = Array.from({ length: 16 }, (_, i) => (i & 1 ? [0, 0, 0] : cmy[i >> 1].slice()));
  } else {
    colors = [[255, 255, 255], [0, 0, 0]];
  }
  s.palette = {
    mode,
    space: mode === 1 ? 'K' : mode === 3 ? 'RGB' : mode < 0 ? 'CMY' : 'RGB',
    bitsPerIndex: mode === 1 ? 1 : mode === -4 ? 4 : 3,
    encoding: 0, // 0 indexed by plane, 1 indexed by pixel, 2 direct by plane, 3 direct by pixel
    bitsPerPrimary: [8, 8, 8],
    // CMY palettes (−3, −4) have no ink at 0 (references as for a CID device CMY palette)
    white: mode < 0 ? [0, 0, 0] : [255, 255, 255], black: mode < 0 ? [255, 255, 255] : [0, 0, 0],
    colors,
    simple: true,
  };
  s.fg = 0;
  s.fgRGB = mode === 1 ? [0, 0, 0] : colors[0].slice();
  if (mode < 0 || mode === 1) s.fgRGB = [0, 0, 0];
}

/**
 * Takes a copy of the state for a page entry (data-model.md PageSnapshot).
 * @param {object} s State.
 * @returns {object} Independent copy.
 */
export function snapshot(s) {
  return structuredClone(s);
}
