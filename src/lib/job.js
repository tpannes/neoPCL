/**
 * Job model: an opened PCL job with its index, and the operations of the public API that read
 * from it (contracts/library-api.md).
 */

import { Tokenizer } from './pcl/tokenizer.js';
import { Interpreter } from './pcl/interpreter.js';
import { buildIndex } from './pcl/index-builder.js';
import { REGISTRY } from './pcl/registry/index.js';
import { pageSize, U } from './pcl/state.js';
import { renderMarks } from './render/rasterizer.js';
import { commandView, findRows, buildOutline } from './pcl/command-views.js';
import { decodeCommand, rasterRange } from './pcl/command-detail.js';
import { hitTest, pageOfRow, pagesOfRow, marksOfRow } from './render/hit-test.js';
import { findTestPrint } from './render/test-print.js';
import { glyphImage, rasterImage, patternImage } from './render/previews.js';
import { writePdf } from './export/pdf-writer.js';
import { jobSummary, pageFacts, xlSoftFonts, versionPages } from './details.js';
import { TrueTypeFont } from './fonts/truetype.js';
import { allSubstituteFiles, loadSubstitutes, substituteFile, substituteLabel } from './fonts/substitutes.js';
import { typefaceInfo } from './fonts/typefaces.js';
import { isUnbound, symbolSetName } from './fonts/soft-font.js';
import { unicodeTable } from './fonts/symbol-sets.js';
import { detectCodePage, chooseEncodings, SAMPLE_BYTES } from './text/encoding.js';
import { buildPageText } from './text/text-runs.js';
import { queryWords, searchPage } from './text/search.js';
import { KIND, FLAG } from './pcl/command-index.js';
import { isXlRow, xlCommandView, xlCommandDetail, streamOrderAt, xlBeginRow, decodeXlRow } from './pclxl/command-detail.js';
import { interpretXlPage, patternPixels, xlTextFonts } from './pclxl/interpreter.js';
import { residentFont, xlUserFont } from './pclxl/fonts.js';
import { scanAll } from './pclxl/scanner.js';
import { byName, num, str } from './pclxl/attrs.js';
import { OP, OPERATORS, XL_ID_BASE } from './pclxl/registry.js';
import { MARKING, patternVersion, streamEvents, streamJpegKey } from './pclxl/xl-index.js';

/** Device resolution of the display list. */
export const DEVICE_DPI = 600;
/** Number of page display lists kept for redrawing at another zoom. */
const MARK_CACHE = 4;

/** PCL XL operators besides the marking ones whose rows trace to marks (images, PCL data). */
const XL_DRAWING = new Set(['PassThrough', 'BeginImage', 'EndImage', 'BeginScan', 'EndScan']);

/**
 * Resolution at which blankPages() looks for dots: a dot of 1/600 inch still darkens the pixel it
 * falls in by about 7 levels.
 */
const BLANK_CHECK_DPI = 100;
/** Lowest channel value blankPages() takes as white: the edges of white fills round to 254. */
const BLANK_WHITE = 252;

/**
 * True if a picture, or a part of it, has a pixel darker than a level.
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}} img Picture (RGBA).
 * @param {number} level Lowest channel value that is not ink.
 * @param {{x: number, y: number, width: number, height: number}} [part] Part (default: all).
 * @returns {boolean} Result.
 */
function hasInk(img, level, part = { x: 0, y: 0, width: img.width, height: img.height }) {
  const { pixels } = img;
  for (let y = part.y; y < part.y + part.height; y++) {
    for (let i = (y * img.width + part.x) * 4, end = i + part.width * 4; i < end; i += 4) {
      if (pixels[i] < level || pixels[i + 1] < level || pixels[i + 2] < level) return true;
    }
  }
  return false;
}

/** Pages marksOf() checks for marks once it has found some (see marksOf). */
const MARKS_PAGES = 64;
/** Bytes of a resource block decoded for the inspector, at most (PCL 5 blocks have up to 64 KB). */
const DETAIL_BYTES = 1 << 20;

/**
 * What draws a printer font a user font is assigned to.
 * @param {object} user User font.
 * @returns {{source: string, name: string, fileName: string, target: {typeface: number|string, bold: boolean, italic: boolean}}}
 *   Substitute; `target` is the printer font the user gave the file for, which may be another
 *   weight or style of the typeface.
 */
function userSubstitute(user) {
  return { source: 'user', name: user.label, fileName: user.fileName, target: { typeface: user.typeface, bold: !!user.bold, italic: !!user.italic } };
}

/**
 * An opened job.
 */
export class Job {
  /**
   * @param {import('./io/byte-source.js').ByteSource} source The job's bytes.
   * @param {object} index Result of buildIndex (or a rejection).
   * @param {{name?: string, state?: string, language?: string, userFonts?: object[],
   *   decodeJpeg?: Function}} [info] Extra facts, the parsed user fonts the index was built with
   *   and the JPEG decoder for PCL XL images.
   */
  constructor(source, index, info = {}) {
    this.source = source;
    this.name = info.name ?? source.name ?? 'job.pcl';
    this.state = info.state ?? 'ready';
    this.language = info.language ?? 'pcl5';
    this.ix = index;
    /** @type {Map<number, {marks: object[], width: number, height: number}>} */
    this.markCache = new Map();
    /** @type {object[]} User fonts in effect (parseUserFonts). */
    this.userFonts = info.userFonts ?? [];
    /** @type {object[]} User fonts the job was indexed with. */
    this.indexFonts = this.userFonts;
    /** @type {Map<number, {chars: object[], fonts: object[]}>} Printed characters per page. */
    this.charCache = new Map();
    /** @type {Map<number, {text: string, runs: object[]}>} Decoded page texts. */
    this.textCache = new Map();
    /** @type {Map<string, string>} Font name → code page chosen by the user (FR-072). */
    this.encodingOverrides = new Map();
    /** Code page detection for fonts with unknown symbol sets (undefined = not run yet). */
    this.detected = undefined;
    /** @type {Map<string, object>} Fonts seen in page texts, by name (textInfo). */
    this.textFonts = new Map();
    /** JPEG decoder for PCL XL image blocks (bytes → RGBA), or undefined. */
    this.decodeJpeg = info.decodeJpeg;
    /** Leave out the word "TEST" drawn as a test print when drawing and hit testing pages. */
    this.hideTestPrint = info.hideTestPrint === true;
    /** @type {Map<number, Map<number, object|null>>} Decoded JPEG blocks per page (2 pages kept). */
    this.jpegCache = new Map();
    /** JPEG pattern blocks being decoded (WeakMap: block → promise). */
    this.jpegPending = new WeakMap();
    /** @type {Map<number, Set<string>>} Problems found while reading PCL XL pages that are in the log. */
    this.xlProblems = new Map();
  }

  /**
   * Job facts for the Details panel and the status bar.
   * @returns {object} Summary.
   */
  summary() {
    return jobSummary(this);
  }


  /**
   * PJL lines of the job.
   * @returns {object[]} PJL commands.
   */
  pjl() {
    return this.ix.pjl.commands.map((c) => ({ ...c, variables: { ...c.variables } }));
  }

  /**
   * Page entries without state snapshots.
   * @returns {object[]} Pages.
   */
  pages() {
    return this.ix.pages.map((p) => pageInfo(p));
  }

