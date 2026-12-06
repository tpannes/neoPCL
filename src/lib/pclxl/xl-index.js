/**
 * PCL XL part of the index pass (research X3, X4): turns the scanner's rows into command rows,
 * page entries (BeginPage … EndPage) and session resources (fonts, characters, raster patterns,
 * user-defined streams) in the offset-versioned resource store, and reports what the scanner
 * could not read. It runs inside buildIndex next to the PCL 5 interpreter.
 */

import { KIND, FLAG } from '../pcl/command-index.js';
import { OPERATORS, OP, XL_ERRORS, XL_ID_BASE } from './registry.js';
import { byName, str, num, checkAttributes } from './attrs.js';
import { mediaSize, customSize, duplexOf } from './media.js';
import { pageSize } from '../pcl/state.js';
import { residentFont, parseFontHeader } from './fonts.js';
import { substituteLabel } from '../fonts/substitutes.js';

/** Operators whose embedded data the index keeps (fonts, characters, patterns, streams, passthrough). */
const NEED_DATA = new Set([OP.get('ReadFontHeader'), OP.get('ReadChar'), OP.get('ReadRastPattern'), OP.get('ReadStream'), OP.get('PassThrough')]);
/** Resource kinds owned by a PCL XL session. */
export const XL_RESOURCES = Object.freeze(['xlfont', 'xlchar', 'xlpattern', 'xlstream']);

/**
 * True if the index keeps the data block after an operator.
 * @param {number} opTag Operator the data belongs to.
 * @returns {boolean} Result.
 */
export function xlNeedData(opTag) {
  return NEED_DATA.has(opTag);
}

/**
 * Key of a downloaded character in the store.
 * @param {string} font Font name.
 * @param {number} code Character code.
 * @returns {string} Key.
 */
export function charKey(font, code) {
  return `${font}\u0000${code}`;
}

/**
 * Copies an array of byte chunks into one array.
 * @param {Uint8Array[]} parts Chunks.
 * @returns {Uint8Array} Bytes.
 */
export function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Indexes the PCL XL parts of a job.
 */
export class XlIndexer {
  /**
   * @param {{commands: import('../pcl/command-index.js').CommandIndex,
   *   store: import('../pcl/resource-store.js').ResourceStore,
   *   diagnostics: import('../diagnostics.js').DiagnosticList, pages: object[],
   *   nextPageNumber: () => number, pageDone: (page: object) => void,
   *   defaults: () => {pageSize?: number, orientation?: number, copies?: number}}} o Shared
   *   index parts and callbacks: the number the next page gets, a page that ended (the caller
   *   pushes it and restarts its PCL 5 page), and the PJL job defaults.
   */
  constructor(o) {
    this.o = o;
    /** @type {object[]} PCL XL streams of the job (data-model.md "XL stream"). */
    this.streams = [];
    this.stream = null;
    this.session = null;
    this.page = null;
    this.lastMedia = null;
    this.lastOrientation = 0;
    this.font = null;
    this.charFont = null;
    this.charCode = null;
    this.streamDef = null;
    this.pattern = null;
    /** Patterns with page persistence (removed at EndPage). */
    this.pagePatterns = [];
    /** Color space stack for raster patterns (the pattern keeps its palette). */
    this.gs = [{ space: 2, palette: null, depth: 2 }];
    this.reported = new Set();
    this.lastOpRow = -1;
    /** @type {Map<string, object>} Printer-resident fonts selected by name (research X10). */
    this.fontRequests = new Map();
  }

