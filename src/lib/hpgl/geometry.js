/**
 * Geometry for HP-GL/2 drawing (TRM chapters 20–22): arcs and Bézier curves as point lists, line
 * types (dashes) and the outline of a stroked line with its ends and joins. Strokes become
 * filled polygons that the rasterizer fills with the non-zero rule; every polygon is given the
 * same winding direction so that overlapping pieces add up instead of cancelling.
 *
 * Points are flat arrays [x0, y0, x1, y1, …] in device dots (y down).
 */

/**
 * Signed area of a polygon (positive for one winding direction).
 * @param {number[]} p Points.
 * @returns {number} Twice the signed area.
 */
function area2(p) {
  let a = 0;
  const n = p.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return a;
}

/**
 * Returns the polygon with a positive winding (reversed if needed).
 * @param {number[]} p Points.
 * @returns {number[]} Points.
 */
function positive(p) {
  if (area2(p) >= 0) return p;
  const r = [];
  for (let i = p.length - 2; i >= 0; i -= 2) r.push(p[i], p[i + 1]);
  return r;
}

/**
 * A circle as a polygon.
 * @param {number} cx Centre x.
 * @param {number} cy Centre y.
 * @param {number} r Radius.
 * @returns {number[]} Points.
 */
export function circlePolygon(cx, cy, r) {
  const n = Math.max(8, Math.min(180, Math.ceil(r * 0.8)));
  const p = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    p.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  return p;
}

/**
 * Points of an arc (TRM 20-5): from the start angle through the sweep, one chord per chord
 * angle. Angles in degrees; the coordinate system is the caller's.
 * @param {number} cx Centre x.
 * @param {number} cy Centre y.
 * @param {number} r Radius.
 * @param {number} start Start angle.
 * @param {number} sweep Sweep (positive = counter-clockwise in a y-up system).
 * @param {number} chord Chord angle (TRM: 0.5° to 180°, default 5°).
 * @returns {number[]} Points including both ends.
 */
export function arcPoints(cx, cy, r, start, sweep, chord) {
  const c = Math.max(0.5, Math.min(180, Math.abs(chord) || 5));
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / c));
  const p = [];
  for (let i = 0; i <= n; i++) {
    const a = ((start + (sweep * i) / n) * Math.PI) / 180;
    p.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  return p;
}

/**
 * Points of a cubic Bézier curve (TRM 20-8), without the start point.
 * @param {number[]} c Control points: x0, y0, x1, y1, x2, y2, x3, y3.
 * @param {number} steps Number of segments.
 * @returns {number[]} Points after the start point.
 */
export function bezierPoints(c, steps) {
  const p = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const d = 3 * u * t * t;
    const e = t * t * t;
    p.push(a * c[0] + b * c[2] + d * c[4] + e * c[6], a * c[1] + b * c[3] + d * c[5] + e * c[7]);
  }
  return p;
}

/**
 * Cuts a polyline into dashes (TRM 22-22, line types).
 * @param {number[]} pts Polyline points.
 * @param {number[]} pattern Lengths of the pattern pieces, alternating drawn and gap, starting
 *   with a drawn piece (a drawn piece of length 0 is a dot).
 * @param {{pos: number}} phase Position in the pattern (kept across polylines of one pen-down
 *   sequence; updated).
 * @returns {number[][]} Drawn pieces as polylines.
 */
