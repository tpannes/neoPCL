/**
 * Builds synthetic PCL XL streams for tests (XL20 §2, App. D): stream header, typed attribute
 * values, attribute IDs, operators, embedded data, font downloads and images. Every PCL XL
 * fixture is made from these pieces, so no test needs a real (possibly personal) print file.
 *
 * Example:
 *   const w = new XlWriter();
 *   w.attr('Measure', 'ubyte', 0).attr('UnitsPerMeasure', 'uint16_xy', [600, 600]).op('BeginSession');
 *   const job = xlJob(w);
 */

import { sfntTables, sfnt, glyfData } from './pcl-builder.js';
import { ATTR, OP, ENUMS } from '../../src/lib/pclxl/registry.js';
import { bytes as cat, UEL, pjl } from './pcl-builder.js';

const TYPE_TAGS = {};
for (const [base, shape] of [[0xc0, ''], [0xc8, '_array'], [0xd0, '_xy'], [0xe0, '_box']]) {
  ['ubyte', 'uint16', 'uint32', 'sint16', 'sint32', 'real32'].forEach((e, k) => { TYPE_TAGS[e + shape] = base + k; });
}

/**
 * Value of an enumeration name (App. G), e.g. 'eA4Paper' → 2.
 * @param {string|number} v Name or number.
 * @returns {number} Value.
 */
export function enumValue(v) {
  if (typeof v === 'number') return v;
  for (const list of Object.values(ENUMS)) {
    const i = list.indexOf(v);
    if (i >= 0) return i;
    for (const [k, name] of Object.entries(list)) if (name === v) return Number(k);
  }
  throw new Error(`unknown enumeration value ${v}`);
}

/**
 * Writes the tags of a PCL XL stream body in one byte order.
 */
export class XlWriter {
  /**
   * @param {{littleEndian?: boolean}} [o] Byte order of multi-byte values (default low byte
   *   first, binding `)`, as drivers write it).
   */
  constructor(o = {}) {
    this.le = o.littleEndian !== false;
    /** @type {number[]} */
    this.out = [];
  }

  /**
   * Appends raw bytes.
   * @param {...(number|number[]|Uint8Array|string)} parts Bytes, arrays or Latin-1 strings.
   * @returns {XlWriter} This writer.
   */
  raw(...parts) {
    for (const p of parts) {
      if (typeof p === 'number') this.out.push(p & 0xff);
      else if (typeof p === 'string') for (const c of p) this.out.push(c.charCodeAt(0) & 0xff);
      else for (const b of p) this.out.push(b & 0xff);
    }
    return this;
  }

