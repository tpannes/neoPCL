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
 * Candidates whose cost is at most `tolerance` above the lowest cost.
 * @param {Candidate[]} list Candidates.
 * @param {(c: Candidate) => number} cost Cost.
 * @param {number} tolerance Allowed excess over the lowest cost.
 * @returns {Candidate[]} Candidates kept.
 */
function near(list, cost, tolerance) {
  const costs = list.map(cost);
  const min = Math.min(...costs);
  return list.filter((_, i) => costs[i] <= min + tolerance + 1e-9);
}

/**
 * Chooses a font for a selection.
 * @param {{symbolSet: number, spacing: number, pitch: number, height: number, style: number,
 *   weight: number, typeface: number}} sel Requested characteristics.
 * @param {Candidate[]} candidates Candidates.
 * @param {boolean} [known] True if the requested symbol set is known (built in or downloaded), so
 *   that an unbound font can print it.
 * @returns {Candidate|null} The chosen font.
 */
export function chooseFont(sel, candidates, known = !!unicodeTable(sel.symbolSet)) {
  if (!candidates.length) return null;
  let list = candidates;
  list = best(list, (c) => (c.symbolSet === null ? (known ? 0 : 1) : c.symbolSet === sel.symbolSet ? 0 : 1));
  list = best(list, (c) => (c.spacing === sel.spacing ? 0 : 1));
  // pitch (IG 9-5, item 4): the closest greater pitch, else the closest smaller one
  if (sel.spacing === 0) list = best(list, (c) => (c.scalable || c.spacing !== 0 ? 0 : directed(c.pitch - sel.pitch, 0.05, true)));
  // height (IG 9-5, item 5): every font within 0.25 point of the closest height stays a candidate
  list = near(list, (c) => (c.scalable ? 0 : Math.abs(c.height - sel.height)), 0.25);
  list = best(list, (c) => (c.style === sel.style ? 0 : 1));
  // stroke weight (IG 9-5, item 7): from 0 up the closest thicker weight, else the closest
  // thinner; below 0 the closest thinner, else the closest thicker
  list = best(list, (c) => directed(c.weight - sel.weight, 0.5, sel.weight >= 0));
  list = best(list, (c) => (c.typeface === sel.typeface ? 0 : 1));
  list = best(list, (c) => (c.kind === 'soft' ? 0 : 1));
  return list.reduce((a, c) => (c.id < a.id ? c : a));
}

/**
 * Cost of a difference when one direction is preferred: any value on the preferred side beats
 * every value on the other side, and closer beats farther on each side.
 * @param {number} d Candidate value minus requested value.
 * @param {number} step Tolerance (differences below it are a match).
 * @param {boolean} preferGreater True if greater values are preferred.
 * @returns {number} Cost (0 = match).
 */
function directed(d, step, preferGreater) {
  const q = quant(Math.abs(d), step);
  if (q === 0) return 0;
  return (d > 0) === preferGreater ? q : 1e6 + q;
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
