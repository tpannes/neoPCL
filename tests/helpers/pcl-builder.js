/**
 * Builds synthetic PCL jobs for tests: UEL/PJL lines, escape sequences, data blocks, bitmap
 * soft fonts, raster rows, macros and text. Every fixture is made from these pieces, so no test
 * needs a real (possibly personal) print file.
 */

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ESC = '\x1b';
const enc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

/** Directory of the synthetic fixtures. */
export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'synthetic');

/**
 * Concatenates parts (strings are written as Latin-1 bytes).
 * @param {...(string|Uint8Array|Array<string|Uint8Array>)} parts Parts.
 * @returns {Uint8Array} Bytes.
 */
export function bytes(...parts) {
  const flat = parts.flat(Infinity).map((p) => (typeof p === 'string' ? enc(p) : p));
  const out = new Uint8Array(flat.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of flat) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Universal Exit Language. */
export const UEL = `${ESC}%-12345X`;

/**
 * A PJL line.
 * @param {string} text Text after `@PJL `.
 * @returns {string} Line with CR LF.
 */
export const pjl = (text) => `@PJL ${text}\r\n`;

/**
 * A two-character escape sequence.
 * @param {string} c Character (e.g. 'E').
 * @returns {string} Sequence.
 */
export const esc = (c) => `${ESC}${c}`;

/**
 * A parameterized escape sequence; several value/parameter pairs give a combined sequence.
 * @param {string} prefix Parameterized and group character, e.g. '&l'.
 * @param {...(string|number)} parts Value, parameter character, value, … (last character upper
 *   case).
 * @returns {string} Sequence, e.g. cmd('&l', 1, 'o', 2, 'A') = 'Esc&l1o2A'.
 */
export function cmd(prefix, ...parts) {
  let s = `${ESC}${prefix}`;
  for (let i = 0; i < parts.length; i += 2) s += `${parts[i]}${parts[i + 1]}`;
  return s;
}

/**
 * A command with a data block (`Esc<prefix><length><term>` + data).
 * @param {string} prefix Prefix, e.g. ')s'.
 * @param {string} term Terminating character, e.g. 'W'.
 * @param {Uint8Array|string} data Data.
 * @returns {Uint8Array} Bytes.
 */
export function withData(prefix, term, data) {
  const d = typeof data === 'string' ? enc(data) : data;
  return bytes(`${ESC}${prefix}${d.length}${term}`, d);
}

/**
 * A bitmap font header (format 0 at 300 dpi, or format 20 with its resolution).
 * @param {{format?: 0|20, resolution?: number, symbolSet?: number, spacing?: 0|1, pitch?: number,
 *   height?: number, baseline?: number, cellWidth?: number, cellHeight?: number, fontType?: number,
 *   orientation?: number, typeface?: number, name?: string, style?: number, weight?: number}} [o]
 *   Fields (pitch and height in quarter dots).
 * @returns {Uint8Array} Header bytes for `Esc)s#W`.
 */
export function fontHeader(o = {}) {
  const format = o.format ?? 0;
  const n = format === 20 ? 68 : 64;
  const d = new Uint8Array(n);
  const put16 = (i, v) => { d[i] = (v >> 8) & 255; d[i + 1] = v & 255; };
  put16(0, n);
  d[2] = format;
  d[3] = o.fontType ?? 2;
  d[4] = ((o.style ?? 0) >> 8) & 255;
  put16(6, o.baseline ?? 40);
  put16(8, o.cellWidth ?? 30);
  put16(10, o.cellHeight ?? 50);
  d[12] = o.orientation ?? 0;
  d[13] = o.spacing ?? 1;
  put16(14, o.symbolSet ?? 341); // 10U
  put16(16, o.pitch ?? 120);
  put16(18, o.height ?? 200);
  put16(20, 100);
  d[22] = 0;
  d[23] = (o.style ?? 0) & 255;
  d[24] = (o.weight ?? 0) & 255;
  d[25] = (o.typeface ?? 0) & 255;
  d[26] = ((o.typeface ?? 0) >> 8) & 255;
  const name = (o.name ?? 'TEST FONT').padEnd(16, ' ').slice(0, 16);
  for (let i = 0; i < 16; i++) d[48 + i] = name.charCodeAt(i);
  if (format === 20) {
    put16(64, o.resolution ?? 600);
    put16(66, o.resolution ?? 600);
  }
  return d;
}

/**
 * A bitmap character descriptor (format 4, class 1 uncompressed).
 * @param {{left?: number, top?: number, width: number, height: number, deltaX?: number,
 *   rows: number[][]}} g Glyph: rows of 0/1 dots.
 * @returns {Uint8Array} Descriptor bytes for `Esc(s#W`.
 */
export function charDescriptor(g) {
  const stride = (g.width + 7) >> 3;
  const d = new Uint8Array(16 + stride * g.height);
  const put16 = (i, v) => { d[i] = (v >> 8) & 255; d[i + 1] = v & 255; };
  d[0] = 4;
  d[1] = 0;
  d[2] = 14;
  d[3] = 1;
  d[4] = 0;
  put16(6, g.left ?? 0);
  put16(8, g.top ?? g.height);
  put16(10, g.width);
  put16(12, g.height);
  put16(14, g.deltaX ?? (g.width + 2) * 4);
  for (let y = 0; y < g.height; y++) {
    for (let x = 0; x < g.width; x++) if (g.rows[y]?.[x]) d[16 + y * stride + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return d;
}

/**
 * A solid block glyph.
 * @param {number} w Width in dots.
 * @param {number} h Height in dots.
 * @returns {object} Glyph for charDescriptor().
 */
export const block = (w, h) => ({ width: w, height: h, rows: Array.from({ length: h }, () => Array(w).fill(1)) });

/**
 * Downloads a bitmap soft font with the given characters.
 * @param {number} id Font ID.
 * @param {object} header fontHeader() options.
 * @param {Record<number, object>} glyphs Character code → glyph.
 * @returns {Uint8Array} Bytes.
 */
export function softFont(id, header, glyphs) {
  const parts = [cmd('*c', id, 'D'), withData(')s', 'W', fontHeader(header))];
  for (const [code, g] of Object.entries(glyphs)) parts.push(cmd('*c', code, 'E'), withData('(s', 'W', charDescriptor(g)));
  return bytes(parts);
}

/**
 * Raster rows in compression method 0 (unencoded), as `Esc*b#W` blocks.
 * @param {Uint8Array[]} rows Row bytes.
 * @returns {Uint8Array} Bytes.
 */
export const rasterRows = (rows) => bytes(rows.map((r) => withData('*b', 'W', r)));

/**
 * A macro definition: `Esc&f#Y Esc&f0X <body> Esc&f1X`.
 * @param {number} id Macro ID.
 * @param {...(string|Uint8Array)} body Body.
 * @returns {Uint8Array} Bytes.
 */
export const macro = (id, ...body) => bytes(cmd('&f', id, 'y', 0, 'X'), body, cmd('&f', 1, 'X'));

/**
 * A complete job: UEL, PJL header, PCL body, Esc E, UEL.
 * @param {...(string|Uint8Array)} body PCL body.
 * @returns {Uint8Array} Bytes.
 */
export const job = (...body) => bytes(UEL, pjl('JOB'), pjl('ENTER LANGUAGE=PCL'), esc('E'), body, esc('E'), UEL);

/**
 * Writes a fixture file.
 * @param {string} name File name without extension.
 * @param {Uint8Array} data Bytes.
 * @returns {string} Path written.
 */
export function writeFixture(name, data) {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  const path = join(FIXTURE_DIR, `${name}.pcl`);
  writeFileSync(path, data);
  return path;
}

/**
 * Reads the tables of a TrueType file.
 * @param {Uint8Array} b File bytes.
 * @returns {Map<string, Uint8Array>} Tables.
 */
export function sfntTables(b) {
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const t = new Map();
  for (let i = 0; i < u16(4); i++) {
    const r = 12 + 16 * i;
    t.set(String.fromCharCode(b[r], b[r + 1], b[r + 2], b[r + 3]), b.subarray(u32(r + 8), u32(r + 8) + u32(r + 12)));
  }
  return t;
}

/**
 * Builds an sfnt (table directory and tables) from tables.
 * @param {Map<string, Uint8Array>} tables Tables.
 * @returns {Uint8Array} Bytes.
 */
export function sfnt(tables) {
  const tags = [...tables.keys()].sort();
  const head = 12 + 16 * tags.length;
  let size = head;
  const offs = [];
  for (const tag of tags) {
    offs.push(size);
    size += (tables.get(tag).length + 3) & ~3;
  }
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x00010000);
  dv.setUint16(4, tags.length);
  tags.forEach((tag, i) => {
    const r = 12 + 16 * i;
    for (let k = 0; k < 4; k++) out[r + k] = tag.charCodeAt(k);
    dv.setUint32(r + 8, offs[i]);
    dv.setUint32(r + 12, tables.get(tag).length);
    out.set(tables.get(tag), offs[i]);
  });
  return out;
}

/**
 * Glyph data of one glyph of a TrueType file.
 * @param {Map<string, Uint8Array>} t Tables.
 * @param {number} gid Glyph index.
 * @returns {Uint8Array} `glyf` data.
 */
export function glyfData(t, gid) {
  const head = t.get('head');
  const loca = t.get('loca');
  const long = ((head[50] << 8) | head[51]) === 1;
  const at = (i) => (long
    ? ((loca[4 * i] << 24) | (loca[4 * i + 1] << 16) | (loca[4 * i + 2] << 8) | loca[4 * i + 3]) >>> 0
    : ((loca[2 * i] << 8) | loca[2 * i + 1]) * 2);
  return t.get('glyf').subarray(at(gid), at(gid + 1));
}

/**
 * Downloads a TrueType soft font (header format 15 or 16 with a Global TrueType segment holding
 * head, hhea, hmtx and maxp, and the tables in `tables`; characters as format 15 descriptors with
 * their glyph index).
 * @param {number} id Font ID.
 * @param {Uint8Array} ttf TrueType file.
 * @param {{format?: 15|16, symbolSet?: number, spacing?: 0|1, typeface?: number,
 *   tables?: string[], chars: Record<number, number>}} o Header fields and characters: code → glyph index.
 * @returns {Uint8Array} Bytes.
 */
export function trueTypeSoftFont(id, ttf, o) {
  const t = sfntTables(ttf);
  const gt = sfnt(new Map(['head', 'hhea', 'hmtx', 'maxp', ...(o.tables ?? [])].map((k) => [k, t.get(k)])));
  const format = o.format ?? 15;
  const base = fontHeader({ symbolSet: o.symbolSet ?? 277, spacing: o.spacing ?? 1, typeface: o.typeface ?? 0, name: 'TT TEST', fontType: 1 });
  const desc = new Uint8Array(72);
  desc.set(base.subarray(0, 64));
  desc[0] = 0;
  desc[1] = 72;
  desc[2] = format;
  const upem = (t.get('head')[18] << 8) | t.get('head')[19];
  desc[64] = upem >> 8;
  desc[65] = upem & 255;
  desc[70] = 1; // TrueType
  const segHead = format === 16 ? 6 : 4;
  const total = 72 + segHead + gt.length + segHead + 2;
  const d = new Uint8Array(total);
  d.set(desc);
  let p = 72;
  d[p] = 0x47; // 'G'
  d[p + 1] = 0x54; // 'T'
  if (format === 16) new DataView(d.buffer).setUint32(p + 2, gt.length);
  else new DataView(d.buffer).setUint16(p + 2, gt.length);
  d.set(gt, p + segHead);
  p += segHead + gt.length;
  d[p] = 0xff;
  d[p + 1] = 0xff;
  const parts = [cmd('*c', id, 'D'), withData(')s', 'W', d)];
  for (const [code, gid] of Object.entries(o.chars)) {
    const g = glyfData(t, gid);
    const c = new Uint8Array(4 + 4 + g.length + 2);
    c[0] = 15;
    c[1] = 0;
    c[2] = 2;
    c[3] = 15;
    const size = 4 + g.length;
    c[4] = size >> 8;
    c[5] = size & 255;
    c[6] = gid >> 8;
    c[7] = gid & 255;
    c.set(g, 8);
    parts.push(cmd('*c', code, 'E'), withData('(s', 'W', c));
  }
  return bytes(parts);
}

/**
 * Glyph indexes a composite glyph is made of (empty for simple glyphs).
 * @param {Uint8Array} ttf TrueType file.
 * @param {number} gid Glyph index.
 * @returns {number[]} Component glyph indexes.
 */
export function compositeComponents(ttf, gid) {
  const g = glyfData(sfntTables(ttf), gid);
  if (((g[0] << 8) | g[1]) < 0x8000) return [];
  const out = [];
  let p = 10;
  for (;;) {
    const flags = (g[p] << 8) | g[p + 1];
    out.push((g[p + 2] << 8) | g[p + 3]);
    p += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
    if (!(flags & 0x20)) return out;
  }
}

/**
 * Bytes of a font file in assets/fonts/.
 * @param {string} file File name.
 * @returns {Uint8Array} Bytes.
 */
export function assetFont(file) {
  return new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'fonts', file)));
}

