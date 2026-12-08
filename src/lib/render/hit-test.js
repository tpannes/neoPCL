/**
 * Tracing between the page and the commands (FR-053): the topmost mark under a point, and the
 * marks a command drew — directly, as the call of a macro or PCL XL stream, or as a command inside
 * a macro body or stream definition (then on the first page that runs it).
 */

import { markBounds } from './rasterizer.js';
import { FLAG } from '../pcl/command-index.js';
import { macroIdAt } from '../pcl/command-detail.js';

/**
 * Finds the topmost mark at a point.
 * @param {object[]} marks Display list in drawing order.
 * @param {number} x Device x in dots.
 * @param {number} y Device y in dots.
 * @returns {{commandRow: number, macroCallRow: number|null, bounds: number[]}|null} The command
 *   that drew the mark (inside the macro body if it came from a macro), the macro call, bounds.
 */
export function hitTest(marks, x, y) {
  for (let i = marks.length - 1; i >= 0; i--) {
    const b = markBounds(marks[i]);
    if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3] && insideImage(marks[i], x, y) && insideClip(marks[i], x, y) && insidePath(marks[i], x, y)) {
      return { commandRow: marks[i].row, macroCallRow: marks[i].callRow >= 0 ? marks[i].callRow : null, bounds: b };
    }
  }
  return null;
}

/**
 * True unless the mark is a path whose area leaves the point out: the fill rule decides, and a
 * point within a dot of an edge counts (thin lines are drawn at least one dot wide).
 * @param {object} m Mark.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {boolean} Result.
 */
function insidePath(m, x, y) {
  if (m.t !== 'path' || !m.polys?.length) return true;
  const px = x + 0.5;
  const py = y + 0.5;
  const near = Math.max(1, (m.minW ?? 1) / 2);
  let winding = 0;
  let crossings = 0;
  for (const p of m.polys) {
    const n = p.length;
    for (let i = 0; i < n; i += 2) {
      const ax = p[i];
      const ay = p[i + 1];
      const bx = p[(i + 2) % n];
      const by = p[(i + 3) % n];
      if (segmentDistance(px, py, ax, ay, bx, by) <= near) return true;
      if ((ay <= py) !== (by <= py)) {
        const cx = ax + ((py - ay) / (by - ay)) * (bx - ax);
        if (cx > px) {
          crossings++;
          winding += by > ay ? 1 : -1;
        }
      }
    }
  }
  return m.rule === 'evenodd' ? crossings % 2 === 1 : winding !== 0;
}

/**
 * Distance from a point to a line segment.
 * @param {number} px Point x.
 * @param {number} py Point y.
 * @param {number} ax Start x.
 * @param {number} ay Start y.
 * @param {number} bx End x.
 * @param {number} by End y.
 * @returns {number} Distance.
 */
function segmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * True unless the mark has a path clip region (PCL XL) that leaves the point out, e.g. a hole
 * cut by an exterior clip.
 * @param {object} m Mark.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {boolean} Result.
 */
function insideClip(m, x, y) {
  return typeof m.region?.contains !== 'function' || m.region.contains(x + 0.5, y + 0.5);
}

/**
 * True unless the mark is a turned or sheared image (PCL XL `image` mark) and the point lies
 * outside its quad.
 * @param {object} m Mark.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {boolean} Result.
 */
function insideImage(m, x, y) {
  if (m.t !== 'image' || !m.matrix) return true;
  const [a, b, c, d, e, f] = m.matrix;
  const det = a * d - b * c;
  if (!det) return false;
  const u = (d * (x - e) - c * (y - f)) / det;
  const v = (a * (y - f) - b * (x - e)) / det;
  return u >= 0 && u < m.width && v >= 0 && v < m.height;
}

/**
 * The page on which the marks of a command are drawn.
 * @param {{commands: import('../pcl/command-index.js').CommandIndex, pages: object[]}} ix Index.
 * @param {number} row Command row.
 * @returns {number} Page number, or 0 if the command draws on no page.
 */
export function pageOfRow(ix, row) {
  const c = ix.commands;
  if (row < 0 || row >= c.length) return 0;
  if ((c.flags[row] & FLAG.inStream) !== 0 && ix.xlStreamDefs) {
    // a row inside a PCL XL stream definition draws on the first page that runs the stream
    let k = row;
    while (k >= 0 && !ix.xlStreamDefs.has(k) && row - k < 1000000) k--;
    const name = ix.xlStreamDefs.get(k);
    if (name === undefined) return 0;
    const page = ix.pages.find((p) => p.end > c.offset[row] && p.streams?.includes(name));
    return page ? page.number : 0;
  }
  if ((c.flags[row] & FLAG.inMacro) === 0) {
    const p = c.page[row];
    return p >= 1 && p <= ix.pages.length ? p : 0;
  }
  return macroPages(ix, row)[0] ?? 0;
}

/**
 * Pages that run the macro definition a row belongs to: the pages that use that version of the
 * macro (`macroDefs`), not other definitions with the same ID.
 * @param {{commands: import('../pcl/command-index.js').CommandIndex, pages: object[], store?: object}} ix Index.
 * @param {number} row Command row inside a macro body.
 * @returns {number[]} Page numbers.
 */
function macroPages(ix, row) {
  const c = ix.commands;
  const id = macroIdAt(c, row);
  if (id === null) return [];
  const at = c.offset[row];
  const def = ix.store?.list('macro').find(({ id: k, version }) => k === id && version.value?.start <= at && at < version.value?.end);
  const start = def?.version.value.start;
  return ix.pages.filter((p) => (start !== undefined && p.macroDefs
    ? p.macroDefs.includes(start)
    : p.end > at && [...p.macros].includes(id))).map((p) => p.number);
}

/**
 * Every page a command row draws on, in order: besides the page of pageOfRow(), the pages that
 * run the same bytes again (a macro that continues on the next page, a PCL XL page split into
 * several pages by whole-job passthrough) or the same macro body.
 * @param {{commands: import('../pcl/command-index.js').CommandIndex, pages: object[]}} ix Index.
 * @param {number} row Command row.
 * @returns {number[]} Page numbers (empty if none).
 */
export function pagesOfRow(ix, row) {
  const first = pageOfRow(ix, row);
  if (!first) return [];
  const c = ix.commands;
  const at = c.offset[row];
  const out = [first];
  if ((c.flags[row] & FLAG.inMacro) !== 0 && (c.flags[row] & FLAG.inStream) === 0) return macroPages(ix, row);
  for (let i = first; i < ix.pages.length; i++) {
    const p = ix.pages[i];
    if (p.start > at) break;
    if (at < p.end) out.push(p.number);
  }
  return out;
}

/**
 * Bounds of the marks a command drew on a page.
 * @param {object[]} marks Display list of the page.
 * @param {number} row Command row (a drawing command, a macro call or a command in a macro body).
 * @returns {number[][]} Bounds [x0, y0, x1, y1] in device dots.
 */
export function marksOfRow(marks, row) {
  return marks.filter((m) => m.row === row || m.callRow === row).map((m) => markBounds(m));
}
