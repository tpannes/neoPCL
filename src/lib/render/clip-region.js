/**
 * Clip regions for the rasterizer (research X6): an intersection of path areas, each filled with
 * the non-zero or even-odd rule and taken as its interior or its exterior (PCL XL SetClipReplace,
 * SetClipIntersect; XL20 §6.3). The rasterizer asks for the spans of a device scan line inside
 * the region and keeps only those parts of a mark. A clip region is immutable and shared by all
 * marks drawn with it, so its edge lists and scan line spans are computed once.
 */

/** Scan line spans kept per region. */
const MAX_CACHE = 4096;

/**
 * @typedef {object} ClipPart
 * @property {Float64Array[]|number[][]} [polys] Polygons in device dots.
 * @property {'nonzero'|'evenodd'} [rule] Fill rule.
 * @property {{rect: number[], parts: ClipPart[]|null}} [clip] Instead of polygons: a whole clip
 *   region (its rectangle and parts), for a path copied from the clip (SetPathToClip) and set
 *   as a clip again.
 * @property {boolean} exterior Keep the outside instead of the inside.
 */

/**
 * An intersection of clip parts.
 */
export class ClipRegion {
  /**
   * @param {ClipPart[]} parts Parts (all must contain a point for it to be inside).
   */
  constructor(parts) {
    this.parts = parts.map((p) => (p.clip
      ? { ...p, nested: p.clip.parts?.length ? new ClipRegion(p.clip.parts) : null }
      : { ...p, edges: edges(p.polys) }));
    /** @type {Map<number, Float64Array>} */
    this.cache = new Map();
  }

  /**
   * Spans of a device scan line inside the region.
   * @param {number} y Device y of the scan line.
   * @returns {Float64Array} Sorted pairs [x0, x1, x0, x1, …].
   */
  spansAt(y) {
    const key = Math.round(y * 64);
    let s = this.cache.get(key);
    if (s) return s;
    let cur = null;
    for (const p of this.parts) {
      let sp = p.clip ? nestedSpans(p, y) : partSpans(p, y);
      if (p.exterior) sp = complement(sp);
      cur = cur ? intersect(cur, sp) : sp;
      if (!cur.length) break;
    }
    s = Float64Array.from(cur ?? [-Infinity, Infinity]);
    if (this.cache.size >= MAX_CACHE) this.cache.clear();
    this.cache.set(key, s);
    return s;
  }

  /**
   * Bounding box of the region's interior parts (exterior parts do not bound it).
   * @returns {number[]} [x0, y0, x1, y1] (infinite if unbounded).
   */
  bounds() {
    let b = [-Infinity, -Infinity, Infinity, Infinity];
    for (const p of this.parts) {
      if (p.exterior) continue;
      if (p.clip) {
        const r = p.clip.rect;
        b = [Math.max(b[0], r[0]), Math.max(b[1], r[1]), Math.min(b[2], r[2]), Math.min(b[3], r[3])];
        continue;
      }
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const poly of p.polys) {
        for (let i = 0; i < poly.length; i += 2) {
          x0 = Math.min(x0, poly[i]);
          x1 = Math.max(x1, poly[i]);
          y0 = Math.min(y0, poly[i + 1]);
          y1 = Math.max(y1, poly[i + 1]);
        }
      }
      b = [Math.max(b[0], x0), Math.max(b[1], y0), Math.min(b[2], x1), Math.min(b[3], y1)];
    }
    return b;
  }

  /**
   * True if a device point is inside the region (hit tests).
   * @param {number} x X.
   * @param {number} y Y.
   * @returns {boolean} Result.
   */
  contains(x, y) {
    const s = this.spansAt(y);
    for (let i = 0; i < s.length; i += 2) if (x >= s[i] && x < s[i + 1]) return true;
    return false;
  }
}

/**
 * Non-horizontal edges of polygons: [yTop, yBottom, xAtTop, dx/dy, winding] each.
 * @param {ArrayLike<number>[]} polys Polygons.
 * @returns {Float64Array} Edges, 5 numbers each.
 */
