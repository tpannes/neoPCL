/**
 * PCL XL binary scanner: splits a PCL XL stream into its stream header, operators (each with the
 * attribute list in front of it), embedded data blocks and bytes it cannot read (research X2).
 *
 * Stream syntax (XL20 §2, App. D):
 * - stream header: binding character `(` (multi-byte values high byte first), `)` (low byte
 *   first) or `'` (ASCII binding), then ` HP-PCL XL;class;revision;comment` up to a line feed;
 * - attribute: a data type tag (0xC0–0xE5) with its value, then an attribute ID (0xF8 + one
 *   byte, 0xF9 + two bytes); arrays carry their element count as a ubyte or uint16 value;
 * - operator: one tag 0x41–0xBF that ends the attribute list before it;
 * - embedded data: 0xFA + uint32 length or 0xFB + ubyte length, then the bytes;
 * - white space (0x00, 0x09–0x0D, 0x20) may stand between tags.
 *
 * The scanner is resumable like the PCL tokenizer: scan() reads as many whole rows as the slice
 * holds and returns where to continue; a row cut by the slice end is read again with the next
 * slice. Large embedded data that is not needed may be skipped by count. The UEL
 * (`Esc%-12345X`) ends the stream; it is recognized only where a tag is expected, so data
 * bytes that happen to look like it never end the stream.
 */

import { DATA_TYPES, ATTR_UBYTE, ATTR_UINT16, DATA_LENGTH, DATA_LENGTH_BYTE, isWhiteSpace, isOperatorTag } from './registry.js';

const ESC = 0x1b;
/** Longest stream header line read before it counts as malformed. */
const MAX_HEADER = 256;
/** Largest needed data block collected across slices; bigger ones are skipped. */
const MAX_NEEDED = 16 << 20;

/**
 * @typedef {object} XlAttribute
 * @property {number} id Attribute ID.
 * @property {number} type Data type tag.
 * @property {number|number[]|Uint8Array} value Decoded value: a number, [x, y], [x0, y0, x1, y1],
 *   a Uint8Array (ubyte arrays) or a number array (other arrays).
 * @property {number} offset Offset of the data type tag.
 */

/**
 * @typedef {object} XlEvent
 * @property {'xlheader'|'xlop'|'xldata'|'xlunknown'} kind Row kind.
 * @property {number} offset Job offset of the row.
 * @property {number} length Length in bytes.
 * @property {number} [tag] Operator tag (xlop), unknown byte (xlunknown).
 * @property {XlAttribute[]} [attrs] Attribute list (xlop).
 * @property {number} [dataOffset] Offset of the data bytes (xldata).
 * @property {number} [dataLength] Declared length of the data (xldata).
 * @property {Uint8Array|null} [data] The data if kept (xldata).
 * @property {boolean} [truncated] The job ends inside the row.
 * @property {string} [binding] 'binary-high', 'binary-low' or 'ascii' (xlheader; absent if malformed).
 * @property {number} [protocolClass] Protocol class (xlheader).
 * @property {number} [revision] Protocol revision (xlheader).
 * @property {string} [text] Header line (xlheader).
 * @property {string} [reason] Why bytes are unknown: 'tag', 'attribute', 'value', 'truncated'.
 */

/**
 * Resumable PCL XL scanner.
 */
export class XlScanner {
  /**
   * @param {(e: XlEvent) => void} onEvent Called for every row.
   * @param {{header?: boolean, littleEndian?: boolean, keepData?: boolean,
   *   needData?: (opTag: number, length: number) => boolean}} [o] `header: false` starts in the
   *   body with the given byte order (pages are drawn from the middle of a stream);
   *   `keepData` keeps every data block; otherwise `needData` decides per block.
   */
  constructor(onEvent, o = {}) {
    this.onEvent = onEvent;
    this.expectHeader = o.header !== false;
    this.le = o.littleEndian !== false;
    this.keepData = o.keepData === true;
    this.needData = o.needData ?? (() => false);
    /** Tag of the last operator (the owner of following embedded data). */
    this.lastOp = 0;
  }