export function dashPolyline(pts, pattern, phase) {
  const total = pattern.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return [pts];
  // a line of length 0 is a dot with every line type (TRM 22-24)
  if (pts.every((v, i) => v === pts[i & 1])) return [pts.slice(0, 4)];
  const out = [];
  let cur = null;
  // piece index and the distance left in it
  let pos = ((phase.pos % total) + total) % total;
  let k = 0;
  while (pos >= pattern[k] && pattern[k] > 0 || (pattern[k] === 0 && pos > 0)) {
    pos -= pattern[k];
    k = (k + 1) % pattern.length;
    if (pos <= 0) break;
  }
  let left = pattern[k] - pos;
  const startPiece = (x, y) => {
    if (k % 2 === 0) {
      cur = [x, y];
      if (pattern[k] === 0) {
        out.push([x, y, x, y]);
        cur = null;
      }
    }
  };
  if (k % 2 === 0 && pattern[k] > 0) cur = [pts[0], pts[1]];
  else if (k % 2 === 0 && left === 0) out.push([pts[0], pts[1], pts[0], pts[1]]);
  for (let i = 2; i < pts.length; i += 2) {
    let x0 = pts[i - 2];
    let y0 = pts[i - 1];
    const x1 = pts[i];
    const y1 = pts[i + 1];
    let seg = Math.hypot(x1 - x0, y1 - y0);
    if (seg === 0) continue;
    const ux = (x1 - x0) / seg;
    const uy = (y1 - y0) / seg;
    while (seg > 0) {
      if (left > seg) {
        left -= seg;
        phase.pos += seg;
        if (cur) cur.push(x1, y1);
        seg = 0;
      } else {
        x0 += ux * left;
        y0 += uy * left;
        seg -= left;
        phase.pos += left;
        if (cur) {
          cur.push(x0, y0);
          out.push(cur);
          cur = null;
        }
        k = (k + 1) % pattern.length;
        left = pattern[k];
        startPiece(x0, y0);
        // pieces of length 0 that follow each other
        let guard = 0;
        while (left === 0 && guard++ < pattern.length) {
          k = (k + 1) % pattern.length;
          left = pattern[k];
          startPiece(x0, y0);
        }
      }
    }
  }
  if (cur && cur.length >= 4) out.push(cur);
  return out;
}

/**
 * Outline of a stroked polyline (TRM 22-15, line attributes): one polygon per segment plus the
 * line ends and joins.
 * @param {number[]} pts Points (device dots).
 * @param {number} w Line width (device dots).
 * @param {{cap: number, join: number, miter: number}} la Line ends 1 butt, 2 square,
 *   3 triangular, 4 round; joins 1 mitered, 2 mitered/beveled, 3 triangular, 4 round,
 *   5 beveled, 6 none; miter limit.
 * @param {boolean} closed The polyline is closed (no ends, a join at the start).
 * @returns {number[][]} Polygons, all with positive winding.
 */
export function strokePolyline(pts, w, la, closed) {
  // drop repeated points
  const p = [pts[0], pts[1]];
  for (let i = 2; i < pts.length; i += 2) {
    const lx = p[p.length - 2];
    const ly = p[p.length - 1];
    if (Math.abs(pts[i] - lx) > 1e-9 || Math.abs(pts[i + 1] - ly) > 1e-9) p.push(pts[i], pts[i + 1]);
  }
  if (closed && p.length > 4 && Math.abs(p[0] - p[p.length - 2]) < 1e-6 && Math.abs(p[1] - p[p.length - 1]) < 1e-6) p.length -= 2;
  const hw = w / 2;
  const out = [];
  const n = p.length / 2;
  if (n === 1) {
    // a dot: drawn with the line end shape
    if (la.cap === 4) out.push(circlePolygon(p[0], p[1], hw));
    else out.push([p[0] - hw, p[1] - hw, p[0] + hw, p[1] - hw, p[0] + hw, p[1] + hw, p[0] - hw, p[1] + hw]);
    return out.map(positive);
  }
  const segs = closed ? n : n - 1;
  if (la.join === 6 && segs > 1) {
    // without a join the ends of the lines overlap, in the shape of the line ends (TRM 22-18)
    for (let s = 0; s < segs; s++) {
      const j = ((s + 1) % n) * 2;
      out.push(...strokePolyline([p[2 * s], p[2 * s + 1], p[j], p[j + 1]], w, la, false));
    }
    return out;
  }
  for (let s = 0; s < segs; s++) {
    const i = s * 2;
    const j = ((s + 1) % n) * 2;
    let x0 = p[i];
    let y0 = p[i + 1];
    let x1 = p[j];
    let y1 = p[j + 1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / len;
    const uy = (y1 - y0) / len;
    if (!closed && la.cap === 2) {
      if (s === 0) { x0 -= ux * hw; y0 -= uy * hw; }
      if (s === segs - 1) { x1 += ux * hw; y1 += uy * hw; }
    }
    const nx = -uy * hw;
    const ny = ux * hw;
    out.push([x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny]);
  }
  if (!closed) {
    for (const [ix, dir] of [[0, 1], [(n - 1) * 2, -1]]) {
      const x = p[ix];
      const y = p[ix + 1];
      if (la.cap === 4) out.push(circlePolygon(x, y, hw));
      else if (la.cap === 3) {
        const ox = p[ix + 2 * dir];
        const oy = p[ix + 2 * dir + 1];
        const len = Math.hypot(x - ox, y - oy);
        const ux = (x - ox) / len;
        const uy = (y - oy) / len;
        out.push([x - uy * hw, y + ux * hw, x + ux * hw, y + uy * hw, x + uy * hw, y - ux * hw]);
      }
    }
  }
  // joins
  if (la.join !== 6) {
    const first = closed ? 0 : 1;
    const last = closed ? n : n - 1;
    for (let v = first; v < last; v++) {
      const b = v * 2;
      const a = ((v - 1 + n) % n) * 2;
      const c = ((v + 1) % n) * 2;
      join(out, p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1], hw, la);
    }
  }
  return out.map(positive);
}

