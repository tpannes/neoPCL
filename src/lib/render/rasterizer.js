/**
 * Software rasterizer: draws a page's display list into an RGBA image at a scale of at most one
 * output pixel per device dot (research R6). Larger views are enlarged by the viewer.
 *
 * Print model (IG chapter 16; PCL 5 Color TRM chapter 5): every mark has a source image S (the
 * glyph or rule shape, black where it prints, or the raster image's colors) and a texture T (the
 * current pattern in the foreground color). The resulting color is the raster operation
 * ROP3(D, S, T) applied per color channel with white = all ones (RGB), where D is the color
 * already on the page. Transparency:
 *   - source transparent: white source pixels do not change the page;
 *   - pattern transparent: where the pattern is white and the source black, the page is kept.
 *
 * Scaling down: each mark is split into runs of equal source color; the share of every output
 * pixel a run covers is accumulated, and the pixel becomes the covered share of the result color
 * plus the uncovered share of what was there (box filter). Shading is drawn as an even mix
 * (research R7); cross-hatch and user patterns show their dots when an output pixel spans at
 * most a few device dots, and their average color in smaller views.
 *
 * The share a mark covers does not tell which part of an output pixel it covers: a white area laid
 * exactly over a black one would leave a gray edge, two areas side by side a light seam. Output
 * pixels where a mark meets something that covers a part of the pixel only are therefore drawn
 * again in device dots and reduced as a whole (refine()). So are pixels that a mark filled with
 * the dots of a pattern covers in part or in several colors: its share does not tell which of
 * the pattern's dots it shows.
 *
 * PCL XL additions (feature 002, research X6, X7): any mark may carry a clip `region`
 * (ClipRegion) besides its clip rectangle; `image` marks are images under an arbitrary affine
 * matrix, sampled once per device dot.
 */

import { clipDepositor } from './clip-region.js';

/** Output pixels per accumulation band (limits memory for large marks). */
const BAND_PIXELS = 1 << 22;

/** What is known of an output pixel: one color all over, several colors, or several that a later
 * mark covered in part, so that their mixture is only an estimate. */
const EVEN = 0;
const MIXED = 1;
const ESTIMATED = 2;

/** Side of the squares that are drawn again in device dots. */
const REFINE_DOTS = 256;

/**
 * Rounds a channel value; halves go up also when they come out a little lower.
 * @param {number} v Value.
 * @returns {number} Value for a byte array (which cuts the fraction).
 */
const toByte = (v) => v + 0.501;

/**
 * Applies a ROP3 code to one channel value (Microsoft/HP ternary raster operation numbering:
 * bit (T·4 + S·2 + D) of the code gives the result for those input bits).
 * @param {number} code ROP3 code 0–255.
 * @param {number} s Source byte.
 * @param {number} t Texture byte.
 * @param {number} d Destination byte.
 * @returns {number} Result byte.
 */
export function rop3(code, s, t, d) {
  switch (code) {
    case 252: return t | s;
    case 204: return s;
    case 240: return t;
    case 0: return 0;
    case 255: return 255;
    case 136: return s & d;
    case 238: return s | d;
    case 102: return s ^ d;
    case 90: return t ^ d;
    case 170: return d;
    case 160: return t & d;
    case 250: return t | d;
    case 192: return t & s;
    default: {
      let r = 0;
      const ns = ~s;
      const nt = ~t;
      const nd = ~d;
      if (code & 1) r |= nt & ns & nd;
      if (code & 2) r |= nt & ns & d;
      if (code & 4) r |= nt & s & nd;
      if (code & 8) r |= nt & s & d;
      if (code & 16) r |= t & ns & nd;
      if (code & 32) r |= t & ns & d;
      if (code & 64) r |= t & s & nd;
      if (code & 128) r |= t & s & d;
      return r & 255;
    }
  }
}

/**
 * True if a ROP3 result depends on the texture (the paint operand).
 * @param {number} code ROP3 code.
 * @returns {boolean} Uses T.
 */
export function usesTexture(code) {
  return ((code >> 4) & 0x0f) !== (code & 0x0f);
}

/**
 * True if a ROP3 result does not depend on the destination.
 * @param {number} code ROP3 code.
 * @returns {boolean} Independent of D.
 */
function independentOfD(code) {
  return ((code >> 1) & 0x55) === (code & 0x55);
}

/**
 * Renders a page.
 * @param {object[]} marks Display list (interpreter marks).
 * @param {{width: number, height: number}} page Physical page size in device dots.
 * @param {{scale: number, region?: {x: number, y: number, width: number, height: number},
 *   quick?: boolean}} o Scale (output pixels per device dot, at most 1), an optional region in
 *   output pixels, and whether pixels shared by several marks may stay estimates (thumbnails).
 * @returns {{width: number, height: number, pixels: Uint8ClampedArray}} RGBA image.
 */
export function renderMarks(marks, page, o) {
  const scale = Math.min(1, o.scale);
  const fullW = Math.max(1, Math.round(page.width * scale));
  const fullH = Math.max(1, Math.round(page.height * scale));
  const region = o.region ?? { x: 0, y: 0, width: fullW, height: fullH };
  const W = Math.max(1, Math.round(region.width));
  const H = Math.max(1, Math.round(region.height));
  const rgb = new Uint8Array(W * H * 3).fill(255);
  const state = scale < 1 && !o.quick ? new Uint8Array(W * H) : null;
  const ctx = { rgb, W, H, ox: region.x, oy: region.y, scale, view: scale, state };
  for (const m of marks) drawMark(ctx, m);
  if (state) refine(ctx, marks);
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let i = 0, j = 0; i < W * H; i++, j += 3) {
    pixels[i * 4] = rgb[j];
    pixels[i * 4 + 1] = rgb[j + 1];
    pixels[i * 4 + 2] = rgb[j + 2];
    pixels[i * 4 + 3] = 255;
  }
  return { width: W, height: H, pixels };
}

/**
 * Draws the output pixels again whose color is an estimate: their surroundings are drawn in
 * device dots, square by square, and every such pixel becomes the average of the dots under it.
 * @param {object} ctx Render context with the state of every pixel.
 * @param {object[]} marks Display list.
 * @returns {void}
 */
