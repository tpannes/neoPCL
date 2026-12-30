/**
 * TrueType fonts: reading font files (substitutes, user fonts) and TrueType soft fonts downloaded
 * in a job (IG 10-24 font header formats 15/16 with segmented font data; IG 11-15 character
 * descriptor format 15), and drawing glyph outlines as 1-bit images at device resolution.
 *
 * Table formats follow the TrueType / OpenType specification: `head`, `hhea`, `hmtx`, `maxp`,
 * `cmap` (formats 0, 4, 6, 12), `loca`, `glyf` (simple and composite glyphs). Hinting
 * instructions are ignored; at 600 dpi unhinted outlines are close to what a printer draws.
 * OpenType fonts with CFF outlines are not supported.
 */

/**
 * @typedef {object} Contour Points of one closed outline in font units.
 * @property {number[]} x X coordinates.
 * @property {number[]} y Y coordinates.
 * @property {boolean[]} on True for on-curve points.
 */

/**
 * A TrueType font made from its tables.
 */
export class TrueTypeFont {
  /**
   * @param {Map<string, Uint8Array>} tables Table tag → bytes.
   * @param {{name?: string, glyphData?: (gid: number) => Uint8Array|null}} [o] Name, and a source
   *   of glyph data for fonts without a `glyf` table (TrueType soft fonts).
   */
  constructor(tables, o = {}) {
    this.tables = tables;
    this.name = o.name ?? fontName(tables) ?? 'TrueType';
    this.glyphData = o.glyphData ?? null;
    const head = tables.get('head');
    if (!head || head.length < 54) throw new Error('TrueType font has no head table');
    this.unitsPerEm = u16(head, 18) || 2048;
    this.longLoca = s16(head, 50) === 1;
    const hhea = tables.get('hhea');
    this.ascender = hhea ? s16(hhea, 4) : Math.round(this.unitsPerEm * 0.8);
    this.descender = hhea ? s16(hhea, 6) : -Math.round(this.unitsPerEm * 0.2);
    this.numHMetrics = hhea ? u16(hhea, 34) : 0;
    const maxp = tables.get('maxp');
    this.numGlyphs = maxp ? u16(maxp, 4) : 0;
    const os2 = tables.get('OS/2');
    this.weightClass = os2 && os2.length >= 6 ? u16(os2, 4) : 400;
    this.italic = os2 && os2.length >= 64 ? (u16(os2, 62) & 1) !== 0 : false;
    const post = tables.get('post');
    /** Top of the underline relative to the baseline in font units (negative = below), or null. */
    this.underlinePosition = post && post.length >= 12 ? s16(post, 8) : null;
    this.cmaps = readCmaps(tables.get('cmap'));
    /** @type {Map<number, Contour[]|null>} */
    this.outlines = new Map();
  }

  /**
   * Reads a font file (TrueType, OpenType with TrueType outlines, or the first font of a
   * collection).
   * @param {Uint8Array} bytes File bytes.
   * @param {string} [name] Name to use if the font has none.
   * @returns {TrueTypeFont} Font.
   */
  static fromFile(bytes, name) {
    let start = 0;
    const tag = latin(bytes, 0, 4);
    if (tag === 'ttcf') start = u32(bytes, 12);
    else if (tag === 'OTTO') throw new Error('OpenType fonts with CFF outlines are not supported');
    else if (u32(bytes, 0) !== 0x00010000 && tag !== 'true') throw new Error('not a TrueType font file');
    const font = new TrueTypeFont(readTableDirectory(bytes, start), { name });
    if (!font.tables.has('glyf')) throw new Error('font has no glyf table');
    return font;
  }

