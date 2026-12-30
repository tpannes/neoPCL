/**
 * PCL XL part of the index pass (research X3, X4): turns the scanner's rows into command rows,
 * page entries (BeginPage … EndPage) and session resources (fonts, characters, raster patterns,
 * user-defined streams) in the offset-versioned resource store, and reports what the scanner
 * could not read. It runs inside buildIndex next to the PCL 5 interpreter.
 */

import { KIND, FLAG } from '../pcl/command-index.js';
import { OPERATORS, OP, XL_ERRORS, XL_ID_BASE, enumValueName } from './registry.js';
import { byName, str, num, checkAttributes } from './attrs.js';
import { mediaSize, customSize, duplexOf } from './media.js';
import { pageSize, CUSTOM_PAGE_SIZES } from '../pcl/state.js';
import { residentFont, parseFontHeader } from './fonts.js';
import { substituteLabel } from '../fonts/substitutes.js';
import { XlScanner, scanAll } from './scanner.js';
import { multiply, rotation, isUpright, apply, colorSpaceOf } from './state.js';
import { Passthrough } from './passthrough.js';
import { imageFormat, newPixels, decodeBlock, blockProblems, coverageProblem } from './images.js';

/** Operators whose embedded data the index keeps (fonts, characters, patterns, streams, passthrough). */
/** Operators that draw or need the page's coordinate system: legal only inside a page (XL20 §3.3, App. K IllegalOperatorSequence). */
const PAGE_ONLY = new Set(['ArcPath', 'BezierPath', 'BezierRelPath', 'Chord', 'ChordPath', 'CloseSubPath', 'Ellipse', 'EllipsePath',
  'LinePath', 'LineRelPath', 'NewPath', 'PaintPath', 'Pie', 'PiePath', 'Rectangle', 'RectanglePath', 'RoundRectangle',
  'RoundRectanglePath', 'Text', 'TextPath', 'BeginImage', 'ReadImage', 'EndImage', 'BeginScan', 'ScanLineRel', 'EndScan',
  'SetPageOrigin', 'SetPageRotation', 'SetPageScale', 'SetPageDefaultCTM', 'SetCursor', 'SetCursorRel']);
/** Attribute that announces the length of an operator's data block. */
const DATA_LENGTH_ATTR = { ReadFontHeader: 'FontHeaderLength', ReadChar: 'CharDataSize', ReadStream: 'StreamDataLength' };
/** Operators that put marks on the page (whole-job passthrough must come before them, XL30 §2.2.1.2.1). */
export const MARKING = new Set(['PaintPath', 'Rectangle', 'RoundRectangle', 'Ellipse', 'Chord', 'Pie', 'Text', 'ReadImage', 'ScanLineRel', 'ExecStream']);

/** Operators that paint a path with the pen and the brush. */
const PATH_PAINT = new Set(['PaintPath', 'Rectangle', 'RoundRectangle', 'Ellipse', 'Chord', 'Pie']);

/**
 * True if an operator marks the page: drawing with a null pen and a null brush (text and scan
 * lines: a null brush; the caller passes a null brush only when the ROP uses the paint) or painting an empty path leaves no mark, so whole-job passthrough may still follow (XL30 §2.2.1.2.1).
 * @param {string} name Operator name.
 * @param {boolean} nullPen The pen is null.
 * @param {boolean} nullBrush The brush is null.
 * @param {boolean} [hasPath] There is a current path (for PaintPath).
 * @returns {boolean} Marks the page.
 */
export function marksPage(name, nullPen, nullBrush, hasPath = true) {
  if (!MARKING.has(name)) return false;
  if (name === 'Text' || name === 'ScanLineRel') return !nullBrush;
  // PaintPath with no current path paints nothing (XL20 §7.2)
  if (name === 'PaintPath' && !hasPath) return false;
  if (PATH_PAINT.has(name)) return !nullPen || !nullBrush;
  return true;
}

/**
 * Decodes the data of ScanLineRel (XL20 pp. 190-195): per scan line the XStart/YStart data type
 * (eSInt16), XStart, YStart, the number of x pairs and their data type (eUByte or eUInt16), then
 * the pairs. Decoding stops at the first line that is malformed or cut off.
 * @param {Uint8Array} data Data block.
 * @param {number} count NumberOfScanLines.
 * @param {boolean} le Little-endian data.
 * @returns {{lines: {x: number, y: number, pairs: number[]}[], problem: string|null}} The
 *   complete lines and what ended decoding early (an XL error message), if anything.
 */
export function decodeScanLines(data, count, le) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const lines = [];
  // both counts are positive (XL20 pp. 190-194)
  if (count < 1) return { lines, problem: `IllegalAttributeValue: ScanLineRel NumberOfScanLines ${count} (at least 1 expected)` };
  let p = 0;
  for (let l = 0; l < count; l++) {
    if (p + 8 > data.length) return { lines, problem: `MissingData: ScanLineRel data ends in scan line ${l + 1} of ${count}` };
    if (data[p] !== 3) return { lines, problem: `IllegalDataValue: ScanLineRel XStart/YStart data type ${data[p]} (eSInt16 expected)` };
    const x = dv.getInt16(p + 1, le);
    const y = dv.getInt16(p + 3, le);
    const n = dv.getUint16(p + 5, le);
    const type = data[p + 7];
    if (type !== 0 && type !== 2) return { lines, problem: `IllegalDataValue: ScanLineRel x pair data type ${type} (eUByte or eUInt16 expected)` };
    if (n < 1) return { lines, problem: `IllegalDataValue: ScanLineRel scan line ${l + 1} has no x pairs (at least 1 expected)` };
    p += 8;
    const sz = type === 2 ? 2 : 1;
    if (p + 2 * sz * n > data.length) return { lines, problem: `MissingData: ScanLineRel data ends in the x pairs of scan line ${l + 1}` };
    const pairs = [];
    for (let i = 0; i < 2 * n; i++, p += sz) pairs.push(sz === 2 ? dv.getUint16(p, le) : data[p]);
    lines.push({ x, y, pairs });
  }
  return { lines, problem: null };
}

/** Operators that start at the current cursor (App. K CurrentCursorUndefined after NewPath). */
const CURSOR_OPS = new Set(['SetCursorRel', 'LinePath', 'LineRelPath', 'BezierPath', 'BezierRelPath', 'Text', 'TextPath']);

/** Operators that add to the current path. */
const PATH_ADD = new Set(['LinePath', 'LineRelPath', 'BezierPath', 'BezierRelPath', 'ArcPath', 'ChordPath', 'PiePath', 'EllipsePath',
  'RectanglePath', 'RoundRectanglePath', 'SetPathToClip', 'TextPath']);
/** Operators that paint a closed figure: the cursor is at the top left of its bounding box after them (XL20 §5.2). */
const CLOSED_FIGURES = new Set(['Rectangle', 'RoundRectangle', 'Ellipse', 'Chord', 'Pie']);
/** Operators that leave the current path empty. */
const PATH_CLEAR = new Set(['NewPath', 'SetClipToPage', 'SetClipRectangle', 'SetClipReplace', 'SetClipIntersect', 'EndScan',
  'Rectangle', 'RoundRectangle', 'Ellipse', 'Chord', 'Pie', 'SetDefaultGS']);
/** Painting operators whose BoundingBox contains what they draw. */
const BOX_DRAW = new Set(['Rectangle', 'RoundRectangle', 'Ellipse', 'Chord', 'Pie']);
/** Path operators whose BoundingBox contains the path they add. */
const BOX_PATH = new Set(['RectanglePath', 'RoundRectanglePath', 'EllipsePath', 'ArcPath', 'ChordPath', 'PiePath']);

/**
 * Graphics state tracked by the index: what decides whether an operator marks the page. Boxes
 * are kept in the coordinates of the page's default user space: `ctm` maps the current user
 * space into them (null: not known). `clip` is a box around the clip region (null: not known, at
 * most the page; an empty box: nothing is drawn); `path` a box around the current path (with
 * `pathKnown`; null: empty); `cur` the cursor (null: none, undefined: not known).
 * @returns {object} Default state.
 */
function indexGs() {
  return {
    space: 2, palette: null, depth: 2, nullPen: false, nullBrush: false, hasPath: false, noCursor: false, rop: 252,
    path: null, pathKnown: true, pathRect: false, copy: null, image: null, clip: null, exact: true, holes: [], ctm: [1, 0, 0, 1, 0, 0], cur: null, penWidth: 1,
  };
}

/** An empty clip region. */
const EMPTY = Object.freeze([0, 0, -1, -1]);

/**
 * A BoundingBox attribute as [x0, y0, x1, y1] with x0 ≤ x1 and y0 ≤ y1.
 * @param {*} b Attribute value.
 * @returns {number[]|null} Box, or null if it is not a box.
 */