/**
 * Encodes text in a code page (characters the code page lacks become '?').
 * @param {string} text Text.
 * @param {Uint16Array|number[]} table Byte → Unicode table (codePageTable or a symbol set table).
 * @returns {number[]} Codes.
 */
export function encodeText(text, table) {
  const rev = new Map();
  for (let b = 0; b < 256; b++) if (table[b] !== 0xffff && !rev.has(table[b])) rev.set(table[b], b);
  return [...text].map((ch) => rev.get(ch.charCodeAt(0)) ?? rev.get(0x3f));
}

/**
 * Text the way ISIS Papyrus prints it: a bitmap soft font with the given symbol set holding a
 * block glyph for every code used, and every word placed with its own cursor move (no space
 * characters). Characters are 12 dots wide at 300 dpi; words are 20 dots apart; lines 60 dots.
 * @param {number} id Font ID.
 * @param {number} symbolSet Symbol set value of the font (e.g. 1024 for a private one).
 * @param {string[]} lines Lines of text.
 * @param {Uint16Array|number[]} table Table to encode the text with.
 * @param {{name?: string, x?: number, y?: number}} [o] Font name and top left position (PCL units).
 * @returns {Uint8Array} Bytes: font download, selection and text.
 */
export function papyrusText(id, symbolSet, lines, table, o = {}) {
  const encoded = lines.map((l) => l.split(' ').filter(Boolean).map((w) => encodeText(w, table)));
  const codes = new Set(encoded.flat(2));
  const glyphs = {};
  for (const c of codes) glyphs[c] = { ...block(10, 20), deltaX: 48 };
  const parts = [softFont(id, { symbolSet, name: o.name ?? `FONT${id}` }, glyphs), cmd('(', id, 'X')];
  let y = o.y ?? 300;
  for (const words of encoded) {
    let x = o.x ?? 300;
    for (const w of words) {
      parts.push(cmd('*p', x, 'x', y, 'Y'), Uint8Array.from(w));
      x += w.length * 12 + 20;
    }
    y += 60;
  }
  return bytes(parts);
}