  /**
   * Appends one element in the stream byte order.
   * @param {string} elem Element type (ubyte, uint16, uint32, sint16, sint32, real32).
   * @param {number} v Value.
   * @returns {void}
   */
  #elem(elem, v) {
    const size = elem === 'ubyte' ? 1 : elem.endsWith('16') ? 2 : 4;
    const dv = new DataView(new ArrayBuffer(4));
    if (elem === 'real32') dv.setFloat32(0, v, this.le);
    else if (size === 4) dv.setUint32(0, v >>> 0, this.le);
    else if (size === 2) dv.setUint16(0, v & 0xffff, this.le);
    else dv.setUint8(0, v & 0xff);
    for (let k = 0; k < size; k++) this.out.push(dv.getUint8(k));
  }

  /**
   * Appends a typed value (data type tag and value; XL20 §2.6).
   * @param {string} type Data type name, e.g. 'uint16_xy', 'ubyte_array'.
   * @param {number|number[]|string|Uint8Array} v Value: a number, 2 or 4 numbers, or array
   *   elements (a string for ubyte arrays).
   * @returns {XlWriter} This writer.
   */
  value(type, v) {
    const tag = TYPE_TAGS[type];
    if (tag === undefined) throw new Error(`unknown data type ${type}`);
    this.out.push(tag);
    const elem = type.replace(/_(array|xy|box)$/, '');
    if (type.endsWith('_array')) {
      const list = typeof v === 'string' ? Array.from(v, (c) => c.charCodeAt(0)) : Array.from(v);
      if (list.length < 256) {
        this.out.push(0xc0, list.length);
      } else {
        this.out.push(0xc1);
        this.#elem('uint16', list.length);
      }
      for (const x of list) this.#elem(elem, x);
    } else if (type.endsWith('_xy') || type.endsWith('_box')) {
      for (const x of v) this.#elem(elem, x);
    } else {
      this.#elem(elem, typeof v === 'string' ? enumValue(v) : v);
    }
    return this;
  }

  /**
   * Appends an attribute: its value and its ID (0xF8 + one byte, or 0xF9 + two bytes for IDs
   * above 255 or when `wide` is set).
   * @param {string|number} name Attribute name or ID.
   * @param {string} type Data type name.
   * @param {*} v Value (enumeration names allowed for scalars).
   * @param {boolean} [wide] Use the two-byte ID form.
   * @returns {XlWriter} This writer.
   */
  attr(name, type, v, wide = false) {
    const id = typeof name === 'number' ? name : ATTR.get(name);
    if (id === undefined) throw new Error(`unknown attribute ${name}`);
    this.value(type, v);
    if (wide || id > 255) {
      this.out.push(0xf9);
      this.#elem('uint16', id);
    } else this.out.push(0xf8, id);
    return this;
  }

  /**
   * Appends an operator tag.
   * @param {string|number} name Operator name or tag.
   * @returns {XlWriter} This writer.
   */
  op(name) {
    const tag = typeof name === 'number' ? name : OP.get(name);
    if (tag === undefined) throw new Error(`unknown operator ${name}`);
    this.out.push(tag);
    return this;
  }

  /**
   * Appends embedded data (0xFB + ubyte length up to 255 bytes, else 0xFA + uint32 length).
   * @param {Uint8Array|number[]|string} d Data.
   * @param {boolean} [long] Always use the four-byte length form.
   * @returns {XlWriter} This writer.
   */
  data(d, long = false) {
    const b = typeof d === 'string' ? Array.from(d, (c) => c.charCodeAt(0)) : Array.from(d);
    if (b.length < 256 && !long) this.out.push(0xfb, b.length);
    else {
      this.out.push(0xfa);
      this.#elem('uint32', b.length);
    }
    for (const x of b) this.out.push(x);
    return this;
  }

  /**
   * BeginSession with units per inch (XL20 §5.2).
   * @param {{units?: number[], measure?: string}} [o] Units per measure (default 600 dpi) and
   *   measure (default eInch).
   * @returns {XlWriter} This writer.
   */
  beginSession(o = {}) {
    return this.attr('Measure', 'ubyte', o.measure ?? 'eInch')
      .attr('UnitsPerMeasure', 'uint16_xy', o.units ?? [600, 600])
      .attr('ErrorReport', 'ubyte', 'eNoReporting').op('BeginSession');
  }

  /**
   * OpenDataSource (default source, the stream's byte order; XL20 §5.5).
   * @returns {XlWriter} This writer.
   */
  openDataSource() {
    return this.attr('SourceType', 'ubyte', 0).attr('DataOrg', 'ubyte', this.le ? 1 : 0).op('OpenDataSource');
  }

  /**
   * BeginPage (XL20 §5.3).
   * @param {{orientation?: string, size?: string|number[], units?: string, source?: number,
   *   duplex?: string, side?: string}} [o] Page attributes; `size` is a MediaSize name or a
   *   custom size [x, y] in `units` (default eInch).
   * @returns {XlWriter} This writer.
   */
  beginPage(o = {}) {
    this.attr('Orientation', 'ubyte', o.orientation ?? 'ePortraitOrientation');
    if (Array.isArray(o.size)) {
      this.attr('CustomMediaSize', 'real32_xy', o.size).attr('CustomMediaSizeUnits', 'ubyte', o.units ?? 'eInch');
    } else if (typeof o.size === 'string' && !o.size.startsWith('e')) {
      this.attr('MediaSize', 'ubyte_array', o.size);
    } else this.attr('MediaSize', 'ubyte', o.size ?? 'eA4Paper');
    if (o.source !== undefined) this.attr('MediaSource', 'ubyte', o.source);
    if (o.duplex) {
      this.attr('DuplexPageMode', 'ubyte', o.duplex);
      if (o.side) this.attr('DuplexPageSide', 'ubyte', o.side);
    } else this.attr('SimplexPageMode', 'ubyte', 'eSimplexFrontSide');
    return this.op('BeginPage');
  }

  /**
   * EndPage with copies (XL20 §5.3).
   * @param {number} [copies] Page copies.
   * @returns {XlWriter} This writer.
   */
  endPage(copies = 1) {
    return this.attr('PageCopies', 'uint16', copies).op('EndPage');
  }

  /**
   * SetBrushSource / SetPenSource with a gray level or an RGB color, or the null source.
   * @param {'brush'|'pen'} which Brush or pen.
   * @param {number|number[]|null} color Gray (0–255), [r, g, b] or null.
   * @returns {XlWriter} This writer.
   */
  source(which, color) {
    if (color === null) this.attr(which === 'brush' ? 'NullBrush' : 'NullPen', 'ubyte', 0);
    else if (Array.isArray(color)) this.attr('RGBColor', 'ubyte_array', color);
    else this.attr('GrayLevel', 'ubyte', color);
    return this.op(which === 'brush' ? 'SetBrushSource' : 'SetPenSource');
  }

  /**
   * SetColorSpace (XL20 §6.6).
   * @param {'eGray'|'eRGB'} space Color space.
   * @param {{depth?: string, palette?: number[]}} [o] Palette depth and entries.
   * @returns {XlWriter} This writer.
   */
  colorSpace(space, o = {}) {
    this.attr('ColorSpace', 'ubyte', space);
    if (o.palette) this.attr('PaletteDepth', 'ubyte', o.depth ?? 'e8Bit').attr('PaletteData', 'ubyte_array', o.palette);
    return this.op('SetColorSpace');
  }

  /**
   * Rectangle with a bounding box in user units (XL20 §7.3).
   * @param {number[]} box [x0, y0, x1, y1].
   * @param {string} [type] Box data type (default uint16_box).
   * @returns {XlWriter} This writer.
   */
  rect(box, type = 'uint16_box') {
    return this.attr('BoundingBox', type, box).op('Rectangle');
  }

  /**
   * Downloads a PCL XL font (format 0 header, XL20 App. L): BeginFontHeader, one ReadFontHeader
   * with the header and segments, EndFontHeader.
   * @param {string} name Font name, written as given (drivers usually pad it to 16 bytes).
   * @param {Uint8Array} header Header and segment bytes (see fontHeader()).
   * @returns {XlWriter} This writer.
   */
  font(name, header) {
    this.attr('FontName', 'ubyte_array', name).attr('FontFormat', 'ubyte', 0).op('BeginFontHeader');
    this.attr('FontHeaderLength', 'uint16', header.length).op('ReadFontHeader').data(header);
    return this.op('EndFontHeader');
  }

  /**
   * Downloads characters (XL20 §5.8): BeginChar, one ReadChar per character, EndChar.
   * @param {string} name Font name.
   * @param {{code: number, data: Uint8Array}[]} chars Characters.
   * @returns {XlWriter} This writer.
   */
  chars(name, chars) {
    this.attr('FontName', 'ubyte_array', name).op('BeginChar');
    for (const c of chars) {
      this.attr('CharCode', c.code > 255 ? 'uint16' : 'ubyte', c.code).attr('CharDataSize', 'uint16', c.data.length).op('ReadChar').data(c.data);
    }
    return this.op('EndChar');
  }

  /**
   * Draws an uncompressed image (BeginImage, one ReadImage block, EndImage; XL20 §7.5).
   * @param {{width: number, height: number, depth?: string, mapping?: string, dest: number[],
   *   rows: Uint8Array, compress?: string, pad?: number}} o Image; `rows` are already padded
   *   (and compressed if `compress` is set).
   * @returns {XlWriter} This writer.
   */
  image(o) {
    this.attr('ColorMapping', 'ubyte', o.mapping ?? 'eDirectPixel').attr('ColorDepth', 'ubyte', o.depth ?? 'e8Bit')
      .attr('SourceWidth', 'uint16', o.width).attr('SourceHeight', 'uint16', o.height)
      .attr('DestinationSize', 'uint16_xy', o.dest).op('BeginImage');
    this.attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', o.height)
      .attr('CompressMode', 'ubyte', o.compress ?? 'eNoCompression');
    if (o.pad !== undefined) this.attr('PadBytesMultiple', 'ubyte', o.pad);
    this.op('ReadImage').data(o.rows, o.rows.length > 255);
    return this.op('EndImage');
  }

  /**
   * The written bytes.
   * @returns {Uint8Array} Bytes.
   */
  bytes() {
    return Uint8Array.from(this.out);
  }
}