  /**
   * Glyph index of a Unicode code point (0 if the font has none).
   * @param {number} cp Code point.
   * @returns {number} Glyph index.
   */
  glyphIndex(cp) {
    for (const m of this.cmaps) {
      const g = m.lookup(cp);
      if (g) return g;
    }
    // symbol fonts store their codes at U+F000 + code
    if (cp < 0x100) {
      for (const m of this.cmaps) {
        if (!m.symbol) continue;
        const g = m.lookup(0xf000 + cp);
        if (g) return g;
      }
    }
    return 0;
  }

  /**
   * The Unicode code point a glyph stands for, from the font's text cmaps (not the symbol cmap,
   * whose codes are U+F0xx): the lowest code point that maps to the glyph in the best cmap that
   * has it. The reverse table is built on first use.
   * @param {number} gid Glyph index.
   * @returns {number|null} Code point, or null if no text cmap maps to the glyph.
   */
  unicodeOfGlyph(gid) {
    if (!this.reverse) {
      this.reverse = new Map();
      for (const m of this.cmaps) {
        if (m.symbol) continue;
        const found = new Map();
        for (let cp = 0xffff; cp >= 0x20; cp--) {
          const g = m.lookup(cp);
          if (g) found.set(g, cp);
        }
        for (const [g, cp] of found) if (!this.reverse.has(g)) this.reverse.set(g, cp);
      }
    }
    return this.reverse.get(gid) ?? null;
  }

  /**
   * Whether the font has a cmap that maps Unicode text (not only a symbol cmap).
   * @returns {boolean} Result.
   */
  get hasTextCmap() {
    return this.cmaps.some((m) => !m.symbol);
  }

  /**
   * Advance width of a glyph.
   * @param {number} gid Glyph index.
   * @returns {number} Advance in font units.
   */
  advance(gid) {
    const hmtx = this.tables.get('hmtx');
    if (!hmtx || this.numHMetrics === 0) return this.unitsPerEm / 2;
    const i = Math.min(gid, this.numHMetrics - 1);
    return 4 * i + 2 <= hmtx.length ? u16(hmtx, 4 * i) : this.unitsPerEm / 2;
  }

  /**
   * Raw `glyf` data of a glyph.
   * @param {number} gid Glyph index.
   * @returns {Uint8Array|null} Data, or null for an empty glyph.
   */
  rawGlyph(gid) {
    if (this.glyphData) {
      const d = this.glyphData(gid);
      if (d) return d;
    }
    const glyf = this.tables.get('glyf');
    const loca = this.tables.get('loca');
    if (!glyf || !loca) return null;
    let a;
    let b;
    if (this.longLoca) {
      if (4 * gid + 8 > loca.length) return null;
      a = u32(loca, 4 * gid);
      b = u32(loca, 4 * gid + 4);
    } else {
      if (2 * gid + 4 > loca.length) return null;
      a = u16(loca, 2 * gid) * 2;
      b = u16(loca, 2 * gid + 2) * 2;
    }
    if (b <= a || b > glyf.length) return null;
    return glyf.subarray(a, b);
  }

  /**
   * Outline of a glyph (composite glyphs resolved).
   * @param {number} gid Glyph index.
   * @param {number} [depth] Nesting depth of composite glyphs.
   * @returns {Contour[]} Contours (empty for blank glyphs).
   */
  outline(gid, depth = 0) {
    if (this.outlines.has(gid)) return this.outlines.get(gid);
    const d = this.rawGlyph(gid);
    let res = [];
    if (d && d.length >= 10) {
      const n = s16(d, 0);
      try {
        res = n >= 0 ? simpleGlyph(d, n) : depth < 8 ? this.#composite(d, depth) : [];
      } catch {
        res = [];
      }
    }
    this.outlines.set(gid, res);
    return res;
  }

