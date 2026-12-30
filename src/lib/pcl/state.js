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
 * Page sizes of `Esc&l#A` (IG 7-4/7-5): [code, name, width, length, unit], portrait, in inches
 * ('in') or millimetres ('mm'). 16K (17), JIS Executive (18), 8K (19) and the 3" x 5" card (78)
 * are later HP sizes that the IG does not list; their dimensions are taken from PCLParaphernalia
 * (public domain, PCLPaperSizes.cs).
 */
const PAGE_SIZES = [
  [1, 'Executive', 7.25, 10.5, 'in'], [2, 'Letter', 8.5, 11, 'in'], [3, 'Legal', 8.5, 14, 'in'],
  [4, 'US EDP', 11, 14, 'in'], [5, 'European EDP', 12, 14, 'in'], [6, 'Ledger', 11, 17, 'in'],
  [7, 'US Government Letter', 8, 10, 'in'], [8, 'US Government Legal', 8, 13, 'in'], [9, 'Folio', 8.3, 13, 'in'],
  [10, 'Foolscap', 8.5, 13, 'in'], [11, 'Ledger', 11, 17, 'in'], [12, 'ANSI C', 17, 22, 'in'],
  [13, 'ANSI D', 22, 34, 'in'], [14, 'ANSI E', 34, 44, 'in'], [15, 'Statement', 5.5, 8.5, 'in'],
  [17, '16K', 7.75, 10.75, 'in'], [18, 'JIS Executive', 216, 330, 'mm'], [19, '8K', 10.75, 15.5, 'in'],
  [20, 'A10', 26, 37, 'mm'], [21, 'A9', 37, 52, 'mm'], [22, 'A8', 52, 74, 'mm'], [23, 'A7', 74, 105, 'mm'],
  [24, 'A6', 105, 148, 'mm'], [25, 'A5', 148, 210, 'mm'], [26, 'A4', 210, 297, 'mm'], [27, 'A3', 297, 420, 'mm'],
  [28, 'A2', 420, 594, 'mm'], [29, 'A1', 594, 841, 'mm'], [30, 'A0', 841, 1189, 'mm'], [31, '2A0', 1189, 1682, 'mm'],
  [32, '4A0', 1682, 2378, 'mm'],
  [40, 'JIS B10', 32, 45, 'mm'], [41, 'JIS B9', 45, 64, 'mm'], [42, 'JIS B8', 64, 91, 'mm'], [43, 'JIS B7', 91, 128, 'mm'],
  [44, 'JIS B6', 128, 182, 'mm'], [45, 'JIS B5', 182, 257, 'mm'], [46, 'JIS B4', 257, 364, 'mm'],
  [47, 'JIS B3', 364, 515, 'mm'], [48, 'JIS B2', 515, 728, 'mm'], [49, 'JIS B1', 728, 1030, 'mm'],
  [50, 'JIS B0', 1030, 1456, 'mm'],
  [60, 'ISO B10', 31, 44, 'mm'], [61, 'ISO B9', 44, 62, 'mm'], [62, 'ISO B8', 62, 88, 'mm'], [63, 'ISO B7', 88, 125, 'mm'],
  [64, 'ISO B6', 125, 176, 'mm'], [65, 'ISO B5', 176, 250, 'mm'], [66, 'ISO B4', 250, 353, 'mm'],
  [67, 'ISO B3', 353, 500, 'mm'], [68, 'ISO B2', 500, 707, 'mm'], [69, 'ISO B1', 707, 1000, 'mm'],
  [70, 'ISO B0', 1000, 1414, 'mm'],
  [71, 'Hagaki', 100, 148, 'mm'], [72, 'Oufuku-Hagaki', 148, 200, 'mm'], [73, 'A6 card', 105, 148, 'mm'],
  [74, 'Index card 4x6', 4, 6, 'in'], [75, 'Index card 5x8', 5, 8, 'in'], [78, 'Index card 3x5', 3, 5, 'in'],
  [80, 'Monarch', 3.875, 7.5, 'in'], [81, 'Com-10', 4.125, 9.5, 'in'], [82, 'Catalog 1', 6, 9, 'in'],
  [90, 'DL', 110, 220, 'mm'], [91, 'C5', 162, 229, 'mm'], [92, 'C6', 114, 162, 'mm'], [93, 'C4', 229, 324, 'mm'],
  [100, 'B5 envelope', 176, 250, 'mm'], [102, 'Com-9', 98, 225, 'mm'], [103, 'Com-11', 114, 264, 'mm'],
  [104, 'Letter envelope', 8.5, 11, 'in'], [105, 'US C5', 6.5, 9.5, 'in'], [106, 'Postfix', 114, 229, 'mm'],
  [109, 'Baronial 5.5', 4.375, 5.75, 'in'], [110, 'Japanese Long #3', 120, 235, 'mm'],
  [111, 'Japanese Long #4', 90, 205, 'mm'],
];