function refine(ctx, marks) {
  const { rgb, W, H, ox, oy, scale, state } = ctx;
  if (!state.includes(ESTIMATED)) return;
  const side = Math.max(1, Math.floor(REFINE_DOTS * scale));
  const bounds = marks.map(markBounds);
  const all = marks.map((_, i) => i);
  for (let ty = 0; ty < H; ty += side) {
    const yEnd = Math.min(H, ty + side);
    if (!state.subarray(ty * W, yEnd * W).includes(ESTIMATED)) continue;
    const [top, bottom] = [(ty + oy) / scale, (yEnd + oy) / scale];
    const inRow = all.filter((i) => bounds[i][1] < bottom && bounds[i][3] > top);
    for (let tx = 0; tx < W; tx += side) {
      // the box of the pixels to draw again
      let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
      for (let y = ty; y < yEnd; y++) {
        for (let x = tx, i = y * W + tx; x < Math.min(W, tx + side); x++, i++) {
          if (state[i] !== ESTIMATED) continue;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          y1 = y;
        }
      }
      if (y1 < 0) continue;
      const dx = Math.floor((x0 + ox) / scale + 1e-6);
      const dy = Math.floor((y0 + oy) / scale + 1e-6);
      const w = Math.ceil((x1 + 1 + ox) / scale - 1e-6) - dx;
      const h = Math.ceil((y1 + 1 + oy) / scale - 1e-6) - dy;
      const dots = { rgb: new Uint8Array(w * h * 3).fill(255), W: w, H: h, ox: dx, oy: dy, scale: 1, view: scale, state: null };
      for (const i of inRow) if (bounds[i][0] < dx + w && bounds[i][2] > dx) drawMark(dots, marks[i]);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0, i = y * W + x0; x <= x1; x++, i++) {
          if (state[i] === ESTIMATED) average(dots, (x + ox) / scale - dx, (y + oy) / scale - dy, 1 / scale, rgb, i * 3);
        }
      }
    }
  }
}

/**
 * Writes the average color of a square of device dots to an output pixel; dots at the border
 * count by the share inside.
 * @param {{rgb: Uint8Array, W: number, H: number}} dots Drawn dots.
 * @param {number} x0 Left edge of the square in the dots.
 * @param {number} y0 Upper edge.
 * @param {number} side Side of the square.
 * @param {Uint8Array} out Output colors.
 * @param {number} o Offset of the output pixel.
 * @returns {void}
 */
function average(dots, x0, y0, side, out, o) {
  const [x1, y1] = [x0 + side, y0 + side];
  let [r, g, b, sum] = [0, 0, 0, 0];
  for (let y = Math.max(0, Math.floor(y0 + 1e-6)); y < Math.min(dots.H, y1 - 1e-6); y++) {
    const wy = Math.min(y1, y + 1) - Math.max(y0, y);
    const from = Math.max(0, Math.floor(x0 + 1e-6));
    for (let x = from, i = (y * dots.W + from) * 3; x < Math.min(dots.W, x1 - 1e-6); x++, i += 3) {
      const w = (Math.min(x1, x + 1) - Math.max(x0, x)) * wy;
      r += dots.rgb[i] * w;
      g += dots.rgb[i + 1] * w;
      b += dots.rgb[i + 2] * w;
      sum += w;
    }
  }
  out[o] = toByte(r / sum);
  out[o + 1] = toByte(g / sum);
  out[o + 2] = toByte(b / sum);
}

/**
 * Device bounds of a mark.
 * @param {object} m Mark.
 * @returns {[number, number, number, number]} x0, y0, x1, y1 in device dots.
 */
export function markBounds(m) {
  const b = drawnBounds(m);
  // a clip rectangle cuts the marks other than paths (they are cut by their region)
  if (!m.clip || m.t === 'path') return b;
  const x0 = Math.max(b[0], m.clip[0]);
  const y0 = Math.max(b[1], m.clip[1]);
  return [x0, y0, Math.max(x0, Math.min(b[2], m.clip[2])), Math.max(y0, Math.min(b[3], m.clip[3]))];
}

/**
 * Device bounds of what a mark draws before clipping.
 * @param {object} m Mark.
 * @returns {[number, number, number, number]} x0, y0, x1, y1 in device dots.
 */
