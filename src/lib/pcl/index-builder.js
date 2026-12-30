/**
 * Index builder: reads a job once from start to end and builds everything needed to show any
 * page later without reading the job again from the start (research R4, R5, R16):
 * the command index, the PJL lines, the resources by offset, the diagnostics and one page entry
 * per printed page with a snapshot of the printer state at the page's start.
 *
 * The job is read in slices (4 MB) so that very large jobs never need to be in memory at once.
 */

import { Tokenizer } from './tokenizer.js';
import { CommandIndex, KIND, FLAG } from './command-index.js';
import { ResourceStore } from './resource-store.js';
import { Interpreter } from './interpreter.js';
import { snapshot, CUSTOM_PAGE_SIZES } from './state.js';
import { PjlState } from '../pjl/pjl.js';
import { DiagnosticList } from '../diagnostics.js';
import { XlIndexer, xlNeedData } from '../pclxl/xl-index.js';
import { allSubstituteFiles, loadSubstitutes } from '../fonts/substitutes.js';

/** Default slice size in bytes. */
export const SLICE_SIZE = 4 * 1024 * 1024;

/**
 * @typedef {object} PageEntry
 * @property {number} number Page number (1-based).
 * @property {number} start Offset where drawing the page starts.
 * @property {number} end Offset after the page's last byte.
 * @property {object} snapshot Printer state at `start`.
 * @property {object} defaults Job defaults (PJL) at `start`.
 * @property {number} duplex Duplex mode for the page (0 simplex, 1 long edge, 2 short edge).
 * @property {number} side Side requested by `Esc&a#G` (0 next, 1 front, 2 back).
 * @property {number} copies Copies requested for the page.
 * @property {number} pageSize Page size code.
 * @property {number} orientation Orientation.
 * @property {number} paperSource Paper source in effect when the page ended (`Esc&l#H`).
 * @property {number} unit Size of one PCL unit in U when the page ended (`Esc&u#D`).
 * @property {number} rasterRes Raster resolution in dpi when the page ended (`Esc*t#R`).
 * @property {number[]} fonts Font IDs used.
 * @property {number[]} [fontDefs] Definition offsets of the soft font versions used.
 * @property {number[]} macros Macro IDs used.
 * @property {number[]} macroDefs Definition offsets of the macro versions used.
 * @property {string} reason Why the page ended.
 * @property {import('./tokenizer.js').Reentry} [reentry] How the first bytes are read if the page
 *   starts inside a command.
 * @property {number} [skipEjects] Page ejects to pass over when drawing a page that starts
 *   inside a multi-page macro (IG 18.7 rule 1).
 */

/**
 * Builds the index of a job.
 * @param {import('../io/byte-source.js').ByteSource} source The job.
 * @param {{onStart?: (index: object) => void, onPage?: (page: PageEntry) => void, onProgress?: (p: {bytes: number, total: number,
 *   pages: number}) => void, signal?: AbortSignal, sliceSize?: number, deviceDpi?: number, fonts?: object}} [o]
 *   Callbacks and options; `fonts` are the user fonts (see Interpreter).
 * @returns {Promise<{commands: CommandIndex, store: ResourceStore, pjl: PjlState, pages: PageEntry[],
 *   diagnostics: DiagnosticList, size: number}>} The index.
 */
