/**
 * HP-GL/2 state and picture frame (TRM chapters 17–19, 22, 23). The state is plain data kept in
 * the PCL printer state (`s.gl` and `s.pf`), so it is copied with the page snapshots and with
 * macro calls like every other printer setting.
 *
 * Coordinate systems, from the HP-GL/2 commands to the page:
 *   - user units: the units of the coordinates in the commands when scaling is on (SC);
 *   - plotter units (plu, 1/1016 inch) in the current HP-GL/2 rotation (RO): the pen position,
 *     P1 and P2 and the polygon buffer are kept in these;
 *   - frame plotter units: plotter units with RO 0, origin at the lower left corner of the PCL
 *     picture frame, Y up;
 *   - the logical page at print direction 0 in U (1/7200 inch, Y down), where the picture frame
 *     is placed (anchor point = its upper left corner).
 */

/** Internal units per inch (as pcl/state.js; not imported there to avoid an import cycle). */
const U = 7200;

/** U per plotter unit (1016 plu = 1 inch, TRM 17-20). */
export const PLU = U / 1016;

/** Default line width in mm (TRM 19-22, IN: PW 0.35 mm). */
export const DEFAULT_WIDTH_MM = 0.35;
/** Default relative line width in percent of the P1–P2 diagonal (TRM 22-46, WU 1). */
export const DEFAULT_WIDTH_REL = 0.1;

/**
 * The default font definition (TRM 23-68, SD: Stick font, Roman-8, fixed spacing, 9 cpi,
 * 11.5 point, upright, medium).
 * @returns {object} Font definition.
 */
export function defaultFontDef() {
  return { symbolSet: 277, spacing: 0, pitch: 9, height: 11.5, style: 0, weight: 0, typeface: 48 };
}

/**
 * The default line types 1–8 (TRM 22-22, UL defaults): drawn and gap lengths in percent of the
 * pattern length.
 */
export const DEFAULT_LINE_TYPES = Object.freeze({
  1: [0, 100],
  2: [50, 50],
  3: [70, 30],
  4: [80, 10, 0, 10],
  5: [70, 10, 10, 10],
  6: [50, 10, 10, 10, 10, 10],
  7: [70, 10, 0, 10, 0, 10],
  8: [50, 10, 0, 10, 10, 10, 0, 10],
});

/**
 * Creates the HP-GL/2 state after IN (TRM 19-21) for a picture frame.
 * @param {object} pf Picture frame (see defaultPictureFrame).
 * @returns {object} State.
 */
export function createGlState(pf) {
  const gl = {
    pen: [0, 0], // pen position in plotter units of the current rotation
    down: false,
    sp: null, // selected pen; none until SP (TRM 17-21)
    ro: 0,
    p1: [0, 0],
    p2: [0, 0],
    sc: null, // scaling: {type, xmin, xmax, ymin, ymax, left, bottom}
    iw: null, // soft-clip window in plotter units: [x0, y0, x1, y1]
    iwUser: null, // the window in user units while it follows P1 and P2 (scaling on, TRM 19-29)
    abs: true,
    wu: 0, // 0 metric (mm), 1 relative (% of the P1–P2 diagonal)
    pw: { all: DEFAULT_WIDTH_MM, pens: {} },
    // polygon buffer: subpolygons {pts: number[] in plotter units, down: boolean[] per edge}, and
    // in polygon mode the one being defined (`pm.cur`)
    savedPm: null,
    pm: null,
    entered: false,
    rf: {}, // raster fill patterns by index: density
  };
  defaultValues(gl);
  setDefaultScalingPoints(gl, pf);
  return gl;
}

/**
 * Applies DF (TRM 19-19): everything except P1/P2, the pen, its width and RO.
 * @param {object} gl State.
 * @returns {void}
 */
