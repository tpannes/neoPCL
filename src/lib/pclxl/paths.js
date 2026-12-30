/**
 * PCL XL paths (XL20 §7.2, §7.3): the current path is built in user units and stored flattened
 * in device dots, so later changes of the page matrix do not move it. Curves are flattened with
 * the HP-GL/2 geometry helpers; strokes use its line outline code (research X5, X8).
 *
 * Current point: kept in device dots like the path (PostScript-style), so relative moves and
 * text advances are added through the matrix in effect when they happen.
 */

import { apply, applyVector, invert, meanScale } from './state.js';
import { bezierPoints, strokePolyline, dashPolyline } from '../hpgl/geometry.js';

/**
 * @typedef {object} Subpath
 * @property {number[]} pts Device points x0, y0, x1, y1, ….
 * @property {boolean} closed Closed by CloseSubPath or a closed figure.
 */

/**
 * Sets the cursor to a user point (SetCursor). The next line or curve starts a new subpath there
 * (XL20 p. 82); the point alone is no part of the path.
 * @param {object} gs Graphics state.
 * @param {number} x User x.
 * @param {number} y User y.
 * @returns {void}
 */
export function moveTo(gs, x, y) {
  const p = apply(gs.ctm, x, y);
  moveToDevice(gs, p[0], p[1]);
}

/**
 * Moves the cursor to a device point without drawing (SetCursorRel, see moveTo).
 * @param {object} gs Graphics state.
 * @param {number} dx Device x.
 * @param {number} dy Device y.
 * @returns {void}
 */
export function moveToDevice(gs, dx, dy) {
  gs.cur = [dx, dy];
  gs.noCursor = false;
  gs.newSubpath = true;
}

/**
 * The open subpath to extend (a new one at the cursor if the cursor was set since, or the last is
 * closed or missing).
 * @param {object} gs Graphics state.
 * @param {number[]} [start] Device point a new subpath starts at when there is no cursor.
 * @returns {Subpath} Subpath.
 */
function open(gs, start = apply(gs.ctm, 0, 0)) {
  let sp = gs.path[gs.path.length - 1];
  if (!sp || sp.closed || gs.newSubpath) {
    const [x, y] = gs.cur ?? start;
    sp = { pts: [x, y], closed: false };
    gs.path.push(sp);
    gs.newSubpath = false;
  }
  return sp;
}

/**
 * Adds a line to a device point.
 * @param {object} gs Graphics state.
 * @param {number} dx Device x.
 * @param {number} dy Device y.
 * @returns {void}
 */
export function lineToDevice(gs, dx, dy) {
  open(gs).pts.push(dx, dy);
  gs.cur = [dx, dy];
}

/**
 * Adds a line to a user point (LinePath) or by a user vector (LineRelPath).
 * @param {object} gs Graphics state.
 * @param {number} x User x (or dx).
 * @param {number} y User y (or dy).
 * @param {boolean} relative Relative to the cursor.
 * @returns {void}
 */
export function lineTo(gs, x, y, relative) {
  const p = relative ? add(gs.cur ?? apply(gs.ctm, 0, 0), applyVector(gs.ctm, x, y)) : apply(gs.ctm, x, y);
  lineToDevice(gs, p[0], p[1]);
}

/**
 * Adds a cubic Bézier curve (BezierPath, BezierRelPath: control points relative to the cursor
 * for the relative form, each to the cursor at the start of the curve).
 * @param {object} gs Graphics state.
 * @param {number[]} c Control point 1, control point 2, end point (6 user numbers).
 * @param {boolean} relative Relative to the cursor.
 * @returns {void}
 */
