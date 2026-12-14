/**
 * PCL XL rows for the inspector (FR-050–FR-053, contracts "CommandView" and "commandDetail"):
 * the operator name with its decoded attribute list, enumerations by name, arrays shortened with
 * their count, the data block of an operator and related rows.
 */

import { KIND, KIND_NAMES, FLAG } from '../pcl/command-index.js';
import { OPERATORS, DATA_TYPES, XL_ID_BASE, attributeDef, enumValueName } from './registry.js';
import { scanAll } from './scanner.js';
import { str } from './attrs.js';

/** Attributes whose byte arrays are shown as text. */
const TEXT_ATTRS = new Set(['FontName', 'StreamName', 'TextData', 'MediaType', 'MediaSize', 'MediaDestination', 'CommentData', 'PCLSelectFont']);
/** Array elements shown before an array is shortened. */
const MAX_ELEMS = 8;

/**
 * True if a command row belongs to PCL XL.
 * @param {import('../pcl/command-index.js').CommandIndex} c Command index.
 * @param {number} r Row.
 * @returns {boolean} Result.
 */
export function isXlRow(c, r) {
  const k = c.kind[r];
  return k === KIND.xlheader || k === KIND.xlop || k === KIND.xldata;
}

/**
 * Formats a number for display (reals rounded to 4 decimals).
 * @param {number} v Number.
 * @returns {string} Text.
 */
function fmt(v) {
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000);
}

/**
 * Formats an attribute value: enumerations by name, text arrays quoted, long arrays shortened.
 * @param {import('./scanner.js').XlAttribute} a Attribute.
 * @param {number} opTag Operator tag.
 * @returns {{name: string, value: string, enumName?: string, type: string}} Display form.
 */
export function formatAttribute(a, opTag) {
  const def = attributeDef(a.id, opTag);
  const type = DATA_TYPES.get(a.type)?.name ?? '?';
  const name = def?.name ?? `Attribute ${a.id}`;
  const v = a.value;
  if (typeof v === 'number') {
    const en = enumValueName(def?.enumName, v);
    return { name, type, value: en ?? fmt(v), enumName: en };
  }
  if (TEXT_ATTRS.has(name) && v instanceof Uint8Array) {
    const s = str(v.length > 64 ? v.subarray(0, 64) : v).replace(/[\x00-\x1f\x7f]/g, (ch) => (ch === '\x1b' ? 'Esc' : '·'));
    return { name, type, value: `"${s}${v.length > 64 ? '…' : ''}"` + (v.length > 64 ? ` (${v.length} bytes)` : '') };
  }
  const list = Array.from(v.length > MAX_ELEMS ? v.subarray?.(0, MAX_ELEMS) ?? v.slice(0, MAX_ELEMS) : v, fmt);
  const more = v.length > MAX_ELEMS ? `, … (${v.length} values)` : '';
  if (name === 'CharSubModeArray' && v.length) list[0] = enumValueName('CharSubModeArray', v[0]) ?? list[0];
  return { name, type, value: `[${list.join(', ')}${more}]` };
}

/**
 * Decodes one PCL XL row from its bytes.
 * @param {Uint8Array} bytes Bytes of the row (whole, or its start).
 * @param {number} offset Job offset of the row.
 * @param {boolean} littleEndian Byte order of the stream.
 * @returns {import('./scanner.js').XlEvent|null} The operator or data row, or null.
 */
export function decodeXlRow(bytes, offset, littleEndian) {
  const ev = scanAll(bytes, offset, { littleEndian });
  return ev.find((e) => e.kind === 'xlop' || e.kind === 'xldata') ?? null;
}

/**
 * Builds the inspector view of a PCL XL row.
 * @param {import('../pcl/command-index.js').CommandIndex} c Command index.
 * @param {number} r Row.
 * @param {Uint8Array|null} bytes Bytes of the row (at least the attribute list for full text).
 * @param {boolean} littleEndian Byte order of the row's stream.
 * @returns {object} CommandView.
 */
