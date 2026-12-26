/**
 * Page comparison: draws a page of two jobs at the same resolution and finds where they differ.
 *
 * Both pages are laid on a common frame (the larger width and height), top left on top left, the
 * rest of the frame white. A pixel differs when one of its channels differs by more than a small
 * tolerance. Pages are drawn the same way every time, so equal content gives equal pixels and the
 * tolerance only absorbs rounding.
 *
 * The result names the changed area as boxes (fractions of the frame, so they fit any zoom) and
 * can draw an overlay: both pages in light gray, what only the left one prints in red, what only
 * the right one prints in green, and what both print in other colors in orange.
 *
 * Areas can be left out (a print date, a page counter): what differs there is not counted. With
 * `details`, the page texts are compared word by word as well (text-compare.js), and the page
 * settings (paper, tray, duplex side, copies); with the text basis a page counts as changed only
 * when its words or settings differ, so a line moved by some millimetres is no change.
 */

import { compareTexts, comparePageFacts } from './text-compare.js';

/** Resolution of the comparison when none is given: fine enough for a changed digit. */
export const COMPARE_DPI = 100;
/** Largest channel difference that still counts as equal. */
const TOLERANCE = 8;
/** Boxes returned at most; the rest of the changes are merged into the last ones. */
const MAX_BOXES = 300;
/** Overlay colors: ink only on the left, only on the right, and changed ink. */
const ONLY_LEFT = [218, 38, 38];
const ONLY_RIGHT = [22, 150, 70];
const CHANGED = [232, 140, 0];

/**
 * Compares two drawn pages.
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}|null} a Left page (RGBA),
 *   or null when the left job has no such page (white).
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}|null} b Right page, or null.
 * @param {{overlay?: boolean, ignore?: {x: number, y: number, w: number, h: number}[]}} [o]
 *   overlay: also draw the overlay image; ignore: areas left out (fractions of the frame).
 * @returns {{width: number, height: number, changed: number, total: number,
 *   boxes: {x: number, y: number, w: number, h: number}[], overlay?: Uint8ClampedArray}} Frame
 *   size, changed pixels, all pixels, changed areas (fractions of the frame) and the overlay.
 */
export function diffImages(a, b, o = {}) {
  const width = Math.max(a?.width ?? 0, b?.width ?? 0, 1);
  const height = Math.max(a?.height ?? 0, b?.height ?? 0, 1);
  const block = Math.max(4, Math.round(Math.max(width, height) / 120));
  const bw = Math.ceil(width / block);
  const bh = Math.ceil(height / block);
  const blocks = new Uint8Array(bw * bh);
  const overlay = o.overlay ? new Uint8ClampedArray(width * height * 4) : null;
  const skip = ignoreMask(o.ignore, width, height);
  let changed = 0;
  for (let y = 0; y < height; y++) {
    const ia = a && y < a.height ? y * a.width * 4 : -1;
    const ib = b && y < b.height ? y * b.width * 4 : -1;
    for (let x = 0; x < width; x++) {
      const pa = ia >= 0 && x < a.width ? ia + x * 4 : -1;
      const pb = ib >= 0 && x < b.width ? ib + x * 4 : -1;
      const ra = pa >= 0 ? a.pixels[pa] : 255;
      const ga = pa >= 0 ? a.pixels[pa + 1] : 255;
      const ba = pa >= 0 ? a.pixels[pa + 2] : 255;
      const rb = pb >= 0 ? b.pixels[pb] : 255;
      const gb = pb >= 0 ? b.pixels[pb + 1] : 255;
      const bb = pb >= 0 ? b.pixels[pb + 2] : 255;
      const differs = !(skip && skip[y * width + x]) && (Math.abs(ra - rb) > TOLERANCE || Math.abs(ga - gb) > TOLERANCE || Math.abs(ba - bb) > TOLERANCE);
      if (differs) {
        changed++;
        blocks[Math.floor(y / block) * bw + Math.floor(x / block)] = 1;
      }
      if (!overlay) continue;
      const q = (y * width + x) * 4;
      const inkA = 255 - (ra * 0.3 + ga * 0.59 + ba * 0.11);
      const inkB = 255 - (rb * 0.3 + gb * 0.59 + bb * 0.11);
      if (differs) {
        const c = inkA > inkB + 24 ? ONLY_LEFT : inkB > inkA + 24 ? ONLY_RIGHT : CHANGED;
        // the stronger ink of the two decides how strong the color is
        const k = Math.max(0.35, Math.max(inkA, inkB) / 255);
        overlay[q] = 255 - (255 - c[0]) * k;
        overlay[q + 1] = 255 - (255 - c[1]) * k;
        overlay[q + 2] = 255 - (255 - c[2]) * k;
      } else {
        // what both print, faded so the changes stand out
        const v = 255 - Math.max(inkA, inkB) * 0.3;
        overlay[q] = overlay[q + 1] = overlay[q + 2] = v;
      }
      overlay[q + 3] = 255;
    }
  }
  const boxes = changedBoxes(blocks, bw, bh).map((r) => ({
    x: (r.x0 * block) / width,
    y: (r.y0 * block) / height,
    w: (Math.min(width, (r.x1 + 1) * block) - r.x0 * block) / width,
    h: (Math.min(height, (r.y1 + 1) * block) - r.y0 * block) / height,
  }));
  const out = { width, height, changed, total: width * height, boxes };
  if (overlay) out.overlay = overlay;
  return out;
}