  /**
   * Resolves a composite glyph.
   * @param {Uint8Array} d Glyph data.
   * @param {number} depth Nesting depth.
   * @returns {Contour[]} Contours.
   */
  #composite(d, depth) {
    const out = [];
    let p = 10;
    for (;;) {
      if (p + 4 > d.length) break;
      const flags = u16(d, p);
      const gid = u16(d, p + 2);
      p += 4;
      let dx;
      let dy;
      if (flags & 1) {
        dx = s16(d, p);
        dy = s16(d, p + 2);
        p += 4;
      } else {
        dx = (d[p] << 24) >> 24;
        dy = (d[p + 1] << 24) >> 24;
        p += 2;
      }
      if (!(flags & 2)) {
        // point matching is not supported: place the component without offset
        dx = 0;
        dy = 0;
      }
      let a = 1;
      let b = 0;
      let c = 0;
      let e = 1;
      if (flags & 8) {
        a = e = f2dot14(d, p);
        p += 2;
      } else if (flags & 0x40) {
        a = f2dot14(d, p);
        e = f2dot14(d, p + 2);
        p += 4;
      } else if (flags & 0x80) {
        a = f2dot14(d, p);
        b = f2dot14(d, p + 2);
        c = f2dot14(d, p + 4);
        e = f2dot14(d, p + 6);
        p += 8;
      }
      // SCALED_COMPONENT_OFFSET: the offset is given in the coordinates of the component (OpenType,
      // glyf table)
      if ((flags & 0x0800) && !(flags & 0x1000)) [dx, dy] = [a * dx + c * dy, b * dx + e * dy];
      for (const k of this.outline(gid, depth + 1)) {
        const x = [];
        const y = [];
        for (let i = 0; i < k.x.length; i++) {
          x.push(a * k.x[i] + c * k.y[i] + dx);
          y.push(b * k.x[i] + e * k.y[i] + dy);
        }
        out.push({ x, y, on: k.on });
      }
      if (!(flags & 0x20)) break;
    }
    return out;
  }
}

/**
 * Decodes a simple glyph.
 * @param {Uint8Array} d Glyph data.
 * @param {number} n Number of contours.
 * @returns {Contour[]} Contours.
 */
function simpleGlyph(d, n) {
  let p = 10;
  const ends = [];
  for (let i = 0; i < n; i++, p += 2) ends.push(u16(d, p));
  const count = n ? ends[n - 1] + 1 : 0;
  p += 2 + u16(d, p); // instructions
  const flags = new Uint8Array(count);
  for (let i = 0; i < count;) {
    const f = d[p++];
    flags[i++] = f;
    if (f & 8) {
      let r = d[p++];
      while (r-- > 0 && i < count) flags[i++] = f;
    }
  }
  const xs = new Array(count);
  let v = 0;
  for (let i = 0; i < count; i++) {
    const f = flags[i];
    if (f & 2) {
      const dv = d[p++];
      v += f & 16 ? dv : -dv;
    } else if (!(f & 16)) {
      v += s16(d, p);
      p += 2;
    }
    xs[i] = v;
  }
  const ys = new Array(count);
  v = 0;
  for (let i = 0; i < count; i++) {
    const f = flags[i];
    if (f & 4) {
      const dv = d[p++];
      v += f & 32 ? dv : -dv;
    } else if (!(f & 32)) {
      v += s16(d, p);
      p += 2;
    }
    ys[i] = v;
  }
  if (p > d.length) throw new Error('glyph data too short');
  const out = [];
  let s = 0;
  for (const e of ends) {
    const x = [];
    const y = [];
    const on = [];
    for (let i = s; i <= e; i++) {
      x.push(xs[i]);
      y.push(ys[i]);
      on.push((flags[i] & 1) === 1);
    }
    if (x.length) out.push({ x, y, on });
    s = e + 1;
  }
  return out;
}

/**
 * @typedef {object} RasterGlyph Glyph image in the format of bitmap.js glyphs.
 * @property {number} width Width in dots.
 * @property {number} height Height in dots.
 * @property {number} stride Bytes per row.
 * @property {Uint8Array} bits Rows of 1-bit dots.
 * @property {number} left Dots from the reference point to the left edge.
 * @property {number} top Dots from the baseline up to the top edge.
 * @property {number} deltaX Advance in quarter dots.
 * @property {number} resolution Dots per inch.
 * @property {null} error Always null.
 */