export function xlCommandView(c, r, bytes, littleEndian) {
  const kind = KIND_NAMES[c.kind[r]];
  const flags = c.flags[r];
  const base = {
    row: r, offset: c.offset[r], length: c.size[r], kind, page: c.page[r], value: Number.isNaN(c.value[r]) ? null : c.value[r],
    key: null, params: [], attributes: [], inMacro: false, inStream: (flags & FLAG.inStream) !== 0, truncated: (flags & FLAG.truncated) !== 0,
  };
  if (kind === 'xlheader') {
    let text = 'PCL XL stream header';
    if (bytes) {
      let s = '';
      for (const b of bytes) {
        if (b === 0x0a || b === 0x0d) break;
        s += String.fromCharCode(b);
      }
      text = s.trim() || text;
    }
    return { ...base, name: 'Stream header', group: 'session', text };
  }
  const tag = c.registryId[r] - XL_ID_BASE;
  const op = OPERATORS.get(tag);
  if (kind === 'xldata') {
    const n = c.value[r];
    return { ...base, name: 'Data', group: op?.group ?? 'unknown', text: `<${n.toLocaleString('en-US').replaceAll(',', ' ')} ${n === 1 ? 'byte' : 'bytes'}>`, key: op?.name ?? null };
  }
  const name = op?.name ?? `Operator 0x${tag.toString(16).padStart(2, '0')}`;
  let attributes = [];
  let complete = true;
  if (bytes) {
    const e = decodeXlRow(bytes, c.offset[r], littleEndian);
    if (e?.kind === 'xlop') attributes = e.attrs.map((a) => formatAttribute(a, tag));
    else complete = false;
  }
  const list = attributes.map((a) => `${a.name} = ${a.value}`).join(', ');
  const text = `${name}(${list}${complete ? '' : '…'})`;
  return { ...base, name, group: op?.group ?? 'unknown', key: name, text, attributes };
}

/** The operator that opens the block of a Read or End operator. */
const BLOCK_BEGIN = {
  ReadImage: 'BeginImage', EndImage: 'BeginImage', ReadRastPattern: 'BeginRastPattern', EndRastPattern: 'BeginRastPattern',
  ReadChar: 'BeginChar', EndChar: 'BeginChar', ReadFontHeader: 'BeginFontHeader', EndFontHeader: 'BeginFontHeader',
  ReadStream: 'BeginStream', EndStream: 'BeginStream', ScanLineRel: 'BeginScan', EndScan: 'BeginScan',
};
/** The operator that closes a block. */
const BLOCK_END = {
  BeginImage: 'EndImage', BeginRastPattern: 'EndRastPattern', BeginChar: 'EndChar', BeginFontHeader: 'EndFontHeader',
  BeginStream: 'EndStream', BeginScan: 'EndScan',
};

/**
 * The Begin operator of the block a row belongs to (BeginImage for ReadImage, EndImage and their
 * data rows, and so on); the row itself if it is a Begin operator.
 * @param {import('../pcl/command-index.js').CommandIndex} c Command index.
 * @param {number} r Row.
 * @returns {number} Row of the Begin operator, or −1 if the row is in no block.
 */
export function xlBeginRow(c, r) {
  let k = r;
  // a data row belongs to the operator before it
  while (k >= 0 && c.kind[k] === KIND.xldata) k--;
  if (k < 0 || c.kind[k] !== KIND.xlop) return -1;
  const own = OPERATORS.get(c.registryId[k] - XL_ID_BASE)?.name;
  if (own && BLOCK_END[own]) return k;
  const begin = BLOCK_BEGIN[own];
  if (!begin) return -1;
  const inStream = c.flags[k] & FLAG.inStream;
  for (let j = k - 1; j >= 0 && j > k - 100000; j--) {
    if (c.kind[j] !== KIND.xlop || (c.flags[j] & FLAG.inStream) !== inStream) continue;
    const name = OPERATORS.get(c.registryId[j] - XL_ID_BASE)?.name;
    if (name === begin) return j;
    if (name === BLOCK_END[begin] || name === 'EndPage' || name === 'BeginPage') return -1;
  }
  return -1;
}

/**
 * The bytes an embedded data row carries: they start after its data tag and length prefix (white
 * space may come before the tag) and run for the declared length, or to the end of the row when
 * the job ends early; a stream definition's row ends at the prefix, its data are rows of their own.
 * @param {import('../pcl/command-index.js').CommandIndex} c Command index.
 * @param {number} d Data row.
 * @param {Uint8Array} head First bytes of the row.
 * @returns {{offset: number, length: number, declared: number, row: number}} Data block.
 */
export function dataRange(c, d, head) {
  let i = 0;
  while (i < head.length && head[i] !== 0xfa && head[i] !== 0xfb) i++;
  const prefix = i < head.length ? i + (head[i] === 0xfa ? 5 : 2) : c.size[d] - (c.size[d] > c.value[d] ? c.value[d] : 0);
  const declared = c.value[d];
  const rest = c.size[d] - prefix;
  const cut = (c.flags[d] & FLAG.truncated) !== 0;
  const length = rest <= 0 && !cut ? declared : Math.max(0, Math.min(declared, rest));
  return { offset: c.offset[d] + prefix, length, declared, row: d };
}