function boxOf(b) {
  if (!b || b.length !== 4 || ![...b].every(Number.isFinite)) return null;
  return [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
}

/**
 * Box around points.
 * @param {number[][]} pts Points.
 * @returns {number[]} Box.
 */
function boxOfPoints(pts) {
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/**
 * A user-space box in default coordinates: the box around its transformed corners.
 * @param {number[]} m Current transformation.
 * @param {number[]} b Box.
 * @returns {number[]} Box.
 */
function toDefault(m, b) {
  return boxOfPoints([[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]].map(([x, y]) => apply(m, x, y)));
}

/**
 * True if a box has no area.
 * @param {number[]} b Box.
 * @returns {boolean} Empty.
 */
function isEmpty(b) {
  return b[0] >= b[2] || b[1] >= b[3];
}

/**
 * Union or intersection of two boxes.
 * @param {number[]} a Box.
 * @param {number[]} b Box.
 * @param {boolean} union True for the union.
 * @returns {number[]} Box (an intersection may be empty).
 */
function combine(a, b, union) {
  const lo = union ? Math.min : Math.max;
  const hi = union ? Math.max : Math.min;
  return [lo(a[0], b[0]), lo(a[1], b[1]), hi(a[2], b[2]), hi(a[3], b[3])];
}

/**
 * A box less the part another box covers, if the rest is a box: the other box covers the whole
 * box, or spans it in one direction and covers one of its sides.
 * @param {number[]} c Box.
 * @param {number[]} x Box to remove.
 * @returns {number[]} The rest (possibly empty), or the box itself when the rest is not a box.
 */
function cutBox(c, x) {
  const spansX = x[0] <= c[0] && x[2] >= c[2];
  const spansY = x[1] <= c[1] && x[3] >= c[3];
  if (spansX && spansY) return [c[0], c[1], c[0], c[1]];
  if (spansY) {
    if (x[0] <= c[0] && x[2] > c[0]) return [x[2], c[1], c[2], c[3]];
    if (x[2] >= c[2] && x[0] < c[2]) return [c[0], c[1], x[0], c[3]];
  }
  if (spansX) {
    if (x[1] <= c[1] && x[3] > c[1]) return [c[0], x[3], c[2], c[3]];
    if (x[3] >= c[3] && x[1] < c[3]) return [c[0], c[1], c[2], x[1]];
  }
  return c;
}

/**
 * True if a painting operator leaves no mark because of a known clip region (XL30 §2.2.1.2.1):
 * nothing is drawn through an empty clip region; a figure or path with a known box is compared
 * with a box around the clip region, the pen width added generously for joins and caps.
 * @param {string} name Operator name.
 * @param {Record<string, *>} a Attributes.
 * @param {object} g Index graphics state.
 * @returns {boolean} Clipped out.
 */
export function clippedOut(name, a, g) {
  const c = g.clip;
  if (!c && !g.holes?.length) return false;
  // a stream may set its own clip region
  if (c && isEmpty(c)) return name !== 'ExecStream';
  let box = null;
  if (BOX_DRAW.has(name)) {
    const b = boxOf(a.BoundingBox);
    if (b && g.ctm) box = toDefault(g.ctm, b);
  } else if (name === 'PaintPath' && g.pathKnown) box = g.path;
  else if (name === 'ReadImage') box = g.image ?? null;
  if (!box) return false;
  const scale = g.ctm ? Math.max(Math.hypot(g.ctm[0], g.ctm[1]), Math.hypot(g.ctm[2], g.ctm[3])) : 1;
  const pad = (g.nullPen ? 0 : g.penWidth * scale * 5) + 1;
  if (c && (box[2] + pad < c[0] || box[0] - pad > c[2] || box[3] + pad < c[1] || box[1] - pad > c[3])) return true;
  // a figure inside rectangles cut out of the clip region leaves no mark either
  return covered([box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad], g.holes ?? []);
}

/**
 * True if rectangles together cover a box: what is left of the box after taking away each
 * rectangle in turn is empty.
 * @param {number[]} box Box.
 * @param {number[][]} rects Rectangles.
 * @returns {boolean} Covered.
 */
function covered(box, rects) {
  if (!rects.length) return false;
  let left = [box];
  for (const h of rects) {
    const next = [];
    for (const b of left) {
      if (h[2] <= b[0] || h[0] >= b[2] || h[3] <= b[1] || h[1] >= b[3]) {
        next.push(b);
        continue;
      }
      // up to four pieces around the rectangle
      if (b[1] < h[1]) next.push([b[0], b[1], b[2], h[1]]);
      if (h[3] < b[3]) next.push([b[0], h[3], b[2], b[3]]);
      const y0 = Math.max(b[1], h[1]);
      const y1 = Math.min(b[3], h[3]);
      if (b[0] < h[0]) next.push([b[0], y0, h[0], y1]);
      if (h[2] < b[2]) next.push([h[2], y0, b[2], y1]);
    }
    left = next;
    if (left.length > 64) return false;
  }
  return left.length === 0;
}

/**
 * Box of an image in default coordinates (XL20 §7.5): its top left corner is at the cursor and it
 * is scaled to DestinationSize (user units, the source size if omitted), or fills DestinationBox.
 * @param {Record<string, *>} a BeginImage attributes.
 * @param {number[]|null|undefined} cur Cursor in default coordinates (undefined: not known).
 * @param {number[]|null} m Transformation from user units (null: not known).
 * @returns {number[]|null} Box, or null if not known.
 */
function imageBox(a, cur, m) {
  if (!m) return null;
  if (Array.isArray(a.DestinationBox) && a.DestinationBox.length === 4) return toDefault(m, boxOf(a.DestinationBox) ?? a.DestinationBox);
  const size = Array.isArray(a.DestinationSize) ? a.DestinationSize : [num(a.SourceWidth, 0), num(a.SourceHeight, 0)];
  if (!cur) return null;
  const far = [cur[0] + m[0] * size[0] + m[2] * size[1], cur[1] + m[1] * size[0] + m[3] * size[1]];
  const corners = [cur, far, [cur[0] + m[0] * size[0], cur[1] + m[1] * size[0]], [cur[0] + m[2] * size[1], cur[1] + m[3] * size[1]]];
  return boxOfPoints(corners);
}

/**
 * A clip set from a copy of the clip region (SetPathToClip, XL20 p. 118): the region is a clip
 * box (null: the page) without hole rectangles; what cannot be followed exactly is widened, so a
 * figure is never taken as hidden when it is not.
 * @param {object} g Index graphics state.
 * @param {{clip: number[]|null, holes: number[][]}} copy The copied region.
 * @param {boolean} interior Interior (else exterior) clip.
 * @param {boolean} replace SetClipReplace (else SetClipIntersect).
 * @returns {void}
 */
function clipWithCopy(g, copy, interior, replace) {
  const same = g.clip === copy.clip && (g.holes ?? []) === copy.holes;
  if (interior) {
    // the copy itself, or its intersection with the clip region
    g.clip = replace || !g.clip ? copy.clip : copy.clip ? combine(g.clip, copy.clip, false) : g.clip;
    g.holes = replace ? [...copy.holes] : [...(g.holes ?? []), ...copy.holes];
    g.exact = replace ? copy.exact : g.exact && copy.exact;
    return;
  }
  if (!replace && same) {
    // a region less its own copy is empty
    g.clip = EMPTY;
    g.holes = [];
    return;
  }
  // the outside of the copy: the outside of its box (only when the box is the region: a
  // triangle's box would hide the corners outside the triangle), or the holes when it has no box
  let clip = null;
  let holes = [];
  if (!copy.exact) {
    if (replace) {
      g.clip = null;
      g.holes = [];
    }
    g.exact = false;
    return;
  }
  if (copy.clip && !copy.holes.length) holes = [copy.clip];
  else if (!copy.clip && copy.holes.length) clip = copy.holes.reduce((a, b) => combine(a, b, true));
  if (replace) {
    g.clip = clip;
    g.holes = holes;
  } else {
    if (clip) g.clip = g.clip ? combine(g.clip, clip, false) : clip;
    for (const h of holes) if (g.clip) g.clip = cutBox(g.clip, h);
    g.holes = [...(g.holes ?? []), ...holes];
  }
}

/**
 * True if an operator leaves the cursor where it is (graphics state settings and path painting).
 * @param {string} name Operator name.
 * @returns {boolean} Cursor unchanged.
 */
function keepsCursor(name) {
  return (name.startsWith('Set') && !name.startsWith('SetCursor')) || name === 'PushGS' || name === 'PopGS' || name === 'PaintPath';
}

/**
 * Updates the transformation, clip, path and cursor of the index graphics state for one
 * operator (before the path is cleared by the operator).
 * @param {string} name Operator name.
 * @param {Record<string, *>} a Attributes.
 * @param {object} g Index graphics state.
 * @returns {void}
 */
function trackGeometry(name, a, g) {
  const interior = num(a.ClipRegion, 0) !== 1;
  const path = g.pathKnown ? (g.hasPath ? g.path : EMPTY) : null;
  const m = g.ctm;
  const pt = (q) => (m && q && q.length === 2 ? apply(m, q[0], q[1]) : undefined);
  switch (name) {
    case 'SetPageDefaultCTM': g.ctm = [1, 0, 0, 1, 0, 0]; break;
    case 'SetPageOrigin': g.ctm = m && a.PageOrigin ? multiply([1, 0, 0, 1, a.PageOrigin[0], a.PageOrigin[1]], m) : m; break;
    case 'SetPageRotation': g.ctm = m ? multiply(rotation(num(a.PageAngle, 0)), m) : m; break;
    // a scale from UnitsPerMeasure depends on the session units: not followed
    case 'SetPageScale': g.ctm = m && a.PageScale ? multiply([a.PageScale[0], 0, 0, a.PageScale[1], 0, 0], m) : null; break;
    case 'SetPenWidth': g.penWidth = Math.abs(num(a.PenWidth, 1)); break;
    case 'SetClipToPage': g.clip = null; g.holes = []; g.exact = true; break;
    case 'SetClipRectangle': {
      // the interior of the rectangle is intersected with the clip region (XL20 §5.7)
      const box = boxOf(a.BoundingBox);
      if (interior && box && m) {
        const d = toDefault(m, box);
        g.clip = g.clip ? combine(g.clip, d, false) : d;
        g.exact = g.exact && isUpright(m);
      } else if (!interior && box && m && isUpright(m)) {
        // the exterior of an upright rectangle removes the part of the clip box it covers, when
        // what is left is a box again, and is a hole in the clip region (a rotated rectangle is
        // not followed: the clip region is smaller than its box then)
        const d = toDefault(m, box);
        if (g.clip) g.clip = cutBox(g.clip, d);
        g.holes = [...(g.holes ?? []), d];
      } else g.exact = false;
      break;
    }
    case 'SetClipReplace':
    case 'SetClipIntersect':
      if (g.copy) clipWithCopy(g, g.copy, interior, name === 'SetClipReplace');
      else if (name === 'SetClipReplace') {
        g.clip = interior && path ? path : null;
        // the outside of a single upright rectangle path is a hole in the page (XL20 §5.7)
        g.holes = !interior && g.pathRect && path ? [path] : [];
        // the clip box is the region itself only for an upright rectangle (or the whole page)
        g.exact = !!g.pathRect || (!interior && path === EMPTY);
      } else if (interior && path) {
        g.clip = g.clip ? combine(g.clip, path, false) : path;
        g.exact = g.exact && !!g.pathRect;
      } else if (!interior && g.pathRect && path) {
        if (g.clip) g.clip = cutBox(g.clip, path);
        g.holes = [...(g.holes ?? []), path];
      } else g.exact = false;
      break;
    case 'SetDefaultGS': Object.assign(g, { clip: null, holes: [], exact: true, penWidth: 1, ctm: [1, 0, 0, 1, 0, 0] }); break;
    case 'BeginImage': g.image = imageBox(a, g.cur, m); break;
    default: break;
  }
  // the box a path operator adds, in default coordinates (undefined: not known)
  let add;
  let cur = keepsCursor(name) ? g.cur : undefined;
  if (name === 'SetCursor') cur = pt(a.Point);
  else if (name === 'SetCursorRel') cur = g.cur && m && a.Point ? [g.cur[0] + m[0] * a.Point[0] + m[2] * a.Point[1], g.cur[1] + m[1] * a.Point[0] + m[3] * a.Point[1]] : undefined;
  else if (name === 'NewPath') cur = null;
  else if ((name === 'LinePath' || name === 'LineRelPath' || name === 'BezierPath' || name === 'BezierRelPath') && a.NumberOfPoints === undefined && g.cur && m && a.EndPoint) {
    const rel = name.endsWith('RelPath');
    const at = (q) => (rel ? [g.cur[0] + m[0] * q[0] + m[2] * q[1], g.cur[1] + m[1] * q[0] + m[3] * q[1]] : apply(m, q[0], q[1]));
    const pts = [g.cur, at(a.EndPoint)];
    if (name.startsWith('Bezier')) {
      if (!a.ControlPoint1 || !a.ControlPoint2) pts.length = 0;
      else pts.push(at(a.ControlPoint1), at(a.ControlPoint2));
    }
    if (pts.length) {
      add = boxOfPoints(pts);
      cur = pts[1];
    }
  } else if (BOX_PATH.has(name) && m) {
    const b = boxOf(a.BoundingBox);
    if (b) add = toDefault(m, b);
    // an arc goes on from the cursor with a line to its start (XL20 p. 154)
    if (name === 'ArcPath' && add && g.cur !== null) add = g.cur ? boxOfPoints([g.cur, add.slice(0, 2), add.slice(2)]) : undefined;
  } else if (name === 'SetPathToClip' && g.clip) add = g.clip;
  g.cur = cur;
  // the path is a copy of the clip region (SetPathToClip) until the path changes
  if (name === 'SetPathToClip') g.copy = { clip: g.clip, holes: g.holes ?? [], exact: g.exact };
  else if (PATH_ADD.has(name) || PATH_CLEAR.has(name)) g.copy = null;
  // the path is exactly one upright rectangle (its box is its area)
  if (PATH_ADD.has(name)) g.pathRect = name === 'RectanglePath' && !g.hasPath && !!m && isUpright(m) && !!add;
  else if (PATH_CLEAR.has(name)) g.pathRect = false;
  if (name === 'SetPathToClip') {
    // the copy replaces the path (XL20 p. 118)
    g.path = add ?? null;
    g.pathKnown = !!add;
  } else if (PATH_ADD.has(name)) {
    if (!add || !g.pathKnown) g.pathKnown = false;
    else g.path = g.hasPath && g.path ? combine(g.path, add, true) : add;
  } else if (PATH_CLEAR.has(name)) {
    g.path = null;
    g.pathKnown = true;
  }
}

const NEED_DATA = new Set([OP.get('ReadFontHeader'), OP.get('ReadChar'), OP.get('ReadRastPattern'), OP.get('ReadStream'), OP.get('PassThrough'), OP.get('ScanLineRel')]);
/**
 * Store key of a raster pattern: the same ID may be defined once in each of the three scopes
 * (XL20 pp. 184-185).
 * @param {number} id PatternDefineID.
 * @param {number} persistence 0 temporary, 1 page, 2 session.
 * @returns {string} Key.
 */
export function patternKey(id, persistence) {
  return `${id}:${Math.max(0, Math.min(2, persistence))}`;
}

/**
 * The raster pattern a PatternSelectID selects: a temporary pattern before a page pattern before
 * a session pattern with the same ID (XL20 pp. 184-185).
 * @param {object} store Resource store.
 * @param {number} id Pattern ID.
 * @param {number} at Byte offset.
 * @returns {{value: object}|null} The store version, or null if none exists.
 */
export function patternVersion(store, id, at) {
  for (const life of [0, 1, 2]) {
    const v = store.version('xlpattern', patternKey(id, life), at);
    if (v) return v;
  }
  return null;
}

/** Data blocks of a stream that belong to the resources it defines. */
const RESOURCE_DATA = new Set([OP.get('ReadFontHeader'), OP.get('ReadChar'), OP.get('ReadRastPattern')]);

/** Deepest nesting of ExecStream. */
export const MAX_STREAM_DEPTH = 32;

/**
 * Offset that stands for an operator of a running stream in the resource store. The whole stream
 * runs at the offset of ExecStream; a fraction keeps its operators in order, so that what they
 * define and remove holds from there on, in the index and when the page is drawn.
 * @param {number} at Offset of the page's ExecStream.
 * @param {number} n Operators and data blocks run so far, those of nested streams included.
 * @returns {number} Offset below at + 1.
 */
export function streamOffset(at, n) {
  return at + Math.min(n, 0xfffff) / 0x100000;
}

/** Resource kinds owned by a PCL XL session. */
export const XL_RESOURCES = Object.freeze(['xlfont', 'xlchar', 'xlpattern', 'xlstream']);

/**
 * True if the index keeps the data block after an operator.
 * @param {number} opTag Operator the data belongs to.
 * @returns {boolean} Result.
 */
export function xlNeedData(opTag) {
  return NEED_DATA.has(opTag);
}

/**
 * Key of a downloaded character in the store.
 * @param {string} font Font name.
 * @param {number} code Character code.
 * @returns {string} Key.
 */
export function charKey(font, code) {
  return `${font}\u0000${code}`;
}

/**
 * The operators of a stored stream. It may begin with a stream header of its own (XL21 §4).
 * @param {{data: Uint8Array, littleEndian: boolean}} def Stream definition.
 * @returns {import('./scanner.js').XlEvent[]} Rows with offsets inside the stream.
 */
export function streamEvents(def) {
  const header = def.data[0] === 0x28 || def.data[0] === 0x29 || def.data[0] === 0x27;
  return scanAll(def.data, 0, { littleEndian: def.littleEndian, header });
}

/**
 * Key of the decoded JPEG image of a data block inside a stored stream (blocks of the page itself
 * have their job offset as key).
 * @param {{row: number}} def Stream definition.
 * @param {{dataOffset?: number, offset: number}} e Data row of the stream.
 * @returns {string} Key.
 */
export function streamJpegKey(def, e) {
  return `${def.row}:${e.dataOffset ?? e.offset}`;
}

/**
 * Copies an array of byte chunks into one array.
 * @param {Uint8Array[]} parts Chunks.
 * @returns {Uint8Array} Bytes.
 */
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Indexes the PCL XL parts of a job.
 */
export class XlIndexer {
  /**
   * @param {{commands: import('../pcl/command-index.js').CommandIndex,
   *   store: import('../pcl/resource-store.js').ResourceStore,
   *   diagnostics: import('../diagnostics.js').DiagnosticList, pages: object[],
   *   nextPageNumber: () => number, pageDone: (page: object) => void,
   *   pageDropped: (end: number) => void, defaults: () => {pageSize?: number,
   *   orientation?: number, copies?: number, customSize?: {width: number, length: number}}}} o
   *   Shared index parts and callbacks: the number the next page gets, a page that ended (the
   *   caller pushes it and restarts its PCL 5 page), the end of a page that is not printed, and
   *   the PJL job defaults.
   */
  constructor(o) {
    this.o = o;
    /** @type {object[]} PCL XL streams of the job (data-model.md "XL stream"). */
    this.streams = [];
    this.stream = null;
    this.session = null;
    this.page = null;
    /** @type {Passthrough|null} PCL 5 interpreter of the session's passthrough data (index mode). */
    this.pass = null;
    this.lastMedia = null;
    /** @type {number|null} Orientation of the session's last BeginPage (null: none yet). */
    this.lastOrientation = null;
    this.lastSource = null; // MediaSource of the last BeginPage that had one (XL20 p. 48)
    this.lastDuplexMode = undefined; // DuplexPageMode in effect: undefined not set, null simplex, else the binding
    this.lastMediaType = null; // MediaType in effect ('' = plain paper)
    this.lastDestination = null; // MediaDestination in effect (XL20 p. 48)
    this.font = null;
    this.charFont = null;
    this.charCode = null;
    this.streamDef = null;
    /** @type {Map<number, string>} Stream names by the row of their BeginStream. */
    this.streamDefs = new Map();
    this.pattern = null;
    /** Patterns with page persistence (removed at EndPage). */
    this.pagePatterns = [];
    /** @type {{key: string, depth: number}[]} Temporary patterns and the graphics state depth that defined them. */
    this.tempPatterns = [];
    /** Color space stack for raster patterns (the pattern keeps its palette). */
    this.gs = [indexGs()];
    this.reported = new Set();
    /** Between BeginScan and EndScan. */
    this.inScan = false;
    /** The image begun last is ignored (no current cursor). */
    this.imageIgnored = false;
    this.lastOpRow = -1;
    /** Offset of the page's ExecStream and number of operators run since (streamOffset()). */
    this.streamBase = 0;
    this.streamSeq = 0;
    /** Data length announced by the last operator (FontHeaderLength, CharDataSize, StreamDataLength). */
    this.declared = null;
    /** @type {Map<string, object>} Printer-resident fonts selected by name (research X10). */
    this.fontRequests = new Map();
  }

  /**
   * Reports a diagnostic.
   * @param {string} code Code.
   * @param {string} message English message.
   * @param {number} offset Offset.
   * @param {object} [extra] Extra fields.
   * @returns {void}
   */
  #report(code, message, offset, extra = {}) {
    this.o.diagnostics.add(code, message, { offset: Math.floor(offset), page: this.page?.number, ...extra });
  }

  /**
   * Page number for rows: the page being described, else the next page.
   * @returns {number} Page number.
   */
  #pageNumber() {
    return this.page ? this.page.number : this.o.nextPageNumber();
  }

  /**
   * Processes one scanner row.
   * @param {import('./scanner.js').XlEvent} e Row.
   * @returns {number} Command row number.
   */
  token(e) {
    const c = this.o.commands;
    const pg = this.#pageNumber();
    let flags = e.truncated ? FLAG.truncated : 0;
    if (this.streamDef?.reading && e.kind === 'xldata') flags |= FLAG.inStream;
    switch (e.kind) {
      case 'xlheader': {
        const v = e.binding ? e.protocolClass * 10 + e.revision : NaN;
        const row = c.append(KIND.xlheader, e.offset, e.length, XL_ID_BASE, v, pg, e.binding ? 0 : FLAG.malformed);
        this.#endStream(e.offset);
        this.stream = { headerRow: row, binding: e.binding ?? null, protocolClass: e.protocolClass ?? 0, revision: e.revision ?? 0, start: e.offset, end: e.offset + e.length, sessions: 0, littleEndian: e.binding === 'binary-low', inner: [] };
        this.streams.push(this.stream);
        if (!e.binding) this.#report('malformedXlHeader', `IllegalStreamHeader: ${XL_ERRORS.IllegalStreamHeader.toLowerCase()}: "${e.text.slice(0, 40)}"`, e.offset, { key: 'header' });
        else if (e.binding === 'ascii') this.#report('unsupportedBinding', 'UnsupportedBinding: the PCL XL stream uses the ASCII binding, which neoPCL does not show', e.offset, { key: 'ascii' });
        return row;
      }
      case 'xldata': {
        // the operators of a stream definition get rows of their own; the data row keeps the
        // data length prefix only
        const inner = e.tag === OP.get('ReadStream') && this.streamDef && e.data && e.dataOffset !== undefined;
        const length = inner ? e.dataOffset - e.offset : e.length;
        const row = c.append(KIND.xldata, e.offset, length, XL_ID_BASE + e.tag, e.dataLength, pg, flags);
        if (e.truncated) this.#report('truncated', `MissingData: the data after ${OPERATORS.get(e.tag)?.name ?? 'an operator'} ends early`, e.offset);
        this.#data(e);
        if (inner) this.#streamRows(e.data, e.dataOffset, pg, false);
        this.#touch(e);
        return row;
      }
      case 'xlunknown': {
        const space = e.reason === 'space';
        const row = c.append(KIND.unknown, e.offset, e.length, 0xffff, space ? NaN : (e.tag ?? NaN), pg, space ? flags : flags | FLAG.malformed);
        if (e.reason === 'truncated') this.#report('truncated', 'The job ends inside a PCL XL attribute list', e.offset);
        else if (e.reason === 'tag') this.#report('unknownXlTag', `IllegalTag: byte 0x${hex(e.tag)} is not a PCL XL tag`, e.offset + e.length - 1, { key: `tag${e.tag}`, params: { tag: e.tag } });
        else if (!space) this.#report('unknownXlTag', 'IllegalTag: an attribute list is not followed by an operator', e.offset, { key: 'list' });
        this.#touch(e);
        return row;
      }
      default: {
        const row = c.append(KIND.xlop, e.offset, e.length, XL_ID_BASE + e.tag, e.tag, pg, flags);
        this.lastOpRow = row;
        this.#op(e, row);
        this.#touch(e);
        return row;
      }
    }
  }

  /**
   * Reports what is wrong with the data of a raster pattern (XL20 pp. 187-188, FR-061): the
   * pattern is still used with the lines that could be decoded. JPEG blocks are decoded later.
   * @param {{begin: object[], color: object, blocks: {attrs: object[], data: Uint8Array|null, at: number, dataAt?: number}[]}} p
   *   Pattern definition.
   * @param {number} at Offset of EndRastPattern.
   * @returns {void}
   */
  #checkPattern(p, at) {
    const f = imageFormat(byName(p.begin, OP.get('BeginRastPattern')), { space: p.color.space, palette: p.color.palette });
    if (!f.width || !f.height) return;
    const px = newPixels(f);
    const st = {};
    for (const b of p.blocks) {
      const a = byName(b.attrs, OP.get('ReadRastPattern'));
      const jpeg = num(a.CompressMode, 0) === 2;
      const r = decodeBlock(f, a, b.data ?? new Uint8Array(0), px, st, null);
      for (const pr of blockProblems(f, a, r, 'raster pattern', jpeg)) this.#report(pr.code, pr.message, pr.data ? b.dataAt ?? b.at : b.at);
    }
    const missing = coverageProblem(f, st, 'raster pattern');
    if (missing) this.#report(missing.code, missing.message, at);
  }

  /**
   * Extends the current stream's end.
   * @param {{offset: number, length: number}} e Row.
   * @returns {void}
   */
  #touch(e) {
    if (this.stream) this.stream.end = e.offset + e.length;
  }

  /**
   * Handles an operator row in index mode.
   * @param {import('./scanner.js').XlEvent} e Row.
   * @param {number} row Command row.
   * @returns {void}
   */
  #op(e, row) {
    const op = OPERATORS.get(e.tag);
    if (!op) {
      this.#report('unknownXlTag', `IllegalTag: operator 0x${hex(e.tag)} is reserved or vendor-unique`, e.offset + e.length - 1, { key: `op${e.tag}`, params: { tag: e.tag }, commandRow: row });
      return;
    }
    const check = checkAttributes(e.tag, e.attrs);
    for (const id of check.unknown) this.#report('unknownXlTag', `IllegalAttribute: unknown attribute ${id} for ${op.name}`, e.offset, { key: `attr${id}`, commandRow: row });
    for (const name of check.illegal) this.#report('xlAttribute', `IllegalAttribute: ${name} is not an attribute of ${op.name}`, e.offset, { key: `ill${op.name}${name}`, commandRow: row });
    for (const name of check.missing) this.#report('xlAttribute', `MissingAttribute: ${op.name} needs ${name}`, e.offset, { key: `miss${op.name}${name}`, commandRow: row });
    for (const name of check.badType) this.#report('xlAttribute', `IllegalAttributeDataType: ${XL_ERRORS.IllegalAttributeDataType.toLowerCase()}: ${name} of ${op.name}`, e.offset, { key: `type${op.name}${name}`, commandRow: row });
    if (op.ignored && !this.reported.has(op.name)) {
      this.reported.add(op.name);
      this.#report('xlFeatureIgnored', `${op.name} is recorded but has no effect on the view`, e.offset, { key: op.name, commandRow: row });
    }
    const a = byName(e.attrs, e.tag);
    const at = e.offset;
    const store = this.o.store;
    this.#verticalText(op.name, a, at, row);
    this.#sequence(op.name, at, row);
    // consecutive PassThrough blocks are one PCL 5 stream (XL30 §2.2); any other operator ends it
    if (op.name !== 'PassThrough') this.pass?.close();
    if (op.name === 'BeginPage' || op.name === 'EndPage') {
      // a scan block ends with its page: the next page starts without one
      if (op.name === 'EndPage' && this.inScan) {
        this.#report('xlSequence', 'IllegalOperatorSequence: BeginScan without EndScan before EndPage', at, { key: `scanend${at}`, commandRow: row });
      }
      this.inScan = false;
    }
    // ExecStream marks the page when the stream's operators do, under the state at the call
    // (XL30 §2.2.1.2.1); the other operators by themselves
    let effect;
    if (op.name === 'ExecStream') {
      this.streamPass = [];
      effect = { noCursor: false, strayScan: false, marks: this.#runStream(str(a.StreamName), at, row) };
    }
    else effect = this.#effect(op.name, a);
    const { noCursor, strayScan } = effect;
    if (noCursor) {
      this.#report('xlSequence', `CurrentCursorUndefined: ${op.name} after NewPath has no current cursor; the operator is ignored`, at, { key: `nocur${at}`, commandRow: row });
    }
    this.scanCount = op.name === 'ScanLineRel' && !strayScan && !noCursor ? num(a.NumberOfScanLines, 1) : null;
    if (strayScan) {
      this.#report('xlSequence', 'IllegalOperatorSequence: ScanLineRel outside BeginScan … EndScan; the operator is ignored', at, { key: `scan${at}`, commandRow: row });
    }
    if (this.page && !this.page.marked && effect.marks) {
      // the interpreter ends whole-job passthrough at the same operator
      this.page.marked = true;
      this.page.markAt = at;
    }
    // PCL 5 data of the stream runs once it is known if the stream marks the page: the
    // interpreter ends whole-job passthrough at ExecStream then
    if (op.name === 'ExecStream') {
      for (const p of this.streamPass) {
        if (p?.select) this.#passSelect(p.select, at, at);
        else if (p) this.#passData(p.data, at, p.noCursor, at);
        else this.pass?.close();
      }
    }
    const lenAttr = DATA_LENGTH_ATTR[op.name];
    this.declared = lenAttr && typeof a[lenAttr] === 'number' ? { op: op.name, attr: lenAttr, n: a[lenAttr] } : null;
    switch (op.name) {
      case 'BeginSession':
        if (this.stream) this.stream.sessions++;
        this.session = { start: at, measure: num(a.Measure, 0), units: Array.isArray(a.UnitsPerMeasure) ? [...a.UnitsPerMeasure] : [600, 600], dataOrg: null };
        // media type, source and duplex settings of BeginPage last until the session ends (XL20 p. 48)
        this.lastMedia = null;
        this.lastOrientation = null;
        this.lastMediaType = null;
        this.lastSource = null;
        this.lastDestination = null;
        this.lastDuplexMode = undefined;
        // error reports to the host or on an error page (XL20 App. E, F): a viewer has no
        // printer to answer them (FR-081)
        if (num(a.ErrorReport, 0) !== 0 && !this.reported.has('ErrorReport')) {
          this.reported.add('ErrorReport');
          this.#report('xlFeatureIgnored', `ErrorReport ${enumValueName('ErrorReport', num(a.ErrorReport, 0))} asks for error reports from the printer; the viewer shows them in the log instead`, at, { key: 'ErrorReport', commandRow: row });
        }
        break;
      case 'EndSession':
        this.#endSession(at);
        break;
      case 'OpenDataSource':
        if (this.session) this.session.dataOrg = num(a.DataOrg, 0);
        break;
      case 'BeginPage':
        if (this.page) this.#endPage(at, 'BeginPage');
        this.#beginPage(e, a);
        if (this.pass) {
          // the PCL state the session's earlier pages left; drawing the page starts from it
          this.page.passState = structuredClone(this.pass.interp.s);
          this.pass.beginPage(this.page);
        }
        break;
      case 'EndPage':
        if (this.page) {
          this.page.copies = Math.max(0, num(a.PageCopies, this.page.copies));
          this.#endPage(e.offset + e.length, 'EndPage');
        }
        break;
      case 'SetFont':
        // a PCL 5 font (XL30 §2.3) is drawn by the page's passthrough interpreter
        if (a.PCLSelectFont && this.page) {
          this.page.passthrough = true;
          this.#passSelect(Uint8Array.from(a.PCLSelectFont), at);
        }
        if (a.FontName && !a.PCLSelectFont) this.#useFont(a, at, row);
        break;
      case 'BeginStream':
        this.streamDef = { name: str(a.StreamName), parts: [], at, row, reading: false, size: 0, blocks: [], rows: new Map(), scanner: null, rest: null, skip: 0 };
        this.streamDefs.set(row, this.streamDef.name);
        break;
      case 'ReadStream':
        if (this.streamDef) this.streamDef.reading = true;
        break;
      case 'EndStream':
        if (this.streamDef) {
          const sd = this.streamDef;
          if (sd.rest?.length) this.#streamRows(new Uint8Array(0), at, this.#pageNumber(), true);
          store.define('xlstream', sd.name, {
            name: sd.name, data: concat(sd.parts), row: sd.row, littleEndian: this.stream?.littleEndian ?? true, rows: sd.rows,
          }, at);
          for (const x of this.stream?.inner ?? []) if (x.def === sd.row) x.end = at;
          this.streamDef = null;
        }
        break;
      case 'PassThrough':
        if (this.page) this.page.passthrough = true;
        break;
      case 'PopGS':
        if (this.gs.length === 1) this.#report('xlSequence', 'PopGS: the graphics state stack is empty (XL20 p. 79); the operator is ignored', at, { severity: 'warning', key: `popgs${at}`, commandRow: row });
        this.#stateOp(op.name, a, at);
        break;
      default:
        this.#resourceOp(op.name, a, e.attrs, at, row);
        this.#stateOp(op.name, a, at);
        break;
    }
    if (op.name !== 'ReadStream' && this.streamDef && op.name !== 'BeginStream') this.streamDef.reading = false;
  }

  /**
   * Operators that define or remove fonts, characters and raster patterns or remove streams, of
   * the page itself or of a stream it runs (all are allowed in a stream, XL20 §5.11); other
   * operators change nothing here.
   * @param {string} name Operator name.
   * @param {Record<string, *>} a Attributes by name.
   * @param {object[]} attrs Attributes as scanned.
   * @param {number} at Offset of the operator (see streamOffset() inside a stream).
   * @param {number} row Its command row.
   * @returns {void}
   */
  #resourceOp(name, a, attrs, at, row) {
    const store = this.o.store;
    switch (name) {
      case 'BeginFontHeader':
        this.font = { name: str(a.FontName), format: num(a.FontFormat, 0), parts: [], at, row };
        break;
      case 'EndFontHeader':
        if (this.font) {
          const header = concat(this.font.parts);
          const problem = parseFontHeader(header).error;
          if (problem) this.#report('xlAttribute', `IllegalFontData: font ${this.font.name.trim()}: ${problem}`, at, { commandRow: row });
          store.define('xlfont', this.font.name, { name: this.font.name, format: this.font.format, header, row: this.font.row, chars: [] }, at);
          this.font = null;
        }
        break;
      case 'BeginChar':
        this.charFont = str(a.FontName);
        break;
      case 'ReadChar':
        this.charCode = num(a.CharCode, 0);
        this.charRow = row;
        break;
      case 'EndChar':
        this.charFont = null;
        break;
      case 'RemoveFont': {
        const name = str(a.FontName);
        if (!store.remove('xlfont', name, at)) this.#report('xlAttribute', `UndefinedFontNotRemoved: ${XL_ERRORS.UndefinedFontNotRemoved.toLowerCase()}: ${name.trim()}`, at, { severity: 'warning', commandRow: row });
        for (const key of store.kinds.xlchar.keys()) if (key.startsWith(`${name}\u0000`)) store.remove('xlchar', key, at);
        break;
      }
      case 'RemoveStream': {
        const name = str(a.StreamName);
        if (!store.remove('xlstream', name, at)) this.#report('xlAttribute', `UndefinedStreamNotRemoved: ${XL_ERRORS.UndefinedStreamNotRemoved.toLowerCase()}: ${name}`, at, { severity: 'warning', commandRow: row });
        break;
      }
      case 'BeginRastPattern':
        this.pattern = { id: num(a.PatternDefineID, 0), persistence: num(a.PatternPersistence, 0), begin: attrs, color: { ...this.gs.at(-1) }, blocks: [], row, at };
        break;
      case 'ReadRastPattern':
        if (this.pattern) this.pattern.blocks.push({ attrs, data: null, at });
        break;
      case 'EndRastPattern':
        if (this.pattern) {
          const p = this.pattern;
          this.#checkPattern(p, at);
          const key = patternKey(p.id, p.persistence);
          store.define('xlpattern', key, p, at);
          // page patterns end with the page, temporary ones also when their graphics state is popped
          if (p.persistence === 0) this.tempPatterns.push({ key, depth: this.gs.length });
          else if (p.persistence !== 2) this.pagePatterns.push(key);
          this.pattern = null;
        }
        break;
      default:
        break;
    }
  }

  /**
   * Runs a stored stream's operators on the index graphics state (ExecStream, XL20 §5.11): what
   * it changes (pen, brush, ROP, cursor, path, clip, scan block, the graphics state stack) holds
   * after it, and it marks the page when one of its operators marks it under the state in
   * effect then. What it defines and removes is there from its operator on, for the page too.
   * @param {string} name Stream name.
   * @param {number} at Offset of ExecStream.
   * @param {number} row Command row of the page's ExecStream.
   * @param {string[]} [active] Names of the streams being run: one that calls itself is not run
   *   again, as when the page is drawn.
   * @returns {boolean} The stream marks the page.
   */
  #runStream(name, at, row, active = []) {
    const def = this.o.store.get('xlstream', name, at);
    if (!def || active.includes(name) || active.length >= MAX_STREAM_DEPTH) return false;
    if (!active.length) {
      this.streamBase = at;
      this.streamSeq = 0;
    }
    // the page runs this stream and the streams it calls (for tracing their rows)
    this.page?.streams.add(name);
    let marks = false;
    for (const ev of streamEvents(def)) {
      const here = streamOffset(this.streamBase, ++this.streamSeq);
      if (ev.kind === 'xldata' && RESOURCE_DATA.has(ev.tag)) this.#data({ ...ev, offset: here, dataOffset: undefined });
      if (ev.kind === 'xldata' && ev.tag === OP.get('PassThrough') && ev.data) this.streamPass.push({ data: ev.data, noCursor: this.#cursorless() });
      if (ev.kind !== 'xlop') continue;
      const opName = OPERATORS.get(ev.tag)?.name;
      if (!opName) continue;
      const a = byName(ev.attrs, ev.tag);
      if (opName === 'ExecStream') {
        this.streamPass.push(null);
        if (this.#runStream(str(a.StreamName), here, row, [...active, name])) marks = true;
        continue;
      }
      // PCL 5 data and text in a PCL 5 font need the passthrough's fonts; any operator but
      // PassThrough ends a run of PCL 5 data
      if (opName === 'PassThrough' || (opName === 'SetFont' && a.PCLSelectFont)) {
        if (this.page) this.page.passthrough = true;
      }
      if (opName === 'SetFont' && a.PCLSelectFont) this.streamPass.push({ select: Uint8Array.from(a.PCLSelectFont) });
      else if (opName !== 'PassThrough') this.streamPass.push(null);
      const effect = this.#effect(opName, a);
      if (effect.marks) marks = true;
      if (opName === 'SetFont' && a.FontName && !a.PCLSelectFont) this.#useFont(a, here, row);
      this.#resourceOp(opName, a, ev.attrs, here, def.rows?.get(ev.offset) ?? row);
      this.#stateOp(opName, a, here);
      // a stream may open the data source: its byte order applies to data read later (XL20 §5.5)
      if (opName === 'OpenDataSource' && this.session) this.session.dataOrg = num(a.DataOrg, 0);
    }
    return marks;
  }

  /**
   * Reports vertical text, which is recorded but drawn horizontally: the vertical writing mode
   * (SetCharAttributes, XL20 §5.10) and the substitution of vertical glyphs (SetCharSubMode,
   * XL20 §6.5).
   * @param {string} name Operator name.
   * @param {Record<string, *>} a Attributes.
   * @param {number} at Offset.
   * @param {number} row Command row.
   * @returns {void}
   */
  #verticalText(name, a, at, row) {
    let what = null;
    if (name === 'SetCharAttributes' && num(a.WritingMode, 0) === 1) what = 'WritingMode eVertical';
    else if (name === 'SetCharSubMode' && num(a.CharSubModeArray, 0) === 1) what = 'CharSubModeArray eVerticalSubstitution';
    if (!what || this.reported.has(what)) return;
    this.reported.add(what);
    this.#report('xlFeatureIgnored', `${name} ${what} is recorded, but text is drawn horizontally with the horizontal glyphs`, at, { key: what, commandRow: row });
  }

  /**
   * The part of an operator's handling that depends on and changes the graphics state: the
   * current cursor, the scan block, whether the operator marks the page, the tracked geometry
   * and the current path.
   * @param {string} name Operator name.
   * @param {Record<string, *>} a Attributes.
   * @returns {{noCursor: boolean, strayScan: boolean, marks: boolean}} What the operator does.
   */
  #effect(name, a) {
    const g = this.gs.at(-1);
    // NewPath leaves no current cursor until a new subpath starts (XL20 p. 83, App. K)
    // (an image placed at the cursor too: BeginImage without DestinationBox)
    const noCursor = g.noCursor && (CURSOR_OPS.has(name) || (name === 'BeginImage' && !a.DestinationBox));
    if (name === 'BeginImage') this.imageIgnored = noCursor;
    // scan lines belong between BeginScan and EndScan (XL20 pp. 190-195)
    if (name === 'BeginScan') this.inScan = true;
    else if (name === 'EndScan') this.inScan = false;
    const strayScan = name === 'ScanLineRel' && !this.inScan;
    if (name === 'NewPath') g.noCursor = true;
    // the clip copied to the path leaves the cursor as it is (XL20 p. 118)
    else if (name === 'SetCursor' || CLOSED_FIGURES.has(name) || (PATH_ADD.has(name) && name !== 'SetPathToClip' && !noCursor)) g.noCursor = false;
    // a null brush leaves out what a ROP using the paint would draw: images, text and fills have
    // no effect then (XL20 p. 125); with a ROP of the source alone they still print (XL20 p. 123);
    // ROP 170 (D) leaves the destination as it is (XL20 App. M)
    const paintRop = ((g.rop >> 4) & 0x0f) !== (g.rop & 0x0f);
    const noEffect = (name === 'ReadImage' && (this.imageIgnored || (g.nullBrush && paintRop))) || noCursor || strayScan || g.rop === 0xaa;
    const marks = !noEffect && marksPage(name, g.nullPen, g.nullBrush && paintRop, g.hasPath) && !clippedOut(name, a, g);
    trackGeometry(name, a, g);
    if (PATH_ADD.has(name)) g.hasPath = true;
    else if (PATH_CLEAR.has(name)) g.hasPath = false;
    return { noCursor, strayScan, marks };
  }

  /**
   * Graphics state operators (XL20 §5.4, §5.6): the stack, the default state, the ROP, the color
   * space and null pen and brush sources; other operators change nothing here.
   * @param {string} name Operator name.
   * @param {Record<string, *>} a Attributes.
   * @param {number} at Offset of the operator (of ExecStream inside a stream).
   * @returns {void}
   */
  #stateOp(name, a, at) {
    switch (name) {
      case 'PushGS':
        this.gs.push({ ...this.gs.at(-1) });
        break;
      case 'SetDefaultGS':
        // the default graphics state (XL20 §5.4): RGB color space, black pen and brush
        Object.assign(this.gs.at(-1), { space: 2, palette: null, depth: 2, nullPen: false, nullBrush: false, rop: 252, symbolSet: 0 });
        break;
      case 'SetROP':
        this.gs.at(-1).rop = num(a.ROP3, 252);
        break;
      case 'SetPenSource':
        this.gs.at(-1).nullPen = a.NullPen !== undefined;
        break;
      case 'SetBrushSource':
        this.gs.at(-1).nullBrush = a.NullBrush !== undefined;
        break;
      case 'PopGS': {
        // temporary patterns end with the graphics state that defined them
        const depth = this.gs.length;
        if (depth === 1) break;
        for (const t of this.tempPatterns.filter((x) => x.depth >= depth)) this.o.store.remove('xlpattern', t.key, at);
        this.tempPatterns = this.tempPatterns.filter((x) => x.depth < depth);
        this.gs.pop();
        break;
      }
      case 'SetColorSpace': {
        const g = this.gs.at(-1);
        if (a.ColorSpace !== undefined) g.space = colorSpaceOf(num(a.ColorSpace, 1));
        g.palette = a.PaletteData ? Uint8Array.from(a.PaletteData) : null;
        g.depth = num(a.PaletteDepth, 2);
        // pen and brush paint black in the new color space (XL20 p. 85)
        g.nullPen = false;
        g.nullBrush = false;
        break;
      }
      default:
        break;
    }
  }

  /**
   * Gives the operators inside a stream definition rows of their own (research X12; flagged
   * `inStream`). Blocks of one stream are scanned as one byte sequence; a row's job offset is
   * taken from the block it starts in. The rows are kept by their offset inside the stream so
   * that ExecStream can trace its marks to them.
   * @param {Uint8Array} data Block data.
   * @param {number} fileOffset Job offset of the block data.
   * @param {number} pg Page number for the rows.
   * @param {boolean} final No more blocks follow.
   * @returns {void}
   */
  #streamRows(data, fileOffset, pg, final) {
    const sd = this.streamDef;
    const c = this.o.commands;
    if (data.length) sd.blocks.push({ rel: sd.size, file: fileOffset });
    const start = sd.rest ? sd.size - sd.rest.length : sd.size;
    sd.size += data.length;
    const buf = sd.rest ? concat([sd.rest, data]) : data;
    /**
     * Job offset of a position in the stream.
     * @param {number} rel Position.
     * @returns {number} Offset.
     */
    const fileAt = (rel) => {
      let b = sd.blocks[0];
      for (const x of sd.blocks) if (x.rel <= rel) b = x;
      return b ? b.file + rel - b.rel : fileOffset;
    };
    if (!sd.scanner) {
      // a stored stream may begin with its own stream header (XL21 §4)
      const header = data[0] === 0x28 || data[0] === 0x29 || data[0] === 0x27;
      sd.scanner = new XlScanner((ev) => {
        // rows found only at EndStream (a cut-off end) keep the row of their bytes
        if (sd.final) {
          sd.rows.set(ev.offset, sd.restRow ?? sd.row);
          return;
        }
        // an operator split between two blocks starts where its last part does (rows stay in
        // offset order)
        const last = c.length - 1;
        const at = Math.max(fileAt(ev.offset), last >= 0 ? c.offset[last] + c.size[last] : 0);
        const length = Math.max(0, fileAt(ev.offset + ev.length - 1) + 1 - at);
        const flags = FLAG.inStream | (ev.truncated ? FLAG.truncated : 0);
        let row;
        if (ev.kind === 'xlheader') {
          // the rows that follow are in the stream's own byte order
          if (ev.binding && this.stream) this.stream.inner.push({ start: at, littleEndian: ev.binding === 'binary-low', def: sd.row });
          row = c.append(KIND.xlheader, at, length, XL_ID_BASE, ev.binding ? ev.protocolClass * 10 + ev.revision : NaN, pg, flags);
        } else if (ev.kind === 'xldata') row = c.append(KIND.xldata, at, length, XL_ID_BASE + ev.tag, ev.dataLength, pg, flags);
        else if (ev.kind === 'xlunknown') row = c.append(KIND.unknown, at, length, 0xffff, ev.reason === 'space' ? NaN : (ev.tag ?? NaN), pg, ev.reason === 'space' ? flags : flags | FLAG.malformed);
        else row = c.append(KIND.xlop, at, length, XL_ID_BASE + ev.tag, ev.tag, pg, flags);
        sd.rows.set(ev.offset, row);
      }, { header, littleEndian: this.stream?.littleEndian ?? true, keepData: true });
    }
    sd.final = final;
    // the rest of a data block too long to be kept
    let i = Math.min(sd.skip, buf.length);
    sd.skip -= i;
    while (i < buf.length) {
      const r = sd.scanner.scan(buf, start, i, final);
      if (r.skip) {
        sd.skip = r.skip;
        i = buf.length;
        break;
      }
      if (r.exit || r.pos < 0 || r.pos <= i) break;
      i = r.pos;
    }
    sd.rest = i < buf.length && !final ? buf.slice(i) : null;
    if (sd.rest && data.length) {
      // the bytes of an operator that goes on in the next block get a row in this block, so
      // that the rows cover the job without gaps
      const from = Math.max(fileAt(start + i), c.offset[c.length - 1] + c.size[c.length - 1]);
      const to = fileOffset + data.length;
      if (to > from) sd.restRow = c.append(KIND.unknown, from, to - from, 0xffff, NaN, pg, FLAG.inStream | FLAG.combined);
    }
  }

  /**
   * Notes a font selected by name for the page; one that is not downloaded is a printer font.
   * @param {Record<string, *>} a Attributes of SetFont.
   * @param {number} at Offset of SetFont.
   * @param {number} row Command row.
   * @returns {void}
   */
  #useFont(a, at, row) {
    const name = str(a.FontName);
    // without SymbolSet the one of the last font stays, as when drawing
    const g = this.gs.at(-1);
    g.symbolSet = num(a.SymbolSet, g.symbolSet ?? 0);
    if (this.page) this.page.fontNames.add(name);
    const v = this.o.store.version('xlfont', name, at);
    if (!v) this.#resident(name, at, row, g.symbolSet);
    else this.page?.fontDefs.add(v.definedAt);
  }

  /**
   * Records a printer-resident font selected by name and reports its substitute once per name
   * (FR-031, as PCL 5 font substitution).
   * @param {string} name Font name.
   * @param {number} at Offset.
   * @param {number} row Command row.
   * @param {number} symbolSet Symbol set selected with the font (0: none).
   * @returns {void}
   */
  #resident(name, at, row, symbolSet) {
    let r = this.fontRequests.get(name);
    if (!r) {
      r = { ...residentFont(name), pages: new Set(), symbolSets: new Set(), at };
      this.fontRequests.set(name, r);
      const how = r.known ? '' : ' (unknown name, chosen by its style)';
      this.#report('fontSubstituted', `The printer font ${r.name} is not in the job; ${substituteLabel(r.file)} is used instead${how}`, at, { key: `xl${name}`, commandRow: row, params: { xlName: name } });
    }
    // without a symbol set the font has the one drawing takes (see XlInterpreter)
    r.symbolSets.add(symbolSet || 629);
    if (this.page) r.pages.add(this.page.number);
  }

  /**
   * Checks the order of operators (XL20 §3.3): a session starts with BeginSession, and drawing
   * operators belong inside a page. Reports App. K IllegalOperatorSequence once per operator.
   * @param {string} name Operator name.
   * @param {number} at Offset.
   * @param {number} row Command row.
   * @returns {void}
   */
  #sequence(name, at, row) {
    let where = null;
    if (!this.session && name !== 'BeginSession' && name !== 'Comment' && name !== 'PassThrough') where = 'outside a session';
    else if (!this.page && PAGE_ONLY.has(name)) where = 'outside a page';
    if (!where) return;
    this.#report('xlSequence', `IllegalOperatorSequence: ${name} ${where}`, at, { key: `seq${name}${where}`, commandRow: row });
  }

  /**
   * Keeps embedded data that belongs to a resource.
   * @param {import('./scanner.js').XlEvent} e Data row.
   * @returns {void}
   */
  #data(e) {
    const d = this.declared;
    this.declared = null;
    if (!e.data) return;
    if (d && !e.truncated && e.data.length !== d.n) {
      const msg = e.data.length < d.n
        ? `MissingData: ${d.op} announces ${d.n} bytes (${d.attr}), its data block has ${e.data.length}`
        : `IllegalAttributeValue: ${d.op} announces ${d.n} bytes (${d.attr}), its data block has ${e.data.length}`;
      this.#report('xlAttribute', msg, e.offset, { commandRow: this.lastOpRow });
    }
    const store = this.o.store;
    switch (e.tag) {
      case OP.get('ReadFontHeader'):
        this.font?.parts.push(e.data.slice());
        break;
      case OP.get('ReadChar'):
        if (this.charFont !== null && this.charCode !== null) {
          const data = e.data.slice();
          store.define('xlchar', charKey(this.charFont, this.charCode), { data, row: this.charRow }, e.offset);
          // the font keeps all downloads in order: special glyphs share the code 0xFFFF
          store.get('xlfont', this.charFont, e.offset)?.chars.push({ at: e.offset, data });
        }
        break;
      case OP.get('ReadStream'):
        this.streamDef?.parts.push(e.data.slice());
        break;
      case OP.get('PassThrough'):
        this.#passData(e.data, e.dataOffset ?? e.offset);
        break;
      case OP.get('ScanLineRel'): {
        if (this.scanCount === null || this.scanCount === undefined) break;
        const org = this.session?.dataOrg;
        const le = org === 0 ? false : org === 1 ? true : this.stream?.littleEndian ?? true;
        const { problem } = decodeScanLines(e.data, this.scanCount, le);
        if (problem) this.#report('xlAttribute', problem, e.offset, { commandRow: this.lastOpRow });
        break;
      }
      case OP.get('ReadRastPattern'): {
        const b = this.pattern?.blocks.at(-1);
        if (b) {
          b.data = e.data.slice();
          b.dataAt = e.dataOffset ?? e.offset;
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * True if the page has no current cursor: none was set yet, or NewPath removed it. PCL 5 data
   * starts at the top of the text area then (XL30 §2.2.2).
   * @returns {boolean} No cursor.
   */
  #cursorless() {
    const g = this.gs.at(-1);
    return g.noCursor || g.cur === null;
  }

  /**
   * Runs PCL 5 passthrough data in the index.
   * @param {Uint8Array} data PCL 5 bytes.
   * @param {number} at Job offset of the bytes (of ExecStream for data inside a stream).
   * @param {boolean} [noCursor] The PCL XL page has no current cursor.
   * @param {number|null} [stream] Offset of the page's ExecStream for data inside a stream.
   * @returns {void}
   */
  #passData(data, at, noCursor = this.#cursorless(), stream = null) {
    // one PCL 5 interpreter per session keeps its settings from page to page (XL30 §2.2.2).
    // Whole-job passthrough (XL30 §2.2.1.2.1): before any mark on the page, PCL 5 may eject
    // pages and change the page settings; the index finds where. Later data is a snippet.
    const p = this.page;
    if (!p) return;
    const pass = this.#passFor(p);
    if (!p.marked && !p.wholeJob) p.wholeJob = { ejects: [], copies: p.copies };
    pass.wholeJob = !p.marked;
    pass.run(data, at, this.lastOpRow, noCursor ? null : undefined, stream);
  }

  /**
   * The session's PCL 5 interpreter in the index.
   * @param {object} p Page entry.
   * @returns {Passthrough} Passthrough.
   */
  #passFor(p) {
    this.pass ??= new Passthrough({ store: this.o.store, diagnostics: this.o.diagnostics, page: p, deviceDpi: 600, index: true, onEject: (g) => this.page?.wholeJob?.ejects.push(g) });
    return this.pass;
  }

  /**
   * Selects a PCL 5 font for PCL XL text in the index (PCLSelectFont, XL30 §2.3): the session's
   * later PCL 5 data uses it too.
   * @param {Uint8Array} select PCL font selection commands.
   * @param {number} at Offset of SetFont (of ExecStream inside a stream).
   * @param {number|null} [stream] Offset of the page's ExecStream for a SetFont inside a stream.
   * @returns {void}
   */
  #passSelect(select, at, stream = null) {
    if (this.page) this.#passFor(this.page).select(select, at, this.lastOpRow, stream);
  }

  /**
   * Starts a page entry at BeginPage.
   * @param {import('./scanner.js').XlEvent} e BeginPage row.
   * @param {Record<string, *>} a Its attributes by name.
   * @returns {void}
   */
  #beginPage(e, a) {
    const d = this.o.defaults();
    let media = null;
    // a page has a standard or a custom size, not both; a custom size needs its units
    // (XL20 p. 48, App. K)
    if (a.CustomMediaSize && a.MediaSize !== undefined) {
      this.#report('xlAttribute', 'IllegalAttributeCombination: BeginPage has both MediaSize and CustomMediaSize; the custom size is used', e.offset, { severity: 'warning', key: `mediaboth${e.offset}` });
    }
    const customUnits = a.CustomMediaSize && a.CustomMediaSizeUnits === undefined;
    if (customUnits) {
      this.#report('xlAttribute', 'MissingAttribute: BeginPage has CustomMediaSize without CustomMediaSizeUnits; the custom size is ignored', e.offset, { severity: 'warning', key: `mediaunits${e.offset}` });
    }
    if (a.CustomMediaSize && !customUnits) media = customSize(a.CustomMediaSize, num(a.CustomMediaSizeUnits, 0));
    else if (a.MediaSize !== undefined) media = mediaSize(typeof a.MediaSize === 'number' ? a.MediaSize : str(a.MediaSize));
    if (!media && a.MediaSize !== undefined && num(a.MediaSize, -1) !== 96) {
      this.#report('xlAttribute', `IllegalAttributeValue: unknown MediaSize ${typeof a.MediaSize === 'number' ? a.MediaSize : str(a.MediaSize)}`, e.offset, { severity: 'warning' });
    }
    // an omitted MediaSize keeps the last size; an unknown one selects the default size (XL20 p. 52)
    if (media) media = { ...media, custom: !!a.CustomMediaSize && !customUnits };
    else if (a.MediaSize === undefined) media = this.lastMedia;
    if (!media) {
      const s = pageSize(d.pageSize ?? 26, d.customSize) ?? pageSize(26);
      media = { code: s.code, name: s.name, width: s.width, length: s.length, custom: CUSTOM_PAGE_SIZES.includes(s.code) };
    }
    this.lastMedia = media;
    let orientation = a.Orientation !== undefined ? num(a.Orientation, 0) : this.lastOrientation ?? d.orientation ?? 0;
    if (orientation > 3) orientation = d.orientation ?? 0;
    this.lastOrientation = orientation;
    // without MediaSource, DuplexPageMode or SimplexPageMode the page keeps the media source and
    // the simplex/duplex configuration of the last BeginPage that set them (XL20 pp. 48-49)
    if (a.MediaSource !== undefined) this.lastSource = num(a.MediaSource, 0);
    if (a.SimplexPageMode !== undefined) this.lastDuplexMode = null;
    else if (a.DuplexPageMode !== undefined) this.lastDuplexMode = num(a.DuplexPageMode, 0);
    const source = this.lastSource;
    const duplexMode = this.lastDuplexMode ?? null;
    if (a.MediaType !== undefined) this.lastMediaType = str(a.MediaType);
    // the output bin is kept like the media source (XL20 p. 48)
    if (a.MediaDestination !== undefined) this.lastDestination = typeof a.MediaDestination === 'number' ? a.MediaDestination : str(a.MediaDestination);
    const mediaType = this.lastMediaType;
    let { duplex, side } = duplexOf({ duplexMode: duplexMode ?? undefined, duplexSide: a.DuplexPageSide, orientation });
    // before any BeginPage of the session set simplex or duplex, the device default applies: the
    // job's PJL DUPLEX and BINDING (physical edges) (XL20 pp. 48-49, PJL TRM 6-12, 6-14)
    if (this.lastDuplexMode === undefined && d.duplex) {
      duplex = d.duplex;
      side = a.DuplexPageSide === undefined ? 0 : num(a.DuplexPageSide, 0) === 1 ? 2 : 1;
    }
    // transparencies are never printed in duplex (XL20 pp. 52-53)
    if (mediaType?.trim().toLowerCase() === 'transparency') {
      duplex = 0;
      side = 0;
    }
    const ses = this.session ?? { start: e.offset, measure: 0, units: [600, 600], dataOrg: null };
    this.gs = [indexGs()];
    this.page = {
      number: this.o.nextPageNumber(), start: e.offset, end: e.offset + e.length, language: 'pclxl', snapshot: null, defaults: { ...d },
      duplex, side, copies: d.copies ?? 1, pageSize: media.code, orientation, size: { width: media.width, length: media.length },
      paperSource: source ?? 0, unit: 0, rasterRes: 0, markAt: null, fontNames: new Set(), fontDefs: new Set(), streams: new Set(), macros: [],
      xl: {
        stream: this.streams.length - 1, littleEndian: this.stream?.littleEndian ?? true, protocolClass: this.stream?.protocolClass ?? 0,
        revision: this.stream?.revision ?? 0, binding: this.stream?.binding ?? 'binary-low', sessionStart: ses.start, measure: ses.measure,
        units: [...ses.units], dataOrg: ses.dataOrg, mediaName: media.name, custom: !!media.custom,
        mediaSource: source, mediaType, mediaDestination: this.lastDestination ?? null,
        duplexMode, duplexSide: a.DuplexPageSide !== undefined ? num(a.DuplexPageSide, 0) : null,
      },
    };
  }

  /**
   * Ends the page entry.
   * @param {number} end Offset after the page's last byte.
   * @param {string} reason Why it ended.
   * @returns {void}
   */
  #endPage(end, reason) {
    const p = this.page;
    this.page = null;
    p.end = end;
    p.reason = reason;
    p.fonts = [...p.fontNames];
    p.fontDefs = [...p.fontDefs];
    delete p.fontNames;
    p.streams = [...p.streams];
    for (const key of [...this.pagePatterns, ...this.tempPatterns.map((t) => t.key)]) this.o.store.remove('xlpattern', key, end);
    this.pagePatterns = [];
    this.tempPatterns = [];
    this.pass?.close();
    const whole = p.wholeJob;
    delete p.wholeJob;
    delete p.marked;
    // PageCopies 0 discards the page; what its data set stays set (XL20 p. 55)
    const discarded = reason === 'EndPage' && p.copies === 0;
    // whole-job passthrough draws its pages in PCL 5: even without an eject it may have changed
    // the paper (XL30 §2.2.1.2.1)
    if (!whole) {
      if (discarded) this.o.pageDropped(end);
      else this.o.pageDone(p);
      return;
    }
    // one page per PCL 5 page of the whole-job passthrough, each with its own paper; all are
    // drawn from the bytes of the PCL XL page
    const pages = [...whole.ejects, this.pass.geometry()];
    const passBase = { pageSize: p.pageSize, orientation: p.orientation, size: p.size, duplex: p.duplex, side: p.side, copies: whole.copies, pclPaperSource: null };
    pages.forEach((g, i) => {
      // the pages the PCL 5 data ejected are printed: PageCopies 0 discards the last one
      const own = g.copies !== whole.copies;
      if (discarded && !own && i === pages.length - 1) {
        this.o.pageDropped(end);
        return;
      }
      // paper the PCL 5 data selected replaces the medium of BeginPage in the page's details
      const changed = g.pageSize !== p.pageSize || Math.abs(g.size.width - p.size.width) >= 1 || Math.abs(g.size.length - p.size.length) >= 1;
      const xl = changed
        ? { ...p.xl, mediaName: CUSTOM_PAGE_SIZES.includes(g.pageSize) ? 'Custom' : pageSize(g.pageSize)?.name ?? p.xl.mediaName, custom: CUSTOM_PAGE_SIZES.includes(g.pageSize) }
        : p.xl;
      this.o.pageDone({
        ...p, xl, number: this.o.nextPageNumber(), pageSize: g.pageSize, orientation: g.orientation, size: g.size,
        duplex: g.duplex, side: g.side, pclPaperSource: g.paperSource,
        // PageCopies of EndPage count unless the PCL data set its own number of copies
        copies: own ? g.copies : discarded ? whole.copies : p.copies,
        passBase, passPage: i, passPages: pages.length,
      });
    });
  }

  /**
   * Ends the session: its resources end too (XL20 §5.2).
   * @param {number} at Offset.
   * @returns {void}
   */
  #endSession(at) {
    if (this.page) this.#endPage(at, 'EndSession');
    for (const k of XL_RESOURCES) this.o.store.removeAll(k, at, false);
    this.session = null;
    this.pass = null;
  }

  /**
   * Ends the current stream (UEL, a new header or the end of the job).
   * @param {number} at Offset.
   * @returns {void}
   */
  #endStream(at) {
    if (!this.stream) return;
    if (this.page) this.#endPage(at, 'uel');
    if (this.session) this.#endSession(at);
    this.stream = null;
  }

  /**
   * Called for every UEL: ends an open PCL XL part.
   * @param {number} at Offset of the UEL.
   * @returns {void}
   */
  uel(at) {
    this.#endStream(at);
  }

  /**
   * Ends the job.
   * @param {number} end Job size.
   * @returns {void}
   */
  finish(end) {
    this.#endStream(end);
  }
}

/**
 * Two-digit hex of a byte.
 * @param {number} b Byte.
 * @returns {string} Hex.
 */
function hex(b) {
  return (b ?? 0).toString(16).padStart(2, '0');
}
