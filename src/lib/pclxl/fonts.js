/**
 * PCL XL fonts (XL20 App. L, App. O, App. P; "Downloading Soft Fonts in PCL XL 2.0" = FDL;
 * research X10): the format 0 font header and its segments, bitmap (format 0) and TrueType
 * (format 1, classes 0–2) characters, and the names of the printer-resident fonts with the
 * substitute that draws them. Font data is always high byte first (XL20 §2.8.2).
 */

import { TrueTypeFont } from '../fonts/truetype.js';
import { substituteFile } from '../fonts/substitutes.js';

/**
 * @typedef {object} XlFontHeader
 * @property {number} format Header format (0).
 * @property {number} orientation Bitmap orientation 0–3.
 * @property {number} symbolSet Mapping (PCL symbol set value, e.g. 590 = Unicode, 629 = 19U).
 * @property {number} scaling Font scaling technology: 1 TrueType, 254 bitmap.
 * @property {boolean} bitmap Bitmap font.
 * @property {number} chars Number of characters.
 * @property {Map<string, Uint8Array>} segments Segments by two-letter name (BR, GT, GC, VT, VR, VI).
 * @property {number} resolutionX Bitmap resolution across (BR segment, dots per inch).
 * @property {number} resolution Bitmap resolution down.
 * @property {Map<string, Uint8Array>|null} tables TrueType tables of the GT segment.
 * @property {string|null} error Problem found, if any.
 */

/**
 * Unsigned 16-bit value, high byte first.
 * @param {Uint8Array} d Bytes.
 * @param {number} p Position.
 * @returns {number} Value.
 */
const u16 = (d, p) => ((d[p] << 8) | d[p + 1]) >>> 0;
/**
 * Signed 16-bit value, high byte first.
 * @param {Uint8Array} d Bytes.
 * @param {number} p Position.
 * @returns {number} Value.
 */
const s16 = (d, p) => (u16(d, p) << 16) >> 16;
/**
 * Unsigned 32-bit value, high byte first.
 * @param {Uint8Array} d Bytes.
 * @param {number} p Position.
 * @returns {number} Value.
 */
const u32 = (d, p) => ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;

/**
 * Parses a format 0 font header with its segments (FDL §3.3, §3.4: segment ID uint16, size
 * uint32, data; the NULL segment 0xFFFF ends the list).
 * @param {Uint8Array} d Header bytes (all ReadFontHeader blocks joined).
 * @returns {XlFontHeader} Header.
 */
export function parseFontHeader(d) {
  const h = {
    format: d[0] ?? 0, orientation: d[1] ?? 0, symbolSet: d.length >= 4 ? u16(d, 2) : 0, scaling: d[4] ?? 0,
    bitmap: d[4] === 254, chars: d.length >= 8 ? u16(d, 6) : 0, segments: new Map(), resolutionX: 300, resolution: 300, tables: null, error: null,
  };
  if (d.length < 8) {
    h.error = 'the font header is shorter than 8 bytes';
    return h;
  }
  if (h.format !== 0) h.error = `font header format ${h.format} is not 0`;
  let p = 8;
  let ended = false;
  while (p + 6 <= d.length) {
    const id = u16(d, p);
    const size = u32(d, p + 2);
    if (id === 0xffff) {
      ended = true;
      break;
    }
    if (p + 6 + size > d.length) {
      h.error = `segment ${String.fromCharCode(id >> 8, id & 255)} is longer than the font header`;
      break;
    }
    h.segments.set(String.fromCharCode(id >> 8, id & 255), d.subarray(p + 6, p + 6 + size));
    p += 6 + size;
  }
  if (!ended && p < d.length && !h.error) h.error = 'a segment header is cut off at the end of the font header';
  const br = h.segments.get('BR');
  if (br && br.length >= 4) {
    h.resolutionX = u16(br, 0) || u16(br, 2) || 300;
    h.resolution = u16(br, 2) || u16(br, 0) || 300;
  }
  if (!h.bitmap) {
    const gt = h.segments.get('GT');
    if (!gt) h.error ??= 'the TrueType font header has no GT segment';
    else {
      try {
        h.tables = tableDirectory(gt);
        // without it the size of the font is not known: characters are drawn as with 2048 units
        // per em (IllegalGlobalTrueTypeSegment, XL20 App. K)
        if ((h.tables.get('head')?.length ?? 0) < HEAD_BYTES) {
          h.error ??= 'GT segment: the head table is missing or too short';
          h.tables.set('head', defaultHead());
        }
      } catch (e) {
        h.error ??= `GT segment: ${e.message}`;
      }
    }
  } else if (!br) h.error ??= 'the bitmap font header has no BR segment';
  return h;
}