/**
 * Detail of a PCL XL row for the inspector.
 * @param {import('../pcl/command-index.js').CommandIndex} c Command index.
 * @param {number} r Row.
 * @param {Uint8Array} bytes Bytes of the row (up to 64 KB).
 * @param {boolean} littleEndian Byte order.
 * @param {Uint8Array} [dataHead] First bytes of the data row after an operator row.
 * @returns {{fields: object[], dataBlock: {offset: number, length: number}|null, links: {label: string, row: number}[],
 *   spec: string|null}} Decoded attributes as fields, the data block, related rows and reference.
 */
export function xlCommandDetail(c, r, bytes, littleEndian, dataHead = new Uint8Array(0)) {
  const kind = c.kind[r];
  const tag = c.registryId[r] - XL_ID_BASE;
  const op = OPERATORS.get(tag);
  const links = [];
  let dataBlock = null;
  let fields = [];
  if (kind === KIND.xlop) {
    const e = decodeXlRow(bytes, c.offset[r], littleEndian);
    fields = (e?.attrs ?? []).map((a) => {
      const f = formatAttribute(a, tag);
      return { name: f.name, value: f.value, type: f.type, meaning: f.enumName ?? null };
    });
    if (r + 1 < c.length && c.kind[r + 1] === KIND.xldata) {
      const d = r + 1;
      dataBlock = dataRange(c, d, dataHead);
      links.push({ row: d, label: 'Data block' });
    }
    // ReadImage/ReadRastPattern/ReadChar/ReadFontHeader/ReadStream ↔ the Begin operator
    const b = xlBeginRow(c, r);
    if (b >= 0 && b !== r) links.push({ row: b, label: OPERATORS.get(c.registryId[b] - XL_ID_BASE).name });
    // the Begin operator → its first Read operator
    const read = { BeginImage: 'ReadImage', BeginRastPattern: 'ReadRastPattern', BeginScan: 'ScanLineRel' }[op?.name];
    if (read) {
      const end = BLOCK_END[op.name];
      for (let k = r + 1; k < c.length && k < r + 100000; k++) {
        if (c.kind[k] !== KIND.xlop) continue;
        const name = OPERATORS.get(c.registryId[k] - XL_ID_BASE)?.name;
        if (name === read) {
          links.push({ row: k, label: read });
          break;
        }
        if (name === end || name === 'EndPage') break;
      }
    }
  } else if (kind === KIND.xldata) {
    for (let k = r - 1; k >= 0; k--) {
      if (c.kind[k] === KIND.xlop) {
        links.push({ row: k, label: 'Operator' });
        break;
      }
      if (c.kind[k] !== KIND.xldata) break;
    }
    dataBlock = dataRange(c, r, bytes);
  } else if (kind === KIND.xlheader) {
    let s = '';
    for (const b of bytes) {
      if (b === 0x0a) break;
      s += String.fromCharCode(b);
    }
    const m = /^\s*([()'])\s?HP-PCL XL;(\d+);(\d+);?(.*)$/.exec(s.replace(/\r$/, ''));
    if (m) {
      fields = [
        { name: 'Binding', value: m[1] === '(' ? 'binary, high byte first' : m[1] === ')' ? 'binary, low byte first' : 'ASCII', type: 'header' },
        { name: 'Protocol class', value: `${m[2]}.${m[3]}`, type: 'header' },
      ];
      if (m[4]) fields.push({ name: 'Comment', value: m[4].trim(), type: 'header' });
    }
  }
  return { fields, dataBlock, links, spec: kind === KIND.xlheader ? 'XL20 §2.2' : op?.spec ?? null };
}

/**
 * Finds the byte order of the PCL XL stream that contains an offset. A stored stream can have a
 * header, and with it a byte order, of its own (XL21 §4).
 * @param {{start: number, end: number, littleEndian: boolean, inner?: {start: number, end?: number,
 *   littleEndian: boolean}[]}[]} streams Streams of the job.
 * @param {number} offset Byte offset.
 * @param {boolean} [inStream] The row belongs to the data of a stored stream.
 * @returns {boolean} True if low byte first (also the default).
 */
export function streamOrderAt(streams, offset, inStream = false) {
  let le = true;
  for (const s of streams ?? []) {
    if (s.start > offset) break;
    le = s.littleEndian;
    if (inStream) for (const x of s.inner ?? []) if (x.start <= offset && offset < (x.end ?? Infinity)) le = x.littleEndian;
  }
  return le;
}