function drawnBounds(m) {
  if (m.t === 'rect') return [m.x, m.y, m.x + m.w, m.y + m.h];
  if (m.t === 'path' || m.t === 'image') return m.bounds;
  let u0;
  let u1;
  let v0;
  let v1;
  if (m.t === 'glyph') {
    u0 = m.g.left * m.f;
    u1 = (m.g.left + m.g.width) * m.f;
    const fy = m.fy ?? m.f;
    v0 = -m.g.top * fy;
    v1 = (-m.g.top + m.g.height) * fy;
  } else {
    u0 = 0;
    u1 = m.width * m.fx;
    v0 = 0;
    v1 = m.height * m.fy;
  }
  const a = local(m, u0, v0);
  const b = local(m, u1, v1);
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

/**
 * Maps local mark coordinates (u along the text or row, v downwards) to device dots.
 * @param {object} m Mark with anchor x, y and quarter turns q.
 * @param {number} u Local u.
 * @param {number} v Local v.
 * @returns {[number, number]} Device position.
 */
function local(m, u, v) {
  switch (m.q & 3) {
    case 1: return [m.x + v, m.y - u];
    case 2: return [m.x - u, m.y - v];
    case 3: return [m.x - v, m.y + u];
    default: return [m.x + u, m.y + v];
  }
}

/**
 * Draws one mark.
 * @param {object} ctx Render context.
 * @param {object} m Mark.
 * @returns {void}
 */
function drawMark(ctx, m) {
  const [dx0, dy0, dx1, dy1] = markBounds(m);
  const s = ctx.scale;
  const px0 = Math.max(0, Math.floor(dx0 * s - ctx.ox));
  const py0 = Math.max(0, Math.floor(dy0 * s - ctx.oy));
  const px1 = Math.min(ctx.W, Math.ceil(dx1 * s - ctx.ox));
  const py1 = Math.min(ctx.H, Math.ceil(dy1 * s - ctx.oy));
  if (px1 <= px0 || py1 <= py0) return;
  const bw = px1 - px0;
  const bandRows = Math.max(1, Math.floor(BAND_PIXELS / bw));
  for (let by = py0; by < py1; by += bandRows) {
    const band = { x0: px0, y0: by, x1: px1, y1: Math.min(py1, by + bandRows) };
    drawBand(ctx, m, band);
  }
}

/**
 * Draws the part of a mark inside an output band.
 * @param {object} ctx Render context.
 * @param {object} m Mark.
 * @param {{x0: number, y0: number, x1: number, y1: number}} band Output pixel rectangle.
 * @returns {void}
 */
function drawBand(ctx, m, band) {
  const bw = band.x1 - band.x0;
  const bh = band.y1 - band.y0;
  const p = m.paint;
  const direct = directDepositor(ctx, m, band);
  if (direct) {
    drawShape(ctx, m, band, m.clip ? rectDepositor(m.clip, direct) : direct);
    return;
  }
  const acc = new Float32Array(bw * bh * 4); // r, g, b, coverage
  const tex = textureOf(p);
  const dots = patternTexels(ctx, p) ?? patternShare(ctx, p);
  let depositor = makeDepositor(ctx, band, acc, bw, p, tex, dots);
  const open = ctx.state && dots ? new Uint8Array(bw * bh) : null;
  if (open) depositor = openDepositor(ctx, band, open, m.t === 'rect' && !m.region ? depositor : null);
  if (m.region) {
    // only the part of the mark inside the band has to be cut into strips
    const inBand = [band.x0 + ctx.ox, band.y0 + ctx.oy, band.x1 + ctx.ox, band.y1 + ctx.oy].map((v) => v / ctx.scale);
    depositor = rectDepositor(inBand, clipDepositor(m.region, 1 / (4 * ctx.scale), depositor));
  }
  // the clip rectangle (PCL XL): paths cut their spans themselves, other marks are cut here
  if (m.clip && m.t !== 'path') depositor = rectDepositor(m.clip, depositor);
  drawShape(ctx, m, band, depositor);
  // composite
  const { rgb, W, state } = ctx;
  const indep = independentOfD(p.rop);
  // a mark of one color covers a pixel evenly when its share is the most it can be
  const plain = !dots && (m.t === 'rect' || m.t === 'path' || (m.t === 'glyph' && p.st));
  const most = 0.999 * (p.pt && tex.density < 1 ? Math.max(0, tex.density) : 1);
  for (let y = 0; y < bh; y++) {
    let a = y * bw * 4;
    let i = (band.y0 + y) * W + band.x0;
    let o = i * 3;
    for (let x = 0; x < bw; x++, a += 4, i++, o += 3) {
      if (open?.[a >> 2]) {
        state[i] = ESTIMATED;
        continue;
      }
      const cov = acc[a + 3];
      if (cov <= 0) continue;
      const full = cov >= 0.999;
      if (state) {
        const even = plain ? cov >= most : full && isPure(acc[a] / cov) && isPure(acc[a + 1] / cov) && isPure(acc[a + 2] / cov);
        if (full && indep) state[i] = even ? EVEN : MIXED;
        else if (!(even && indep)) {
          if (state[i] !== EVEN) state[i] = ESTIMATED;
          else if (!even) state[i] = MIXED;
        }
      }
      const k = full ? 0 : 1 - cov;
      const n = full ? 1 / cov : 1;
      rgb[o] = toByte(acc[a] * n + rgb[o] * k);
      rgb[o + 1] = toByte(acc[a + 1] * n + rgb[o + 1] * k);
      rgb[o + 2] = toByte(acc[a + 2] * n + rgb[o + 2] * k);
    }
  }
}

/**
 * Wraps a depositor for a mark filled with the dots of a pattern: notes the output pixels whose
 * color only the device dots can tell, because the mark covers them in part. Only for a rectangle
 * is the mark deposited as well; the parts other marks are made of are too small to cover a pixel.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @param {Uint8Array} open Pixels of the band (filled in): 1 where the dots decide.
 * @param {Function|null} deposit Depositor of a rectangle, null for other marks.
 * @returns {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void}
 *   Depositor.
 */
function openDepositor(ctx, band, open, deposit) {
  const { scale: s, ox, oy } = ctx;
  const bw = band.x1 - band.x0;
  return (x0, y0, x1, y1, r, g, b) => {
    const [fx0, fy0, fx1, fy1] = [x0 * s - ox, y0 * s - oy, x1 * s - ox, y1 * s - oy];
    const from = Math.max(band.x0, Math.floor(fx0));
    const to = Math.min(band.x1, Math.ceil(fx1));
    for (let y = Math.max(band.y0, Math.floor(fy0)); y < Math.min(band.y1, Math.ceil(fy1)); y++) {
      const wy = Math.min(fy1, y + 1) - Math.max(fy0, y);
      if (wy <= 0) continue;
      const row = (y - band.y0) * bw - band.x0;
      for (let x = from; x < to; x++) {
        const share = (Math.min(fx1, x + 1) - Math.max(fx0, x)) * wy;
        if (share > 0 && (!deposit || share < 0.999)) open[row + x] = 1;
      }
    }
    deposit?.(x0, y0, x1, y1, r, g, b);
  };
}

/**
 * True for a channel average that only equal values can give: the lowest or highest value.
 * @param {number} v Average.
 * @returns {boolean} Result.
 */
function isPure(v) {
  return v < 0.01 || v > 254.99;
}

/**
 * Deposits the shape of a mark: its rectangle, dots, polygons or image pixels.
 * @param {object} ctx Render context.
 * @param {object} m Mark.
 * @param {object} band Band.
 * @param {Function} depositor Depositor.
 * @returns {void}
 */
function drawShape(ctx, m, band, depositor) {
  const p = m.paint;
  if (m.t === 'rect') {
    depositor(m.x, m.y, m.x + m.w, m.y + m.h, 0, 0, 0);
  } else if (m.t === 'glyph') {
    drawBitmapRuns(m, m.g.bits, m.g.stride, m.g.width, m.g.height, m.g.left * m.f, -m.g.top * (m.fy ?? m.f), m.f, m.fy ?? m.f,
      null, p.st, depositor, ctx, band);
  } else if (m.t === 'raster') {
    drawRaster(m, depositor, ctx, band);
  } else if (m.t === 'path') {
    drawPath(m, depositor, ctx, band);
  } else if (m.t === 'image') {
    drawImage(m, depositor, ctx, band);
  }
}

/**
 * Depositor that writes the colors straight to the page: for marks in one opaque color, or images,
 * whose dots are whole device dots when the page is drawn dot by dot.
 * @param {object} ctx Render context.
 * @param {object} m Mark.
 * @param {object} band Band.
 * @returns {Function|null} Depositor, or null when shares have to be accumulated.
 */
function directDepositor(ctx, m, band) {
  const p = m.paint;
  if (ctx.scale !== 1 || m.region || p.texels || p.image || !(p.density >= 1) || !independentOfD(p.rop)) return null;
  const whole = [ctx.ox, ctx.oy, m.x, m.y, ...(m.clip ?? [])];
  if (m.t === 'rect') whole.push(m.w, m.h);
  else if (m.t === 'glyph') whole.push(m.f, m.fy ?? m.f, m.g.left, m.g.top);
  else if (m.t === 'raster') whole.push(m.fx, m.fy);
  else return null;
  if (!whole.every(Number.isInteger)) return null;
  const { rgb, W, ox, oy } = ctx;
  const [tr, tg, tb] = p.color;
  const { rop } = p;
  return (x0, y0, x1, y1, sr, sg, sb) => {
    const xa = Math.max(band.x0, x0 - ox);
    const xb = Math.min(band.x1, x1 - ox);
    const yb = Math.min(band.y1, y1 - oy);
    if (xb <= xa) return;
    const r = rop3(rop, sr, tr, 0);
    const g = rop3(rop, sg, tg, 0);
    const b = rop3(rop, sb, tb, 0);
    for (let y = Math.max(band.y0, y0 - oy); y < yb; y++) {
      for (let o = (y * W + xa) * 3, end = (y * W + xb) * 3; o < end; o += 3) {
        rgb[o] = r;
        rgb[o + 1] = g;
        rgb[o + 2] = b;
      }
    }
  };
}

/**
 * Wraps a depositor so that only the parts of rectangles inside a clip rectangle are deposited.
 * @param {number[]} clip Clip rectangle [x0, y0, x1, y1] in device dots.
 * @param {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void} deposit
 *   Depositor.
 * @returns {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void}
 *   Clipped depositor.
 */
function rectDepositor(clip, deposit) {
  const [cx0, cy0, cx1, cy1] = clip;
  return (x0, y0, x1, y1, r, g, b) => {
    const xa = Math.max(x0, cx0);
    const ya = Math.max(y0, cy0);
    const xb = Math.min(x1, cx1);
    const yb = Math.min(y1, cy1);
    if (xb > xa && yb > ya) deposit(xa, ya, xb, yb, r, g, b);
  };
}

/** Edge lists of path marks, sorted by their upper end (built once per mark). */
const EDGES = new WeakMap();

/**
 * The edges of a path mark: [yTop, yBottom, xAtTop, dx/dy, winding] for every non-horizontal
 * polygon edge, sorted by yTop.
 * @param {object} m Path mark.
 * @returns {Float64Array} Edges, 5 numbers each.
 */
function pathEdges(m) {
  let e = EDGES.get(m);
  if (e) return e;
  const list = [];
  for (const p of m.polys) {
    const n = p.length;
    for (let i = 0; i < n; i += 2) {
      const j = (i + 2) % n;
      const x0 = p[i];
      const y0 = p[i + 1];
      const x1 = p[j];
      const y1 = p[j + 1];
      if (y0 === y1) continue;
      if (y0 < y1) list.push([y0, y1, x0, (x1 - x0) / (y1 - y0), 1]);
      else list.push([y1, y0, x1, (x0 - x1) / (y0 - y1), -1]);
    }
  }
  list.sort((a, b) => a[0] - b[0]);
  e = new Float64Array(list.length * 5);
  list.forEach((v, i) => e.set(v, i * 5));
  EDGES.set(m, e);
  return e;
}

/**
 * Fills a path mark (HP-GL/2 polygons, strokes and label outlines) inside a band: every output
 * row is sampled on several scan lines; the spans inside the path (non-zero or even-odd rule)
 * are deposited as thin device rectangles, so coverage along the row is exact and across it is
 * the share of sampled lines. Thin lines get more scan lines per row so that they do not fall
 * between them.
 * @param {object} m Path mark.
 * @param {Function} deposit Depositor.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @returns {void}
 */
function drawPath(m, deposit, ctx, band) {
  const e = pathEdges(m);
  const s = ctx.scale;
  const samples = Math.max(4, Math.min(16, Math.ceil(2 / Math.max(1e-6, (m.minW || 1) * s))));
  const h = 1 / (samples * s); // device height of one scan line
  const [cx0, cy0, cx1, cy1] = m.clip ?? [-Infinity, -Infinity, Infinity, Infinity];
  const evenOdd = m.rule === 'evenodd';
  const xs = [];
  const nEdges = e.length / 5;
  let first = 0;
  for (let y = band.y0; y < band.y1; y++) {
    for (let k = 0; k < samples; k++) {
      const dy = (y + (k + 0.5) / samples + ctx.oy) / s;
      if (dy < cy0 || dy >= cy1 || dy < m.bounds[1] || dy > m.bounds[3]) continue;
      while (first < nEdges && e[first * 5 + 1] <= dy) {
        // edges that end above this line can be skipped only while they are a prefix
        if (e[first * 5] <= dy) first++;
        else break;
      }
      xs.length = 0;
      for (let i = first; i < nEdges; i++) {
        const o = i * 5;
        if (e[o] > dy) break;
        if (e[o + 1] <= dy) continue;
        xs.push(e[o + 2] + (dy - e[o]) * e[o + 3], e[o + 4]);
      }
      if (xs.length < 4) continue;
      // sort crossings by x (pairs)
      const idx = [];
      for (let i = 0; i < xs.length; i += 2) idx.push(i);
      idx.sort((a, b) => xs[a] - xs[b]);
      let wind = 0;
      for (let q = 0; q < idx.length; q++) {
        const i = idx[q];
        const before = wind;
        wind += evenOdd ? 1 : xs[i + 1];
        const inside = evenOdd ? (before & 1) === 1 : before !== 0;
        if (inside && q > 0) {
          const xa = Math.max(cx0, xs[idx[q - 1]]);
          const xb = Math.min(cx1, xs[i]);
          if (xb > xa) deposit(xa, dy - h / 2, xb, dy + h / 2, 0, 0, 0);
        }
      }
    }
  }
}

/**
 * Average texture of a paint: the colors used where the pattern is set (`on`) and clear (`off`)
 * and the share of set dots.
 * @param {object} p Paint.
 * @returns {{on: number[], off: number[], density: number}} Texture.
 */
function textureOf(p) {
  // the white pixels of a transparent colored pattern let the page show through, also where the
  // view is too small for the pixels themselves (XL20 pp. 126-128)
  if (p.texels && p.pt) return { ...inkOf(p.texels.rgb), off: [255, 255, 255] };
  return { on: p.color, off: [255, 255, 255], density: p.density };
}

/** @type {WeakMap<Uint8Array, {on: number[], density: number}>} See inkOf(). */
const INKS = new WeakMap();

/**
 * Average color of the pixels of a colored pattern that are not white, and their share.
 * @param {Uint8Array} rgb Pixels.
 * @returns {{on: number[], density: number}} Color and share 0–1.
 */
function inkOf(rgb) {
  let ink = INKS.get(rgb);
  if (ink) return ink;
  const sum = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    if (rgb[i] === 255 && rgb[i + 1] === 255 && rgb[i + 2] === 255) continue;
    n++;
    for (let c = 0; c < 3; c++) sum[c] += rgb[i + c];
  }
  ink = { on: sum.map((v) => (n ? Math.round(v / n) : 255)), density: rgb.length ? n / (rgb.length / 3) : 0 };
  INKS.set(rgb, ink);
  return ink;
}

