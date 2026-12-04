/**
 * Tracing between the page and the commands (FR-053): the topmost mark under a point, and the
 * marks a command drew — directly, as the call of a macro, or as a command inside a macro body
 * (then on the first page that runs the macro).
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
    if (x >= b[0] && x < b[2] && y >= b[1] && y < b[3]) {
      return { commandRow: marks[i].row, macroCallRow: marks[i].callRow >= 0 ? marks[i].callRow : null, bounds: b };
    }
  }
  return null;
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
  if ((c.flags[row] & FLAG.inMacro) === 0) {
    const p = c.page[row];
    return p >= 1 && p <= ix.pages.length ? p : 0;
  }
  const id = macroIdAt(c, row);
  if (id === null) return 0;
  const page = ix.pages.find((p) => p.end > c.offset[row] && [...p.macros].includes(id));
  return page ? page.number : 0;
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