/**
 * Draws a glyph outline as a 1-bit image (non-zero winding rule, sampling at dot centres).
 * @param {Contour[]} contours Outline in font units.
 * @param {number} sx Dots per font unit horizontally.
 * @param {number} sy Dots per font unit vertically.
 * @param {number} advance Advance in dots.
 * @param {number} resolution Dots per inch.
 * @returns {RasterGlyph} Image.
 */
export function rasterizeOutline(contours, sx, sy, advance, resolution) {
  const edges = [];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const k of contours) {
    const pts = flatten(k, sx, sy);
    for (let i = 0; i < pts.length; i += 2) {
      const ax = pts[i];
      const ay = pts[i + 1];
      const j = (i + 2) % pts.length;
      const bx = pts[j];
      const by = pts[j + 1];
      if (ax < x0) x0 = ax;
      if (ax > x1) x1 = ax;
      if (ay < y0) y0 = ay;
      if (ay > y1) y1 = ay;
      if (ay !== by) edges.push(ay < by ? [ax, ay, bx, by, 1] : [bx, by, ax, ay, -1]);
    }
  }
  const empty = { width: 0, height: 0, stride: 0, bits: new Uint8Array(0), left: 0, top: 0, deltaX: Math.round(advance * 4), resolution, error: null };
  if (!edges.length || x1 <= x0) return empty;
  const left = Math.floor(x0);
  const bottom = Math.floor(y0);
  const width = Math.ceil(x1) - left;
  const height = Math.ceil(y1) - bottom;
  if (width <= 0 || height <= 0 || width > 16384 || height > 16384) return empty;
  const stride = (width + 7) >> 3;
  const bits = new Uint8Array(stride * height);
  const xs = [];
  for (let row = 0; row < height; row++) {
    // y of the dot centre; image row 0 is the top
    const y = bottom + height - row - 0.5;
    xs.length = 0;
    for (const e of edges) {
      if (y < e[1] || y >= e[3]) continue;
      xs.push(e[0] + ((y - e[1]) * (e[2] - e[0])) / (e[3] - e[1]), e[4]);
    }
    if (!xs.length) continue;
    const order = [];
    for (let i = 0; i < xs.length; i += 2) order.push(i);
    order.sort((a, b) => xs[a] - xs[b]);
    let wind = 0;
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      const before = wind;
      wind += xs[i + 1];
      if (before === 0 && wind !== 0) {
        // span starts; find where the winding returns to zero
        let w = wind;
        let m = k + 1;
        for (; m < order.length; m++) {
          w += xs[order[m] + 1];
          if (w === 0) break;
        }
        const xa = xs[i];
        const xb = m < order.length ? xs[order[m]] : xa;
        // dots whose centre lies in [xa, xb)
        const from = Math.max(0, Math.ceil(xa - left - 0.5));
        const to = Math.min(width - 1, Math.ceil(xb - left - 0.5) - 1);
        for (let x = from; x <= to; x++) bits[row * stride + (x >> 3)] |= 0x80 >> (x & 7);
        wind = 0;
        k = m;
      }
    }
  }
  return { width, height, stride, bits, left, top: bottom + height, deltaX: Math.round(advance * 4), resolution, error: null };
}

/**
 * Turns the contours of a glyph into polygons (used to draw HP-GL/2 labels at any angle).
 * @param {Contour[]} contours Outline in font units.
 * @param {number} sx X scale (output units per font unit).
 * @param {number} sy Y scale.
 * @returns {number[][]} One list of x, y pairs per contour.
 */
export function outlinePolygons(contours, sx, sy) {
  return contours.map((k) => flatten(k, sx, sy)).filter((p) => p.length >= 6);
}