  /**
   * One page entry without its state snapshot.
   * @param {number} n Page number.
   * @returns {object} Page (as in pages()).
   */
  page(n) {
    return pageInfo(this.#page(n));
  }

  /**
   * The sheet a page is printed on. The sheets are grouped once per page list, not per page.
   * @param {number} n Page number.
   * @returns {{number: number, front: number|null, back: number|null, duplex: number}|undefined}
   *   Sheet.
   */
  sheetOf(n) {
    const { pages } = this.ix;
    if (this.sheetMap?.pages !== pages || this.sheetMap.count !== pages.length) {
      const byPage = new Map();
      for (const s of this.sheets()) for (const p of [s.front, s.back]) if (p !== null) byPage.set(p, s);
      this.sheetMap = { pages, count: pages.length, byPage };
    }
    return this.sheetMap.byPage.get(n);
  }

  /**
   * Groups pages into sheets: in duplex mode a front and a back side share a sheet (IG 6-4,
   * `Esc&l#S` and `Esc&a#G`; PJL DUPLEX/BINDING). Copies are reported, not repeated.
   * @returns {{number: number, front: number|null, back: number|null, duplex: number}[]} Sheets.
   */
  sheets() {
    const out = [];
    let open = null;
    for (const p of this.ix.pages) {
      const dup = p.duplex || 0;
      // custom sizes share one code: they are compared by their dimensions (XL20 p. 54)
      const sameFormat = open && open.pageSize === p.pageSize
        && (!p.size || !open.size || (Math.abs(p.size.width - open.size.width) < 1 && Math.abs(p.size.length - open.size.length) < 1));
      // a back side with another media source or type starts a new sheet (XL20 pp. 53-54, IG 7-8);
      // the same goes for another output bin, and a sheet does not continue into the next
      // session, after a printer reset (IG 6-2) or in the other language
      const sameMedia = !open || (!p.newSheet && Boolean(p.xl) === Boolean(open.xl) && (p.xl
        ? sourceOf(p) === sourceOf(open) && (p.xl.mediaType ?? '') === (open.xl.mediaType ?? '')
          && (p.xl.mediaDestination ?? 0) === (open.xl.mediaDestination ?? 0) && p.xl.sessionStart === open.xl.sessionStart
        : p.paperSource === open.paperSource));
      if (dup && open && open.back === null && open.duplex === dup && sameFormat && sameMedia && p.side !== 1) {
        open.back = p.number;
        open = null;
        continue;
      }
      const sheet = { number: out.length + 1, front: null, back: null, duplex: dup, pageSize: p.pageSize, size: p.size, xl: p.xl, pclPaperSource: p.pclPaperSource, paperSource: p.paperSource };
      if (dup && p.side === 2) {
        sheet.back = p.number;
        open = null;
      } else {
        sheet.front = p.number;
        open = dup ? sheet : null;
      }
      out.push(sheet);
    }
    return out.map(({ pageSize: _ps, size: _sz, xl: _xl, pclPaperSource: _src, paperSource: _ps5, ...s }) => s);
  }

  /**
   * Diagnostics, optionally filtered.
   * @param {{severity?: string[], code?: string, page?: number}} [filter] Filter.
   * @returns {object[]} Diagnostics.
   */
  diagnostics(filter) {
    const list = this.ix.diagnostics.list(filter);
    // a printer font the user gave a font for is drawn with that font (FR-042)
    for (const d of list) {
      if (d.code !== 'fontSubstituted' || !this.userFonts.length) continue;
      let user;
      if (d.params.xlName !== undefined) user = xlUserFont(this.userFonts, d.params.xlName);
      else if (d.params.request !== undefined) {
        const r = this.ix.fontRequests?.get(d.params.request);
        user = r ? this.#userFontFor(r) : undefined;
      }
      if (!user) continue;
      d.message = d.message.replace(/; .* is used instead.*$/, `; the user font ${user.label} is used instead`);
      d.params.substitute = user.label;
      d.params.source = 'user';
    }
    return list;
  }

  /**
   * Number of command rows.
   * @returns {number} Count.
   */
  commandCount() {
    return this.ix.commands.length;
  }

  /**
   * Builds (or takes from the cache) the display list of a page.
   * @param {number} n Page number.
   * @returns {Promise<{marks: object[], width: number, height: number}>} Display list and the
   *   physical page size in device dots.
   */
  async displayList(n) {
    const page = this.#page(n);
    const cached = this.markCache.get(n);
    if (cached) {
      this.markCache.delete(n);
      this.markCache.set(n, cached);
      return cached;
    }
    const interp = await this.#interpret(n, false);
    const size = page.size ?? pageSize(page.pageSize) ?? pageSize(2);
    const k = DEVICE_DPI / U;
    const result = { marks: interp.marks, width: Math.round(size.width * k), height: Math.round(size.length * k) };
    // images the clip hides entirely still have a preview in the inspector
    if (interp.hidden?.length) Object.defineProperty(result, 'hidden', { value: interp.hidden, enumerable: false });
    this.markCache.set(n, result);
    while (this.markCache.size > MARK_CACHE) this.markCache.delete(this.markCache.keys().next().value);
    return result;
  }

  /**
   * Interprets one page in render mode.
   * @param {number} n Page number.
   * @param {boolean} textOnly Collect the printed characters only (no raster, no glyph images).
   * @returns {Promise<Interpreter>} Interpreter after the page.
   */
  async #interpret(n, textOnly) {
    const page = this.#page(n);
    const ix = this.ix;
    const bytes = await this.source.read(page.start, page.end - page.start);
    if (page.language === 'pclxl') {
      const jpeg = textOnly ? null : await this.#jpegBlocks(n, page, bytes);
      const resident = page.fonts.filter((name) => !ix.store.get('xlfont', name, page.end));
      if (resident.length) await loadSubstitutes(resident.map((name) => residentFont(name).file));
      // PCL 5 text in passthrough data may use any of the substitutes
      if (page.passthrough) await loadSubstitutes(allSubstituteFiles());
      const it = interpretXlPage(bytes, page, { store: ix.store, deviceDpi: DEVICE_DPI, firstRow: Math.max(0, ix.commands.rowAt(page.start)), rowAt: (at) => ix.commands.rowAt(at), textOnly, jpeg, userFonts: this.userFonts });
      // problems only drawing finds (undefined streams and characters…) go to the log once per
      // page; reading the page text looks at no images, so drawing the page may find more
      if (!this.xlProblems.has(n)) this.xlProblems.set(n, new Set());
      const known = this.xlProblems.get(n);
      for (const d of it.diagnostics) {
        const key = `${d.code}|${d.message}|${d.offset}`;
        if (known.has(key)) continue;
        known.add(key);
        ix.diagnostics.add(d.code, d.message, { offset: d.offset, page: n, commandRow: ix.commands.rowAt(d.offset) });
      }
      return it;
    }
    // substitutes are loaded before drawing (also those only a cursor move measured, which made
    // no font request); the interpreter itself is synchronous
    await loadSubstitutes(allSubstituteFiles());
    const interp = new Interpreter({
      mode: 'render', store: ix.store, state: structuredClone(page.snapshot), textOnly, skipEjects: page.skipEjects ?? 0,
      defaults: structuredClone(page.defaults), deviceDpi: DEVICE_DPI, fonts: { user: this.userFonts },
    });
    interp.page = n;
    // registration offsets turn round on the back of a duplex sheet (TRM 4-7, 4-8)
    interp.backSide = this.sheetOf(n)?.back === n;
    let row = Math.max(0, ix.commands.rowAt(page.start));
    // HP-GL/2 data has no row of its own: it belongs to the block command that follows it; other
    // tokens take the row of their offset, since the index may split text that is read here in
    // one piece (a character cut by a read boundary while indexing)
    const onToken = (t) => {
      if (t.kind === 'hpgldata') return interp.token(t, row);
      row = Math.max(row, ix.commands.rowAt(t.offset));
      return interp.token(t, row++);
    };
    const tk = new Tokenizer(onToken, { keepData: true, glPersonality: page.defaults?.glPersonality === true, reentry: page.reentry, ...interp.textOptions() });
    tk.feed(bytes, page.start, true);
    tk.finish(page.end);
    interp.finish(page.end);
    return interp;
  }