function edges(polys) {
  const list = [];
  for (const p of polys) {
    const n = p.length;
    for (let i = 0; i < n; i += 2) {
      const j = (i + 2) % n;
      const x0 = p[i];
      const y0 = p[i + 1];
      const x1 = p[j];
      const y1 = p[j + 1];
      if (y0 === y1) continue;
      if (y0 < y1) list.push(y0, y1, x0, (x1 - x0) / (y1 - y0), 1);
      else list.push(y1, y0, x1, (x0 - x1) / (y0 - y1), -1);
    }
  }
  return Float64Array.from(list);
}

/**
 * Spans of one part on a scan line.
 * @param {{edges: Float64Array, rule: string}} p Part.
 * @param {number} y Scan line.
 * @returns {number[]} Pairs.
 */
function partSpans(p, y) {
  const e = p.edges;
  const xs = [];
  for (let o = 0; o < e.length; o += 5) {
    if (e[o] <= y && e[o + 1] > y) xs.push([e[o + 2] + (y - e[o]) * e[o + 3], e[o + 4]]);
  }
  xs.sort((a, b) => a[0] - b[0]);
  const out = [];
  let wind = 0;
  const evenOdd = p.rule === 'evenodd';
  for (let q = 0; q < xs.length; q++) {
    const before = wind;
    wind += evenOdd ? 1 : xs[q][1];
    const inside = evenOdd ? (before & 1) === 1 : before !== 0;
    if (inside && q > 0) {
      const a = xs[q - 1][0];
      const b = xs[q][0];
      if (out.length && out[out.length - 1] >= a) out[out.length - 1] = Math.max(out[out.length - 1], b);
      else if (b > a) out.push(a, b);
    }
  }
  return out;
}

/**
 * Spans of a part that is a whole clip region: its rectangle and its own parts.
 * @param {{clip: {rect: number[]}, nested: ClipRegion|null}} p Part.
 * @param {number} y Scan line.
 * @returns {number[]} Pairs.
 */
function nestedSpans(p, y) {
  const r = p.clip.rect;
  if (y < r[1] || y >= r[3] || r[2] <= r[0]) return [];
  const box = [r[0], r[2]];
  return p.nested ? intersect(box, Array.from(p.nested.spansAt(y))) : box;
}

/**
 * Complement of spans on the whole line.
 * @param {number[]} s Sorted pairs.
 * @returns {number[]} Pairs.
 */
function complement(s) {
  const out = [];
  let x = -Infinity;
  for (let i = 0; i < s.length; i += 2) {
    if (s[i] > x) out.push(x, s[i]);
    x = s[i + 1];
  }
  out.push(x, Infinity);
  return out;
}

/**
 * Intersection of two sorted span lists.
 * @param {ArrayLike<number>} a Pairs.
 * @param {ArrayLike<number>} b Pairs.
 * @returns {number[]} Pairs.
 */
function intersect(a, b) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i], b[j]);
    const hi = Math.min(a[i + 1], b[j + 1]);
    if (hi > lo) out.push(lo, hi);
    if (a[i + 1] < b[j + 1]) i += 2;
    else j += 2;
  }
  return out;
}

/**
 * Wraps a rasterizer depositor so that only the parts of rectangles inside a clip region are
 * deposited. Rectangles are cut into strips at the given device height and every strip is
 * intersected with the region's spans at its middle.
 * @param {ClipRegion} region Region.
 * @param {number} step Device height of one strip.
 * @param {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void} deposit
 *   Depositor.
 * @returns {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void}
 *   Clipped depositor.
 */
export function clipDepositor(region, step, deposit) {
  return (x0, y0, x1, y1, r, g, b) => {
    let ya = y0;
    while (ya < y1) {
      let yb = Math.min(y1, (Math.floor(ya / step) + 1) * step);
      // rounding can put ya on a strip boundary that floor() sees as the previous strip
      if (yb <= ya) yb = Math.min(y1, ya + step);
      const s = region.spansAt((ya + yb) / 2);
      for (let i = 0; i < s.length; i += 2) {
        const xa = Math.max(x0, s[i]);
        const xb = Math.min(x1, s[i + 1]);
        if (xb > xa) deposit(xa, ya, xb, yb, r, g, b);
      }
      ya = yb;
    }
  };
}