/**
 * Turns a contour with quadratic curves into a polygon in dots.
 * @param {Contour} k Contour.
 * @param {number} sx X scale.
 * @param {number} sy Y scale.
 * @returns {number[]} x, y pairs.
 */
function flatten(k, sx, sy) {
  const n = k.x.length;
  const out = [];
  if (n === 0) return out;
  // start at an on-curve point (or the midpoint of two off-curve points)
  let start = k.on.indexOf(true);
  let sxp;
  let syp;
  if (start < 0) {
    sxp = (k.x[0] + k.x[n - 1]) / 2;
    syp = (k.y[0] + k.y[n - 1]) / 2;
    start = 0;
  } else {
    sxp = k.x[start];
    syp = k.y[start];
    start = (start + 1) % n;
  }
  out.push(sxp * sx, syp * sy);
  let cx = null;
  let cy = null;
  let px = sxp;
  let py = syp;
  const quad = (qx, qy, ex, ey) => {
    const len = Math.hypot((qx - px) * sx, (qy - py) * sy) + Math.hypot((ex - qx) * sx, (ey - qy) * sy);
    const steps = Math.max(1, Math.min(64, Math.ceil(Math.sqrt(len))));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      out.push((u * u * px + 2 * u * t * qx + t * t * ex) * sx, (u * u * py + 2 * u * t * qy + t * t * ey) * sy);
    }
    px = ex;
    py = ey;
  };
  for (let c = 0; c < n; c++) {
    const i = (start + c) % n;
    const x = k.x[i];
    const y = k.y[i];
    if (k.on[i]) {
      if (cx === null) {
        out.push(x * sx, y * sy);
        px = x;
        py = y;
      } else {
        quad(cx, cy, x, y);
        cx = null;
      }
    } else if (cx === null) {
      cx = x;
      cy = y;
    } else {
      const mx = (cx + x) / 2;
      const my = (cy + y) / 2;
      quad(cx, cy, mx, my);
      cx = x;
      cy = y;
    }
  }
  if (cx !== null) quad(cx, cy, sxp, syp);
  return out;
}

// ---------------------------------------------------------------- PCL TrueType soft fonts

/**
 * Reads the segments of a scalable font header (IG 10-26 segmented font data): the Global
 * TrueType (`GT`) segment holds a table directory and tables of the original font.
 * @param {Uint8Array} d Header bytes (`Esc)s#W` data).
 * @param {number} format Header format (15 or 16).
 * @returns {{segments: Map<string, Uint8Array>, tables: Map<string, Uint8Array>|null, error: string|null}}
 *   Segments by two-letter name, the TrueType tables, and a problem if any.
 */
export function readSegments(d, format) {
  const segments = new Map();
  let p = u16(d, 0);
  const wide = format === 16;
  let error = null;
  while (p + 2 <= d.length) {
    const id = u16(d, p);
    if (id === 0xffff) break;
    const size = wide ? u32(d, p + 2) : u16(d, p + 4 - 2);
    const start = p + (wide ? 6 : 4);
    if (start + size > d.length) {
      error = `segment ${segName(id)} is longer than the font header`;
      break;
    }
    segments.set(segName(id), d.subarray(start, start + size));
    p = start + size;
  }
  let tables = null;
  const gt = segments.get('GT');
  if (gt) {
    try {
      tables = readTableDirectory(gt, 0);
    } catch (e) {
      error = `Global TrueType segment: ${e.message}`;
    }
  } else if (!error) error = 'font header has no Global TrueType segment';
  return { segments, tables, error };
}

/**
 * Parses a TrueType character descriptor (format 15, IG 11-15).
 * @param {Uint8Array} d Descriptor bytes (continuation blocks merged).
 * @returns {{gid: number, data: Uint8Array}|null} Glyph index and `glyf` data, or null.
 */