/**
 * Physical page sizes and logical page dimensions in dots at 300 dpi, portrait:
 * code -> [name, width, length, logical width, left offset]. LaserJets inset the logical page by
 * 1/4" on each side for US sizes and by 6 mm (71 dots) for metric sizes (IG 7-6 device note);
 * the values of the common sizes match the PCL 5 Comparison Guide, figure 1-1 (p. 1-37).
 */
const PAGE_TABLE = Object.fromEntries(PAGE_SIZES.map(([code, name, w, l, unit]) => {
  const dots = (v) => Math.floor((unit === 'mm' ? v / 25.4 : v) * 300 + 1e-9);
  const offset = unit === 'mm' ? 71 : 75;
  return [code, [name, dots(w), dots(l), dots(w) - 2 * offset, offset]];
}));

/** Page size codes whose dimensions come from Custom Paper Width/Length (IG 7-5: custom, custom envelope, custom card). */
export const CUSTOM_PAGE_SIZES = Object.freeze([101, 107, 108]);

/**
 * Left offset of the logical page in landscape orientation, in dots at 300 dpi: 60 for
 * US sizes, 59 for ISO/JIS sizes (PCL 5 TRM, table "Landscape logical page"; IG 7-6 device note:
 * physical length - 2/5" or - 10 mm).
 * @param {number} portraitOffset Left offset in portrait, in dots at 300 dpi.
 * @returns {number} Offset in landscape, in dots at 300 dpi.
 */
function landscapeOffset(portraitOffset) {
  return portraitOffset === 75 ? 60 : 59;
}

/**
 * Describes a page size.
 * @param {number} code Page size code (`Esc&l#A`); the sign (mounting position) is ignored.
 * @param {{width: number, length: number}|null} [custom] Size in U for the custom codes
 *   (101, 107, 108), from Custom Paper Width/Length or the current page.
 * @returns {{code: number, name: string, width: number, length: number, logicalWidth: number,
 *   offset: number}|null} Size in U (portrait), or null if the code is unknown.
 */
export function pageSize(code, custom = null) {
  const c = Math.abs(code);
  const k = U / 300;
  if (CUSTOM_PAGE_SIZES.includes(c)) {
    if (!custom || !(custom.width > 0) || !(custom.length > 0)) return null;
    const offset = 75 * k;
    return { code: c, name: 'Custom', width: custom.width, length: custom.length, logicalWidth: Math.max(0, custom.width - 2 * offset), offset };
  }
  const e = PAGE_TABLE[c];
  if (!e) return null;
  return { code: c, name: e[0], width: e[1] * k, length: e[2] * k, logicalWidth: e[3] * k, offset: e[4] * k };
}

/** Page size codes for PJL PAPER names. */
export const PJL_PAPER = Object.freeze({
  LETTER: 2, LEGAL: 3, EXECUTIVE: 1, LEDGER: 6, A5: 25, A4: 26, A3: 27, JISB5: 45, B5: 45, JISB4: 46,
  MONARCH: 80, COM10: 81, DL: 90, C5: 91, JPOST: 71, JPOSTD: 72, CUSTOM: 101,
});

/**
 * Creates the default printer state (IG 6-2: state after a reset).
 * @param {{pageSize?: number, deviceDpi?: number, orientation?: number, customSize?: {width: number,
 *   length: number}}} [defaults] Job-level defaults (from PJL).
 * @returns {object} New state.
 */