/** Largest number of device dots per output pixel (each way) at which pattern dots are drawn. */
const PATTERN_DOTS = 4;

/**
 * Function giving the share of set pattern dots under one output pixel, for cross-hatch and
 * one-bit user patterns when the view is large enough to show them (IG 16-13, 16-18; research
 * R7); null where the even mix of `density` is used instead.
 * @param {object} ctx Render context.
 * @param {object} p Paint with `image`, `ref` (device dots), `dots` (device dots per
 *   pattern dot) and `axes` (device vectors of one pattern dot along its rows and columns).
 * @returns {((x: number, y: number) => number)|null} Share 0–1 for output pixel x, y.
 */
function patternShare(ctx, p) {
  const img = p.image;
  if (!img || img.colored || !p.ref || !(p.dots > 0)) return null;
  if (1 / ctx.view > PATTERN_DOTS) return null;
  const [cols, rows] = [dotSamples(ctx.scale, ctx.ox), dotSamples(ctx.scale, ctx.oy)];
  const [rx, ry] = p.ref;
  const f = p.dots;
  // pattern dot coordinates of a device position: the inverse of the pattern's axes (rows and
  // columns turn with the orientation); without axes the pattern is upright
  const [ax, ay, bx, by] = p.axes ?? [f, 0, 0, f];
  const det = ax * by - ay * bx;
  if (!(Math.abs(det) > 1e-12)) return null; // a pattern scaled to nothing has no dots to show
  const { width, height, stride, bits } = img;
  const at = (dx, dy) => {
    const x = dx - rx;
    const y = dy - ry;
    const u = ((Math.floor((by * x - bx * y) / det) % width) + width) % width;
    const v = ((Math.floor((ax * y - ay * x) / det) % height) + height) % height;
    return (bits[v * stride + (u >> 3)] >> (7 - (u & 7))) & 1;
  };
  return (x, y) => {
    const nx = cols.load(x);
    const ny = rows.load(y);
    let on = 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) if (at(cols.pos[i], rows.pos[j])) on += cols.weight[i] * rows.weight[j];
    }
    return on;
  };
}