export function readTrueTypeChar(d) {
  if (d.length < 8 || d[0] !== 15) return null;
  const p = 2 + d[2];
  if (p + 4 > d.length) return null;
  const size = u16(d, p);
  const gid = u16(d, p + 2);
  const end = Math.min(d.length, p + Math.max(4, size));
  return { gid, data: d.subarray(p + 4, end) };
}

/**
 * Two-letter name of a segment identifier.
 * @param {number} id Identifier.
 * @returns {string} Name, e.g. "GT".
 */
function segName(id) {
  return String.fromCharCode(id >> 8, id & 255);
}

// ---------------------------------------------------------------- table reading

/**
 * Reads an sfnt table directory.
 * @param {Uint8Array} b Bytes.
 * @param {number} start Offset of the offset table.
 * @returns {Map<string, Uint8Array>} Tables.
 */
function readTableDirectory(b, start) {
  if (start + 12 > b.length) throw new Error('table directory too short');
  const n = u16(b, start + 4);
  const tables = new Map();
  for (let i = 0; i < n; i++) {
    const r = start + 12 + 16 * i;
    if (r + 16 > b.length) break;
    const tag = latin(b, r, 4);
    const off = u32(b, r + 8);
    const len = u32(b, r + 12);
    if (off + len <= b.length) tables.set(tag, b.subarray(off, off + len));
  }
  return tables;
}

/**
 * Reads the usable cmap subtables, best first.
 * @param {Uint8Array|undefined} t `cmap` table.
 * @returns {{lookup: (cp: number) => number, symbol: boolean}[]} Lookups.
 */
function readCmaps(t) {
  if (!t || t.length < 4) return [];
  const n = u16(t, 2);
  const found = [];
  for (let i = 0; i < n; i++) {
    const r = 4 + 8 * i;
    if (r + 8 > t.length) break;
    const platform = u16(t, r);
    const encoding = u16(t, r + 2);
    const off = u32(t, r + 4);
    if (off + 4 > t.length) continue;
    const format = u16(t, off);
    let rank = -1;
    if (platform === 3 && encoding === 10) rank = 0;
    else if (platform === 0 && (encoding === 4 || encoding === 6)) rank = 1;
    else if (platform === 3 && encoding === 1) rank = 2;
    else if (platform === 0) rank = 3;
    else if (platform === 3 && encoding === 0) rank = 4;
    else if (platform === 1 && encoding === 0) rank = 5;
    if (rank < 0) continue;
    const codes = cmapLookup(t, off, format);
    // the codes of a Macintosh subtable are Mac Roman, not Unicode
    const lookup = codes && platform === 1 ? (cp) => { const c = macRoman(cp); return c < 0 ? 0 : codes(c); } : codes;
    if (lookup) found.push({ rank, lookup, symbol: platform === 3 && encoding === 0 });
  }
  return found.sort((a, b) => a.rank - b.rank);
}

/** Unicode code point → Mac Roman code, for the codes from 0x80 (built on first use). */
let MAC_ROMAN = null;

/**
 * Mac Roman code of a Unicode code point.
 * @param {number} cp Code point.
 * @returns {number} Code, or -1 if Mac Roman does not have the character.
 */
function macRoman(cp) {
  if (cp < 0x80) return cp;
  if (!MAC_ROMAN) {
    const upper = new TextDecoder('macintosh').decode(Uint8Array.from({ length: 128 }, (_, i) => 0x80 + i));
    MAC_ROMAN = new Map([...upper].map((ch, i) => [ch.codePointAt(0), 0x80 + i]));
  }
  return MAC_ROMAN.get(cp) ?? -1;
}

/**
 * Makes a lookup function for one cmap subtable.
 * @param {Uint8Array} t `cmap` table.
 * @param {number} o Subtable offset.
 * @param {number} format Subtable format.
 * @returns {((cp: number) => number)|null} Lookup, or null for unsupported formats.
 */