/**
 * Adds the join between two segments at point B.
 * @param {number[][]} out Polygons.
 * @param {number} ax Previous point x.
 * @param {number} ay Previous point y.
 * @param {number} bx Join point x.
 * @param {number} by Join point y.
 * @param {number} cx Next point x.
 * @param {number} cy Next point y.
 * @param {number} hw Half the line width.
 * @param {{join: number, miter: number}} la Line attributes.
 * @returns {void}
 */
function join(out, ax, ay, bx, by, cx, cy, hw, la) {
  if (la.join === 4) {
    out.push(circlePolygon(bx, by, hw));
    return;
  }
  const l1 = Math.hypot(bx - ax, by - ay);
  const l2 = Math.hypot(cx - bx, cy - by);
  if (l1 === 0 || l2 === 0) return;
  const u1x = (bx - ax) / l1;
  const u1y = (by - ay) / l1;
  const u2x = (cx - bx) / l2;
  const u2y = (cy - by) / l2;
  const cross = u1x * u2y - u1y * u2x;
  if (Math.abs(cross) < 1e-9) return;
  // the outer side is opposite to the turn
  const sgn = cross > 0 ? -1 : 1;
  const o1x = -u1y * hw * sgn;
  const o1y = u1x * hw * sgn;
  const o2x = -u2y * hw * sgn;
  const o2y = u2x * hw * sgn;
  const bevel = [bx, by, bx + o1x, by + o1y, bx + o2x, by + o2y];
  if (la.join === 5) {
    out.push(bevel);
    return;
  }
  // miter point: where the two outer edges meet
  const dot = (o1x * o2x + o1y * o2y) / (hw * hw);
  const k = 1 / (1 + dot);
  if (!Number.isFinite(k)) {
    out.push(bevel);
    return;
  }
  const mx = bx + (o1x + o2x) * k;
  const my = by + (o1y + o2y) * k;
  const ratio = Math.hypot(mx - bx, my - by) / hw;
  // beyond the miter limit every pointed join is beveled (TRM 22-19)
  if (ratio > Math.max(1, la.miter)) {
    out.push(bevel);
    return;
  }
  if (la.join === 3) {
    // triangular: halfway to the miter point
    out.push([bx, by, bx + o1x, by + o1y, (bx + o1x + bx + o2x) / 2 + (mx - (bx + (o1x + o2x) / 2)) / 2,
      (by + o1y + by + o2y) / 2 + (my - (by + (o1y + o2y) / 2)) / 2, bx + o2x, by + o2y]);
    return;
  }
  out.push([bx, by, bx + o1x, by + o1y, mx, my, bx + o2x, by + o2y]);
}