/**
 * The device dots an output pixel spans along one axis.
 * @param {number} scale Output pixels per device dot.
 * @param {number} origin First output pixel.
 * @param {number} [most] Most samples; more dots than that are sampled at even distances.
 * @returns {{pos: Float64Array, weight: Float64Array, at: number[], share: number[],
 *   load: (i: number) => number}} `load` puts the centers of the dots under output pixel i and
 *   their shares of it (sum 1) into `pos` and `weight` and returns their number; `at` and `share`
 *   are for patternTexels().
 */
function dotSamples(scale, origin, most = Infinity) {
  const per = 1 / scale; // device dots per output pixel
  const size = Math.min(most, Math.ceil(per) + 1);
  const pos = new Float64Array(size);
  const weight = new Float64Array(size);
  const load = (i) => {
    const from = (i + origin) * per;
    if (per > most) {
      for (let k = 0; k < most; k++) {
        pos[k] = from + ((k + 0.5) * per) / most;
        weight[k] = 1 / most;
      }
      return most;
    }
    let n = 0;
    for (let dot = Math.floor(from + 1e-6); dot < from + per - 1e-6; dot++, n++) {
      pos[n] = dot + 0.5;
      weight[n] = (Math.min(from + per, dot + 1) - Math.max(from, dot)) / per;
    }
    return n;
  };
  return { pos, weight, at: [], share: [], load };
}

/**
 * Function visiting the pattern pixels under one output pixel for a colored dot image (PCL XL
 * raster patterns, XL20 §7.6) when the view is large enough to show them; null where the
 * average color is used instead.
 * @param {object} ctx Render context.
 * @param {object} p Paint with `texels` ({rgb, width, height}), `ref` and `axes` (device dots).
 * @returns {{at: number[], weight: number[], load: (x: number, y: number) => number}|null} `load`
 *   puts the offsets in `texels.rgb` of the pattern pixels under output pixel x, y and their
 *   shares of it (sum 1) into `at` and `weight` and returns their number.
 */
function patternTexels(ctx, p) {
  const t = p.texels;
  if (!t || !p.ref || !p.axes) return null;
  // pattern pixels smaller than an output pixel each way blend into their average; pixels that
  // are larger along their rows or columns are drawn at any zoom (a flat stripe stays a
  // stripe), in thumbnails sampled at most four times each way
  const [a0, a1, a2, a3] = p.axes;
  const side = Math.max(Math.hypot(a0, a1), Math.hypot(a2, a3));
  if (1 / ctx.view > PATTERN_DOTS && !(side >= 1 / ctx.view)) return null;
  const most = ctx.state ? Infinity : 4;
  const [cols, rows] = [dotSamples(ctx.scale, ctx.ox, most), dotSamples(ctx.scale, ctx.oy, most)];
  const [rx, ry] = p.ref;
  const [ax, ay, bx, by] = p.axes;
  const det = ax * by - ay * bx;
  if (!(Math.abs(det) > 1e-12)) return null;
  const { width, height } = t;
  /**
   * Offset in `texels.rgb` of the pattern pixel at a device position.
   * @param {number} px Device x.
   * @param {number} py Device y.
   * @returns {number} Offset.
   */
  const pixelAt = (px, py) => {
    const dx = px - rx;
    const dy = py - ry;
    const u = ((Math.floor((by * dx - bx * dy) / det) % width) + width) % width;
    const v = ((Math.floor((ax * dy - ay * dx) / det) % height) + height) % height;
    return (v * width + u) * 3;
  };
  if (ctx.scale === 1 && Number.isInteger(ctx.ox) && Number.isInteger(ctx.oy)) {
    const one = [0];
    return { at: one, weight: [1], load: (x, y) => { one[0] = pixelAt(x + ctx.ox + 0.5, y + ctx.oy + 0.5); return 1; } };
  }
  const at = [];
  const weight = [];
  const upright = Math.abs(bx) < 1e-9 && Math.abs(ay) < 1e-9;
  /**
   * The columns (or rows) of an upright pattern under the dots of `dots`, neighbors in the same
   * one taken together.
   * @param {{pos: Float64Array, weight: Float64Array, at: number[], share: number[]}} dots
   *   Dots; `at` and `share` are filled in.
   * @param {number} count Number of dots.
   * @param {number} origin Position of the pattern.
   * @param {number} size Device dots per column.
   * @param {number} period Columns of the pattern.
   * @returns {number} Number of columns.
   */
  const lines = (dots, count, origin, size, period) => {
    let n = 0;
    for (let i = 0; i < count; i++) {
      const c = ((Math.floor((dots.pos[i] - origin) / size) % period) + period) % period;
      if (n && dots.at[n - 1] === c) dots.share[n - 1] += dots.weight[i];
      else {
        dots.at[n] = c;
        dots.share[n++] = dots.weight[i];
      }
    }
    return n;
  };
  /**
   * Puts the pattern pixels under output pixel x, y into `at` and `weight`.
   * @param {number} x Output pixel x.
   * @param {number} y Output pixel y.
   * @returns {number} Number of pattern pixels.
   */
  const load = (x, y) => {
    let nx = cols.load(x);
    let ny = rows.load(y);
    if (upright) {
      nx = lines(cols, nx, rx, ax, width);
      ny = lines(rows, ny, ry, by, height);
      for (let j = 0, k = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++, k++) {
          at[k] = (rows.at[j] * width + cols.at[i]) * 3;
          weight[k] = cols.share[i] * rows.share[j];
        }
      }
      return nx * ny;
    }
    for (let j = 0, k = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, k++) {
        at[k] = pixelAt(cols.pos[i], rows.pos[j]);
        weight[k] = cols.weight[i] * rows.weight[j];
      }
    }
    return nx * ny;
  };
  return { at, weight, load };
}