export async function buildIndex(source, o = {}) {
  const commands = new CommandIndex();
  const store = new ResourceStore();
  const pjl = new PjlState();
  const diagnostics = new DiagnosticList();
  const pages = [];
  const sliceSize = o.sliceSize ?? SLICE_SIZE;
  const result = { commands, store, pjl, pages, diagnostics, size: source.size, complete: false };
  // the widths of printer fonts move the cursor, wrap lines and so end pages: the substitutes are
  // loaded first, so that the index places page breaks where drawing the pages finds them
  await loadSubstitutes(allSubstituteFiles());

  let buf = new Uint8Array(0);
  let base = 0;
  /** Macro body being captured: {upTo, parts}. */
  let capture = null;

  const interp = new Interpreter({ mode: 'index', store, diagnostics, deviceDpi: o.deviceDpi ?? 600, fonts: o.fonts });
  // filled while indexing: a page drawn before the end of the job needs its printer fonts too
  result.fontRequests = interp.fontRequests;
  let current = null;
  /** True after a printer reset or UEL until the next page ends: that page starts a new sheet. */
  let reset = false;
  const startPage = (start, resume = null, reentry = null) => {
    interp.page = pages.length + 1;
    current = {
      number: pages.length + 1, start, snapshot: snapshot(resume?.state ?? interp.s), defaults: { ...interp.defaults },
    };
    // a page that starts inside a macro: drawn from the macro's call, passing over earlier ejects
    if (resume) current.skipEjects = resume.skipEjects;
    // a page that starts inside a combined command, or after the null byte of one
    if (reentry) current.reentry = reentry;
  };
  startPage(0);
  interp.hooks = {
    onPageEnd: ({ end, reason }) => {
      const s = interp.s;
      const page = {
        ...current, end, reason, duplex: s.duplex, side: s.side, copies: s.copies,
        pageSize: s.pageSize, orientation: s.orientation, paperSource: s.paperSource, unit: s.unit, rasterRes: s.rasterRes,
        // custom sizes (Esc&f#I/J) are not in the size table: the page keeps its own
        ...(CUSTOM_PAGE_SIZES.includes(s.pageSize) ? { size: { code: s.pageSize, name: 'Custom', width: s.physW, length: s.physH } } : {}),
        fonts: [...interp.pageFonts], fontDefs: [...interp.pageFontDefs], macros: [...interp.pageMacros], macroDefs: [...interp.pageMacroDefs],
      };
      if (reset) page.newSheet = true;
      reset = false;
      pages.push(page);
      o.onPage?.(page);
    },
    onReset: () => {
      reset = true;
    },
    onPageStart: ({ start, resume, reentry }) => startPage(start, resume, reentry),
    onPjl: (t) => pjl.add(t.text, t.offset, t.length),
    onMacroStart: (offset) => {
      capture = { upTo: offset, parts: [] };
    },
    onMacroEnd: (offset) => {
      if (!capture) return null;
      capture.parts.push(buf.slice(capture.upTo - base, offset - base));
      const total = capture.parts.reduce((n, p) => n + p.length, 0);
      const body = new Uint8Array(total);
      let p = 0;
      for (const part of capture.parts) {
        body.set(part, p);
        p += part.length;
      }
      capture = null;
      return body;
    },
  };

  let afterXl = false;
  /**
   * Goes on behind a PCL XL page: the next PCL 5 page (if any) starts at the first byte that is
   * not PCL XL (the rest of the XL session would be read as PCL 5 text when drawing).
   * @param {number} end End offset of the PCL XL page.
   * @returns {void}
   */
  const behindXl = (end) => {
    startPage(end);
    afterXl = true;
  };
  // PCL XL parts: rows, pages and session resources (research X3)
  const xl = new XlIndexer({
    commands, store, diagnostics, pages,
    nextPageNumber: () => pages.length + 1,
    defaults: () => interp.defaults,
    pageDone: (page) => {
      pages.push(page);
      o.onPage?.(page);
      behindXl(page.end);
    },
    pageDropped: behindXl,
  });
  result.xlStreams = xl.streams;
  result.xlFontRequests = xl.fontRequests;
  result.xlStreamDefs = xl.streamDefs;
  o.onStart?.(result);

  const tokenizer = new Tokenizer((t) => {
    // a line end behind the last PJL line is not print data yet
    const lineEnd = t.kind === 'control' && (t.byte === 0x0d || t.byte === 0x0a);
    if (pjl.pending && t.kind !== 'pjl' && t.kind !== 'uel' && !lineEnd) pjl.begin(t.offset);
    if (t.kind === 'xlheader' || t.kind === 'xlop' || t.kind === 'xldata' || t.kind === 'xlunknown') {
      xl.token(t);
      return;
    }
    if (afterXl) {
      afterXl = false;
      current.start = t.offset;
    }
    if (t.kind === 'uel') {
      xl.uel(t.offset);
      pjl.uel();
    }
    // HP-GL/2 data belongs to the block command that follows it
    if (t.kind === 'hpgldata') {
      interp.token(t, commands.length);
      return;
    }
    let flags = 0;
    if (interp.defining) flags |= FLAG.inMacro;
    if (t.truncated) flags |= FLAG.truncated;
    if (t.combined) flags |= FLAG.combined;
    if (t.signed) flags |= FLAG.signed;
    if (t.kind === 'unknown') flags |= FLAG.malformed;
    const value = t.kind === 'param' ? t.value : t.kind === 'control' ? t.byte : NaN;
    const row = commands.append(KIND[t.kind === 'esc2' ? 'escape2' : t.kind], t.offset, t.length,
      t.entry ? t.entry.id : 0xffff, value, current.number, flags);
    interp.token(t, row);
  }, { xlNeedData, needData: (entry) => interp.needsRasterData(entry), ...interp.textOptions() });

  let pos = 0;
  let carry = new Uint8Array(0);
  const size = source.size;
  while (true) {
    const chunk = pos < size ? await source.read(pos, sliceSize) : new Uint8Array(0);
    // looked at after reading: nothing of a cancelled job is reported any more
    if (o.signal?.aborted) throw new DOMException('Indexing cancelled', 'AbortError');
    base = pos - carry.length;
    if (carry.length) {
      buf = new Uint8Array(carry.length + chunk.length);
      buf.set(carry);
      buf.set(chunk, carry.length);
    } else buf = chunk;
    pos += chunk.length;
    const final = pos >= size;
    const used = tokenizer.feed(buf, base, final);
    if (capture) {
      capture.parts.push(buf.slice(capture.upTo - base, used));
      capture.upTo = base + used;
    }
    carry = used < buf.length ? buf.slice(used) : new Uint8Array(0);
    o.onProgress?.({ bytes: base + used, total: size, pages: pages.length });
    if (final && (carry.length === 0 || used === 0)) break;
  }
  tokenizer.finish(size);
  xl.finish(size);
  interp.finish(size);
  commands.trim();
  if (pages.length === 0 && size > 0) {
    diagnostics.add('notPcl', 'The job prints no page', { offset: 0, severity: 'warning' });
  }
  result.complete = true;
  return result;
}
