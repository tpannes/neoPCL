/**
 * Font selection by characteristics (IG 9-2, priority of characteristics): symbol set, spacing,
 * pitch (fixed-pitch fonts), height, style, stroke weight, typeface. At each step the candidates
 * that match best stay; ties after all steps go to downloaded fonts, then the lowest font ID.
 *
 * Candidates are the soft fonts of the job and one "resident" candidate that stands for the
 * printer's internal fonts: a scalable font of the requested typeface. When it wins, the
 * requested typeface is drawn with a user font or a substitute (substitutes.js).
 */

import { unicodeTable } from './symbol-sets.js';

/**
 * @typedef {object} Candidate
 * @property {'soft'|'resident'} kind Downloaded font or printer font.
 * @property {number} id Font ID (soft fonts).
 * @property {number|null} symbolSet Symbol set of a bound font, or null if unbound.
 * @property {number} spacing 0 fixed, 1 proportional.
 * @property {boolean} scalable Any size possible.
 * @property {number} pitch Characters per inch (bitmap fixed-pitch fonts).
 * @property {number} height Points (bitmap fonts).
 * @property {number} style Style value.
 * @property {number} weight Stroke weight.
 * @property {number} typeface Typeface number.
 */

/**
 * Keeps the candidates with the lowest cost.
 * @param {Candidate[]} list Candidates.
 * @param {(c: Candidate) => number} cost Cost (0 = exact).
 * @returns {Candidate[]} Best candidates.
 */
function best(list, cost) {
  let min = Infinity;
  const costs = list.map((c) => {
    const v = cost(c);
    if (v < min) min = v;
    return v;
  });
  return list.filter((_, i) => costs[i] === min);
}

/**
 * Chooses a font for a selection.
 * @param {{symbolSet: number, spacing: number, pitch: number, height: number, style: number,
 *   weight: number, typeface: number}} sel Requested characteristics.
 * @param {Candidate[]} candidates Candidates.
 * @returns {Candidate|null} The chosen font.
 */
export function chooseFont(sel, candidates) {
  if (!candidates.length) return null;
  let list = candidates;
  list = best(list, (c) => (c.symbolSet === null ? (unicodeTable(sel.symbolSet) ? 0 : 1) : c.symbolSet === sel.symbolSet ? 0 : 1));
  list = best(list, (c) => (c.spacing === sel.spacing ? 0 : 1));
  if (sel.spacing === 0) list = best(list, (c) => (c.scalable || c.spacing !== 0 ? 0 : quant(Math.abs(c.pitch - sel.pitch), 0.05)));
  list = best(list, (c) => (c.scalable ? 0 : quant(Math.abs(c.height - sel.height), 0.25)));
  list = best(list, (c) => (c.style === sel.style ? 0 : 1));
  list = best(list, (c) => Math.abs(c.weight - sel.weight));
  list = best(list, (c) => (c.typeface === sel.typeface ? 0 : 1));
  list = best(list, (c) => (c.kind === 'soft' ? 0 : 1));
  return list.reduce((a, c) => (c.id < a.id ? c : a));
}

/**
 * Rounds a difference to steps, treating differences below one step as a match.
 * @param {number} d Difference.
 * @param {number} step Tolerance.
 * @returns {number} Cost.
 */
function quant(d, step) {
  return d < step ? 0 : Math.round(d / step);
}
