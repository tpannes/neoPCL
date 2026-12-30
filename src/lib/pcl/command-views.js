/**
 * Command views for the inspector: readable text of each command row (`Esc*p1200X`, `<FF>`,
 * quoted text), its name, group and decoded parameters, and filters over the command index
 * (FR-050, FR-052, FR-054).
 */

import { REGISTRY, BY_KEY } from './registry/index.js';
import { KIND_NAMES, KIND, FLAG } from './command-index.js';
import { OPERATORS, XL_ID_BASE } from '../pclxl/registry.js';

/** Registry id of the UEL command (`Esc%-12345X`), listed with the PJL lines. */
const UEL_ID = BY_KEY.get('%X').id;

/** Longest text shown for a text run in the list. */
const TEXT_PREVIEW = 40;

/**
 * Formats a value field.
 * @param {number} v Value.
 * @param {boolean} signed Written with a sign.
 * @returns {string} Text.
 */
function formatValue(v, signed) {
  const s = Number.isInteger(v) ? String(v) : String(Math.round(v * 10000) / 10000);
  return signed && v >= 0 ? `+${s}` : s;
}

/**
 * Builds the view of one row.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} r Row.
 * @param {Uint8Array|null} bytes Bytes of the row (at least its first bytes), if read.
 * @returns {object} CommandView.
 */
export function commandView(c, r, bytes) {
  const e = REGISTRY[c.registryId[r]];
  const kind = KIND_NAMES[c.kind[r]];
  const value = Number.isNaN(c.value[r]) ? null : c.value[r];
  const flags = c.flags[r];
  let text;
  if (kind === 'param' && e && e.key !== 'UNKNOWN') {
    if (e.key.endsWith('ID') && bytes) text = printable(bytes, 0, Math.min(bytes.length, 12));
    else text = e.sequence.replace('#', formatValue(value ?? 0, (flags & FLAG.signed) !== 0));
  } else if (kind === 'control' || kind === 'escape2' || kind === 'uel') {
    text = e ? e.sequence : `Esc${bytes ? String.fromCharCode(bytes[1] ?? 63) : '?'}`;
  } else if (kind === 'text' || kind === 'pjl') {
    text = bytes ? `"${printable(bytes, 0, Math.min(bytes.length, TEXT_PREVIEW))}${c.size[r] > TEXT_PREVIEW ? '…' : ''}"` : '"…"';
    if (kind === 'pjl') text = text.slice(1, -1);
  } else if (bytes) {
    text = printable(bytes, 0, Math.min(bytes.length, 24));
  } else text = kind;
  return {
    row: r, offset: c.offset[r], length: c.size[r], kind, text,
    name: e?.name ?? (kind === 'param' || kind === 'escape2' ? 'Unknown escape sequence' : kind),
    group: e?.group ?? (kind === 'pjl' ? 'pjl' : 'unknown'), key: e?.key ?? null, value, page: c.page[r],
    params: kind === 'param' && value !== null && e && e.key !== 'UNKNOWN'
      ? [{ name: 'Value', value, unit: e.unit ?? null, meaning: e.values?.[value] ?? null }] : [],
    inMacro: (flags & FLAG.inMacro) !== 0, truncated: (flags & FLAG.truncated) !== 0,
  };
}

const ID = Object.fromEntries(['*cD', '*cE', '&fY', '&fX', '%B', '%A'].map((k) => [k, BY_KEY.get(k).id]));
const GROUP_OF = REGISTRY.map((e) => e.group);

/**
 * @typedef {object} Section
 * @property {'pjl'|'setup'|'page'|'end'|'font'|'macro'|'raster'|'hpgl'|'xlstream'|'xlfont'|'image'|'xlstreamdef'} type
 *   Kind of block (`xlstream`: a PCL XL part outside pages; `xlfont`, `image`, `xlstreamdef`: PCL
 *   XL font downloads, images and raster patterns, user-defined streams).
 * @property {0|1} level 0 = PJL or page, 1 = block inside a page.
 * @property {number} first First row.
 * @property {number} last Last row (inclusive).
 * @property {number} page Page number of the rows.
 * @property {number|string|null} id Font or macro ID (PCL XL: font or stream name), if known.
 * @property {number} count Characters (font), rows (raster) or commands (others).
 */

/**
 * Splits the command list into the blocks the inspector groups it by (FR-051): PJL, pages, and
 * inside pages font downloads, macro definitions, raster images and HP-GL/2. One pass over the
 * columns, so millions of rows stay fast.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {number} pageCount Number of pages of the job.
 * @returns {Section[]} Sections in row order (a level-1 section follows the level-0 section that
 *   contains it).
 */