  /**
   * Decodes the JPEG image blocks of a PCL XL page before the (synchronous) interpretation
   * (research X7); the results of the last two pages are kept.
   * @param {number} n Page number.
   * @param {object} page Page entry.
   * @param {Uint8Array} bytes The page's bytes.
   * @returns {Promise<Map<number, object|null>|null>} Decoded blocks by the offset of their data.
   */
  async #jpegBlocks(n, page, bytes) {
    const cached = this.jpegCache.get(n);
    if (cached) {
      // a call running at the same time may still be decoding the patterns
      await this.#jpegPatterns();
      return cached;
    }
    const readImage = OP.get('ReadImage');
    const out = new Map();
    const decode = async (events, keyOf) => {
      for (let i = 0; i + 1 < events.length; i++) {
        const e = events[i];
        if (e.kind !== 'xlop' || e.tag !== readImage || num(byName(e.attrs, e.tag).CompressMode, 0) !== 2) continue;
        const d = events[i + 1];
        if (d.kind !== 'xldata' || !d.data) continue;
        let img = null;
        try {
          img = this.decodeJpeg ? await this.decodeJpeg(d.data) : null;
        } catch {
          img = null;
        }
        out.set(keyOf(d), img);
      }
    };
    await decode(scanAll(bytes, page.start, { littleEndian: page.xl?.littleEndian ?? true }), (d) => d.dataOffset ?? d.offset);
    // the streams the page runs have images of their own
    if (page.streams?.length) {
      for (const { version } of this.ix.store.list('xlstream')) {
        const def = version.value;
        if (def && page.streams.includes(def.name)) await decode(streamEvents(def), (d) => streamJpegKey(def, d));
      }
    }
    this.jpegCache.set(n, out);
    while (this.jpegCache.size > 2) this.jpegCache.delete(this.jpegCache.keys().next().value);
    await this.#jpegPatterns();
    return out;
  }

  /**
   * Decodes the JPEG blocks of the raster patterns defined so far (XL20 pp. 187-188), once each:
   * the decoded pixels are kept on the block of the pattern definition.
   * @returns {Promise<void>} Done.
   */
  async #jpegPatterns() {
    // a block being decoded for another call is waited for, not decoded again
    const pending = [];
    for (const { version } of this.ix.store.list('xlpattern')) {
      for (const b of version.value?.blocks ?? []) {
        if (b.jpeg !== undefined || !b.data || num(byName(b.attrs, 0xb4).CompressMode, 0) !== 2) continue;
        if (!this.jpegPending.has(b)) {
          this.jpegPending.set(b, (async () => {
            try {
              b.jpeg = this.decodeJpeg ? await this.decodeJpeg(b.data) : null;
            } catch {
              b.jpeg = null;
            }
          })());
        }
        pending.push(this.jpegPending.get(b));
      }
    }
    await Promise.all(pending);
  }

  // ---------------------------------------------------------------- text and search (US5)

  /**
   * The characters a page prints (cached).
   * @param {number} n Page number.
   * @returns {Promise<{chars: object[], fonts: object[]}>} Characters and their fonts.
   */
  async #pageChars(n) {
    let c = this.charCache.get(n);
    if (c) return c;
    const interp = await this.#interpret(n, true);
    c = { chars: interp.chars, fonts: interp.textFonts };
    // of several fonts with one name, one without a symbol set decides the encoding shown
    for (const f of c.fonts) {
      const known = this.textFonts.get(f.name);
      if (!known || (known.unicode && !f.unicode)) this.textFonts.set(f.name, f);
    }
    this.charCache.set(n, c);
    return c;
  }

  /**
   * The fonts of the job for the encoding choice: downloaded fonts, printer fonts and the fonts
   * seen in page texts so far.
   * @returns {{name: string, symbolSet: number|null, unicode: Uint16Array|null}[]} Fonts by name.
   */
  #encodingFonts() {
    const out = new Map();
    for (const { id, version } of this.ix.store.list('font')) {
      const h = version.value?.header;
      if (!h) continue;
      const name = h.name?.trim() || `Font ID ${id}`;
      const unbound = isUnbound(h);
      // of several fonts with one name, one with an unknown symbol set decides (see #pageChars)
      const unicode = unbound ? unicodeTable(277) : unicodeTable(h.symbolSet);
      if (!out.has(name) || (out.get(name).unicode && !unicode)) out.set(name, { name, symbolSet: unbound ? 277 : h.symbolSet, unicode });
    }
    for (const r of this.ix.fontRequests?.values() ?? []) {
      const name = r.typefaceName ?? `Typeface ${r.typeface}`;
      if (!out.has(name)) out.set(name, { name, symbolSet: r.symbolSet, unicode: unicodeTable(r.symbolSet) ?? unicodeTable(277) });
    }
    for (const f of xlTextFonts(this.ix)) if (!out.has(f.name)) out.set(f.name, f);
    for (const f of this.textFonts.values()) {
      // an entry with an unknown symbol set stays here too
      if (!out.has(f.name) || out.get(f.name).unicode || !f.unicode) out.set(f.name, f);
    }
    return [...out.values()];
  }

  /**
   * Detects the code page of fonts with unknown symbol sets once per job (FR-071): samples their
   * text from the first pages.
   * @returns {Promise<object|null>} Detection result, or null when no font needs it.
   */
  async #detect() {
    if (this.detected !== undefined) return this.detected;
    if (this.state === 'rejected' || !this.#encodingFonts().some((f) => !f.unicode && !f.unmappable)) {
      // not remembered: fonts are still added while the page texts are read
      return null;
    }
    const sample = [];
    for (let n = 1; n <= this.ix.pages.length && sample.length < SAMPLE_BYTES; n++) {
      const { chars, fonts } = await this.#pageChars(n);
      for (const c of chars) if (fonts[c.f] && !fonts[c.f].unicode && !fonts[c.f].unmappable && sample.length < SAMPLE_BYTES) sample.push(c.code);
    }
    const detected = sample.length ? detectCodePage(sample) : null;
    // while indexing, fonts and pages are still coming: decide again later
    if (this.state === 'ready') this.detected = detected;
    return detected;
  }

  /**
   * The text encoding of every font (FR-071).
   * @returns {Promise<import('./text/encoding.js').EncodingChoice[]>} Choices by font name.
   */
  async encodings() {
    const detected = await this.#detect();
    return chooseEncodings(this.#encodingFonts(), detected, this.encodingOverrides);
  }

  /**
   * Sets or clears the code page of a font name (FR-072); page texts are decoded again.
   * @param {string} font Font name.
   * @param {string|null} codePage Code page id, or null for the automatic choice.
   * @returns {{pagesInvalidated: number[], text: true}} Pages whose text changes.
   */
  setEncoding(font, codePage) {
    if (codePage) this.encodingOverrides.set(font, codePage);
    else this.encodingOverrides.delete(font);
    return this.#textChanged();
  }

  /**
   * Hides or shows the word "TEST" drawn from lines or areas as a test print (as in neoAFP):
   * pages are drawn, exported and hit tested without it.
   * @param {boolean} hide True to hide it.
   * @returns {{pagesInvalidated: number[]}} Pages drawn so far that have a test print; the
   *   others are looked at when they are drawn.
   */
  setHideTestPrint(hide) {
    hide = hide === true;
    if (hide === this.hideTestPrint) return { pagesInvalidated: [] };
    this.hideTestPrint = hide;
    const pagesInvalidated = [];
    for (const [n, dl] of this.markCache) if (this.#testPrintOf(n, dl).size) pagesInvalidated.push(n);
    return { pagesInvalidated: pagesInvalidated.sort((a, b) => a - b) };
  }

  /**
   * Whether a page has the word "TEST" drawn as a test print.
   * @param {number} n Page number.
   * @returns {Promise<boolean>} True if it has one.
   */
  async hasTestPrint(n) {
    return this.#testPrintOf(n, await this.displayList(n)).size > 0;
  }

  /**
   * The marks of a display list that draw the test print, found once per display list.
   * @param {number} n Page number.
   * @param {{marks: object[], testPrint?: Set<number>}} dl Display list.
   * @returns {Set<number>} Mark indexes.
   */
  #testPrintOf(n, dl) {
    if (!dl.testPrint) {
      const value = findTestPrint(dl.marks, this.#page(n).orientation);
      Object.defineProperty(dl, 'testPrint', { value, enumerable: false });
    }
    return dl.testPrint;
  }

  /**
   * The marks of a page as they are shown: without the test print when it is hidden.
   * @param {number} n Page number.
   * @returns {Promise<{marks: object[], width: number, height: number}>} Display list.
   */
  async #shownList(n) {
    const dl = await this.displayList(n);
    if (!this.hideTestPrint) return dl;
    const hidden = this.#testPrintOf(n, dl);
    if (!hidden.size) return dl;
    return { marks: dl.marks.filter((_, i) => !hidden.has(i)), width: dl.width, height: dl.height };
  }

  /**
   * Sets all code page overrides at once (e.g. those remembered on the device).
   * @param {Record<string, string>} map Font name → code page id.
   * @returns {{pagesInvalidated: number[], text: true}} Pages whose text changes.
   */
  setEncodings(map) {
    this.encodingOverrides = new Map(Object.entries(map ?? {}).filter(([, v]) => v));
    return this.#textChanged();
  }

  /**
   * Drops the decoded page texts after a code page change; drawing is not affected.
   * @returns {{pagesInvalidated: number[], text: true}} Pages whose text is decoded again.
   */
  #textChanged() {
    this.textCache.clear();
    return { pagesInvalidated: this.ix.pages.map((p) => p.number), text: true };
  }

  /**
   * The text of a page (FR-070).
   * @param {number} n Page number.
   * @returns {Promise<{text: string, runs: import('./text/text-runs.js').TextRun[]}>} Page text
   *   and its runs in drawing order.
   */
  async pageText(n) {
    const cached = this.textCache.get(n);
    if (cached) return cached;
    const { chars, fonts } = await this.#pageChars(n);
    const detected = await this.#detect();
    // per font, not per name: fonts of one name may use different symbol sets
    const choices = chooseEncodings(fonts, detected, this.encodingOverrides);
    const pt = buildPageText(chars, fonts, (f) => choices[fonts.indexOf(f)]);
    this.textCache.set(n, pt);
    return pt;
  }

  /**
   * Searches the text of all pages (FR-070).
   * @param {string} query Query: every word of a page that contains a query word matches.
   * @param {{from?: number}} [o] Page the search starts at: `first` is the first hit on or after it.
   * @returns {Promise<{hits: import('./text/search.js').SearchHit[], first: number,
   *   unsearchableFonts: string[]}>} Every occurrence in page order, the index of the first hit
   *   on or after page `from` (−1 if there is none), and the fonts whose text cannot be searched
   *   (symbol fonts).
   */
  async search(query, o = {}) {
    const words = queryWords(query);
    const hits = [];
    if (words.length && this.state !== 'rejected') {
      for (let n = 1; n <= this.ix.pages.length; n++) hits.push(...searchPage(n, await this.pageText(n), words));
    }
    const from = o.from ?? 1;
    const i = hits.findIndex((h) => h.page >= from);
    const unsearchableFonts = (await this.encodings()).filter((c) => c.symbolFont && c.reason !== 'user').map((c) => c.font);
    return { hits, first: i, unsearchableFonts };
  }

  /**
   * Draws a page.
   * @param {number} n Page number (1-based).
   * @param {{scale?: number, dpi?: number, region?: object, quick?: boolean}} [o] Scale in output
   *   pixels per device dot (or `dpi`), optional region in output pixels, and `quick` for small
   *   pictures (thumbnails): pixels several objects share are then estimated.
   * @returns {Promise<{width: number, height: number, pixels: Uint8ClampedArray, pageWidth: number,
   *   pageHeight: number, deviceDpi: number}>} RGBA image.
   */
  async renderPage(n, o = {}) {
    const dl = await this.#shownList(n);
    const scale = o.dpi ? o.dpi / DEVICE_DPI : o.scale ?? 96 / DEVICE_DPI;
    const img = renderMarks(dl.marks, { width: dl.width, height: dl.height }, { scale, region: o.region, quick: o.quick });
    return { ...img, pageWidth: dl.width, pageHeight: dl.height, deviceDpi: DEVICE_DPI };
  }

  /**
   * The pages among the given ones that print nothing: pages without marks, and pages whose
   * marks leave the paper white (a white fill, text outside the page). Drivers add such pages
   * as the back sides of duplex sheets. Pages with marks are drawn at a low resolution: any dot
   * that is darker than almost white makes the page not blank. Where something fainter shows
   * there, the device dots decide (a few pale dots are lost in the low resolution).
   * @param {number[]} pages Page numbers.
   * @param {{signal?: AbortSignal}} [o] Signal that ends the work before the next page.
   * @returns {Promise<number[]>} The blank ones, in the given order.
   */
  async blankPages(pages, o = {}) {
    const out = [];
    for (const n of pages) {
      await betweenPages(o.signal);
      const { marks } = await this.#shownList(n);
      if (marks.length) {
        const img = await this.renderPage(n, { dpi: BLANK_CHECK_DPI });
        // small views show the average of a pattern, also where only its white dots are printed
        const patterns = marks.some((m) => m.paint?.image || m.paint?.texels);
        if (!patterns && hasInk(img, BLANK_WHITE)) continue;
        if (await this.#hasFaintInk(n, img)) continue;
      }
      out.push(n);
    }
    return out;
  }

  /**
   * Looks at a page dot by dot where its picture in low resolution is not white.
   * @param {number} n Page number.
   * @param {{width: number, height: number, pixels: Uint8ClampedArray}} img Picture drawn with
   *   BLANK_CHECK_DPI.
   * @returns {Promise<boolean>} True if there is a dot that counts as printed.
   */
  async #hasFaintInk(n, img) {
    const side = 100;
    const dots = DEVICE_DPI / BLANK_CHECK_DPI;
    for (let y = 0; y < img.height; y += side) {
      for (let x = 0; x < img.width; x += side) {
        const part = { x, y, width: Math.min(side, img.width - x), height: Math.min(side, img.height - y) };
        if (!hasInk(img, 255, part)) continue;
        const region = { x: x * dots, y: y * dots, width: part.width * dots, height: part.height * dots };
        if (hasInk(await this.renderPage(n, { scale: 1, region }), BLANK_WHITE)) return true;
      }
    }
    return false;
  }

  /**
   * Fonts of the job (FR-040, FR-060): the soft fonts it downloads and the printer fonts it asks
   * for without downloading them, with the font drawn instead.
   * @returns {{soft: object[], requested: object[]}} Fonts.
   */
  fonts() {
    const store = this.ix.store;
    const soft = [];
    const pagesOf = new Map();
    for (const p of this.ix.pages) for (const id of p.fonts) {
      if (!pagesOf.has(id)) pagesOf.set(id, []);
      pagesOf.get(id).push(p.number);
    }
    for (const { id, version } of store.list('font')) {
      const f = version.value;
      if (!f?.header) continue;
      const h = f.header;
      soft.push({
        id, name: h.name, format: h.format, bitmap: h.bitmap, scalable: h.scalable, symbolSet: symbolSetName(h.symbolSet),
        spacing: h.spacing === 0 ? 'fixed' : 'proportional', typeface: h.typeface, typefaceName: typefaceInfo(h.typeface).name,
        height: h.bitmap ? (h.height / 4) * (72 / h.yResolution) : null, characters: f.charCount, definedAt: Math.floor(version.definedAt),
        pages: versionPages(pagesOf.get(id) ?? [], this.ix.pages, version),
      });
    }
    const requested = [...(this.ix.fontRequests?.values() ?? [])].map((r) => {
      const user = this.#userFontFor(r);
      return {
        key: r.key, typeface: r.typeface, typefaceName: r.typefaceName, drawnAs: r.used, bold: r.bold, italic: r.italic,
        spacing: r.spacing === 0 ? 'fixed' : 'proportional', symbolSet: symbolSetName(r.symbolSet), sizes: [...r.sizes],
        pages: [...r.pages].sort((a, b) => a - b),
        substitute: user ? userSubstitute(user) : { source: 'substitute', name: substituteLabel(r.file), fileName: r.file },
      };
    });
    for (const f of xlSoftFonts(this.ix)) soft.push(f);
    for (const r of this.ix.xlFontRequests?.values() ?? []) {
      const user = xlUserFont(this.userFonts, r.name);
      requested.push({
        key: `xl${r.name}`, typeface: r.name, typefaceName: r.name, drawnAs: null, bold: r.bold, italic: r.italic,
        spacing: r.cls === 'mono' ? 'fixed' : 'proportional', symbolSet: null, sizes: [], known: r.known,
        pages: [...r.pages].sort((a, b) => a - b),
        substitute: user ? userSubstitute(user) : { source: 'substitute', name: substituteLabel(r.file), fileName: r.file },
      });
    }
    return { soft, requested };
  }

  /**
   * Sets the fonts the user added for printer fonts (FR-042): for a PCL 5 typeface number, or
   * for a PCL XL font name (a string typeface, FR-032 of feature 002). Pages that use an
   * affected printer font are drawn again. Since the widths of a PCL 5 printer font move the
   * cursor, wrap lines and so may end pages, a fully indexed job is indexed again when one of
   * them changes; `pagesChanged` then says whether pages begin or end elsewhere.
   * @param {{typeface: number|string, bold?: boolean, italic?: boolean, bytes: Uint8Array, fileName?: string,
   *   source?: string}[]} list User fonts.
   * @returns {Promise<{pagesInvalidated: number[], pagesChanged: boolean, errors: {fileName: string, message: string}[]}>}
   *   Pages to redraw, whether the pages changed, and fonts that could not be read.
   */
  async setUserFonts(list) {
    const { fonts, errors } = parseUserFonts(list);
    const before = new Map(this.ix.fontRequests ? [...this.ix.fontRequests.values()].map((r) => [r.key, this.#userFontFor(r)]) : []);
    const xlRequests = [...(this.ix.xlFontRequests?.values() ?? [])];
    const xlBefore = xlRequests.map((r) => xlUserFont(this.userFonts, r.name));
    this.userFonts = fonts;
    const pages = new Set();
    let pcl = false;
    for (const r of this.ix.fontRequests?.values() ?? []) {
      if (before.get(r.key) === this.#userFontFor(r)) continue;
      pcl = true;
      for (const p of r.pages) pages.add(p);
    }
    // PCL XL fonts requested by name
    xlRequests.forEach((r, i) => {
      if (xlBefore[i] !== xlUserFont(fonts, r.name)) for (const p of r.pages) pages.add(p);
    });
    // a job still being indexed keeps the fonts it was started with until relayout(), see
    // `layoutStale`
    let pagesChanged = false;
    if (pcl && this.state !== 'indexing' && this.state !== 'rejected') {
      const r = await this.relayout();
      pagesChanged = r.pagesChanged;
      for (const p of r.pagesInvalidated) pages.add(p);
    }
    if (pagesChanged) return { pagesInvalidated: this.ix.pages.map((p) => p.number), pagesChanged, errors };
    for (const p of pages) {
      this.markCache.delete(p);
      this.charCache.delete(p);
      this.textCache.delete(p);
    }
    return { pagesInvalidated: [...pages].sort((a, b) => a - b), pagesChanged, errors };
  }

  /**
   * True if the job was indexed with another user font than the one in effect for one of its
   * PCL 5 printer fonts. To be asked once the whole job is indexed: the part of the job that uses
   * the font may come long after the font was changed.
   * @returns {boolean} Result.
   */
  get layoutStale() {
    return [...(this.ix.fontRequests?.values() ?? [])].some((r) => this.#userFontFor(r, this.indexFonts) !== this.#userFontFor(r));
  }

  /**
   * Indexes the job again with the user fonts in effect (after they changed while the job was
   * being indexed, `layoutStale`).
   * @returns {Promise<{pagesInvalidated: number[], pagesChanged: boolean}>} Pages to redraw, and
   *   whether pages begin or end elsewhere (then every page is to be redrawn).
   */
  async relayout() {
    const moved = await this.#reindex();
    if (moved === null) return { pagesInvalidated: this.ix.pages.map((p) => p.number), pagesChanged: true };
    return { pagesInvalidated: moved, pagesChanged: false };
  }

  /**
   * Indexes the job again with the user fonts in effect. The diagnostics of the first index stay
   * (the log shows them already); everything derived from the pages is dropped.
   * @returns {Promise<number[]|null>} The pages whose printer state at the start changed, or null
   *   if pages begin or end elsewhere than before, or their number changed.
   */
  async #reindex() {
    const fonts = this.userFonts;
    const ix = await buildIndex(this.source, { fonts: { user: fonts } });
    this.indexFonts = fonts;
    this.lastFilter = null;
    const old = this.ix.pages;
    const changed = ix.pages.length !== old.length || ix.pages.some((p, i) => p.start !== old[i].start || p.end !== old[i].end);
    const moved = changed ? null : ix.pages.filter((p, i) => JSON.stringify(p.snapshot) !== JSON.stringify(old[i].snapshot)).map((p) => p.number);
    ix.diagnostics = this.ix.diagnostics;
    this.ix = ix;
    if (changed) {
      for (const cache of [this.markCache, this.charCache, this.textCache, this.jpegCache]) cache.clear();
      this.outlineCache = null;
    } else {
      for (const p of moved) {
        this.markCache.delete(p);
        this.charCache.delete(p);
        this.textCache.delete(p);
      }
    }
    return moved;
  }

  /**
   * The user font used for a requested printer font, as the interpreter picks it.
   * @param {object} r Request.
   * @param {object[]} [fonts] User fonts to choose from (default: those in effect).
   * @returns {object|undefined} User font.
   */
  #userFontFor(r, fonts = this.userFonts) {
    return fonts.find((u) => u.typeface === r.used && u.bold === r.bold && u.italic === r.italic)
      ?? fonts.find((u) => u.typeface === r.used);
  }

  /**
   * Exports pages as one PDF document, each page an image at its physical size (FR-032).
   * @param {number[]} pages Page numbers.
   * @param {{dpi?: number, signal?: AbortSignal}} [o] Resolution of the page images (default 300,
   *   at most the device resolution), and a signal that ends the export before the next page.
   * @returns {Promise<Uint8Array>} PDF bytes.
   */
  async exportPdf(pages, o = {}) {
    const dpi = Math.min(DEVICE_DPI, Math.max(30, o.dpi ?? 300));
    const job = this;
    async function* images() {
      for (const n of pages) {
        await betweenPages(o.signal);
        const img = await job.renderPage(n, { dpi });
        yield { ...img, widthPt: (img.pageWidth * 72) / DEVICE_DPI, heightPt: (img.pageHeight * 72) / DEVICE_DPI };
      }
    }
    return writePdf(images(), { title: this.name });
  }

  /**
   * Finds the topmost mark at a point.
   * @param {number} n Page number.
   * @param {number} x Device x in dots.
   * @param {number} y Device y in dots.
   * @returns {Promise<{commandRow: number, macroCallRow: number|null, bounds: number[]}|null>} Hit.
   */
  async hitTest(n, x, y) {
    const { marks } = await this.#shownList(n);
    return hitTest(marks, x, y);
  }

  /**
   * Facts about one page.
   * @param {number} n Page number.
   * @returns {object} Page details.
   */
  pageDetails(n) {
    return pageFacts(this, this.#page(n));
  }


  /**
   * Views of command rows for the inspector (FR-050).
   * @param {number} from First row (with a filter: first position in the matching rows).
   * @param {number} count Number of rows.
   * @param {object} [filter] Filter (command-views.js findRows); null for all rows.
   * @returns {Promise<object[]>} Command views.
   */
  async commands(from, count, filter = null) {
    const c = this.ix.commands;
    if (filter) {
      const rows = this.#filtered(filter).subarray(from, from + count);
      const out = [];
      for (const r of rows) out.push((await this.commands(r, 1))[0]);
      return out;
    }
    const to = Math.min(c.length, from + count);
    if (to <= from) return [];
    // PCL XL operators are listed with their whole attribute list (longer ones are read apart)
    const want = (r) => Math.min(c.size[r], c.kind[r] === KIND.xlop ? 4096 : 64);
    const spanStart = c.offset[from];
    const spanEnd = c.offset[to - 1] + want(to - 1);
    let span = null;
    if (spanEnd - spanStart <= 4 * 1024 * 1024) span = await this.source.read(spanStart, spanEnd - spanStart);
    const out = [];
    for (let r = from; r < to; r++) {
      const len = want(r);
      let bytes;
      if (span) bytes = span.subarray(c.offset[r] - spanStart, c.offset[r] - spanStart + len);
      else bytes = await this.source.read(c.offset[r], len);
      // a longer attribute list (a long Comment) is read whole, up to 1 MB, to reach its operator
      if (c.kind[r] === KIND.xlop && c.size[r] > len && c.size[r] <= 1024 * 1024) bytes = await this.source.read(c.offset[r], c.size[r]);
      out.push(isXlRow(c, r) ? xlCommandView(c, r, bytes, streamOrderAt(this.ix.xlStreams, c.offset[r], (c.flags[r] & FLAG.inStream) !== 0)) : commandView(c, r, bytes));
    }
    return out;
  }

  /**
   * Rows matching a filter (FR-054).
   * @param {object} filter Filter (command-views.js findRows).
   * @returns {number[]} Rows.
   */
  findCommands(filter) {
    return { rows: this.#filtered(filter ?? {}).slice() };
  }

  /**
   * Matching rows of a filter (the last filter is kept, so windows over it are cheap).
   * @param {object} filter Filter.
   * @returns {Uint32Array} Rows.
   */
  #filtered(filter) {
    const key = JSON.stringify([filter, this.ix.commands.length]);
    if (this.lastFilter?.key !== key) {
      const pjlText = new Map(this.ix.pjl.commands.map((p) => [p.offset, p.text]));
      // a page that runs bytes of an earlier page again (see pagesOfRow) also lists their rows
      const page = filter.page !== undefined ? this.ix.pages[filter.page - 1] : undefined;
      const range = page ? { start: page.start, end: page.end } : undefined;
      this.lastFilter = { key, rows: Uint32Array.from(findRows(this.ix.commands, filter, pjlText, range)) };
    }
    return this.lastFilter.rows;
  }

  /**
   * The blocks the command list is grouped by (FR-051): PJL, pages, and inside pages font
   * downloads, macro definitions, raster images and HP-GL/2.
   * @returns {import('./pcl/command-views.js').Section[]} Sections in row order.
   */
  outline() {
    if (this.outlineCache) return this.outlineCache;
    const outline = buildOutline(this.ix.commands, this.ix.pages.length);
    // while indexing, commands are still coming
    if (this.state !== 'indexing') this.outlineCache = outline;
    return outline;
  }

  /**
   * The first command row of a page.
   * @param {number} n Page number.
   * @returns {number} Row.
   */
  firstRowOfPage(n) {
    return Math.max(0, this.ix.commands.rowAt(this.#page(n).start));
  }

  /**
   * Bytes of the job for the hex view.
   * @param {number} offset First byte.
   * @param {number} length Number of bytes (at most 64 KB).
   * @returns {Promise<Uint8Array>} Bytes.
   */
  async readBytes(offset, length) {
    const start = Math.max(0, Math.min(this.source.size, offset));
    return this.source.read(start, Math.max(0, Math.min(65536, length)));
  }

  /**
   * Image of a downloaded character (FR-052).
   * @param {number} fontId Soft font ID.
   * @param {number} code Character code.
   * @param {number} [at] Byte offset (default: the end of the job).
   * @returns {object|null} RGBA image.
   */
  glyphImage(fontId, code, at = Infinity) {
    return glyphImage(this.ix.store, fontId, code, at);
  }

  /**
   * Image of the raster graphics a command belongs to (FR-052).
   * @param {number} row Command row inside a raster block.
   * @returns {Promise<object|null>} RGBA image (reduced for large images).
   */
  async rasterImage(row) {
    if (isXlRow(this.ix.commands, row)) return this.#xlImage(row);
    const range = rasterRange(this.ix.commands, row, this.ix.store);
    if (!range) return null;
    const page = pageOfRow(this.ix, range.start);
    if (!page) return null;
    const { marks } = await this.displayList(page);
    const m = marks.find((x) => x.t === 'raster' && x.row >= range.first && x.row <= range.last);
    return m ? rasterImage(m) : null;
  }

  /**
   * Picture of the PCL XL image or raster pattern a row belongs to (BeginImage, ReadImage,
   * EndImage, their data, and the same for raster patterns).
   * @param {number} row Command row.
   * @returns {Promise<object|null>} RGBA image (reduced for large images) with `kind` 'raster'
   *   or 'pattern'.
   */
  async #xlImage(row) {
    const c = this.ix.commands;
    const b = xlBeginRow(c, row);
    if (b < 0) return null;
    const name = OPERATORS.get(c.registryId[b] - XL_ID_BASE)?.name;
    if (name === 'BeginRastPattern') {
      const pat = this.ix.store.list('xlpattern').find(({ version }) => version.value?.row === b)?.version.value;
      if (!pat) return null;
      // JPEG blocks are decoded first, as for drawing the page
      await this.#jpegPatterns();
      const { f, px } = patternPixels(pat);
      const img = rasterImage({ width: f.width, height: f.height, kind: f.kind, stride: f.stride, data: px, palette: f.outPalette });
      return img && { kind: 'pattern', ...img };
    }
    if (name !== 'BeginImage') return null;
    const page = pageOfRow(this.ix, b);
    if (!page) return null;
    const list = await this.displayList(page);
    const m = list.marks.find((x) => (x.t === 'raster' || x.t === 'image') && x.row === b) ?? list.hidden?.find((x) => x.row === b);
    const img = m ? rasterImage(m) : null;
    return img && { kind: 'raster', ...img };
  }

  /**
   * Links of a PCL XL operator to the definitions it uses (contracts "commandDetail"): SetFont
   * and BeginChar → the font header, a font header → its characters, ExecStream and RemoveStream
   * → the stream definition, a pattern brush or pen → the raster pattern.
   * @param {number} row Command row.
   * @param {string} name Operator name.
   * @param {Record<string, *>} a Attributes.
   * @returns {{label: string, row: number}[]} Links.
   */
  #xlResourceLinks(row, name, a) {
    const store = this.ix.store;
    const at = this.ix.commands.offset[row];
    const out = [];
    const font = (n) => {
      const v = store.version('xlfont', n, at) ?? store.list('xlfont').filter((x) => x.id === n).pop()?.version;
      if (v?.value?.row !== undefined) out.push({ label: 'Font header', row: v.value.row });
    };
    if ((name === 'SetFont' || name === 'BeginChar' || name === 'RemoveFont') && a.FontName) font(str(a.FontName));
    if (name === 'BeginFontHeader' && a.FontName) {
      const prefix = `${str(a.FontName)}\u0000`;
      const rows = store.list('xlchar').filter(({ id, version }) => String(id).startsWith(prefix) && version.definedAt > at).map(({ version }) => version.value.row);
      if (rows.length) out.push({ label: 'Characters', row: Math.min(...rows) });
    }
    if ((name === 'ExecStream' || name === 'RemoveStream') && a.StreamName) {
      const v = store.version('xlstream', str(a.StreamName), at);
      if (v?.value?.row !== undefined) out.push({ label: 'Stream definition', row: v.value.row });
    }
    if ((name === 'SetBrushSource' || name === 'SetPenSource') && a.PatternSelectID !== undefined) {
      const v = patternVersion(store, num(a.PatternSelectID, 0), at);
      if (v?.value?.row !== undefined) out.push({ label: 'Raster pattern', row: v.value.row });
    }
    return out;
  }

  /**
   * The row containing a byte offset.
   * @param {number} offset Byte offset.
   * @returns {number} Row, or −1.
   */
  rowAt(offset) {
    return this.ix.commands.rowAt(offset);
  }

  /**
   * Everything the inspector shows about one command (FR-052).
   * @param {number} row Command row.
   * @returns {Promise<{view: object, spec: string|null, fields: object[], dataBlock: object|null,
   *   links: object[], preview: object|null, drawsOn: number, bytes: Uint8Array}>} Detail: the
   *   decoded fields, the byte range of the data block, related commands, a picture (glyph,
   *   raster image or pattern), the page the command draws on (0 if none) and the first 4 KB.
   */
  async commandDetail(row) {
    const c = this.ix.commands;
    if (row < 0 || row >= c.length) throw new RangeError(`row ${row} does not exist`);
    if (isXlRow(c, row)) return this.#xlCommandDetail(row);
    const e = REGISTRY[c.registryId[row]];
    // resource blocks (font headers, characters, patterns …) are decoded as a whole
    const whole = e?.dataKind && e.dataKind !== 'raster';
    const data = await this.source.read(c.offset[row], Math.min(c.size[row], whole ? DETAIL_BYTES : 4096));
    const bytes = data.length > 4096 ? data.slice(0, 4096) : data;
    const view = commandView(c, row, bytes);
    const d = decodeCommand(c, row, data, this.ix.store);
    let preview = null;
    if (d.glyph) {
      const img = glyphImage(this.ix.store, d.glyph.fontId, d.glyph.code, c.offset[row] + c.size[row]);
      if (img) preview = { kind: 'glyph', ...img };
    } else if (d.raster) {
      const img = await this.rasterImage(row);
      if (img) preview = { kind: 'raster', ...img };
    } else if (e?.dataKind === 'pattern' && d.dataBlock) {
      const block = d.dataBlock.length <= 65536 ? await this.source.read(d.dataBlock.offset, d.dataBlock.length) : null;
      const img = block && patternImage(block);
      if (img) preview = { kind: 'pattern', ...img };
    }
    // only commands that leave marks can be shown on the page
    let drawsOn = 0;
    if (view.kind === 'text' || ['text', 'area', 'raster', 'macro', 'hpgl'].includes(e?.group)) {
      const res = await this.marksOf(row, undefined, true);
      if (res?.bounds.length) drawsOn = res.page;
    }
    return {
      view, spec: e?.spec ?? null, fields: d.fields, dataBlock: d.dataBlock, links: d.links, preview, drawsOn, bytes,
    };
  }

  /**
   * Inspector detail of a PCL XL row (contracts "commandDetail").
   * @param {number} row Command row.
   * @returns {Promise<object>} Detail as commandDetail.
   */
  async #xlCommandDetail(row) {
    const c = this.ix.commands;
    const le = streamOrderAt(this.ix.xlStreams, c.offset[row], (c.flags[row] & FLAG.inStream) !== 0);
    const bytes = await this.source.read(c.offset[row], Math.min(c.size[row], 65536));
    const view = xlCommandView(c, row, bytes, le);
    const next = row + 1 < c.length && c.kind[row + 1] === KIND.xldata ? await this.source.read(c.offset[row + 1], Math.min(c.size[row + 1], 16)) : undefined;
    const d = xlCommandDetail(c, row, bytes, le, next);
    let drawsOn = 0;
    // only operators that can leave marks are looked for on the pages (a state operator would
    // make the search draw every page it could be on)
    const op = view.kind === 'xlop' ? view.name : view.kind === 'xldata' ? view.key : null;
    if (op && (MARKING.has(op) || XL_DRAWING.has(op))) {
      const res = await this.marksOf(row, undefined, true);
      if (res?.bounds.length) drawsOn = res.page;
    }
    const links = [...d.links];
    if (view.kind === 'xlop') {
      const e = decodeXlRow(bytes, c.offset[row], le);
      if (e) links.push(...this.#xlResourceLinks(row, view.name, byName(e.attrs, e.tag)));
    }
    let preview = null;
    const pic = await this.#xlImage(row);
    if (pic) preview = pic;
    const charRow = view.name === 'ReadChar' ? row : view.key === 'ReadChar' ? row - 1 : -1;
    if (charRow >= 0) {
      // the character a ReadChar (or its data) downloads, stored with the ReadChar row
      const ch = this.ix.store.list('xlchar').find(({ version }) => version.value?.row === charRow);
      if (ch) {
        const [name, code] = String(ch.id).split('\u0000');
        const img = glyphImage(this.ix.store, name, Number(code), ch.version.definedAt);
        if (img) preview = { kind: 'glyph', ...img };
      }
    }
    return { view, spec: d.spec, fields: d.fields, dataBlock: d.dataBlock, links, preview, drawsOn, bytes: bytes.slice(0, 4096) };
  }

  /**
   * The marks a command drew (directly or as the call of a macro) (FR-053). A command that draws
   * on several pages (a macro going on after a page eject, PCL XL whole-job passthrough) is shown
   * on `near` if it left marks there, else on the first page where it did.
   * @param {number} row Command row.
   * @param {number} [near] Preferred page (the page being viewed).
   * @param {boolean} [first] Stop at the first page with marks (`pages` then holds only it).
   * @returns {Promise<{page: number, pages: number[], bounds: number[][], complete: boolean}|null>}
   *   Page shown, the pages where the command left marks, the mark bounds on the page shown,
   *   and whether every page it can draw on was checked (else `pages` lists those found among
   *   the first MARKS_PAGES checked).
   */
  async marksOf(row, near, first = false) {
    const c = this.ix.commands;
    if (row < 0 || row >= c.length) throw new RangeError(`row ${row} does not exist`);
    let target = rasterRange(c, row, this.ix.store)?.start ?? row;
    if (isXlRow(c, row)) {
      // the rows of an image draw through their BeginImage
      const b = xlBeginRow(c, row);
      if (b >= 0 && OPERATORS.get(c.registryId[b] - XL_ID_BASE)?.name === 'BeginImage') target = b;
    }
    const pages = pagesOfRow(this.ix, target);
    if (!pages.length) return null;
    const range = rasterRange(c, row, this.ix.store);
    const boundsOn = async (n) => {
      const { marks } = await this.displayList(n);
      let bounds = marksOfRow(marks, target);
      if (range && !bounds.length) {
        bounds = marksOfRow(marks.filter((m) => m.t === 'raster' && m.row >= range.first && m.row <= range.last), marks.find((m) => m.t === 'raster' && m.row >= range.first && m.row <= range.last)?.row ?? -1);
      }
      return bounds;
    };
    // the pages where the command left marks; shown on `near` if it is one of them. The search
    // goes on until a page with marks is found; after that it stops once MARKS_PAGES pages are
    // checked (a macro used on hundreds of pages), or at once with `first`
    const found = new Map();
    const order = pages.includes(near) ? [near, ...pages.filter((n) => n !== near)] : pages;
    let checked = 0;
    for (const n of order) {
      if (found.size && (first || checked >= MARKS_PAGES)) break;
      const bounds = await boundsOn(n);
      checked++;
      if (bounds.length) found.set(n, bounds);
    }
    const complete = checked === order.length;
    if (!found.size) return { page: pages.includes(near) ? near : pages[0], pages: [], bounds: [], complete };
    const page = found.has(near) ? near : found.keys().next().value;
    return { page, pages: [...found.keys()].sort((a, b) => a - b), bounds: found.get(page), complete };
  }

  /**
   * Releases the job.
   * @returns {Promise<void>} Done.
   */
  async close() {
    this.markCache.clear();
    this.charCache.clear();
    this.textCache.clear();
    await this.source.close?.();
  }

  /**
   * Page entry by number.
   * @param {number} n Page number.
   * @returns {object} Page entry.
   */
  #page(n) {
    const p = this.ix.pages[n - 1];
    if (!p) throw new RangeError(`page ${n} does not exist`);
    return p;
  }
}

/**
 * Lets long work on many pages be cancelled between two of them.
 * @param {AbortSignal} [signal] Signal; without one nothing happens.
 * @returns {Promise<void>} Resolves to go on; rejects with an AbortError once cancelled.
 */
async function betweenPages(signal) {
  if (!signal) return;
  // in a worker, the message that cancels the work can arrive now
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (signal.aborted) throw new DOMException('cancelled', 'AbortError');
}

/**
 * The paper source a PCL XL page is printed from: a source the PCL data of whole-job passthrough
 * selected (`Esc&l#H`), else MediaSource, where an omitted source and eDefaultSource are both
 * the default tray (XL20 pp. 48, 53-54; XL30 §2.2.1.2.1).
 * @param {{xl?: object, pclPaperSource?: number|null}} p Page entry or open sheet.
 * @returns {string} Source key.
 */
function sourceOf(p) {
  if (p.pclPaperSource !== null && p.pclPaperSource !== undefined) return `pcl${p.pclPaperSource}`;
  return `xl${p.xl?.mediaSource || 0}`;
}

/**
 * Page entry without its snapshot (structured-clone friendly).
 * @param {object} p Page entry.
 * @returns {object} Page info.
 */
export function pageInfo(p) {
  const size = p.size ?? pageSize(p.pageSize);
  return {
    number: p.number, start: p.start, end: p.end, duplex: p.duplex, side: p.side, copies: p.copies,
    pageSize: p.pageSize, orientation: p.orientation, fonts: [...p.fonts], macros: [...p.macros],
    language: p.language ?? 'pcl5',
    // PCL XL pages: media name, source, type and binding side (feature 002, library-api.md)
    ...(p.xl ? {
      xl: {
        mediaName: p.xl.mediaName, custom: p.xl.custom, mediaSource: p.xl.mediaSource, mediaType: p.xl.mediaType,
        duplexMode: p.xl.duplexMode, duplexSide: p.xl.duplexSide, protocolClass: p.xl.protocolClass, revision: p.xl.revision,
      },
    } : {}),
    widthDots: size ? Math.round(size.width * DEVICE_DPI / U) : 0,
    heightDots: size ? Math.round(size.length * DEVICE_DPI / U) : 0,
  };
}

/**
 * Reads user font files.
 * @param {{typeface: number|string, bold?: boolean, italic?: boolean, bytes: Uint8Array, fileName?: string,
 *   source?: string}[]} list User fonts.
 * @returns {{fonts: object[], errors: {fileName: string, message: string}[]}} Parsed fonts and
 *   files that could not be read.
 */
export function parseUserFonts(list = []) {
  const fonts = [];
  const errors = [];
  for (const u of list) {
    try {
      const ttf = TrueTypeFont.fromFile(u.bytes instanceof Uint8Array ? u.bytes : new Uint8Array(u.bytes));
      fonts.push({
        typeface: u.typeface, bold: u.bold ?? false, italic: u.italic ?? false, ttf,
        label: ttf.name, fileName: u.fileName ?? ttf.name, source: u.source ?? 'file',
      });
    } catch (e) {
      errors.push({ fileName: u.fileName ?? '', message: e.message });
    }
  }
  return { fonts, errors };
}

/** Substitute file for a typeface (exported for the viewer's font list). */
export { substituteFile };