/**
 * Depositor for a paint tiled with a colored dot image: every output pixel mixes the pattern
 * pixels under it, each combined with the source and destination by the ROP; white pattern
 * pixels are left out under a black source when the pattern is transparent.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @param {Float32Array} acc Accumulator.
 * @param {number} bw Band width.
 * @param {object} p Paint.
 * @param {{at: number[], weight: number[], load: (x: number, y: number) => number}} texels
 *   Sampler (patternTexels()).
 * @returns {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void}
 *   Depositor taking device coordinates and the source color.
 */
function texelDepositor(ctx, band, acc, bw, p, texels) {
  const s = ctx.scale;
  const { ox, oy, rgb, W } = ctx;
  const rop = p.rop;
  const tex = p.texels.rgb;
  const { at, weight, load } = texels;
  return (x0, y0, x1, y1, sr, sg, sb) => {
    const fx0 = x0 * s - ox;
    const fy0 = y0 * s - oy;
    const fx1 = x1 * s - ox;
    const fy1 = y1 * s - oy;
    const ix0 = Math.max(band.x0, Math.floor(fx0));
    const iy0 = Math.max(band.y0, Math.floor(fy0));
    const ix1 = Math.min(band.x1, Math.ceil(fx1));
    const iy1 = Math.min(band.y1, Math.ceil(fy1));
    if (ix1 <= ix0 || iy1 <= iy0) return;
    const skipWhite = p.pt && !(sr === 255 && sg === 255 && sb === 255);
    for (let y = iy0; y < iy1; y++) {
      const wy = Math.min(fy1, y + 1) - Math.max(fy0, y);
      if (wy <= 0) continue;
      let a = ((y - band.y0) * bw + (ix0 - band.x0)) * 4;
      let d = (y * W + ix0) * 3;
      for (let x = ix0; x < ix1; x++, a += 4, d += 3) {
        const area = (Math.min(fx1, x + 1) - Math.max(fx0, x)) * wy;
        if (area <= 0) continue;
        for (let i = 0, n = load(x, y); i < n; i++) {
          const o = at[i];
          const w = area * weight[i];
          if (skipWhite && tex[o] === 255 && tex[o + 1] === 255 && tex[o + 2] === 255) continue;
          acc[a] += rop3(rop, sr, tex[o], rgb[d]) * w;
          acc[a + 1] += rop3(rop, sg, tex[o + 1], rgb[d + 1]) * w;
          acc[a + 2] += rop3(rop, sb, tex[o + 2], rgb[d + 2]) * w;
          acc[a + 3] += w;
        }
      }
    }
  };
}

/**
 * Creates the function that adds one run (device rectangle of one source color) to the band's
 * accumulator.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @param {Float32Array} acc Accumulator.
 * @param {number} bw Band width.
 * @param {object} p Paint.
 * @param {object} tex Texture.
 * @param {object|Function|null} dots Sampler of the pattern's dots (patternTexels() or
 *   patternShare()), null where the pattern is drawn as an even mix.
 * @returns {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void}
 *   Depositor taking device coordinates and the source color.
 */
function makeDepositor(ctx, band, acc, bw, p, tex, dots) {
  const s = ctx.scale;
  const ox = ctx.ox;
  const oy = ctx.oy;
  const rgb = ctx.rgb;
  const W = ctx.W;
  const rop = p.rop;
  const indep = independentOfD(rop);
  const dens = tex.density;
  const parts = [];
  // texture parts: [weight, texture color, transparent where the source is not white] (IG 16-5)
  if (dens >= 1) parts.push([1, tex.on]);
  else if (dens <= 0) parts.push([1, tex.off, p.pt]);
  else {
    parts.push([dens, tex.on]);
    parts.push([1 - dens, tex.off, p.pt]);
  }
  const res = [0, 0, 0];
  if (typeof dots === 'function') return patternDepositor(ctx, band, acc, bw, p, tex, dots);
  if (dots) return texelDepositor(ctx, band, acc, bw, p, dots);
  return (x0, y0, x1, y1, sr, sg, sb) => {
    const fx0 = x0 * s - ox;
    const fy0 = y0 * s - oy;
    const fx1 = x1 * s - ox;
    const fy1 = y1 * s - oy;
    const ix0 = Math.max(band.x0, Math.floor(fx0));
    const iy0 = Math.max(band.y0, Math.floor(fy0));
    const ix1 = Math.min(band.x1, Math.ceil(fx1));
    const iy1 = Math.min(band.y1, Math.ceil(fy1));
    if (ix1 <= ix0 || iy1 <= iy0) return;
    const sourceWhite = sr === 255 && sg === 255 && sb === 255;
    for (const [w, t, transparent] of parts) {
      if (transparent && !sourceWhite) continue;
      if (indep) {
        res[0] = rop3(rop, sr, t[0], 0);
        res[1] = rop3(rop, sg, t[1], 0);
        res[2] = rop3(rop, sb, t[2], 0);
      }
      for (let y = iy0; y < iy1; y++) {
        const wy = (Math.min(fy1, y + 1) - Math.max(fy0, y)) * w;
        if (wy <= 0) continue;
        let a = ((y - band.y0) * bw + (ix0 - band.x0)) * 4;
        let d = (y * W + ix0) * 3;
        for (let x = ix0; x < ix1; x++, a += 4, d += 3) {
          const area = (Math.min(fx1, x + 1) - Math.max(fx0, x)) * wy;
          if (area <= 0) continue;
          if (!indep) {
            res[0] = rop3(rop, sr, t[0], rgb[d]);
            res[1] = rop3(rop, sg, t[1], rgb[d + 1]);
            res[2] = rop3(rop, sb, t[2], rgb[d + 2]);
          }
          acc[a] += res[0] * area;
          acc[a + 1] += res[1] * area;
          acc[a + 2] += res[2] * area;
          acc[a + 3] += area;
        }
      }
    }
  };
}