  /**
   * Reports a diagnostic.
   * @param {string} code Code.
   * @param {string} message English message.
   * @param {number} offset Offset.
   * @param {object} [extra] Extra fields.
   * @returns {void}
   */
  #report(code, message, offset, extra = {}) {
    this.o.diagnostics.add(code, message, { offset, page: this.page?.number, ...extra });
  }

  /**
   * Page number for rows: the page being described, else the next page.
   * @returns {number} Page number.
   */
  #pageNumber() {
    return this.page ? this.page.number : this.o.nextPageNumber();
  }

  /**
   * Processes one scanner row.
   * @param {import('./scanner.js').XlEvent} e Row.
   * @returns {number} Command row number.
   */
  token(e) {
    const c = this.o.commands;
    const pg = this.#pageNumber();
    let flags = e.truncated ? FLAG.truncated : 0;
    if (this.streamDef?.reading) flags |= FLAG.inStream;
    switch (e.kind) {
      case 'xlheader': {
        const v = e.binding ? e.protocolClass * 10 + e.revision : NaN;
        const row = c.append(KIND.xlheader, e.offset, e.length, XL_ID_BASE, v, pg, e.binding ? 0 : FLAG.malformed);
        this.#endStream(e.offset);
        this.stream = { headerRow: row, binding: e.binding ?? null, protocolClass: e.protocolClass ?? 0, revision: e.revision ?? 0, start: e.offset, end: e.offset + e.length, sessions: 0, littleEndian: e.binding === 'binary-low' };
        this.streams.push(this.stream);
        if (!e.binding) this.#report('malformedXlHeader', `${XL_ERRORS.IllegalStreamHeader}: "${e.text.slice(0, 40)}"`, e.offset, { key: 'header' });
        else if (e.binding === 'ascii') this.#report('unsupportedBinding', 'UnsupportedBinding: the PCL XL stream uses the ASCII binding, which neoPCL does not show', e.offset, { key: 'ascii' });
        return row;
      }
      case 'xldata': {
        const row = c.append(KIND.xldata, e.offset, e.length, XL_ID_BASE + e.tag, e.dataLength, pg, flags);
        if (e.truncated) this.#report('truncated', `MissingData: the data after ${OPERATORS.get(e.tag)?.name ?? 'an operator'} ends early`, e.offset);
        this.#data(e);
        this.#touch(e);
        return row;
      }
      case 'xlunknown': {
        const space = e.reason === 'space';
        const row = c.append(KIND.unknown, e.offset, e.length, 0xffff, space ? NaN : (e.tag ?? NaN), pg, space ? flags : flags | FLAG.malformed);
        if (e.reason === 'truncated') this.#report('truncated', 'The job ends inside a PCL XL attribute list', e.offset);
        else if (e.reason === 'tag') this.#report('unknownXlTag', `IllegalTag: byte 0x${hex(e.tag)} is not a PCL XL tag`, e.offset + e.length - 1, { key: `tag${e.tag}`, params: { tag: e.tag } });
        else if (!space) this.#report('unknownXlTag', 'IllegalTag: an attribute list is not followed by an operator', e.offset, { key: 'list' });
        this.#touch(e);
        return row;
      }
      default: {
        const row = c.append(KIND.xlop, e.offset, e.length, XL_ID_BASE + e.tag, e.tag, pg, flags);
        this.lastOpRow = row;
        this.#op(e, row);
        this.#touch(e);
        return row;
      }
    }
  }

  /**
   * Extends the current stream's end.
   * @param {{offset: number, length: number}} e Row.
   * @returns {void}
   */
  #touch(e) {
    if (this.stream) this.stream.end = e.offset + e.length;
  }

  /**
   * Handles an operator row in index mode.
   * @param {import('./scanner.js').XlEvent} e Row.
   * @param {number} row Command row.
   * @returns {void}
   */
  #op(e, row) {
    const op = OPERATORS.get(e.tag);
    if (!op) {
      this.#report('unknownXlTag', `IllegalTag: operator 0x${hex(e.tag)} is reserved or vendor-unique`, e.offset + e.length - 1, { key: `op${e.tag}`, params: { tag: e.tag }, commandRow: row });
      return;
    }
    const check = checkAttributes(e.tag, e.attrs);
    for (const id of check.unknown) this.#report('unknownXlTag', `IllegalAttribute: unknown attribute ${id} for ${op.name}`, e.offset, { key: `attr${id}`, commandRow: row });
    for (const name of check.illegal) this.#report('xlAttribute', `IllegalAttribute: ${name} is not an attribute of ${op.name}`, e.offset, { key: `ill${op.name}${name}`, commandRow: row });
    for (const name of check.missing) this.#report('xlAttribute', `MissingAttribute: ${op.name} needs ${name}`, e.offset, { key: `miss${op.name}${name}`, commandRow: row });
    if (op.ignored && !this.reported.has(op.name)) {
      this.reported.add(op.name);
      this.#report('xlFeatureIgnored', `${op.name} is recorded but has no effect on the view`, e.offset, { key: op.name, commandRow: row });
    }
    const a = byName(e.attrs, e.tag);
    const at = e.offset;
    const store = this.o.store;
    switch (op.name) {
      case 'BeginSession':
        if (this.stream) this.stream.sessions++;
        this.session = { start: at, measure: num(a.Measure, 0), units: Array.isArray(a.UnitsPerMeasure) ? [...a.UnitsPerMeasure] : [600, 600], dataOrg: null };
        break;
      case 'EndSession':
        this.#endSession(at);
        break;
      case 'OpenDataSource':
        if (this.session) this.session.dataOrg = num(a.DataOrg, 0);
        break;
      case 'BeginPage':
        if (this.page) this.#endPage(at, 'BeginPage');
        this.#beginPage(e, a);
        break;
      case 'EndPage':
        if (this.page) {
          this.page.copies = Math.max(0, num(a.PageCopies, this.page.copies));
          this.#endPage(e.offset + e.length, 'EndPage');
        }
        break;
      case 'SetFont':
        if (a.FontName) {
          const name = str(a.FontName);
          if (this.page) this.page.fontNames.add(name);
          if (!store.get('xlfont', name, at)) this.#resident(name, at, row);
        }
        break;
      case 'BeginFontHeader':
        this.font = { name: str(a.FontName), format: num(a.FontFormat, 0), parts: [], at, row };
        break;
      case 'EndFontHeader':
        if (this.font) {
          const header = concat(this.font.parts);
          const problem = parseFontHeader(header).error;
          if (problem) this.#report('xlAttribute', `IllegalFontData: font ${this.font.name.trim()}: ${problem}`, at, { commandRow: row });
          store.define('xlfont', this.font.name, { name: this.font.name, format: this.font.format, header, row: this.font.row }, at);
          this.font = null;
        }
        break;
      case 'BeginChar':
        this.charFont = str(a.FontName);
        break;
      case 'ReadChar':
        this.charCode = num(a.CharCode, 0);
        this.charRow = row;
        break;
      case 'EndChar':
        this.charFont = null;
        break;
      case 'RemoveFont': {
        const name = str(a.FontName);
        if (!store.remove('xlfont', name, at)) this.#report('xlAttribute', `${XL_ERRORS.UndefinedFontNotRemoved}: ${name.trim()}`, at, { severity: 'warning', commandRow: row });
        for (const key of store.kinds.xlchar.keys()) if (key.startsWith(`${name}\u0000`)) store.remove('xlchar', key, at);
        break;
      }
      case 'BeginStream':
        this.streamDef = { name: str(a.StreamName), parts: [], at, row, reading: false };
        break;
      case 'ReadStream':
        if (this.streamDef) this.streamDef.reading = true;
        break;
      case 'EndStream':
        if (this.streamDef) {
          store.define('xlstream', this.streamDef.name, { name: this.streamDef.name, data: concat(this.streamDef.parts), row: this.streamDef.row, littleEndian: this.stream?.littleEndian ?? true }, at);
          this.streamDef = null;
        }
        break;
      case 'RemoveStream': {
        const name = str(a.StreamName);
        if (!store.remove('xlstream', name, at)) this.#report('xlAttribute', `${XL_ERRORS.UndefinedStreamNotRemoved}: ${name}`, at, { severity: 'warning', commandRow: row });
        break;
      }
      case 'PushGS':
        this.gs.push({ ...this.gs.at(-1) });
        break;
      case 'PopGS':
        if (this.gs.length > 1) this.gs.pop();
        break;
      case 'SetColorSpace': {
        const g = this.gs.at(-1);
        if (a.ColorSpace !== undefined) g.space = num(a.ColorSpace, 1);
        g.palette = a.PaletteData ? Uint8Array.from(a.PaletteData) : null;
        g.depth = num(a.PaletteDepth, 2);
        break;
      }
      case 'BeginRastPattern':
        this.pattern = { id: num(a.PatternDefineID, 0), persistence: num(a.PatternPersistence, 0), begin: e.attrs, color: { ...this.gs.at(-1) }, blocks: [], row, at };
        break;
      case 'ReadRastPattern':
        if (this.pattern) this.pattern.blocks.push({ attrs: e.attrs, data: null });
        break;
      case 'EndRastPattern':
        if (this.pattern) {
          const p = this.pattern;
          store.define('xlpattern', p.id, p, at);
          if (p.persistence !== 2) this.pagePatterns.push(p.id);
          this.pattern = null;
        }
        break;
      default:
        break;
    }
    if (op.name !== 'ReadStream' && this.streamDef && op.name !== 'BeginStream') this.streamDef.reading = false;
  }

  /**
   * Records a printer-resident font selected by name and reports its substitute once per name
   * (FR-031, as PCL 5 font substitution).
   * @param {string} name Font name.
   * @param {number} at Offset.
   * @param {number} row Command row.
   * @returns {void}
   */
  #resident(name, at, row) {
    let r = this.fontRequests.get(name);
    if (!r) {
      r = { ...residentFont(name), pages: new Set(), at };
      this.fontRequests.set(name, r);
      const how = r.known ? '' : ' (unknown name, chosen by its style)';
      this.#report('fontSubstituted', `The printer font ${r.name} is not in the job; ${substituteLabel(r.file)} is used instead${how}`, at, { key: `xl${name}`, commandRow: row });
    }
    if (this.page) r.pages.add(this.page.number);
  }

  /**
   * Keeps embedded data that belongs to a resource.
   * @param {import('./scanner.js').XlEvent} e Data row.
   * @returns {void}
   */
  #data(e) {
    if (!e.data) return;
    const store = this.o.store;
    switch (e.tag) {
      case OP.get('ReadFontHeader'):
        this.font?.parts.push(e.data.slice());
        break;
      case OP.get('ReadChar'):
        if (this.charFont !== null && this.charCode !== null) {
          store.define('xlchar', charKey(this.charFont, this.charCode), { data: e.data.slice(), row: this.charRow }, e.offset);
        }
        break;
      case OP.get('ReadStream'):
        this.streamDef?.parts.push(e.data.slice());
        break;
      case OP.get('ReadRastPattern'): {
        const b = this.pattern?.blocks.at(-1);
        if (b) b.data = e.data.slice();
        break;
      }
      default:
        break;
    }
  }

  /**
   * Starts a page entry at BeginPage.
   * @param {import('./scanner.js').XlEvent} e BeginPage row.
   * @param {Record<string, *>} a Its attributes by name.
   * @returns {void}
   */
  #beginPage(e, a) {
    const d = this.o.defaults();
    let media = null;
    if (a.CustomMediaSize) media = customSize(a.CustomMediaSize, num(a.CustomMediaSizeUnits, 0));
    else if (a.MediaSize !== undefined) media = mediaSize(typeof a.MediaSize === 'number' ? a.MediaSize : str(a.MediaSize));
    if (!media && a.MediaSize !== undefined && num(a.MediaSize, -1) !== 96) {
      this.#report('xlAttribute', `IllegalAttributeValue: unknown MediaSize ${typeof a.MediaSize === 'number' ? a.MediaSize : str(a.MediaSize)}`, e.offset, { severity: 'warning' });
    }
    if (!media) media = this.lastMedia;
    if (!media) {
      const s = pageSize(d.pageSize ?? 26) ?? pageSize(26);
      media = { code: s.code, name: s.name, width: s.width, length: s.length };
    }
    this.lastMedia = media;
    let orientation = a.Orientation !== undefined ? num(a.Orientation, 0) : this.lastOrientation;
    if (orientation > 3) orientation = d.orientation ?? 0;
    this.lastOrientation = orientation;
    const { duplex, side } = duplexOf({ duplexMode: a.DuplexPageMode, duplexSide: a.DuplexPageSide, simplex: a.SimplexPageMode !== undefined });
    const ses = this.session ?? { start: e.offset, measure: 0, units: [600, 600], dataOrg: null };
    this.gs = [{ space: 2, palette: null, depth: 2 }];
    this.page = {
      number: this.o.nextPageNumber(), start: e.offset, end: e.offset + e.length, language: 'pclxl', snapshot: null, defaults: { ...d },
      duplex, side, copies: d.copies ?? 1, pageSize: media.code, orientation, size: { width: media.width, length: media.length },
      paperSource: num(a.MediaSource, 0), unit: 0, rasterRes: 0, fontNames: new Set(), macros: [],
      xl: {
        stream: this.streams.length - 1, littleEndian: this.stream?.littleEndian ?? true, protocolClass: this.stream?.protocolClass ?? 0,
        revision: this.stream?.revision ?? 0, binding: this.stream?.binding ?? 'binary-low', sessionStart: ses.start, measure: ses.measure,
        units: [...ses.units], dataOrg: ses.dataOrg, mediaName: media.name, custom: !!a.CustomMediaSize,
        mediaSource: a.MediaSource !== undefined ? num(a.MediaSource, 0) : null, mediaType: a.MediaType ? str(a.MediaType) : null,
        duplexMode: a.DuplexPageMode !== undefined ? num(a.DuplexPageMode, 0) : null, duplexSide: a.DuplexPageSide !== undefined ? num(a.DuplexPageSide, 0) : null,
      },
    };
  }

  /**
   * Ends the page entry.
   * @param {number} end Offset after the page's last byte.
   * @param {string} reason Why it ended.
   * @returns {void}
   */
  #endPage(end, reason) {
    const p = this.page;
    this.page = null;
    p.end = end;
    p.reason = reason;
    p.fonts = [...p.fontNames];
    delete p.fontNames;
    for (const id of this.pagePatterns) this.o.store.remove('xlpattern', id, end);
    this.pagePatterns = [];
    this.o.pageDone(p);
  }

  /**
   * Ends the session: its resources end too (XL20 §5.2).
   * @param {number} at Offset.
   * @returns {void}
   */
  #endSession(at) {
    if (this.page) this.#endPage(at, 'EndSession');
    for (const k of XL_RESOURCES) this.o.store.removeAll(k, at, false);
    this.session = null;
  }

  /**
   * Ends the current stream (UEL, a new header or the end of the job).
   * @param {number} at Offset.
   * @returns {void}
   */
  #endStream(at) {
    if (!this.stream) return;
    if (this.page) this.#endPage(at, 'uel');
    if (this.session) this.#endSession(at);
    this.stream = null;
  }

  /**
   * Called for every UEL: ends an open PCL XL part.
   * @param {number} at Offset of the UEL.
   * @returns {void}
   */
  uel(at) {
    this.#endStream(at);
  }

  /**
   * Ends the job.
   * @param {number} end Job size.
   * @returns {void}
   */
  finish(end) {
    this.#endStream(end);
  }
}

/**
 * Two-digit hex of a byte.
 * @param {number} b Byte.
 * @returns {string} Hex.
 */
function hex(b) {
  return (b ?? 0).toString(16).padStart(2, '0');
}