export function defaultValues(gl) {
  // plotting mode absolute (TRM 19-21, table 19-7)
  gl.abs = true;
  gl.sc = null;
  gl.iw = null;
  gl.iwUser = null;
  gl.ft = { type: 1, a: 0, b: 0 };
  gl.ac = null;
  gl.la = { cap: 1, join: 1, miter: 5 };
  gl.lt = { type: null, len: 4, mode: 0 };
  gl.ltPrev = { type: null, len: 4, mode: 0 };
  gl.ul = {};
  gl.pm = null;
  gl.savedPm = null;
  gl.tr = 1;
  gl.sv = { type: 0, a: 0, b: 0 };
  gl.ftOptions = {}; // options given before, by fill type
  gl.svOptions = {}; // and by screen type
  gl.rf = {};
  gl.sm = null;
  gl.label = {
    sd: defaultFontDef(), ad: defaultFontDef(), alt: false, fi: null, fn: null,
    size: null, // {rel: boolean, w, h}: SI in cm or SR in percent
    slant: 0, dir: { rel: false, run: 1, rise: 0 }, dv: 0, dvLine: 0, sb: 0, lo: 1, es: [0, 0], term: 3, termMode: 1,
    td: 0, cf: { mode: 0, pen: 0 }, // fill mode and edge pen (null: the current pen)
    crPoint: null, // carriage return point (plotter units)
  };
}

/**
 * The default picture frame for the current logical page (TRM 18-8 … 18-12): as wide as the
 * logical page, from the default top margin to the default bottom margin, anchored at the left
 * edge and the default top margin; no HP-GL/2 plot size (no picture frame scaling).
 * @param {object} s PCL state (oriW/oriH set).
 * @returns {{x: number, y: number, w: number, h: number, plotW: number, plotH: number}} Frame in U.
 */
export function defaultPictureFrame(s) {
  return { x: 0, y: U / 2, w: s.oriW, h: Math.max(U / 10, s.oriH - U), plotW: 0, plotH: 0 };
}

/**
 * Size of the picture frame in plotter units (the HP-GL/2 plot size when one is set: the image is
 * then scaled to fit the frame, TRM 18-3).
 * @param {object} pf Picture frame.
 * @returns {{fw: number, fh: number, kx: number, ky: number}} Width and height in plotter units
 *   and U per plotter unit along X and Y.
 */
export function frameUnits(pf) {
  const pw = pf.plotW > 0 ? pf.plotW : pf.w;
  const ph = pf.plotH > 0 ? pf.plotH : pf.h;
  return { fw: pw / PLU, fh: ph / PLU, kx: pf.w / pw * PLU, ky: pf.h / ph * PLU };
}

/**
 * Sets P1 and P2 to the lower left and upper right corners of the picture frame as seen in the
 * current rotation (TRM 19-23, IP without parameters).
 * @param {object} gl State.
 * @param {object} pf Picture frame.
 * @returns {void}
 */
export function setDefaultScalingPoints(gl, pf) {
  const { fw, fh } = frameUnits(pf);
  const swap = gl.ro === 90 || gl.ro === 270;
  gl.p1 = [0, 0];
  gl.p2 = swap ? [fh, fw] : [fw, fh];
}

/**
 * Effects of a new picture frame or anchor point, a page size, page length or orientation
 * command on HP-GL/2 (TRM 18-15): P1/P2 default, the soft-clip window is the frame, the polygon
 * buffer is cleared and the pen moves to the lower left corner of the frame.
 * @param {object} gl State.
 * @param {object} pf Picture frame.
 * @returns {void}
 */
export function frameChanged(gl, pf) {
  setDefaultScalingPoints(gl, pf);
  gl.iw = null;
  gl.iwUser = null;
  gl.pm = null;
  gl.savedPm = null;
  gl.pen = toRotation(gl.ro, 0, 0, pf);
  gl.label.crPoint = gl.pen.slice();
}

/**
 * Converts a point from frame plotter units (RO 0) to the plotter units of a rotation
 * (TRM 19-34: RO rotates and shifts the coordinate system so the frame stays in the first
 * quadrant).
 * @param {number} ro Rotation (0, 90, 180, 270).
 * @param {number} fx X in frame plotter units.
 * @param {number} fy Y in frame plotter units.
 * @param {object} pf Picture frame.
 * @returns {[number, number]} Point in the rotation.
 */
export function toRotation(ro, fx, fy, pf) {
  const { fw, fh } = frameUnits(pf);
  switch (ro) {
    case 90: return [fy, fw - fx];
    case 180: return [fw - fx, fh - fy];
    case 270: return [fh - fy, fx];
    default: return [fx, fy];
  }
}