/**
 * Depositor for a paint whose pattern dots are drawn: every output pixel takes the pattern's
 * foreground where its dots are set and the white of the pattern where they are clear (left
 * out under a black source when the pattern is transparent).
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @param {Float32Array} acc Accumulator.
 * @param {number} bw Band width.
 * @param {object} p Paint.
 * @param {object} tex Texture.
 * @param {(x: number, y: number) => number} share Share of set pattern dots per output pixel.
 * @returns {(x0: number, y0: number, x1: number, y1: number, r: number, g: number, b: number) => void}
 *   Depositor taking device coordinates and the source color.
 */
function patternDepositor(ctx, band, acc, bw, p, tex, share) {
  const s = ctx.scale;
  const { ox, oy, rgb, W } = ctx;
  const rop = p.rop;
  const on = [0, 0, 0];
  const off = [0, 0, 0];
  return (x0, y0, x1, y1, sr, sg, sb) => {
    const fx0 = x0 * s - ox;
    const fy0 = y0 * s - oy;
    const fx1 = x1 * s - ox;
    const fy1 = y1 * s - oy;
    const ix0 = Math.max(band.x0, Math.floor(fx0));
    const iy0 = Math.max(band.y0, Math.floor(fy0));
    const ix1 = Math.min(band.x1, Math.ceil(fx1));
    const iy1 = Math.min(band.y1, Math.ceil(fy1));
    if (ix1 <= ix0 || iy1 <= iy0) return;
    const skipOff = p.pt && !(sr === 255 && sg === 255 && sb === 255);
    for (let y = iy0; y < iy1; y++) {
      const wy = Math.min(fy1, y + 1) - Math.max(fy0, y);
      if (wy <= 0) continue;
      let a = ((y - band.y0) * bw + (ix0 - band.x0)) * 4;
      let d = (y * W + ix0) * 3;
      for (let x = ix0; x < ix1; x++, a += 4, d += 3) {
        const area = (Math.min(fx1, x + 1) - Math.max(fx0, x)) * wy;
        if (area <= 0) continue;
        const k = share(x, y);
        const wOn = area * k;
        const wOff = skipOff ? 0 : area * (1 - k);
        for (let c = 0; c < 3; c++) {
          const sc = c === 0 ? sr : c === 1 ? sg : sb;
          on[c] = rop3(rop, sc, tex.on[c], rgb[d + c]);
          off[c] = rop3(rop, sc, tex.off[c], rgb[d + c]);
          acc[a + c] += on[c] * wOn + off[c] * wOff;
        }
        acc[a + 3] += wOn + wOff;
      }
    }
  };
}

/**
 * Deposits the runs of a 1-bit image (glyph or black-and-white raster).
 * @param {object} m Mark (anchor and rotation).
 * @param {Uint8Array} bits Rows of 1-bit dots.
 * @param {number} stride Bytes per row.
 * @param {number} w Width in dots.
 * @param {number} h Height in dots.
 * @param {number} u0 Local u of the image's left edge (device dots).
 * @param {number} v0 Local v of the image's top edge.
 * @param {number} fx Device dots per image dot along u.
 * @param {number} fy Device dots per image dot along v.
 * @param {number[][]|null} palette Colors for bit 0 and bit 1 (null: white/black).
 * @param {boolean} sourceTransparent White dots are not drawn.
 * @param {Function} deposit Depositor.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @returns {void}
 */
function drawBitmapRuns(m, bits, stride, w, h, u0, v0, fx, fy, palette, sourceTransparent, deposit, ctx, band) {
  const c0 = palette ? palette[0] : [255, 255, 255];
  const c1 = palette ? palette[1] ?? [0, 0, 0] : [0, 0, 0];
  const skip0 = sourceTransparent && isWhite(c0);
  const skip1 = sourceTransparent && isWhite(c1);
  const [j0, j1, from, to] = cellRange(m, { u0, v0, fx, fy, w, h }, ctx, band);
  for (let j = j0; j < j1; j++) {
    const row = j * stride;
    const va = v0 + j * fy;
    const vb = va + fy;
    let i = from & ~7;
    while (i < to) {
      const bit = (bits[row + (i >> 3)] >> (7 - (i & 7))) & 1;
      // fast skip of whole zero bytes
      if (bit === 0 && (i & 7) === 0 && bits[row + (i >> 3)] === 0 && skip0) {
        i += 8;
        continue;
      }
      let k = i + 1;
      while (k < to && ((bits[row + (k >> 3)] >> (7 - (k & 7))) & 1) === bit) k++;
      if (!(bit ? skip1 : skip0)) {
        const c = bit ? c1 : c0;
        depositLocal(m, deposit, u0 + i * fx, va, u0 + k * fx, vb, c);
      }
      i = k;
    }
  }
}

/**
 * Deposits a local rectangle after mapping it to device coordinates.
 * @param {object} m Mark.
 * @param {Function} deposit Depositor.
 * @param {number} ua Local u start.
 * @param {number} va Local v start.
 * @param {number} ub Local u end.
 * @param {number} vb Local v end.
 * @param {number[]} c Source color.
 * @returns {void}
 */
function depositLocal(m, deposit, ua, va, ub, vb, c) {
  const a = local(m, ua, va);
  const b = local(m, ub, vb);
  deposit(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), c[0], c[1], c[2]);
}

/**
 * Rows and columns of an image that can touch a band.
 * @param {object} m Mark.
 * @param {{u0: number, v0: number, fx: number, fy: number, w: number, h: number}} g Local u and v
 *   of the first column and row, device dots per column and row, and their numbers.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @returns {[number, number, number, number]} First row, end row, first column and end column.
 */
function cellRange(m, g, ctx, band) {
  // the band relative to the mark's anchor
  const xa = (band.x0 + ctx.ox) / ctx.scale - m.x;
  const xb = (band.x1 + ctx.ox) / ctx.scale - m.x;
  const ya = (band.y0 + ctx.oy) / ctx.scale - m.y;
  const yb = (band.y1 + ctx.oy) / ctx.scale - m.y;
  // the inverse of local()
  const [ua, ub, va, vb] = [[xa, xb, ya, yb], [-yb, -ya, xa, xb], [-xb, -xa, -yb, -ya], [ya, yb, -xb, -xa]][m.q & 3];
  return [
    Math.max(0, Math.floor((va - g.v0) / g.fy) - 1), Math.min(g.h, Math.ceil((vb - g.v0) / g.fy) + 1),
    Math.max(0, Math.floor((ua - g.u0) / g.fx) - 1), Math.min(g.w, Math.ceil((ub - g.u0) / g.fx) + 1),
  ];
}

