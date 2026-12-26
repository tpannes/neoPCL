/**
 * Page matching: decides which page of the left job belongs to which page of the right one, so
 * that a page added to or removed from one job does not make all later pages differ.
 *
 * Every page gets a signature: its words, or for a page without text (a raster job) the ink in
 * a coarse grid. The page lists are aligned in order (pages never cross) so that the sum of the
 * similarities is largest. Pages without a counterpart between two matches are paired one by one
 * as far as they go (a page whose text changed completely); the rest is in one job only.
 *
 * Areas left out of the comparison (a header with a running number) do not count here either.
 */

import { ignoreMask } from './page-compare.js';
import { pageWords, insideAreas } from './text-compare.js';

/** Similarity from which two pages can be the same page, in thousandths. */
const MIN_SIMILAR = 400;
/** Extra room beside the diagonal of the alignment: pages may shift by this much and back. */
const BAND = 64;
/** Cells of the alignment table at most; beyond, pages are paired in order. */
const MAX_CELLS = 2e6;
/** Resolution and block size (pixels) of the ink grid of pages without text. */
const INK_DPI = 10;
const INK_BLOCK = 4;

/**
 * Signatures by page text (the job makes a new text object when the text changes), each with a
 * key of what else it depends on.
 */
const cache = new WeakMap();

/**
 * @typedef {{words: string[]}|{ink: Uint8Array, columns: number}} PageSignature
 *   The sorted words of a page, or the mean ink per block (0-255), row by row.
 */

/**
 * Mean ink per block of a drawn page.
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}} img Page (RGBA).
 * @param {{x: number, y: number, w: number, h: number}[]} ignore Areas left out.
 * @returns {{ink: Uint8Array, columns: number}} Signature.
 */
function inkGrid(img, ignore) {
  const skip = ignoreMask(ignore, img.width, img.height);
  const columns = Math.ceil(img.width / INK_BLOCK);
  const rows = Math.ceil(img.height / INK_BLOCK);
  const sum = new Float64Array(columns * rows);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (skip?.[y * img.width + x]) continue;
      const p = (y * img.width + x) * 4;
      sum[Math.floor(y / INK_BLOCK) * columns + Math.floor(x / INK_BLOCK)] += 255 - (img.pixels[p] * 0.3 + img.pixels[p + 1] * 0.59 + img.pixels[p + 2] * 0.11);
    }
  }
  return { ink: Uint8Array.from(sum, (v) => Math.round(v / (INK_BLOCK * INK_BLOCK))), columns };
}

/**
 * The signature of a page (kept until the page text, the areas left out or the hiding of the test
 * print change).
 * @param {import('../job.js').Job} job Job.
 * @param {number} n Page number.
 * @param {{ignore?: {x: number, y: number, w: number, h: number}[]}} [o] Areas left out
 *   (fractions of the page).
 * @returns {Promise<PageSignature>} Signature.
 */
export async function pageSignature(job, n, o = {}) {
  const pt = await job.pageText(n);
  const ignore = o.ignore ?? [];
  const key = JSON.stringify([job.hideTestPrint === true, ignore]);
  const known = cache.get(pt);
  if (known?.key === key) return known.signature;
  let words = pt.text.match(/\S+/gu) ?? [];
  if (words.length && ignore.length) {
    const page = job.page(n);
    const frame = { w: page.widthDots, h: page.heightDots };
    words = pageWords(pt).filter((x) => !insideAreas(x.box, ignore, frame)).map((x) => x.text);
  }
  const signature = words.length ? { words: words.sort() } : inkGrid(await job.renderPage(n, { dpi: INK_DPI, quick: true }), ignore);
  cache.set(pt, { key, signature });
  return signature;
}

/**
 * How similar two pages are.
 * @param {PageSignature} a Left page.
 * @param {PageSignature} b Right page.
 * @returns {number} 0 (nothing in common) to 1000 (same words, or same ink).
 */
export function similarity(a, b) {
  if (a.words && b.words) {
    let common = 0;
    for (let i = 0, j = 0; i < a.words.length && j < b.words.length;) {
      if (a.words[i] === b.words[j]) {
        common++;
        i++;
        j++;
      } else if (a.words[i] < b.words[j]) i++;
      else j++;
    }
    const all = a.words.length + b.words.length;
    return all ? Math.round((2000 * common) / all) : 1000;
  }
  if (!a.ink || !b.ink || a.columns !== b.columns || a.ink.length !== b.ink.length) return 0;
  let differ = 0;
  let all = 0;
  for (let i = 0; i < a.ink.length; i++) {
    differ += Math.abs(a.ink[i] - b.ink[i]);
    all += Math.max(a.ink[i], b.ink[i]);
  }
  return all ? Math.round(1000 * (1 - differ / all)) : 1000;
}

/**
 * Matches the pages of two jobs by their signatures.
 * @param {PageSignature[]} a Pages of the left job.
 * @param {PageSignature[]} b Pages of the right job.
 * @returns {{left: number, right: number}[]} Page pairs in order; page number 0: the page is
 *   only in the other job. Swapped jobs give the same pairs the other way round.
 */
export function matchPages(a, b) {
  // the shorter list gives the rows of the table, which keeps it small
  if (a.length > b.length) return matchPages(b, a).map(({ left, right }) => ({ left: right, right: left }));
  const pairs = [];
  let i = 0;
  let j = 0;
  /**
   * Adds the pages up to a match: one by one as far as they go, then those of one job only.
   * @param {number} endA Index of the next matched page on the left.
   * @param {number} endB Index of the next matched page on the right.
   * @returns {void}
   */
  const fill = (endA, endB) => {
    while (i < endA || j < endB) pairs.push({ left: i < endA ? ++i : 0, right: j < endB ? ++j : 0 });
  };
  const n = a.length;
  const m = b.length;
  // offsets j - i that can be reached: from the first pages to the last ones, with some room
  const low = -BAND;
  const high = m - n + BAND;
  // columns of a row: those of the band that exist
  const w = Math.min(high - low, m) + 1;
  if (n && (n + 1) * w <= MAX_CELLS) {
    // best sums of similarities of the page tails; -1: outside the band
    const best = new Int32Array((n + 1) * w).fill(-1);
    const similar = new Int16Array((n + 1) * w);
    const at = (p, q) => (q - p < low || q - p > high || q > m ? -1 : p * w + q - Math.max(0, p + low));
    const get = (p, q) => {
      const k = at(p, q);
      return k < 0 ? -1 : best[k];
    };
    for (let p = n; p >= 0; p--) {
      for (let q = Math.min(m, p + high); q >= Math.max(0, p + low); q--) {
        const k = at(p, q);
        let v = p === n || q === m ? 0 : Math.max(get(p + 1, q), get(p, q + 1));
        if (p < n && q < m) {
          const s = similarity(a[p], b[q]);
          similar[k] = s;
          if (s >= MIN_SIMILAR) v = Math.max(v, s + get(p + 1, q + 1));
        }
        best[k] = v;
      }
    }
    for (let p = 0, q = 0; p < n && q < m;) {
      const k = at(p, q);
      // equal sums (pages that look the same): pair now, the surplus page comes last
      if (similar[k] >= MIN_SIMILAR && best[k] === similar[k] + get(p + 1, q + 1)) {
        fill(p, q);
        pairs.push({ left: ++i, right: ++j });
        p++;
        q++;
      } else if (get(p + 1, q) >= get(p, q + 1)) p++;
      else q++;
    }
  }
  fill(n, m);
  return pairs;
}