export function createState(defaults = {}) {
  // {width, length} in U from Esc&f#I / Esc&f#J or PJL PAPERWIDTH / PAPERLENGTH, for the custom
  // page sizes
  const customSize = defaults.customSize?.width > 0 && defaults.customSize?.length > 0 ? { ...defaults.customSize } : null;
  const s = {
    // page format; printer default when the job sets none, or a custom size without its
    // dimensions: A4 (European printers)
    pageSize: pageSize(defaults.pageSize ?? 26, customSize) ? defaults.pageSize ?? 26 : 26,
    customSize,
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
    // true until printable data or a cursor command arrives: the cursor then follows the margins
    // and the line spacing (floating CAP, IG 3-8, 8-6)
    capFloating: true,
    posStack: [],
    // advance of the last printed character and a pending proportional overstrike after a
    // backspace ({prevX, prevAdv, at, y} in U), for BS (TRM 6-9)
    lastAdvance: 0,
    overstrike: null,
    // fonts
    fontSel: [{ id: null, symbolSet: 277, spacing: 0, pitch: 10, height: 12, style: 0, weight: 0, typeface: 4099 },
      { id: null, symbolSet: 277, spacing: 0, pitch: 10, height: 12, style: 0, weight: 0, typeface: 4099 }],
    activeFont: 0, // 0 primary, 1 secondary
    hmiFont: null, // font the HMI was last taken from, null after a font change, 'set' after Esc&k#H (IG 7-14)
    underline: 0, // 0 off, 1 fixed, 3 floating
    textParsing: 0, // text parsing method (IG 5-17)
    display: false, // display functions mode (IG 5-11)
    rgbRaster: null, // CRD format 6 (CUPS): {h, v} resolutions of its 24-bit RGB rows
    logicalPage: null, // logical page set by Esc&a#W: {left, top, width, height} in U
    // font management
    fontId: 0, charCode: 0, symbolSetId: 0,
    // macros
    macroId: 0, // a number, or a string set by Esc&n#W (IG A-2)
    macroAlias: null, // Map: macro ID → string ID of the macro it also names (Esc&n#W operation 5)
    overlay: null, // macro ID enabled as overlay
    // rectangle / pattern
    rectW: 0, rectH: 0,
    areaPattern: 0, // *c#G
    patternType: 0, // *v#T: 0 solid fg, 1 solid white, 2 shading, 3 cross-hatch, 4 user pattern
    patternId: 0, // value of the last *c#G used with *v#T
    patternRef: { x: 0, y: 0, rotate: 1 }, // *p#R: position at print direction 0; patterns turn with the direction (IG 16-21)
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
    monochrome: false, // &b#M: everything prints in its gray equivalent
    // raster graphics (IG 13)
    rasterRes: 75,
    rasterPresentation: 3, // Esc*r#F: 3 along the width of the sheet (default), 0 along the logical page
    rasterSrcW: null, rasterSrcH: null, // null: not set (the logical page width, no row limit)
    crd: null, // Configure Raster Data format 2 (IG 15), see raster/crd.js
    rasterCompression: 0,
    rasterDestW: 0, rasterDestH: 0, rasterScaling: false,
    // left raster margin (U) set at start raster, measured along the raster rows; null: the default
    rasterLeft: null,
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
  // a custom size without Custom Paper Width/Length keeps the current physical page
  const custom = s.customSize ?? (s.physW > 0 ? { width: s.physW, length: s.physH } : null);
  const p = pageSize(s.pageSize, custom) ?? pageSize(2);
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
  // a logical page defined by Esc&a#W replaces the printer's (PCLParaphernalia, defLogPage)
  const def = s.logicalPage;
  if (def) {
    s.logX = def.left;
    s.logY = def.top;
    s.logW = def.width;
    s.logH = def.height;
  }
  s.oriW = s.logW;
  s.oriH = s.logH;
  s.printDirection = 0; // page size and orientation default the print direction (IG 7-4)
  s.topMargin = U / 2;
  s.textLength = defaultTextLength(s);
  s.leftMargin = 0;
  s.rightMargin = s.logW;
  // the picture frame, its anchor and the plot size default; P1/P2, the soft-clip window, the
  // polygon buffer and the pen follow (TRM 18-15); a reset also initializes HP-GL/2 (IN)
  s.pf = defaultPictureFrame(s);
  if (s.gl) frameChanged(s.gl, s.pf);
  else s.gl = createGlState(s.pf);
}

/**
 * Default text length in lines: the logical page less the top margin and 1/2 inch, or less the
 * top margin alone when that is negative (IG 7-21); 6 lines per inch count while the line spacing
 * is 0.
 * @param {object} s State.
 * @returns {number} Lines (at least 1).
 */
export function defaultTextLength(s) {
  const vmi = s.vmi || U / 6;
  const lines = Math.floor((s.logH - s.topMargin - U / 2) / vmi);
  return Math.max(1, lines >= 0 ? lines : Math.floor((s.logH - s.topMargin) / vmi));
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
  // a floating cursor stays at the first line of the text area (IG 7-12)
  if (s.capFloating) homeCursor(s);
}

/**
 * Moves the cursor to the first line of a new page (IG 8-2: left margin, at the baseline of the
 * first line, 3/4 of the VMI below the top margin). From there it floats with the margins and
 * the line spacing until printable data or a cursor command fixes it (IG 8-6).
 * @param {object} s State.
 * @returns {void}
 */
export function homeCursor(s) {
  s.x = s.leftMargin;
  s.y = s.topMargin + 0.75 * s.vmi;
  s.capFloating = true;
}

/**
 * Sets the palette for a simple color space (IG 14-8, `Esc*r#U`) or the default black and white
 * palette. The foreground color stays until the next `Esc*v#S` (Color TRM 3-18).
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
}

/**
 * Takes a copy of the state for a page entry (data-model.md PageSnapshot).
 * @param {object} s State.
 * @returns {object} Independent copy.
 */
export function snapshot(s) {
  return structuredClone(s);
}

/**
 * A string macro ID as text (IG A-2): its bytes as Latin-1. A string ID is a JavaScript string
 * and a numeric one a number, so the two never share a macro.
 * @param {Uint8Array} bytes ID bytes.
 * @returns {string} ID, e.g. "A".
 */
export function macroName(bytes) {
  return String.fromCharCode(...bytes);
}