/**
 * True for white.
 * @param {number[]} c Color.
 * @returns {boolean} White.
 */
export function isWhite(c) {
  return c[0] === 255 && c[1] === 255 && c[2] === 255;
}

/**
 * Deposits a raster image.
 * @param {object} m Raster mark.
 * @param {Function} deposit Depositor.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @returns {void}
 */
function drawRaster(m, deposit, ctx, band) {
  const st = m.paint.st;
  if (m.kind === 'bits') {
    drawBitmapRuns(m, m.data, m.stride, m.width, m.height, 0, 0, m.fx, m.fy, m.palette, st, deposit, ctx, band);
    return;
  }
  const [j0, j1, from, to] = cellRange(m, { u0: 0, v0: 0, fx: m.fx, fy: m.fy, w: m.width, h: m.height }, ctx, band);
  const pal = m.palette;
  for (let j = j0; j < j1; j++) {
    const va = j * m.fy;
    const vb = va + m.fy;
    let i = from;
    while (i < to) {
      let c;
      let k = i + 1;
      if (m.kind === 'index') {
        const v = m.data[j * m.stride + i];
        while (k < to && m.data[j * m.stride + k] === v) k++;
        c = pal[v % pal.length];
      } else {
        const o = j * m.stride + i * 3;
        const r = m.data[o];
        const g = m.data[o + 1];
        const b = m.data[o + 2];
        while (k < to) {
          const q = j * m.stride + k * 3;
          if (m.data[q] !== r || m.data[q + 1] !== g || m.data[q + 2] !== b) break;
          k++;
        }
        c = [r, g, b];
      }
      if (!(st && isWhite(c))) depositLocal(m, deposit, i * m.fx, va, k * m.fx, vb, c);
      i = k;
    }
  }
}

/**
 * Color of one source pixel of an image mark.
 * @param {object} m Image or raster mark (kind bits, index or rgb).
 * @param {number} u Column.
 * @param {number} v Row.
 * @returns {number[]} RGB.
 */
export function pixelOf(m, u, v) {
  if (m.kind === 'bits') {
    const bit = (m.data[v * m.stride + (u >> 3)] >> (7 - (u & 7))) & 1;
    const pal = m.palette ?? [[255, 255, 255], [0, 0, 0]];
    return pal[bit] ?? [0, 0, 0];
  }
  if (m.kind === 'index') {
    const pal = m.palette;
    return pal[m.data[v * m.stride + u] % pal.length];
  }
  const o = v * m.stride + u * 3;
  return [m.data[o], m.data[o + 1], m.data[o + 2]];
}

/** Most samples of an image per output pixel, each way. */
const IMAGE_SAMPLES = 8;

/**
 * Deposits an image under an arbitrary matrix (rotated, sheared or mirrored): every device dot
 * whose centre falls inside the image takes the color of the source pixel there. Smaller views
 * sample as many dots of an output pixel as its source pixels need, so that no part of the image
 * is passed over.
 * @param {object} m Image mark: `matrix` maps source pixel coordinates (column, row) to device dots.
 * @param {Function} deposit Depositor.
 * @param {object} ctx Render context.
 * @param {object} band Band.
 * @returns {void}
 */
function drawImage(m, deposit, ctx, band) {
  const [a, b, c, d, e, f] = m.matrix;
  const det = a * d - b * c;
  if (!det) return;
  // inverse matrix
  const ia = d / det;
  const ib = -b / det;
  const ic = -c / det;
  const id = a / det;
  const s = ctx.scale;
  const st = m.paint.st;
  const px = 1 / s;
  // source pixels per device dot, and samples of an output pixel each way: one per dot (more for
  // an image finer than the dots), but no more than two per source pixel
  const fine = Math.max(Math.abs(ia), Math.abs(ib), Math.abs(ic), Math.abs(id));
  const n = Math.max(1, Math.min(IMAGE_SAMPLES, Math.ceil(px - 1e-6) * Math.max(1, Math.ceil(fine - 1e-6)), Math.ceil(2 * fine * px)));
  const step = px / n;
  const mixes = !m.region && keepsSource(m.paint);
  const [cx0, cy0, cx1, cy1] = m.clip ?? [-Infinity, -Infinity, Infinity, Infinity];
  const cols = new Array(n * n);
  for (let y = band.y0; y < band.y1; y++) {
    const y0 = (y + ctx.oy) / s;
    for (let x = band.x0; x < band.x1; x++) {
      const x0 = (x + ctx.ox) / s;
      let hits = 0;
      let same = true;
      for (let i = 0; i < n * n; i++) {
        const rx = x0 + ((i % n) + 0.5) * step - e;
        const ry = y0 + (Math.floor(i / n) + 0.5) * step - f;
        const u = Math.floor(ia * rx + ic * ry);
        const v = Math.floor(ib * rx + id * ry);
        const col = u < 0 || v < 0 || u >= m.width || v >= m.height ? null : pixelOf(m, u, v);
        cols[i] = col && !(st && isWhite(col)) ? col : null;
        if (cols[i]) hits++;
        const first = cols[0];
        if (same && i && (!first || !cols[i] || cols[i][0] !== first[0] || cols[i][1] !== first[1] || cols[i][2] !== first[2])) same = false;
      }
      if (!hits) continue;
      if (same) deposit(x0, y0, x0 + px, y0 + px, cols[0][0], cols[0][1], cols[0][2]);
      else if (mixes && x0 >= cx0 && y0 >= cy0 && x0 + px <= cx1 && y0 + px <= cy1) {
        // the average color on the share of the pixel that is covered
        const sum = [0, 0, 0];
        for (const col of cols) if (col) for (let c = 0; c < 3; c++) sum[c] += col[c];
        deposit(x0, y0, x0 + px, y0 + (px * hits) / (n * n), Math.round(sum[0] / hits), Math.round(sum[1] / hits), Math.round(sum[2] / hits));
      } else {
        cols.forEach((col, i) => {
          if (!col) return;
          const xa = x0 + (i % n) * step;
          const ya = y0 + Math.floor(i / n) * step;
          deposit(xa, ya, xa + step, ya + step, col[0], col[1], col[2]);
        });
      }
    }
  }
}

/**
 * True if a paint prints the source colors as they are (a copy, or black paint with TSo), so that
 * their average can be printed instead of one after the other. A transparent pattern with white
 * parts does not: there it prints the white of the source, but not the other colors (IG 16-5).
 * @param {object} p Paint.
 * @returns {boolean} Result.
 */
function keepsSource(p) {
  const solid = p.density >= 1 && !p.texels && !p.image;
  if (p.rop === 204) return solid || !p.pt;
  return p.rop === 252 && solid && p.color[0] === 0 && p.color[1] === 0 && p.color[2] === 0;
}