/**
 * The pixels of the areas left out.
 * @param {{x: number, y: number, w: number, h: number}[]|undefined} areas Areas (fractions).
 * @param {number} width Frame width in pixels.
 * @param {number} height Frame height in pixels.
 * @returns {Uint8Array|null} 1 for a pixel left out, or null if there are no areas.
 */
export function ignoreMask(areas, width, height) {
  if (!areas?.length) return null;
  const mask = new Uint8Array(width * height);
  for (const r of areas) {
    const x0 = Math.max(0, Math.floor(r.x * width));
    const y0 = Math.max(0, Math.floor(r.y * height));
    const x1 = Math.min(width, Math.ceil((r.x + r.w) * width));
    const y1 = Math.min(height, Math.ceil((r.y + r.h) * height));
    for (let y = y0; y < y1; y++) mask.fill(1, y * width + x0, y * width + x1);
  }
  return mask;
}

/**
 * Joins changed blocks that touch (also across a corner, or one empty block apart) into boxes.
 * @param {Uint8Array} blocks 1 for a changed block.
 * @param {number} bw Blocks per row.
 * @param {number} bh Rows of blocks.
 * @returns {{x0: number, y0: number, x1: number, y1: number}[]} Boxes in blocks, top to bottom.
 */
function changedBoxes(blocks, bw, bh) {
  const seen = new Uint8Array(blocks.length);
  const boxes = [];
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i] || seen[i]) continue;
    const box = { x0: bw, y0: bh, x1: -1, y1: -1 };
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % bw;
      const y = Math.floor(j / bw);
      box.x0 = Math.min(box.x0, x);
      box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y);
      box.y1 = Math.max(box.y1, y);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue;
          const k = ny * bw + nx;
          if (blocks[k] && !seen[k]) {
            seen[k] = 1;
            stack.push(k);
          }
        }
      }
    }
    boxes.push(box);
  }
  boxes.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
  while (boxes.length > MAX_BOXES) {
    const last = boxes.pop();
    const prev = boxes.at(-1);
    prev.x0 = Math.min(prev.x0, last.x0);
    prev.y0 = Math.min(prev.y0, last.y0);
    prev.x1 = Math.max(prev.x1, last.x1);
    prev.y1 = Math.max(prev.y1, last.y1);
  }
  return boxes;
}

/**
 * Compares a page of one job with a page of another (or the same) job.
 * @param {{job: import('../job.js').Job, page: number}|null} left Left page, or null if the left
 *   job has no such page.
 * @param {{job: import('../job.js').Job, page: number}|null} right Right page, or null.
 * @param {{dpi?: number, scale?: number, images?: boolean|'sides'|'overlay', details?: boolean,
 *   basis?: 'pixels'|'text', ignore?: {x: number, y: number, w: number, h: number}[]}} [o]
 *   Resolution (dpi, or output pixels per device dot; default COMPARE_DPI), whether to return the
 *   drawn pages and the overlay (or only one of the two), whether to compare texts and page settings too (always with the
 *   text basis), what counts as a change (default the pixels), and the areas left out.
 * @returns {Promise<{width: number, height: number, changed: number, total: number,
 *   boxes: {x: number, y: number, w: number, h: number}[], text?: object[], facts?: object[],
 *   left?: {width: number, height: number, pixels: Uint8ClampedArray}|null,
 *   right?: {width: number, height: number, pixels: Uint8ClampedArray}|null,
 *   overlay?: {width: number, height: number, pixels: Uint8ClampedArray}}>} The comparison (see
 *   diffImages); with details, the text changes (compareTexts) and the differing page settings
 *   (comparePageFacts); with the text basis, `changed` counts those and `boxes` is empty; with
 *   images, the two pages as drawn and the overlay.
 */
export async function comparePages(left, right, o = {}) {
  const textBasis = o.basis === 'text';
  // the text basis needs no drawing unless the pages are shown
  const draw = !textBasis || o.images;
  let res = { width: 0, height: 0, changed: 0, total: 0, boxes: [] };
  let a = null;
  let b = null;
  let d = null;
  if (draw) {
    const opts = o.scale ? { scale: o.scale } : { dpi: o.dpi ?? COMPARE_DPI };
    a = left ? await left.job.renderPage(left.page, opts) : null;
    b = right ? await right.job.renderPage(right.page, opts) : null;
    d = diffImages(a, b, { overlay: Boolean(o.images) && o.images !== 'sides', ignore: o.ignore });
    res = { width: d.width, height: d.height, changed: d.changed, total: d.total, boxes: d.boxes };
  }
  if (o.details || textBasis) {
    const info = (side) => side?.job.page(side.page);
    const ia = info(left);
    const ib = info(right);
    const frame = { w: Math.max(ia?.widthDots ?? 0, ib?.widthDots ?? 0, 1), h: Math.max(ia?.heightDots ?? 0, ib?.heightDots ?? 0, 1) };
    const text = async (side) => (side ? side.job.pageText(side.page) : null);
    res.text = compareTexts(await text(left), await text(right), { frame, ignore: o.ignore });
    res.facts = comparePageFacts(left ? left.job.pageDetails(left.page) : null, right ? right.job.pageDetails(right.page) : null);
    if (textBasis) {
      res.changed = res.text.length + res.facts.length;
      res.boxes = [];
    }
  }
  if (o.images && o.images !== 'overlay') {
    const strip = (img) => (img ? { width: img.width, height: img.height, pixels: img.pixels } : null);
    res.left = strip(a);
    res.right = strip(b);
  }
  if (o.images && o.images !== 'sides') {
    res.overlay = { width: d.width, height: d.height, pixels: d.overlay };
  }
  return res;
}