export function curveTo(gs, c, relative) {
  const sp = open(gs);
  const p0 = gs.cur ?? apply(gs.ctm, 0, 0);
  const pt = (x, y) => (relative ? add(p0, applyVector(gs.ctm, x, y)) : apply(gs.ctm, x, y));
  const p1 = pt(c[0], c[1]);
  const p2 = pt(c[2], c[3]);
  const p3 = pt(c[4], c[5]);
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
  const steps = Math.max(4, Math.min(256, Math.ceil(len / 6)));
  sp.pts.push(...bezierPoints([p0[0], p0[1], p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]], steps));
  gs.cur = p3;
}

/**
 * Closes the current subpath (CloseSubPath); the cursor returns to its start.
 * @param {object} gs Graphics state.
 * @returns {void}
 */
export function closeSubpath(gs) {
  if (gs.newSubpath && gs.cur) open(gs); // a subpath of its starting point alone
  const sp = gs.path[gs.path.length - 1];
  if (!sp || sp.closed) return;
  sp.closed = true;
  gs.cur = [sp.pts[0], sp.pts[1]];
}

/**
 * Adds a vector.
 * @param {number[]} p Point.
 * @param {number[]} v Vector.
 * @returns {[number, number]} Sum.
 */
function add(p, v) {
  return [p[0] + v[0], p[1] + v[1]];
}

/**
 * Normalizes a bounding box to [x0, y0, x1, y1] with x0 ≤ x1, y0 ≤ y1.
 * @param {number[]} b Box.
 * @returns {number[]} Box.
 */
function norm(b) {
  return [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
}

/**
 * Number of segments for an ellipse of given device radii.
 * @param {object} gs Graphics state.
 * @param {number} rx User radius x.
 * @param {number} ry User radius y.
 * @param {number} sweep Sweep in radians.
 * @returns {number} Segments.
 */
function segments(gs, rx, ry, sweep) {
  const r = Math.max(rx, ry) * meanScale(gs.ctm);
  return Math.max(8, Math.min(1024, Math.ceil(Math.abs(sweep) * Math.sqrt(Math.max(1, r)) * 2)));
}

/**
 * Adds a closed figure to the path. The cursor goes to the upper left corner of its box, also
 * after NewPath, which left none (XL20 pp. 158, 161, 170, 173, 175).
 * @param {object} gs Graphics state.
 * @param {number[]} pts Device points.
 * @param {number} x0 Left edge of the box (user).
 * @param {number} y0 Upper edge of the box (user).
 * @returns {void}
 */
function closedFigure(gs, pts, x0, y0) {
  gs.path.push({ pts, closed: true });
  gs.cur = apply(gs.ctm, x0, y0);
  gs.noCursor = false;
}

/**
 * Adds a closed rectangle (RectanglePath; XL20 §7.3), counter-clockwise on the page like every
 * closed figure (XL20 §6.8). The cursor is left at the box's top left.
 * @param {object} gs Graphics state.
 * @param {number[]} box User box.
 * @returns {void}
 */
export function rectangle(gs, box) {
  const [x0, y0, x1, y1] = norm(box);
  const pts = [];
  for (const [x, y] of [[x0, y0], [x0, y1], [x1, y1], [x1, y0]]) pts.push(...apply(gs.ctm, x, y));
  closedFigure(gs, pts, x0, y0);
}

/**
 * Points of an elliptic arc in device dots.
 * @param {object} gs Graphics state.
 * @param {number} cx Centre x (user).
 * @param {number} cy Centre y (user).
 * @param {number} rx Radius x.
 * @param {number} ry Radius y.
 * @param {number} t0 Start parameter (radians; t grows from +x towards +y, i.e. clockwise on
 *   the page because y points down).
 * @param {number} sweep Sweep (negative = counter-clockwise on the page).
 * @returns {number[]} Device points including both ends.
 */
function arcPts(gs, cx, cy, rx, ry, t0, sweep) {
  const n = segments(gs, rx, ry, sweep);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + (sweep * i) / n;
    out.push(...apply(gs.ctm, cx + rx * Math.cos(t), cy + ry * Math.sin(t)));
  }
  return out;
}