  /**
   * Scans a slice from position i.
   * @param {Uint8Array} buf Slice.
   * @param {number} base Job offset of buf[0].
   * @param {number} i Position to start at.
   * @param {boolean} final True if buf reaches the end of the job.
   * @returns {{pos: number, exit?: 'uel'|'foreign', skip?: number}} Where to continue (pos −1 =
   *   need more bytes before anything could be read); `exit` = the stream ended at pos (UEL) or
   *   the rest up to the UEL cannot be read as binary PCL XL (ASCII binding, malformed header);
   *   `skip` = bytes of a data block beyond the slice to skip.
   */
  scan(buf, base, i, final) {
    const n = buf.length;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const start = i;
    const more = (at) => ({ pos: at > start ? at : -1 });
    if (this.expectHeader) {
      const r = this.#header(buf, base, i, final);
      if (r === -1) return more(i);
      if (typeof r === 'object') return r;
      i = r;
    }
    while (i < n) {
      const rowStart = i;
      /** @type {XlAttribute[]} */
      const attrs = [];
      let j = i;
      let result = null;
      for (;;) {
        if (j >= n) {
          if (!final) return more(rowStart);
          // the job ends inside an attribute list (or after white space)
          if (j > rowStart) {
            const ws = attrs.length === 0 && allWhite(buf, rowStart, j);
            if (!ws) this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: j - rowStart, reason: 'truncated', truncated: true });
            else this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: j - rowStart, reason: 'space' });
          }
          return { pos: n };
        }
        const b = buf[j];
        if (isWhiteSpace(b)) {
          j++;
          continue;
        }
        if (b === ESC) {
          if (j + 9 > n && !final) return more(rowStart);
          if (isUel(buf, j)) {
            if (j > rowStart) {
              const ws = attrs.length === 0 && allWhite(buf, rowStart, j);
              this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: j - rowStart, reason: ws ? 'space' : 'attribute' });
            }
            return { pos: j, exit: 'uel' };
          }
          result = this.#unknown(base, rowStart, j + 1, 'tag', b);
          break;
        }
        if (isOperatorTag(b)) {
          this.lastOp = b;
          this.#emit({ kind: 'xlop', offset: base + rowStart, length: j + 1 - rowStart, tag: b, attrs });
          result = j + 1;
          break;
        }
        if (b === DATA_LENGTH || b === DATA_LENGTH_BYTE) {
          let from = rowStart;
          if (attrs.length) {
            // an attribute list without operator: report it, then read the data block
            this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: j - rowStart, reason: 'attribute' });
            from = j;
          }
          const r = this.#data(buf, dv, base, from, j, final);
          if (r === null) return more(from);
          if (r.skip) return r;
          result = r.pos;
          break;
        }
        if (b === 0x28 || b === 0x29 || b === 0x27) {
          // a new stream header where a tag is expected (several streams in one job part)
          if (j > rowStart) {
            const ws = attrs.length === 0 && allWhite(buf, rowStart, j);
            this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: j - rowStart, reason: ws ? 'space' : 'attribute' });
          }
          const r = this.#header(buf, base, j, final);
          if (r === -1) return more(j);
          if (typeof r === 'object') return r;
          result = r;
          break;
        }
        const type = DATA_TYPES.get(b);
        if (!type) {
          result = this.#unknown(base, rowStart, j + 1, 'tag', b);
          break;
        }
        const v = readValue(buf, dv, j, this.le);
        if (v === null) {
          if (!final) return more(rowStart);
          this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: n - rowStart, reason: 'truncated', truncated: true });
          return { pos: n };
        }
        if (v === undefined) {
          // array length with a type other than ubyte/uint16
          result = this.#unknown(base, rowStart, j + 2, 'value', buf[j + 1]);
          break;
        }
        // attribute ID
        let k = skipWhite(buf, v.end);
        if (k >= n && !final) return more(rowStart);
        let id;
        if (buf[k] === ATTR_UBYTE) {
          if (k + 2 > n) {
            if (!final) return more(rowStart);
            result = this.#unknown(base, rowStart, n, 'truncated', buf[k]);
            break;
          }
          id = buf[k + 1];
          k += 2;
        } else if (buf[k] === ATTR_UINT16) {
          if (k + 3 > n) {
            if (!final) return more(rowStart);
            result = this.#unknown(base, rowStart, n, 'truncated', buf[k]);
            break;
          }
          id = dv.getUint16(k + 1, this.le);
          k += 3;
        } else {
          // a value without attribute ID: report the list so far and continue at that byte
          result = this.#unknown(base, rowStart, k, 'attribute', buf[k] ?? 0);
          break;
        }
        attrs.push({ id, type: b, value: v.value, offset: base + j });
        j = k;
      }
      i = result;
    }
    return { pos: n };
  }

  /**
   * Emits an event.
   * @param {XlEvent} e Event.
   * @returns {void}
   */
  #emit(e) {
    this.onEvent(e);
  }

  /**
   * Emits bytes that cannot be read and returns the position after them.
   * @param {number} base Offset of buf[0].
   * @param {number} from First byte of the row.
   * @param {number} to End of the unknown bytes.
   * @param {string} reason Why.
   * @param {number} byte The offending byte.
   * @returns {number} Position to continue at.
   */
  #unknown(base, from, to, reason, byte) {
    this.#emit({ kind: 'xlunknown', offset: base + from, length: to - from, reason, tag: byte });
    return to;
  }

  /**
   * Reads an embedded data block at buf[j].
   * @param {Uint8Array} buf Slice.
   * @param {DataView} dv View of the slice.
   * @param {number} base Offset of buf[0].
   * @param {number} rowStart Start of the row (white space before the block belongs to it).
   * @param {number} j Position of the data tag.
   * @param {boolean} final End of job reached.
   * @returns {{pos: number, skip?: number}|null} Position after the block (and bytes to skip
   *   beyond the slice), or null if more bytes are needed.
   */
  #data(buf, dv, base, rowStart, j, final) {
    const n = buf.length;
    const long = buf[j] === DATA_LENGTH;
    const head = long ? 5 : 2;
    if (j + head > n) {
      if (!final) return null;
      this.#emit({ kind: 'xlunknown', offset: base + rowStart, length: n - rowStart, reason: 'truncated', truncated: true });
      return { pos: n };
    }
    const len = long ? dv.getUint32(j + 1, this.le) : buf[j + 1];
    const d0 = j + head;
    const needed = this.keepData || (len <= MAX_NEEDED && this.needData(this.lastOp, len));
    const e = { kind: 'xldata', offset: base + rowStart, length: d0 + len - rowStart, tag: this.lastOp, dataOffset: base + d0, dataLength: len, data: null };
    if (d0 + len > n) {
      if (final) {
        e.length = n - rowStart;
        e.truncated = true;
        e.data = buf.subarray(d0, n);
        this.#emit(e);
        return { pos: n };
      }
      if (needed && len <= MAX_NEEDED) return null;
      this.#emit(e);
      return { pos: n, skip: d0 + len - n };
    }
    if (needed) e.data = buf.subarray(d0, d0 + len);
    this.#emit(e);
    return { pos: d0 + len };
  }

  /**
   * Reads the stream header at buf[i].
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} i Position.
   * @param {boolean} final End of job reached.
   * @returns {number|{pos: number, exit: string}|-1} Position after the header, an exit (ASCII
   *   binding or malformed header: the rest is not binary PCL XL), or −1 if more bytes are needed.
   */
  #header(buf, base, i, final) {
    const n = buf.length;
    let s = i;
    while (s < n && (buf[s] === 0x0d || buf[s] === 0x0a || buf[s] === 0x20 || buf[s] === 0x09 || buf[s] === 0x0c)) s++;
    let e = s;
    while (e < n && e - s < MAX_HEADER && buf[e] !== 0x0a && buf[e] !== ESC) e++;
    if (e >= n && !final) return -1;
    // the comment of a header can be longer; the header ends with its line
    if (e - s >= MAX_HEADER && /^[()'] ?HP-PCL XL;/.test(String.fromCharCode(...buf.subarray(s, s + 12)))) {
      while (e < n && buf[e] !== 0x0a && buf[e] !== ESC) e++;
      if (e >= n && !final) return -1;
    }
    this.expectHeader = false;
    const end = e < n && buf[e] === 0x0a ? e + 1 : e;
    let text = '';
    for (let k = s; k < e; k++) text += String.fromCharCode(buf[k]);
    text = text.replace(/\r$/, '');
    const m = /^([()'])\s?HP-PCL XL;(\d+);(\d+)/.exec(text);
    const ev = { kind: 'xlheader', offset: base + i, length: end - i, text };
    if (!m) {
      this.#emit(ev);
      return { pos: end, exit: 'foreign' };
    }
    ev.binding = m[1] === '(' ? 'binary-high' : m[1] === ')' ? 'binary-low' : 'ascii';
    ev.protocolClass = Number(m[2]);
    ev.revision = Number(m[3]);
    this.#emit(ev);
    if (ev.binding === 'ascii') return { pos: end, exit: 'foreign' };
    this.le = ev.binding === 'binary-low';
    return end;
  }
}

/**
 * Reads a typed value at buf[j] (j = position of the data type tag).
 * @param {Uint8Array} buf Bytes.
 * @param {DataView} dv View of buf.
 * @param {number} j Position of the tag.
 * @param {boolean} le Low byte first.
 * @returns {{value: number|number[]|Uint8Array, end: number}|null|undefined} Value and the
 *   position after it; null if the bytes end inside it; undefined if an array length is malformed.
 */
export function readValue(buf, dv, j, le) {
  const t = DATA_TYPES.get(buf[j]);
  const n = buf.length;
  let p = j + 1;
  let count = 1;
  if (t.shape === 'xy') count = 2;
  else if (t.shape === 'box') count = 4;
  else if (t.shape === 'array') {
    p = skipWhite(buf, p);
    if (p >= n) return null;
    if (buf[p] === 0xc0) {
      if (p + 2 > n) return null;
      count = buf[p + 1];
      p += 2;
    } else if (buf[p] === 0xc1) {
      if (p + 3 > n) return null;
      count = dv.getUint16(p + 1, le);
      p += 3;
    } else return undefined;
  }
  const end = p + count * t.size;
  if (end > n) return null;
  if (t.shape === 'array' && t.elem === 'ubyte') return { value: buf.subarray(p, end), end };
  const out = new Array(count);
  for (let k = 0; k < count; k++) out[k] = elem(dv, p + k * t.size, t.elem, le);
  return { value: t.shape === 'scalar' ? out[0] : out, end };
}

/**
 * Reads one element.
 * @param {DataView} dv View.
 * @param {number} p Position.
 * @param {string} type Element type.
 * @param {boolean} le Low byte first.
 * @returns {number} Value.
 */
function elem(dv, p, type, le) {
  switch (type) {
    case 'ubyte': return dv.getUint8(p);
    case 'uint16': return dv.getUint16(p, le);
    case 'uint32': return dv.getUint32(p, le);
    case 'sint16': return dv.getInt16(p, le);
    case 'sint32': return dv.getInt32(p, le);
    default: return dv.getFloat32(p, le);
  }
}

/**
 * Position of the next byte that is no white space (it may stand before any tag, XL20 §2.8.3.5).
 * @param {Uint8Array} buf Bytes.
 * @param {number} i Position.
 * @returns {number} Position.
 */
function skipWhite(buf, i) {
  while (i < buf.length && isWhiteSpace(buf[i])) i++;
  return i;
}

/**
 * True if every byte in [from, to) is white space.
 * @param {Uint8Array} buf Bytes.
 * @param {number} from Start.
 * @param {number} to End.
 * @returns {boolean} Result.
 */
function allWhite(buf, from, to) {
  for (let k = from; k < to; k++) if (!isWhiteSpace(buf[k])) return false;
  return true;
}

/**
 * True if buf[i] starts the Universal Exit Language `Esc%-12345X`.
 * @param {Uint8Array} buf Bytes.
 * @param {number} i Position of Esc.
 * @returns {boolean} Result.
 */
export function isUel(buf, i) {
  return buf[i] === ESC && buf[i + 1] === 0x25 && buf[i + 2] === 0x2d && buf[i + 3] === 0x31 && buf[i + 4] === 0x32
    && buf[i + 5] === 0x33 && buf[i + 6] === 0x34 && buf[i + 7] === 0x35 && buf[i + 8] === 0x58;
}

/**
 * Scans a whole byte range in memory (pages, streams, inspector rows).
 * @param {Uint8Array} bytes The bytes.
 * @param {number} base Job offset of bytes[0].
 * @param {{littleEndian: boolean, header?: boolean}} o Byte order; `header` if the range starts
 *   with a stream header.
 * @returns {XlEvent[]} Rows.
 */
export function scanAll(bytes, base, o) {
  const out = [];
  const sc = new XlScanner((e) => out.push(e), { header: o.header === true, littleEndian: o.littleEndian, keepData: true });
  let i = 0;
  while (i < bytes.length) {
    const r = sc.scan(bytes, base, i, true);
    if (r.exit === 'uel') break;
    if (r.exit === 'foreign' || r.pos <= i) break;
    i = r.pos;
  }
  return out;
}