/**
 * A PCL XL stream header (XL20 §2.2).
 * @param {{littleEndian?: boolean, binding?: string, cls?: string}} [o] Byte order (default low
 *   byte first), an explicit binding character, and the class;revision (default '3;0').
 * @returns {string} Header line.
 */
export function xlHeader(o = {}) {
  const b = o.binding ?? (o.littleEndian === false ? '(' : ')');
  return `${b} HP-PCL XL;${o.cls ?? '3;0'};Comment neoPCL test\r\n`;
}

/**
 * Wraps a stream body into a job: UEL, PJL ENTER LANGUAGE=PCLXL, header, body, UEL.
 * @param {XlWriter|Uint8Array} body Stream body (session and pages).
 * @param {{pjl?: boolean, littleEndian?: boolean, cls?: string, pjlLines?: string[]}} [o]
 *   Without PJL (`pjl: false`) the job starts with the stream header.
 * @returns {Uint8Array} Job bytes.
 */
export function xlJob(body, o = {}) {
  const b = body instanceof XlWriter ? body.bytes() : body;
  const le = body instanceof XlWriter ? body.le : o.littleEndian !== false;
  const header = xlHeader({ littleEndian: le, cls: o.cls });
  if (o.pjl === false) return cat(header, b);
  return cat(UEL, pjl('JOB'), (o.pjlLines ?? []).map(pjl), pjl('ENTER LANGUAGE=PCLXL'), header, b, UEL, pjl('EOJ'), UEL);
}