function cmapLookup(t, o, format) {
  switch (format) {
    case 0:
      return (cp) => (cp < 256 && o + 6 + cp < t.length ? t[o + 6 + cp] : 0);
    case 6: {
      const first = u16(t, o + 6);
      const count = u16(t, o + 8);
      return (cp) => (cp >= first && cp < first + count ? u16(t, o + 10 + 2 * (cp - first)) : 0);
    }
    case 4: {
      const segX2 = u16(t, o + 6);
      const ends = o + 14;
      const starts = ends + segX2 + 2;
      const deltas = starts + segX2;
      const ranges = deltas + segX2;
      return (cp) => {
        if (cp > 0xffff) return 0;
        let lo = 0;
        let hi = segX2 / 2 - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (u16(t, ends + 2 * mid) < cp) lo = mid + 1;
          else hi = mid - 1;
        }
        const s = lo;
        if (s >= segX2 / 2) return 0;
        const start = u16(t, starts + 2 * s);
        if (cp < start) return 0;
        const delta = u16(t, deltas + 2 * s);
        const ro = u16(t, ranges + 2 * s);
        if (ro === 0) return (cp + delta) & 0xffff;
        const gi = ranges + 2 * s + ro + 2 * (cp - start);
        if (gi + 2 > t.length) return 0;
        const g = u16(t, gi);
        return g ? (g + delta) & 0xffff : 0;
      };
    }
    case 12: {
      const n = u32(t, o + 12);
      return (cp) => {
        let lo = 0;
        let hi = n - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const r = o + 16 + 12 * mid;
          const s = u32(t, r);
          const e = u32(t, r + 4);
          if (cp < s) hi = mid - 1;
          else if (cp > e) lo = mid + 1;
          else return u32(t, r + 8) + cp - s;
        }
        return 0;
      };
    }
    default:
      return null;
  }
}

/**
 * Family and style name from the `name` table.
 * @param {Map<string, Uint8Array>} tables Tables.
 * @returns {string|null} Full name, or null.
 */
function fontName(tables) {
  const t = tables.get('name');
  if (!t || t.length < 6) return null;
  const n = u16(t, 2);
  const strings = u16(t, 4);
  let best = null;
  for (let i = 0; i < n; i++) {
    const r = 6 + 12 * i;
    if (r + 12 > t.length) break;
    const platform = u16(t, r);
    const id = u16(t, r + 6);
    if (id !== 4) continue;
    const len = u16(t, r + 8);
    const off = strings + u16(t, r + 10);
    if (off + len > t.length) continue;
    if (platform === 3 || platform === 0) {
      let s = '';
      for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(u16(t, off + k));
      return s;
    }
    if (platform === 1 && !best) best = latin(t, off, len);
  }
  return best;
}

/**
 * Reads an unsigned 16-bit big-endian value.
 * @param {Uint8Array} b Bytes.
 * @param {number} i Offset.
 * @returns {number} Value.
 */
const u16 = (b, i) => (b[i] << 8) | b[i + 1];

/**
 * Reads a signed 16-bit big-endian value.
 * @param {Uint8Array} b Bytes.
 * @param {number} i Offset.
 * @returns {number} Value.
 */
const s16 = (b, i) => ((u16(b, i) << 16) >> 16);

/**
 * Reads an unsigned 32-bit big-endian value.
 * @param {Uint8Array} b Bytes.
 * @param {number} i Offset.
 * @returns {number} Value.
 */
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/**
 * Reads a 2.14 fixed-point value (glyph component scales).
 * @param {Uint8Array} b Bytes.
 * @param {number} i Offset.
 * @returns {number} Value.
 */
const f2dot14 = (b, i) => s16(b, i) / 16384;

/**
 * Reads Latin-1 text.
 * @param {Uint8Array} b Bytes.
 * @param {number} o Offset.
 * @param {number} n Length.
 * @returns {string} Text.
 */
function latin(b, o, n) {
  let s = '';
  for (let i = 0; i < n && o + i < b.length; i++) s += String.fromCharCode(b[o + i]);
  return s;
}
