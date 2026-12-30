/**
 * PCL XL graphics state (XL20 §5.0, research X5): the default state at BeginPage, PushGS/PopGS,
 * and the 2×3 matrices that map user units to device dots.
 *
 * Page coordinate system (XL20 §1, "User Coordinate System Defaults"): the origin is the
 * physical upper left corner of the page in its orientation, x grows to the right and y
 * downwards, and one user unit is the session's UnitsPerMeasure. neoPCL shows the paper in
 * portrait position (as for PCL 5), so a landscape page's coordinate system is rotated on it.
 */

import { measureUnit } from './media.js';
import { U } from '../pcl/state.js';

/**
 * A 2×3 affine matrix [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f.
 * @typedef {number[]} Matrix
 */

/**
 * Multiplies two matrices: the result applies `m` first, then `n`.
 * @param {Matrix} m First transformation.
 * @param {Matrix} n Second transformation.
 * @returns {Matrix} Product.
 */
export function multiply(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

/**
 * The matrix of a turn in user space, whose y axis points down.
 * @param {number} degrees Angle; positive turns counterclockwise on the page.
 * @returns {Matrix} Matrix.
 */
export function rotation(degrees) {
  // quarter turns without rounding errors: an upright rectangle stays upright
  if (degrees % 90 === 0) {
    const [c, s] = [[1, 0], [0, 1], [-1, 0], [0, -1]][(((degrees / 90) % 4) + 4) % 4];
    return [c, 0 - s, s, c, 0, 0];
  }
  const t = (degrees * Math.PI) / 180;
  return [Math.cos(t), -Math.sin(t), Math.sin(t), Math.cos(t), 0, 0];
}

/**
 * True if a matrix keeps the axes parallel to the page's edges (a turn by quarters at most).
 * @param {Matrix} m Matrix.
 * @returns {boolean} Upright.
 */
export function isUpright(m) {
  return (Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9) || (Math.abs(m[0]) < 1e-9 && Math.abs(m[3]) < 1e-9);
}

/**
 * Applies a matrix to a point.
 * @param {Matrix} m Matrix.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {[number, number]} Transformed point.
 */
export function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/**
 * Applies the linear part of a matrix to a vector (no translation).
 * @param {Matrix} m Matrix.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {[number, number]} Transformed vector.
 */
export function applyVector(m, x, y) {
  return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
}

/**
 * Inverse of a matrix.
 * @param {Matrix} m Matrix.
 * @returns {Matrix|null} Inverse, or null if singular.
 */
export function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det) return null;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/**
 * Mean scale of a matrix (square root of the area factor): converts user lengths such as pen
 * widths to device dots.
 * @param {Matrix} m Matrix.
 * @returns {number} Scale.
 */
export function meanScale(m) {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

/**
 * The default page matrix (SetPageDefaultCTM, XL20 §6.12): session units to device dots, the
 * origin at the upper left corner of the physical page in its orientation. No device offset for
 * the unprintable margin applies (source: 'oracle', research X5): the ink edges of the generated
 * jobs match Ghostscript's rendering of their PostScript within one or two dots at 300 dpi.
 * @param {{measure: number, units: number[]}} session Session units.
 * @param {number} orientation 0 portrait, 1 landscape, 2 reverse portrait, 3 reverse landscape.
 * @param {number} width Physical page width in device dots (portrait).
 * @param {number} length Physical page length in device dots (portrait).
 * @param {number} dpi Device resolution.
 * @returns {Matrix} Matrix.
 */
export function defaultCtm(session, orientation, width, length, dpi) {
  const unit = measureUnit(session.measure) * dpi / U; // device dots per measure
  const kx = unit / (session.units[0] || 600);
  const ky = unit / (session.units[1] || 600);
  switch (orientation & 3) {
    // landscape: the logical top edge is the physical left edge (as PCL 5 landscape)
    case 1: return [0, -kx, ky, 0, 0, length];
    case 2: return [-kx, 0, 0, -ky, width, length];
    case 3: return [0, kx, -ky, 0, width, 0];
    default: return [kx, 0, 0, ky, 0, 0];
  }
}

/**
 * A paint source of the pen or the brush.
 * @typedef {object} Source
 * @property {'color'|'null'|'pattern'} kind Kind.
 * @property {number[]} color RGB (for patterns: the average color).
 * @property {number} [pattern] Pattern ID.
 * @property {object|null} [texture] Dot image of the pattern, placed when it was selected.
 */

/** Black, the default pen and brush (XL20 §5.0: "RGB black"). */
const BLACK = Object.freeze({ kind: 'color', color: [0, 0, 0] });

/**
 * Creates the graphics state at BeginPage (XL20 §5.0 table of defaults).
 * @param {Matrix} ctm Default page matrix.
 * @param {number[]} pageClip Physical page in device dots [x0, y0, x1, y1].
 * @returns {object} Graphics state.
 */
export function defaultState(ctm, pageClip) {
  return {
    ctm,
    defaultCtm: ctm,
    cursor: [0, 0],
    // current path: subpaths of device points; `newSubpath`: SetCursor started another one
    path: [],
    newSubpath: false,
    // clip: rectangle (always) and path parts intersected with it (null = rectangle only)
    clip: { rect: pageClip.slice(), parts: null },
    pageClip,
    colorSpace: 2, // eRGB
    palette: null,
    paletteDepth: 2,
    pen: BLACK,
    brush: BLACK,
    penWidth: 1,
    cap: 0,
    join: 0,
    miter: 10,
    dash: null,
    dashOffset: 0,
    // page matrix when the dash was set (its lengths keep that size, XL20 p. 110)
    dashCtm: null,
    fillMode: 0, // eNonZeroWinding
    clipMode: 0,
    rop: 252,
    sourceTx: 0,
    patternTx: 0,
    font: null,
    charAngle: 0,
    charScale: [1, 1],
    charShear: [0, 0],
    charBold: 0,
    charSubMode: 0,
    writingMode: 0,
  };
}

/**
 * Copies a graphics state for PushGS (the path and clip are copied too, XL20 §5.1).
 * @param {object} gs State.
 * @returns {object} Copy.
 */
export function pushState(gs) {
  const path = gs.path.map((p) => ({ pts: p.pts.slice(), closed: p.closed }));
  // a path copied from the clip stays recognizable in the pushed state
  const pathClip = gs.pathClip?.path === gs.path ? { ...gs.pathClip, path } : null;
  // so do the characters TextPath put into it (page text once the path is painted)
  const pathChars = gs.pathChars?.path === gs.path ? { path, chars: gs.pathChars.chars } : null;
  return { ...gs, cursor: gs.cursor.slice(), path, pathClip, pathChars };
}

/**
 * Color space of a ColorSpace attribute as neoPCL handles it (App. G: 1 gray, 2 RGB). Printer
 * drivers also send 6 (eSRGB), an RGB space that the reference does not list.
 * @param {number} v ColorSpace value.
 * @returns {number} 1, 2 or the value itself if it is unknown.
 */
export function colorSpaceOf(v) {
  return v === 6 ? 2 : v;
}
