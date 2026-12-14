/**
 * Text search over page texts (FR-070): a query word matches every word of the page that
 * contains it, ignoring case and accents (normalize.js). Every occurrence is a hit with the boxes
 * of its characters, so the viewer can highlight it and step from occurrence to occurrence.
 */

import { tokenize, locateParts, isCjk } from './normalize.js';

/**
 * @typedef {object} SearchHit
 * @property {number} page Page number.
 * @property {number} runIndex Run of the first character.
 * @property {number} start Offset in the page text.
 * @property {number} end End offset in the page text.
 * @property {number[]} bounds Bounding box in device dots: [x, y, width, height].
 * @property {number[][]} rects One box per run the hit spans: [x, y, width, height].
 */

/**
 * The normalized words of a query.
 * @param {string} query Query.
 * @returns {string[]} Words (without duplicates).
 */
export function queryWords(query) {
  return [...new Set(tokenize(query).map((t) => t.word))];
}

/**
 * Finds the occurrences of the query words in one page text.
 * @param {number} page Page number.
 * @param {{text: string, runs: import('./text-runs.js').TextRun[]}} pt Page text.
 * @param {string[]} words Normalized query words.
 * @returns {SearchHit[]} Hits in text order.
 */
export function searchPage(page, pt, words) {
  if (!words.length || !pt.text) return [];
  const ranges = [];
  for (const tok of tokenize(pt.text)) {
    words.forEach((w, wi) => {
      if (!tok.word.includes(w)) return;
      for (const r of locateParts(pt.text.slice(tok.start, tok.end), w)) ranges.push([tok.start + r.start, tok.start + r.end, wi]);
    });
  }
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  // a longer CJK query is several bigrams: their overlapping occurrences are one hit
  const cjk = words.map(isCjk);
  const phrase = cjk.filter(Boolean).length > 1;
  const found = [];
  let last = null;
  for (const [start, end, wi] of ranges) {
    if (last && start === last[0] && end === last[1]) continue;
    if (last && start < last[1] && phrase && cjk[wi] && cjk[last[2]]) {
      last[1] = Math.max(end, last[1]);
      last[2] = wi;
      continue;
    }
    // an occurrence overlapping one of another query word is left out; overlapping occurrences of
    // the same word (a CJK bigram) are each a hit
    if (last && start < last[1] && wi !== last[2]) continue;
    last = [start, end, wi];
    found.push(last);
  }
  return found.map(([start, end]) => toHit(page, pt.runs, start, end)).filter(Boolean);
}

/**
 * Builds a hit from a text range.
 * @param {number} page Page number.
 * @param {import('./text-runs.js').TextRun[]} runs Runs.
 * @param {number} start Start offset.
 * @param {number} end End offset.
 * @returns {SearchHit|null} Hit.
 */
function toHit(page, runs, start, end) {
  const rects = [];
  let runIndex = -1;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    const a = Math.max(start, r.start);
    const b = Math.min(end, r.start + r.text.length);
    if (a >= b) continue;
    if (runIndex < 0) runIndex = i;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (let k = a - r.start; k < b - r.start; k++) {
      const bx = r.boxes[k];
      x0 = Math.min(x0, bx[0]); y0 = Math.min(y0, bx[1]); x1 = Math.max(x1, bx[2]); y1 = Math.max(y1, bx[3]);
    }
    rects.push([x0, y0, x1 - x0, y1 - y0]);
  }
  if (!rects.length) return null;
  const x0 = Math.min(...rects.map((q) => q[0]));
  const y0 = Math.min(...rects.map((q) => q[1]));
  const x1 = Math.max(...rects.map((q) => q[0] + q[2]));
  const y1 = Math.max(...rects.map((q) => q[1] + q[3]));
  return { page, runIndex, start, end, bounds: [x0, y0, x1 - x0, y1 - y0], rects };
}