/** Length of a TrueType `head` table. */
const HEAD_BYTES = 54;

/**
 * Reads the TrueType table directory of a GT segment (offsets relative to the segment).
 * @param {Uint8Array} b Segment data.
 * @returns {Map<string, Uint8Array>} Tables by tag.
 */
function tableDirectory(b) {
  if (b.length < 12) throw new Error('table directory too short');
  const n = u16(b, 4);
  const out = new Map();
  for (let i = 0; i < n; i++) {
    const r = 12 + 16 * i;
    if (r + 16 > b.length) break;
    const tag = String.fromCharCode(b[r], b[r + 1], b[r + 2], b[r + 3]);
    const off = u32(b, r + 8);
    const len = u32(b, r + 12);
    if (off + len <= b.length) out.set(tag, b.subarray(off, off + len));
  }
  return out;
}

/**
 * @typedef {object} XlBitmapChar
 * @property {'bitmap'} kind Kind.
 * @property {number} left Left offset (dots from the origin to the image's left edge).
 * @property {number} top Top offset (dots from the baseline up to the image's top row).
 * @property {number} width Width in dots.
 * @property {number} height Height in dots.
 * @property {number} stride Bytes per row.
 * @property {Uint8Array} bits Rows, 1 = black.
 */

/**
 * @typedef {object} XlTrueTypeChar
 * @property {'truetype'} kind Kind.
 * @property {number} cls Class 0, 1 or 2.
 * @property {number} gid TrueType glyph ID.
 * @property {number|null} advance Advance width in font units (classes 1, 2).
 * @property {Uint8Array} data `glyf` data.
 */

/**
 * Parses a downloaded character (FDL §4.3 bitmap format 0 class 0; §4.4 TrueType format 1
 * classes 0, 1, 2).
 * @param {Uint8Array} d Character data.
 * @returns {XlBitmapChar|XlTrueTypeChar|null} Character, or null if malformed.
 */
export function parseChar(d) {
  if (d.length < 2) return null;
  if (d[0] === 0) {
    if (d.length < 10) return null;
    const width = u16(d, 6);
    const height = u16(d, 8);
    const stride = (width + 7) >> 3;
    const bits = new Uint8Array(stride * height);
    bits.set(d.subarray(10, 10 + bits.length));
    return { kind: 'bitmap', left: s16(d, 2), top: s16(d, 4), width, height, stride, bits };
  }
  if (d[0] === 1) {
    const cls = d[1];
    if (d.length < 4) return null;
    const end = Math.min(d.length, u16(d, 2) + 2);
    const head = cls === 0 ? 6 : cls === 1 ? 10 : cls === 2 ? 12 : -1;
    if (head < 0 || d.length < head) return null;
    return { kind: 'truetype', cls, gid: u16(d, head - 2), advance: cls === 0 ? null : u16(d, 6), data: d.subarray(head, Math.max(head, end)) };
  }
  return null;
}

/**
 * A downloaded TrueType font: the GT tables plus the glyphs of the characters downloaded before
 * the place in the job that is drawn. Composite glyphs find their parts by glyph ID, also the
 * special glyphs sent with the character code 0xFFFF (FDL §4.4.2).
 */
export class XlTrueType {
  /**
   * @param {XlFontHeader} header Parsed header with tables.
   * @param {{at: number, data: Uint8Array}[]} loads Characters downloaded to the font, in job
   *   order (the index may still add some).
   */
  constructor(header, loads) {
    this.loads = loads;
    /** Number of downloads taken over. */
    this.count = 0;
    /** @type {Map<number, Uint8Array>} Glyph data by glyph ID. */
    this.glyphs = new Map();
    this.ttf = new TrueTypeFont(header.tables ?? new Map([['head', defaultHead()]]), { glyphData: (gid) => this.glyphs.get(gid) ?? null });
  }

  /**
   * Makes the glyphs those downloaded before an offset; a later download of a glyph ID replaces
   * the earlier one.
   * @param {number} at Job offset.
   * @returns {void}
   */
  sync(at) {
    const { loads } = this;
    const before = this.count;
    if (before && loads[before - 1].at > at) {
      // an earlier place of the job: start again
      this.count = 0;
      this.glyphs.clear();
    }
    while (this.count < loads.length && loads[this.count].at <= at) {
      const c = parseChar(loads[this.count++].data);
      if (c?.kind === 'truetype') this.glyphs.set(c.gid, c.data);
    }
    // outlines may be parts of others
    if (this.count !== before) this.ttf.outlines.clear();
  }
}