/**
 * Converts a point from the plotter units of a rotation to frame plotter units.
 * @param {number} ro Rotation (0, 90, 180, 270).
 * @param {number} px X in the rotation.
 * @param {number} py Y in the rotation.
 * @param {object} pf Picture frame.
 * @returns {[number, number]} Point in frame plotter units.
 */
export function fromRotation(ro, px, py, pf) {
  const { fw, fh } = frameUnits(pf);
  switch (ro) {
    case 90: return [fw - py, px];
    case 180: return [fw - px, fh - py];
    case 270: return [py, fh - px];
    default: return [px, py];
  }
}

/**
 * Converts plotter units of the current rotation to the logical page at print direction 0 (U).
 * @param {object} gl State.
 * @param {object} pf Picture frame.
 * @param {number} px X.
 * @param {number} py Y.
 * @returns {[number, number]} Logical page position in U (Y down).
 */
export function toPage(gl, pf, px, py) {
  const [fx, fy] = fromRotation(gl.ro, px, py, pf);
  const { kx, ky } = frameUnits(pf);
  return [pf.x + fx * kx, pf.y + pf.h - fy * ky];
}

/**
 * Inverse of toPage.
 * @param {object} gl State.
 * @param {object} pf Picture frame.
 * @param {number} x Logical page X (U).
 * @param {number} y Logical page Y (U).
 * @returns {[number, number]} Plotter units of the current rotation.
 */
export function fromPage(gl, pf, x, y) {
  const { kx, ky } = frameUnits(pf);
  return toRotation(gl.ro, (x - pf.x) / kx, (pf.y + pf.h - y) / ky, pf);
}

/**
 * The scaling transform (TRM 19-40, SC) from user units to plotter units: x' = ax·x + bx,
 * y' = ay·y + by.
 * @param {object} gl State.
 * @returns {{ax: number, bx: number, ay: number, by: number}} Transform (identity without
 *   scaling).
 */
export function scaling(gl) {
  const sc = gl.sc;
  if (!sc) return { ax: 1, bx: 0, ay: 1, by: 0 };
  const [x1, y1] = gl.p1;
  const [x2, y2] = gl.p2;
  if (sc.type === 2) {
    return { ax: sc.xmax, bx: x1 - sc.xmin * sc.xmax, ay: sc.ymax, by: y1 - sc.ymin * sc.ymax };
  }
  const dx = sc.xmax - sc.xmin || 1;
  const dy = sc.ymax - sc.ymin || 1;
  let ax = (x2 - x1) / dx;
  let ay = (y2 - y1) / dy;
  let ox = 0;
  let oy = 0;
  if (sc.type === 1) {
    // isotropic: the same unit size on both axes, the free space split by left/bottom
    const m = Math.min(Math.abs(ax), Math.abs(ay));
    const nx = Math.sign(ax) * m || m;
    const ny = Math.sign(ay) * m || m;
    ox = ((x2 - x1) - dx * nx) * (sc.left / 100);
    oy = ((y2 - y1) - dy * ny) * (sc.bottom / 100);
    ax = nx;
    ay = ny;
  }
  return { ax, bx: x1 + ox - sc.xmin * ax, ay, by: y1 + oy - sc.ymin * ay };
}

/**
 * The default HP-GL/2 palette (PCL 5 Color TRM, "HP-GL/2 Palettes"): 8 pens, programmable;
 * `hpgl` marks it, since colors beyond its pens wrap around in their own way (paletteColor()).
 * @param {number} n Number of pens (NP).
 * @returns {object} Palette in the form of state.js.
 */
export function hpglPalette(n = 8) {
  const base = [[255, 255, 255], [0, 0, 0], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255]];
  const colors = [];
  for (let i = 0; i < Math.max(2, n); i++) colors.push((base[i] ?? [0, 0, 0]).slice());
  return {
    mode: 0, space: 'RGB', bitsPerIndex: Math.max(1, Math.ceil(Math.log2(colors.length))), encoding: 0,
    bitsPerPrimary: [8, 8, 8], white: [255, 255, 255], black: [0, 0, 0], colors, simple: false, hpgl: true,
  };
}