export function buildOutline(c, pageCount) {
  const out = [];
  let top = null;
  let sub = null;
  let fontId = null;
  let macroId = null;
  /** Open PCL XL block: {type, end: operator name that closes it}. */
  let xlBlock = null;
  /** True between PCL XL BeginPage and EndPage. */
  let xlInPage = false;
  const close = () => {
    // raster settings without transferred rows (e.g. resolution set early) are no image
    if (sub && !(sub.type === 'raster' && sub.count === 0)) out.push(sub);
    sub = null;
  };
  for (let r = 0; r < c.length; r++) {
    const kind = c.kind[r];
    const page = c.page[r];
    const pjl = kind === KIND.pjl || kind === KIND.uel;
    // rows inside a stream definition belong to it; its operators open no blocks of their own
    const inStream = (c.flags[r] & FLAG.inStream) !== 0;
    const xlRow = kind === KIND.xlheader || kind === KIND.xlop || kind === KIND.xldata || inStream;
    const xlName = kind === KIND.xlop && !inStream ? OPERATORS.get(c.registryId[r] - XL_ID_BASE)?.name : null;
    // PCL XL rows outside pages (session, font downloads between pages) form an `xlstream` block
    let type = pjl ? 'pjl' : page === 0 ? 'setup' : page > pageCount ? 'end' : 'page';
    if (xlName === 'BeginPage') xlInPage = true;
    if (pjl) xlInPage = false;
    if (xlRow && !xlInPage) type = 'xlstream';
    if (xlName === 'EndPage') xlInPage = false;
    if (!top || top.type !== type || (type === 'page' && top.page !== page)) {
      close();
      top = { type, level: 0, first: r, last: r, page, id: null, count: 0 };
      out.push(top);
    }
    top.last = r;
    top.count++;
    const reg = c.registryId[r];
    const value = c.value[r];
    if (reg === ID['*cD']) fontId = value;
    if (reg === ID['&fY']) macroId = value;
    let block = null;
    if (xlRow) {
      if (xlName && XL_BLOCK_START[xlName]) xlBlock = { ...XL_BLOCK_START[xlName], id: null };
      block = xlBlock?.type ?? null;
      if (xlBlock && xlName === xlBlock.end) xlBlock = { ...xlBlock, closing: true };
    } else if (pjl) block = null;
    else if ((c.flags[r] & FLAG.inMacro) !== 0 || (reg === ID['&fX'] && value === 0)) block = 'macro';
    else if (reg === ID['&fY'] && r + 1 < c.length && c.registryId[r + 1] === ID['&fX'] && c.value[r + 1] === 0) block = 'macro';
    else if (kind === KIND.hpgl || reg === ID['%B']) block = 'hpgl';
    else if (reg === ID['%A'] && sub?.type === 'hpgl') block = 'hpgl';
    else if (reg !== 0xffff && GROUP_OF[reg] === 'softfont') block = 'font';
    else if (reg !== 0xffff && GROUP_OF[reg] === 'raster') block = 'raster';
    // each definition is a block of its own, even right after one of the same type (a font's
    // characters stay with its header)
    const starts = xlName && XL_BLOCK_START[xlName] && xlName !== 'BeginChar';
    if (block !== sub?.type || starts || sub.ended || (block === 'font' && reg === ID['*cD'] && sub && sub.id !== value && sub.count > 0)) {
      close();
      if (block) sub = { type: block, level: 1, first: r, last: r, page, id: null, count: 0 };
    }
    if (xlBlock?.closing) xlBlock = null;
    if (!sub) continue;
    sub.last = r;
    if (xlRow) {
      if (xlName === 'ReadChar' || xlName === 'ReadImage' || xlName === 'ReadRastPattern' || xlName === 'ReadStream') sub.count++;
    } else if (block === 'font') {
      sub.id = fontId;
      const key = REGISTRY[reg]?.key;
      if (key === '(sW') sub.count++;
    } else if (block === 'macro') {
      sub.id = macroId;
      sub.count++;
      // the command that ends a definition is part of its block
      if (reg === ID['&fX'] && value === 1) sub.ended = true;
    } else if (block === 'raster') {
      const key = REGISTRY[reg]?.key;
      if (key === '*bW' || key === '*bV') sub.count++;
    } else sub.count++;
  }
  close();
  return out;
}

/** PCL XL operators that open an outline block, with the block type and the closing operator. */
const XL_BLOCK_START = {
  BeginFontHeader: { type: 'xlfont', end: 'EndFontHeader' },
  BeginChar: { type: 'xlfont', end: 'EndChar' },
  BeginImage: { type: 'image', end: 'EndImage' },
  BeginRastPattern: { type: 'image', end: 'EndRastPattern' },
  BeginStream: { type: 'xlstreamdef', end: 'EndStream' },
};