/**
 * Adds a closed ellipse inscribed in a box (EllipsePath).
 * @param {object} gs Graphics state.
 * @param {number[]} box User box.
 * @returns {void}
 */
export function ellipse(gs, box) {
  const [x0, y0, x1, y1] = norm(box);
  const pts = arcPts(gs, (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, -2 * Math.PI);
  pts.length -= 2;
  closedFigure(gs, pts, x0, y0);
}

/**
 * Adds a rectangle with rounded corners (RoundRectanglePath): `dims` are the width and height of
 * the corner ellipse. Counter-clockwise on the page, from the top of the upper left corner.
 * @param {object} gs Graphics state.
 * @param {number[]} box User box.
 * @param {number[]} dims Corner ellipse size.
 * @returns {void}
 */
export function roundRectangle(gs, box, dims) {
  const [x0, y0, x1, y1] = norm(box);
  const rx = Math.min(Math.abs(dims[0]) / 2, (x1 - x0) / 2);
  const ry = Math.min(Math.abs(dims[1]) / 2, (y1 - y0) / 2);
  const h = Math.PI / 2;
  const pts = [
    ...arcPts(gs, x0 + rx, y0 + ry, rx, ry, -h, -h),
    ...arcPts(gs, x0 + rx, y1 - ry, rx, ry, Math.PI, -h),
    ...arcPts(gs, x1 - rx, y1 - ry, rx, ry, h, -h),
    ...arcPts(gs, x1 - rx, y0 + ry, rx, ry, 0, -h),
  ];
  closedFigure(gs, pts, x0, y0);
}

/**
 * Adds an arc, chord or pie of the ellipse in a box, from the ray through the start point to the
 * ray through the end point (ArcPath, ChordPath, PiePath; XL20 §7.3). Equal points give a whole
 * ellipse. Direction: counter-clockwise on the page unless `clockwise`
 * (ArcDirection; source: 'oracle' for the sense on a y-down page).
 * @param {object} gs Graphics state.
 * @param {number[]} box User box.
 * @param {number[]} start Start point.
 * @param {number[]} end End point.
 * @param {'arc'|'chord'|'pie'} kind Figure.
 * @param {boolean} clockwise Draw clockwise.
 * @returns {void}
 */
export function arc(gs, box, start, end, kind, clockwise) {
  const [x0, y0, x1, y1] = norm(box);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const rx = (x1 - x0) / 2 || 1e-9;
  const ry = (y1 - y0) / 2 || 1e-9;
  const t0 = Math.atan2((start[1] - cy) / ry, (start[0] - cx) / rx);
  const t1 = Math.atan2((end[1] - cy) / ry, (end[0] - cx) / rx);
  let sweep = t1 - t0;
  if (clockwise) {
    while (sweep <= 0) sweep += 2 * Math.PI;
  } else {
    while (sweep >= 0) sweep -= 2 * Math.PI;
  }
  if (Math.abs(start[0] - end[0]) < 1e-9 && Math.abs(start[1] - end[1]) < 1e-9) sweep = clockwise ? 2 * Math.PI : -2 * Math.PI;
  const pts = arcPts(gs, cx, cy, rx, ry, t0, sweep);
  if (kind === 'arc') {
    // the arc starts at the cursor's subpath: connect with a line; without a cursor (after
    // NewPath) it starts a subpath itself
    open(gs, pts.slice(0, 2)).pts.push(...pts);
    gs.noCursor = false;
    gs.cur = [pts[pts.length - 2], pts[pts.length - 1]];
    return;
  }
  if (kind === 'pie') pts.push(...apply(gs.ctm, cx, cy));
  closedFigure(gs, pts, x0, y0);
}

/**
 * Polygons for filling the current path: every subpath with at least 3 points, closed.
 * @param {Subpath[]} path Path.
 * @returns {number[][]} Polygons.
 */
export function fillPolygons(path) {
  return path.filter((sp) => sp.pts.length >= 6).map((sp) => sp.pts.slice());
}

/**
 * Outline polygons of the pen stroke of the current path (XL20 §5.4 line attributes).
 * @param {object} gs Graphics state (pen width, caps, joins, miter limit, dash).
 * @returns {{polys: number[][], minW: number}} Polygons (non-zero rule) and the line width in
 *   device dots.
 */
export function strokePolygons(gs) {
  const m = gs.ctm;
  const k = meanScale(m);
  // the pen is a circle in user space (XL20 p. 112): a matrix that scales the axes differently
  // or shears makes it an ellipse, so the path is stroked in user space and mapped back
  const conformal = Math.abs(m[0] - m[3]) < 1e-9 * k && Math.abs(m[1] + m[2]) < 1e-9 * k
    || Math.abs(m[0] + m[3]) < 1e-9 * k && Math.abs(m[1] - m[2]) < 1e-9 * k;
  // (a zero width is one device dot in every direction)
  const user = !conformal && k > 0 && gs.penWidth > 0;
  const det = m[0] * m[3] - m[1] * m[2];
  const toUser = (pts) => {
    const q = new Array(pts.length);
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i] - m[4];
      const y = pts[i + 1] - m[5];
      q[i] = (m[3] * x - m[2] * y) / det;
      q[i + 1] = (m[0] * y - m[1] * x) / det;
    }
    return q;
  };
  // a zero width draws the thinnest line the device can (one dot)
  const w = user ? Math.max(1 / k, gs.penWidth) : Math.max(1, gs.penWidth * k);
  // dash lengths are in the user units of the moment the dash was set (XL20 p. 110): the path is
  // cut into dashes in that user space
  const dashM = gs.dashCtm ?? m;
  const dashInv = invert(dashM);
  const mapped = (pts, by) => {
    const q = new Array(pts.length);
    for (let i = 0; i < pts.length; i += 2) [q[i], q[i + 1]] = apply(by, pts[i], pts[i + 1]);
    return q;
  };
  const la = { cap: CAPS[gs.cap] ?? 1, join: JOINS[gs.join] ?? 1, miter: gs.miter || 10 };
  const out = [];
  for (const sp of gs.path) {
    if (sp.pts.length < 2) continue;
    const spts = user ? toUser(sp.pts) : sp.pts;
    // a lone point is drawn only for round and square caps, with and without dashes
    if (spts.length === 2) {
      if (gs.cap === 1 || gs.cap === 2) out.push(...strokePolyline(spts, w, la, false));
    } else if (gs.dash && gs.dash.length && dashInv) {
      // an odd number of lengths runs twice, drawn and gap swapping (XL20 p. 110)
      const lengths = gs.dash.length % 2 ? [...gs.dash, ...gs.dash] : gs.dash;
      const pattern = lengths.map((d) => Math.abs(d));
      if (pattern.every((d) => d === 0)) continue;
      const pts = mapped(sp.closed ? [...sp.pts, sp.pts[0], sp.pts[1]] : sp.pts, dashInv);
      for (const piece of dashPolyline(pts, pattern, { pos: gs.dashOffset })) {
        const dev = mapped(piece, dashM);
        out.push(...strokePolyline(user ? toUser(dev) : dev, w, la, false));
      }
    } else out.push(...strokePolyline(spts, w, la, sp.closed));
  }
  const polys = user ? out.map((p) => mapped(p, m)) : out;
  return { polys, minW: user ? Math.max(1, w * k) : w };
}

/** PCL XL line caps (App. G LineCap) → geometry.js codes (1 butt, 2 square, 3 triangular, 4 round). */
const CAPS = [1, 4, 2, 3];
/** PCL XL line joins (App. G LineJoin) → geometry.js codes (1 mitered, 4 round, 5 beveled, 6 none). */
const JOINS = [1, 4, 5, 6];