/**
 * A simple one-session job: BeginSession, OpenDataSource, the pages written by `draw`, then
 * CloseDataSource and EndSession.
 * @param {(w: XlWriter) => void} draw Writes the pages (BeginPage … EndPage).
 * @param {{littleEndian?: boolean, units?: number[], pjl?: boolean}} [o] Options.
 * @returns {Uint8Array} Job bytes.
 */
export function xlSession(draw, o = {}) {
  const w = new XlWriter({ littleEndian: o.littleEndian });
  w.beginSession({ units: o.units }).openDataSource();
  draw(w);
  w.op('CloseDataSource').op('EndSession');
  return xlJob(w, { pjl: o.pjl });
}

/**
 * Bytes of a PCL XL format 0 font header with its segments (XL20 App. L; always high byte
 * first, XL20 §2.8.2).
 * @param {{scaling: 'bitmap'|'truetype', symbolSet?: number, chars?: number, orientation?: number,
 *   segments: {id: string, data: Uint8Array}[]}} o Header fields and segments without NULL.
 * @returns {Uint8Array} Header bytes.
 */
export function fontHeader(o) {
  const out = [0, o.orientation ?? 0];
  const ss = o.symbolSet ?? 590; // 18N (Unicode)
  out.push(ss >> 8, ss & 0xff, o.scaling === 'bitmap' ? 254 : 1, 0);
  const n = o.chars ?? 0;
  out.push(n >> 8, n & 0xff);
  for (const s of [...o.segments, { id: '\xff\xff', data: new Uint8Array(0) }]) {
    const n = s.data.length;
    out.push(s.id.charCodeAt(0) & 0xff, s.id.charCodeAt(1) & 0xff, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, ...s.data);
  }
  return Uint8Array.from(out);
}

/**
 * Bitmap character data (XL20 App. L: format 0, class 0; always high byte first).
 * @param {{left: number, top: number, width: number, height: number, rows: number[][]}} c
 *   Offsets in dots and rows of bits as 0/1 arrays.
 * @returns {Uint8Array} Character bytes.
 */
export function bitmapChar(c) {
  const stride = Math.ceil(c.width / 8);
  const out = [0, 0];
  const s16 = (v) => [(v >> 8) & 0xff, v & 0xff];
  out.push(...s16(c.left), ...s16(c.top), ...s16(c.width), ...s16(c.height));
  for (let y = 0; y < c.height; y++) {
    const row = new Array(stride).fill(0);
    for (let x = 0; x < c.width; x++) if (c.rows[y]?.[x]) row[x >> 3] |= 0x80 >> (x & 7);
    out.push(...row);
  }
  return Uint8Array.from(out);
}

/** Bitmap resolution segment (`BR`): x and y resolution in dpi (XL20 App. L). */
export const brSegment = (dpi = 300) => ({ id: 'BR', data: Uint8Array.of(dpi >> 8, dpi & 0xff, dpi >> 8, dpi & 0xff) });

/**
 * A TrueType `GT` segment with the head, hhea, hmtx and maxp tables of a font file (FDL §3.4).
 * @param {Uint8Array} ttf TrueType file.
 * @param {string[]} [extra] More tables to include, e.g. ['cmap'].
 * @returns {{id: string, data: Uint8Array}} Segment.
 */
export function gtSegment(ttf, extra = []) {
  const t = sfntTables(ttf);
  return { id: 'GT', data: sfnt(new Map(['head', 'hhea', 'hmtx', 'maxp', ...extra].map((k) => [k, t.get(k)]))) };
}

/**
 * TrueType character data (FDL §4.4: format 1, class 0, 1 or 2; always high byte first).
 * @param {Uint8Array} ttf TrueType file the glyph is taken from.
 * @param {number} gid Glyph index.
 * @param {{cls?: 0|1|2, lsb?: number, advance?: number, tsb?: number}} [o] Class and metrics.
 * @returns {Uint8Array} Character bytes.
 */
export function trueTypeChar(ttf, gid, o = {}) {
  const g = glyfData(sfntTables(ttf), gid);
  const cls = o.cls ?? 0;
  const metrics = cls === 0 ? [] : cls === 1 ? [o.lsb ?? 0, o.advance ?? 0] : [o.lsb ?? 0, o.advance ?? 0, o.tsb ?? 0];
  const head = [1, cls, 0, 0];
  for (const v of [...metrics, gid]) head.push((v >> 8) & 0xff, v & 0xff);
  const out = new Uint8Array(head.length + g.length);
  out.set(head);
  out.set(g, head.length);
  const size = out.length - 2;
  out[2] = size >> 8;
  out[3] = size & 0xff;
  return out;
}