/**
 * A minimal `head` table (units per em 2048) for a GT segment without one.
 * @returns {Uint8Array} Table.
 */
function defaultHead() {
  const h = new Uint8Array(HEAD_BYTES);
  h[18] = 0x08;
  return h;
}

// ------------------------------------------------------------------ resident fonts (App. P)

/**
 * Base names of the LaserJet resident fonts (XL20 App. P) → substitute class. The name field is
 * 16 bytes: the base name left-justified, the enhancement (Bd, It, BdIt, Md, Xb, Cd…, Hlb, Krsv)
 * right-justified.
 */
const RESIDENT = new Map([
  ['Albertus', 'sans'], ['AntiqOlive', 'sans'], ['Arial', 'sans'], ['CG Omega', 'sans'], ['CG Times', 'serif'],
  ['Clarendon', 'serif'], ['Coronet', 'serif'], ['Courier', 'mono'], ['Garamond', 'serif'], ['LetterGothic', 'mono'],
  ['Line Printer', 'mono'], ['Marigold', 'serif'], ['Symbol', 'sans'], ['TimeNewRmn', 'serif'], ['Univers', 'sans'],
  ['Wingdings', 'sans'], ['Helvetica', 'sans'], ['Times', 'serif'], ['CourierNew', 'mono'],
]);

/**
 * @typedef {object} ResidentFont
 * @property {string} name The name as sent (trimmed).
 * @property {string} base Base name.
 * @property {boolean} known Listed in App. P.
 * @property {'sans'|'serif'|'mono'} cls Substitute class.
 * @property {boolean} bold Bold.
 * @property {boolean} italic Italic.
 * @property {string} file Substitute file.
 */

/**
 * Classifies a printer-resident font name (App. P) and chooses its substitute; unknown names
 * get a class from words in the name (style hint).
 * @param {string} name Font name (16 bytes, padded with spaces).
 * @returns {ResidentFont} Resident font.
 */
export function residentFont(name) {
  const trimmed = name.replace(/\0/g, '').trim();
  const m = /^(.*?)\s{2,}(\S+)$/.exec(trimmed) ?? /^(\S+(?: \S+)?)\s+((?:Bd|It|BdIt|Md|MdIt|Xb|Hlb|Krsv|KrsvHlb|Cd\w*))$/.exec(trimmed);
  const base = (m ? m[1] : trimmed).trim();
  const enh = m ? m[2] : '';
  let key = [...RESIDENT.keys()].find((k) => base === k || base.startsWith(`${k} `));
  const known = !!key;
  let cls = known ? RESIDENT.get(key) : null;
  if (!cls) {
    const n = trimmed.toLowerCase();
    if (/courier|mono|letter ?gothic|line ?printer|typewriter|consol/.test(n)) cls = 'mono';
    else if (/times|roman|rmn|serif|garamond|book|century|georgia|cambria|antiqua|palatino|bodoni|clarendon/.test(n)) cls = 'serif';
    else cls = 'sans';
    key = base;
  }
  const words = `${enh} ${base}`;
  const bold = /Bd|Bold|Xb|Hlb|Black|Heavy|Demi/i.test(words) || /bold/i.test(trimmed);
  const italic = /It|Krsv|Obl|Italic|Kursiv/i.test(enh) || /italic|oblique/i.test(trimmed);
  return { name: trimmed, base, known, cls, bold, italic, file: substituteFile(cls, bold, italic) };
}

/**
 * The user font assigned to a printer font requested by name (FR-032): user fonts given for a
 * name (a string typeface) match the name as sent, else its base name with the same weight and
 * style.
 * @param {{typeface: number|string}[]} user User fonts.
 * @param {string} name Requested font name.
 * @returns {object|undefined} User font.
 */
export function xlUserFont(user, name) {
  const named = (user ?? []).filter((u) => typeof u.typeface === 'string');
  if (!named.length) return undefined;
  const r = residentFont(name);
  return named.find((u) => residentFont(u.typeface).name === r.name)
    ?? named.find((u) => {
      const q = residentFont(u.typeface);
      return q.base === r.base && q.bold === r.bold && q.italic === r.italic;
    });
}