/**
 * Makes bytes readable: Esc as "Esc", other control bytes as <hex>.
 * @param {Uint8Array} b Bytes.
 * @param {number} start First byte.
 * @param {number} end End.
 * @returns {string} Text.
 */
export function printable(b, start, end) {
  let s = '';
  for (let i = start; i < end; i++) {
    const x = b[i];
    if (x === 0x1b) s += 'Esc';
    else if (x >= 0x20 && x < 0x7f) s += String.fromCharCode(x);
    else if (x >= 0xa0) s += String.fromCharCode(x);
    else s += `<${x.toString(16).toUpperCase().padStart(2, '0')}>`;
  }
  return s;
}

/**
 * Finds rows matching a filter.
 *
 * PJL lines are not registry entries: the group `pjl` lists them with the UEL command that opens
 * the PJL header, and `name` also matches the text of a PJL line (for example "DUPLEX"); the
 * group `unknown` lists only escape sequences that are not in the registry.
 * @param {import('./command-index.js').CommandIndex} c Command index.
 * @param {{name?: string, sequence?: string, group?: string, groups?: string[], page?: number,
 *   offsetFrom?: number, offsetTo?: number}} f Filter (all parts combined with AND, contracts
 *   "Filters"): `name` matches name, key or sequence, `sequence` the escape sequence (for PCL XL
 *   rows the operator name, for PJL lines their text), case-insensitive; `groups` (or one
 *   `group`) lists the groups any of which matches.
 * @param {Map<number, string>} [pjlText] Text of the PJL lines by byte offset.
 * @param {{start: number, end: number}} [pageRange] Bytes of the page `f.page`: rows of an
 *   earlier page in this range draw on it too (a continued macro call, a split PCL XL page).
 * @returns {number[]} Rows.
 */
export function findRows(c, f, pjlText = new Map(), pageRange = undefined) {
  const needle = f.name?.toLowerCase();
  const seq = f.sequence?.toLowerCase();
  // `groups` (contracts) or `group`: one or more groups, any of which matches
  const groupList = f.groups ? [].concat(f.groups) : f.group ? [f.group] : null;
  const groups = groupList?.length ? new Set(groupList) : null;
  const inGroup = (g) => !groups || groups.has(g);
  const pjlGroup = groups?.has('pjl') ?? false;
  const ids = needle || seq || groups ? new Set(REGISTRY.filter((e) => (inGroup(e.group) || (pjlGroup && e.id === UEL_ID))
    && (!needle || e.name.toLowerCase().includes(needle) || e.key.toLowerCase().includes(needle) || e.sequence.toLowerCase().includes(needle))
    && (!seq || e.sequence.toLowerCase().includes(seq))).map((e) => e.id)) : null;
  const out = [];
  for (let r = 0; r < c.length; r++) {
    const reg = c.registryId[r];
    if (reg >= XL_ID_BASE && reg !== 0xffff) {
      // PCL XL rows: matched by operator name and the XL groups (FR-053)
      const op = OPERATORS.get(reg - XL_ID_BASE);
      const group = c.kind[r] === KIND.xlheader ? 'session' : op?.group ?? 'unknown';
      const name = c.kind[r] === KIND.xlheader ? 'stream header' : op?.name ?? 'unknown operator';
      if (!inGroup(group)) continue;
      if (needle && !name.toLowerCase().includes(needle)) continue;
      if (seq && !name.toLowerCase().includes(seq)) continue;
    } else if (ids && !ids.has(c.registryId[r])) {
      const kind = c.kind[r];
      if (kind === KIND.pjl) {
        // a PJL line: in no group but its own (and "all groups"), matched by its text
        if (groups && !pjlGroup) continue;
        const text = (pjlText.get(c.offset[r]) ?? '').toLowerCase();
        if (needle && !text.includes(needle)) continue;
        if (seq && !text.includes(seq)) continue;
      } else if (!(groups?.has('unknown') && c.registryId[r] === 0xffff)) continue;
    }
    if (f.page !== undefined && c.page[r] !== f.page
      && !(pageRange && c.page[r] >= 1 && c.page[r] < f.page && c.offset[r] >= pageRange.start && c.offset[r] < pageRange.end)) continue;
    if (f.offsetFrom !== undefined && c.offset[r] < f.offsetFrom) continue;
    if (f.offsetTo !== undefined && c.offset[r] > f.offsetTo) continue;
    out.push(r);
  }
  return out;
}

export { KIND };
