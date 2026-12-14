/**
 * Tracing between the page and the commands (FR-053): the topmost mark under a point, and the
 * marks a command drew — directly, as the call of a macro or PCL XL stream, or as a command inside
 * a macro body or stream definition (then on the first page that runs it).
 */

import { markBounds, pixelOf, isWhite } from './rasterizer.js';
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
    // ROP 170 (D) leaves the page as it is: the mark below shows (XL20 App. M)
    if (marks[i].paint?.rop === 0xaa) continue;
    const b = markBounds(marks[i]);
    if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3] && insideImage(marks[i], x, y) && opaqueAt(marks[i], x, y) && insideClip(marks[i], x, y) && insidePath(marks[i], x, y)) {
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
 * False where a raster, image or bitmap glyph mark with source transparency has a white pixel:
 * it leaves the page unchanged there (TRM 13-4), so the mark below is the one that shows (the
 * hole of an "O", say).
 * @param {object} m Mark.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {boolean} Result.
 */
function opaqueAt(m, x, y) {
  if (m.t === 'glyph') return glyphOpaqueAt(m, x, y);
  if ((m.t !== 'raster' && m.t !== 'image') || !m.paint?.st || !m.data) return true;
  const px = x + 0.5;
  const py = y + 0.5;
  let col;
  let row;
  if (m.t === 'image') {
    if (!m.matrix) return true;
    const [a, b, c, d, e, f] = m.matrix;
    const det = a * d - b * c;
    if (!det) return true;
    col = Math.floor((d * (px - e) - c * (py - f)) / det);
    row = Math.floor((a * (py - f) - b * (px - e)) / det);
  } else {
    const [u, v] = localOf(m, px, py);
    col = Math.floor(u / m.fx);
    row = Math.floor(v / m.fy);
  }
  if (col < 0 || row < 0 || col >= m.width || row >= m.height) return true;
  return !isWhite(pixelOf(m, col, row));
}

/**
 * Local position of a device point in a mark placed by quarter turns (inverse of the
 * rasterizer's `local`).
 * @param {object} m Mark with `x`, `y` and `q`.
 * @param {number} px Device x.
 * @param {number} py Device y.
 * @returns {number[]} u, v.
 */
function localOf(m, px, py) {
  const dx = px - m.x;
  const dy = py - m.y;
  return [[dx, dy], [-dy, dx], [-dx, -dy], [dy, -dx]][m.q & 3];
}

/**
 * True where a bitmap glyph prints: on a set bit, or anywhere in its cell when the source is
 * opaque (its zero bits are then painted white).
 * @param {object} m Glyph mark.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {boolean} Result.
 */
function glyphOpaqueAt(m, x, y) {
  const g = m.g;
  if (!m.paint?.st || !g?.bits) return true;
  const [u, v] = localOf(m, x + 0.5, y + 0.5);
  const col = Math.floor(u / m.f - g.left);
  const row = Math.floor(v / (m.fy ?? m.f) + g.top);
  if (col < 0 || row < 0 || col >= g.width || row >= g.height) return false;
  return ((g.bits[row * g.stride + (col >> 3)] >> (7 - (col & 7))) & 1) === 1;
}

/**
 * True unless the mark's clip rectangle or path clip region (PCL XL) leaves the point out, e.g. a
 * hole cut by an exterior clip.
 * @param {object} m Mark.
 * @param {number} x Device x.
 * @param {number} y Device y.
 * @returns {boolean} Result.
 */
function insideClip(m, x, y) {
  if (m.clip && !(x + 0.5 >= m.clip[0] && x + 0.5 < m.clip[2] && y + 0.5 >= m.clip[1] && y + 0.5 < m.clip[3])) return false;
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
    return streamPages(ix, row)[0] ?? 0;
  }
  if ((c.flags[row] & FLAG.inMacro) === 0) {
    const p = c.page[row];
    return p >= 1 && p <= ix.pages.length ? p : 0;
  }
  return macroPages(ix, row)[0] ?? 0;
}

/**
 * Pages that run the PCL XL stream definition a row belongs to: pages after the definition that
 * execute a stream of its name, up to the next definition of that name.
 * @param {{commands: import('../pcl/command-index.js').CommandIndex, pages: object[], xlStreamDefs: Map<number, string>}} ix Index.
 * @param {number} row Command row inside a stream definition.
 * @returns {number[]} Page numbers.
 */
function streamPages(ix, row) {
  const c = ix.commands;
  let k = row;
  while (k >= 0 && !ix.xlStreamDefs.has(k) && row - k < 1000000) k--;
  const name = ix.xlStreamDefs.get(k);
  if (name === undefined) return [];
  let next = Infinity;
  for (const [r, n] of ix.xlStreamDefs) if (n === name && r > k && c.offset[r] < next) next = c.offset[r];
  const at = c.offset[row];
  return ix.pages.filter((p) => p.end > at && p.streams?.includes(name) && p.start < next).map((p) => p.number);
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
  if ((c.flags[row] & FLAG.inStream) !== 0 && ix.xlStreamDefs) return streamPages(ix, row);
  if ((c.flags[row] & FLAG.inMacro) !== 0) return macroPages(ix, row);
  // a command's bytes may reach into later pages (text that wraps onto the next page)
  const last = at + Math.max(1, c.size[row]);
  for (let i = first; i < ix.pages.length; i++) {
    const p = ix.pages[i];
    if (p.start >= last) break;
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
