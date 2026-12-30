/**
 * PCL 5 interpreter: applies the commands of a job to the printer state and, when drawing a
 * page, produces its display list.
 *
 * The same code runs in two modes (plan: "one interpreter, two modes"):
 * - `index`: one pass over the whole job. Resources (fonts, macros, patterns) are stored in the
 *   ResourceStore with their offsets, pages are found (page ejects) and diagnostics are
 *   collected. Nothing is drawn and raster data is not decoded.
 * - `render`: replays the commands of one page from the state snapshot taken when indexing.
 *   Resource definitions are skipped (the store already has them, versioned by offset);
 *   everything that marks the page becomes a display list entry.
 *
 * Coordinates: the state keeps the cursor in internal units U = 1/7200 inch on the logical page
 * (state.js); marks are in device dots on the physical page in portrait position.
 *
 * References: IG chapters 5 (text), 6 (printer control), 7 (page control), 8 (cursor), 9–11
 * (fonts), 13 (raster), 14 (color), 16 (print model and area fill), 18 (macros).
 */

import { createState, applyFormat, defaultTextLength, homeCursor, resetPalette, U, PJL_PAPER, pageSize, CUSTOM_PAGE_SIZES, fromDirection, toDirection, setPrintDirection, macroName } from './state.js';
import { HpglContext } from '../hpgl/hpgl.js';
import { frameChanged, hpglPalette } from '../hpgl/state.js';
import { Tokenizer } from './tokenizer.js';
import { parsePjlLine, copiesValue, environmentVariables, misqualifiedVariables } from '../pjl/pjl.js';
import { decodeFontHeader, isUnbound, SoftFont, symbolSetName } from '../fonts/soft-font.js';
import { BitmapTextFont, ScalableTextFont, trueTypeSoftFont } from '../fonts/text-font.js';
import { chooseFont } from '../fonts/selection.js';
import { typefaceInfo } from '../fonts/typefaces.js';
import { codePoint, unicodeTable } from '../fonts/symbol-sets.js';
import { substituteFile, substituteFont, substituteLabel, isBold, isItalic } from '../fonts/substitutes.js';
import { decodeCid, componentsToRGB, pixelToRGB, paletteColor } from '../color/color.js';
import { grayMark } from '../color/grayscale.js';
import { shadingPercent, crossHatch, decodeUserPattern, patternColors, density } from '../color/patterns.js';
import { decodeRow, decodeAdaptive, adaptiveRows } from '../raster/decoders.js';
import { decodeCrd, crdAtResolution, crdStripRows, crdPlaneBytes } from '../raster/crd.js';
import { HPGL_LANGUAGES } from '../detect.js';
import { rop3 } from '../render/rasterizer.js';
import { parsingMethod, decodeText } from './text-parsing.js';

/** Steps a macro call is divided into for the resources its commands change (resourceOffset()). */
const MACRO_STEPS = 2 ** 20;
/** Control codes that are cursor commands: BS, HT, LF, FF and CR (IG 5-4 to 5-7). */
const CURSOR_CODES = new Set([0x08, 0x09, 0x0a, 0x0c, 0x0d]);
/** Deepest macro nesting the reference allows (IG 18.7 rule 2: two levels, three active macros). */
const MAX_MACRO_DEPTH = 2;
/** Commands allowed inside raster mode (IG 13-4), and those that end it by their own rule. */
const RASTER_MODE_KEYS = new Set(['*bM', '*bW', '*bV', '*bY', '*bS', '*rB', '*rC']);
/**
 * Commands locked out while raster mode is on: they are ignored and do not end it (IG 13-4).
 * The raster resolution is an exception with CRD data, where it ends raster mode (IG 15-2).
 */
const RASTER_LOCKED_KEYS = new Set([
  '*vI', '*vA', '*vB', '*vC', '*vW', '*vS', '*gW', '*tH', '*tV', '*tI', '*tJ', '*tK', '*tR', '*lO', '*lE', '*lR',
  '*pP', '*rF', '*rS', '*rT', '*rU', '*rA', '*mW', '*iW', '&bM', '&pS', '&pI', '&pC',
]);
/** Widest source row of a scaled image, whose width no page size limits. */
const MAX_SCALED_WIDTH = 65535;
/** Most blank rows added below the rows sent, and the most bytes an image with them may take. */
const MAX_BLANK_ROWS = 65535;
const MAX_PADDED_BYTES = 1 << 28;
/** A blank row that is white whatever value 0 stands for (see #rasterYOffset). */
const WHITE_ROW = new Uint8Array(0);
/** Commands that end the page first if it has marks (IG 8-3, "conditional page eject"). */
const CONDITIONAL_EJECT = new Set(['&lA', '&lO', '&lP', '&lH', '&lS', '&aG', '&bM']);
const WHITE = [255, 255, 255];
/** Value of `s.hmiFont` while the HMI is the one `Esc&k#H` set. */
const HMI_SET = 'set';

/**
 * @typedef {object} InterpreterOptions
 * @property {'index'|'render'} mode Mode (see above).
 * @property {import('./resource-store.js').ResourceStore} store Resources.
 * @property {import('../diagnostics.js').DiagnosticList|null} [diagnostics] Index mode only.
 * @property {object} [state] Starting state (a snapshot); default: a reset printer.
 * @property {object} [defaults] Job defaults for resets (page size, orientation from PJL).
 * @property {number} [deviceDpi] Device resolution for marks (default 600).
 * @property {object} [hooks] Callbacks: onPageEnd({end, reason}), onPageStart({start}),
 *   onReset() after a printer reset or UEL, onMacroStart(offset), onMacroEnd(offset) → {bytes, start, end}, onPjl(token).
 * @property {boolean} [textOnly] Render mode for the page text (FR-070): collects the printed
 *   characters in `chars` and skips raster decoding and glyph images.
 * @property {boolean} [inlineMacroRows] Macro bodies have no command rows of their own: their
 *   marks trace to the row of the call (PCL data inside PCL XL).
 * @property {number} [skipEjects] Render mode: page ejects to pass over before the page begins
 *   (a page that starts inside a multi-page macro is drawn by running the macro again from its
 *   call and dropping what the earlier ejects printed; IG 18.7 rule 1).
 */

/**
 * Interprets tokens of a job.
 */
export class Interpreter {
  /**
   * @param {InterpreterOptions} o Options.
   */
  constructor(o) {
    this.mode = o.mode;
    this.indexing = o.mode === 'index';
    this.textOnly = !!o.textOnly;
    /** Printed characters (text-only mode): {f, code, lx, ly, adv, box: [x0, y0, x1, y1]}. */
    this.chars = [];
    /** Floating underline of the current line: its position and the marks drawn so far. */
    this.underlineLine = null;
    /** Fonts of the printed characters (text-only mode): textInfo objects, index = `f`. */
    this.textFonts = [];
    this.textFontIndex = new Map();
    this.store = o.store;
    this.diag = o.diagnostics ?? null;
    this.defaults = o.defaults ?? {};
    this.s = o.state ?? createState(this.defaults);
    this.dpi = o.deviceDpi ?? 600;
    this.k = this.dpi / U; // device dots per internal unit
    this.hooks = o.hooks ?? {};
    /** Display list of the page (render mode). */
    this.marks = [];
    this.page = 0;
    this.marked = false;
    /** Macro being defined: {id, start, firstRow} or null. */
    this.defining = null;
    this.depth = 0;
    this.callOffset = -1;
    /** Commands run so far inside the outermost running macro (see resourceOffset()). */
    this.macroStep = 0;
    /** Offset of the PCL XL ExecStream whose PCL 5 data is running (null: none), and the commands
     * run so far inside it; `holdStep` while commands run that are not part of the data. */
    this.streamBase = null;
    this.streamStep = 0;
    this.holdStep = false;
    /** End offset of the outermost running macro's call command. */
    this.callEnd = -1;
    /** State before the outermost running macro started (index mode). */
    this.macroEntry = null;
    /** How the bytes at the outermost running macro's call are read (Reentry). */
    this.callReentry = null;
    /** Token of the job being processed (not those of a macro body). */
    this.current = null;
    /** Page ejects so far inside the outermost running macro (index mode). */
    this.macroEjects = 0;
    /** Transparent print data being printed while indexing (a page may end inside it). */
    this.dataToken = null;
    // index mode: where the HP-GL/2 block being read was entered, with the state there (a page
    // that PG ends inside the block is followed by one drawn from there, passing over the earlier
    // ejects), and the last UEL (where the HP-GL/2 personality's first block is entered from);
    // the personality itself (PJL ENTER LANGUAGE=HPGL2) is kept in the defaults, which every
    // page carries
    this.glEntry = null;
    this.lastUel = null;
    /** @type {Array<[number, number]>} Running macros (not overlays): ID and definition offset. */
    this.activeMacros = [];
    /** Page ejects to pass over (render mode, see InterpreterOptions). */
    this.skipEjects = o.skipEjects ?? 0;
    /** Macro bodies have no command rows of their own (PCL data inside PCL XL). */
    this.inlineMacroRows = !!o.inlineMacroRows;
    /** True while the overlay macro runs (it is not invoked again by its own ejects). */
    this.inOverlay = false;
    /** Palette 0 of the job's palette store while the overlay's own palette has this ID, or null. */
    this.heldPalette = null;
    /** True after PJL lines that changed the PJL current environment since the last reset. */
    this.pjlChanged = false;
    this.callRow = -1;
    this.raster = null;
    this.paintCache = new Map();
    this.pageFonts = new Set();
    /** Definition offsets of the soft font versions the page prints with. */
    this.pageFontDefs = new Set();
    this.pageMacros = new Set();
    /** Definition offsets of the macro versions the page runs. */
    this.pageMacroDefs = new Set();
    this.done = false;
    /** User fonts ({typeface, bold, italic, ttf, label}) and the substitute lookup. */
    this.fontEnv = { user: o.fonts?.user ?? [], face: o.fonts?.face ?? substituteFont };
    /** Printer fonts the job asked for (index mode): key → request. */
    this.fontRequests = new Map();
    /** Resolved text fonts: selection object → {at-independent key, font}. */
    this.fontCache = new WeakMap();
    /** True while a font is looked up for its HMI only: nothing is reported or requested. */
    this.quiet = false;
    /** Changes whenever soft fonts are defined or removed (index mode). */
    this.fontGen = 0;
    /** HP-GL/2 interpreter (state in `s.gl`, picture frame in `s.pf`). */
    this.hpgl = new HpglContext(this);
    /** HP-GL/2 label fonts by definition. */
    this.labelFonts = new Map();
  }

  // ---------------------------------------------------------------- diagnostics

  /**
   * Reports a problem (index mode only, so that drawing a page twice does not repeat it).
   * @param {string} code Diagnostic code.
   * @param {string} message English message.
   * @param {number} offset Byte offset.
   * @param {object} [extra] Extra fields (params, key, commandRow, severity).
   * @returns {void}
   */
  report(code, message, offset, extra = {}) {
    if (!this.diag || this.quiet || (this.depth > 0 && !this.indexing)) return;
    this.diag.add(code, message, { offset: this.streamBase ?? offset, page: this.page || undefined, ...extra });
  }

  /**
   * Adds a mark to the display list, in gray while monochrome print mode is on (Color TRM 4-18).
   * @param {object} m Mark.
   * @returns {void}
   */
  addMark(m) {
    this.marks.push(this.s.monochrome ? grayMark(m) : m);
  }

  // ---------------------------------------------------------------- token entry point

  /**
   * Processes one token.
   * @param {import('./tokenizer.js').Token} t Token (may be reused by the caller afterwards).
   * @param {number} row Command row of the token.
   * @returns {void}
   */
  token(t, row) {
    if (this.done) return;
    this.row = row;
    if (this.depth === 0) this.current = t;
    else this.macroStep++;
    if (this.streamBase !== null && !this.holdStep) this.streamStep++;
    if (this.defining) {
      if (t.kind === 'param' && t.entry?.key === '&fX' && Math.trunc(t.value) === 1) this.#endMacroDefinition(t);
      else if (t.kind === 'uel' || (t.kind === 'esc2' && t.char === 'E')) {
        this.#endMacroDefinition(t);
        this.token(t, row);
      }
      return;
    }
    // print data without an ENTER LANGUAGE: the printer enters its language here, with the PJL
    // current environment as it is now (PJL TRM p. 6-2)
    if (this.pjlChanged && t.kind !== 'pjl' && t.kind !== 'uel' && this.depth === 0) {
      this.pjlChanged = false;
      if (!this.marked) this.#reset(t.offset, false);
    }
    switch (t.kind) {
      case 'text':
        this.#endRasterImplicit(t.offset);
        this.#text(t.bytes, t.start, t.length, t.offset, this.s.display);
        break;
      case 'control':
        this.#control(t.byte, t.offset);
        break;
      case 'esc2':
        this.#twoChar(t);
        break;
      case 'param':
        this.#param(t);
        break;
      case 'uel':
        // not allowed in a macro (IG 18-6, TRM 12-7): one read there, with another text parsing
        // method than in the definition, does nothing
        if (this.depth > 0) break;
        this.defaults.glPersonality = false;
        this.glEntry = null;
        if (this.indexing) this.lastUel = { start: t.offset, state: structuredClone(this.s), reentry: t.reentry };
        this.#endRaster(t.offset);
        if (this.marked) this.#eject(t.offset, t.offset, 'uel');
        // outside of JOB and EOJ the UEL is a PJL reset condition; inside it only resets the
        // printer language (PJL TRM pp. 5-4, 6-9)
        if (!this.defaults.pjlJobs) this.#loadUserDefaults();
        this.#reset(t.offset);
        this.hooks.onReset?.();
        break;
      case 'pjl':
        this.#pjl(t);
        break;
      case 'hpgldata':
        this.hpgl.data(t.bytes, t.start, t.length, t.offset);
        break;
      case 'hpgl':
        this.hpgl.endBlock();
        // a block of a macro does not end the one the job is in (an overlay run by its PG)
        if (this.depth === 0) this.glEntry = null;
        break;
      case 'foreign':
        // a PCL XL part that cannot be read: the PCL XL index has reported why
        if (t.language === 'PCLXL') break;
        this.report('unsupportedLanguage', `This part of the job is in ${t.language || 'another printer language'}, which neoPCL cannot show`, t.offset, { params: { language: t.language }, key: t.language });
        break;
      case 'unknown':
        // a macro body may end with the start of the combined sequence that ended its
        // definition (`Esc&f1y1X`): not a truncated job
        if (t.truncated && this.depth > 0) break;
        if (t.truncated) this.report('truncated', 'The job ends inside an escape sequence', t.offset);
        else this.report('malformed', 'Bytes that are not a valid escape sequence', t.offset, { key: 'malformed' });
        break;
      default:
        break;
    }
  }

  /**
   * Handles the end of the job: a page with marks is printed (IG 6-2).
   * @param {number} end Offset of the end of the job.
   * @returns {void}
   */
  finish(end) {
    if (this.defining) this.report('truncated', `Macro ${this.defining.id} is not terminated`, this.defining.start);
    this.defining = null;
    this.#endRaster(end);
    if (this.marked) this.#eject(end, end, 'end');
  }

  /**
   * Applies a PJL line: SET/DEFAULT change the job defaults a reset returns to; ENTER LANGUAGE
   * starts PCL with those defaults (PJL TRM ch. 6; PAPER, ORIENTATION).
   * @param {import('./tokenizer.js').Token} t PJL token.
   * @returns {void}
   */
  #pjl(t) {
    this.hooks.onPjl?.(t);
    const c = parsePjlLine(t.text, t.offset);
    if (!c.known) this.report('pjlUnknown', `Unknown PJL command ${c.command || t.text}`, t.offset, { key: `pjl${c.command}`, params: { command: c.command } });
    // SET changes the PJL current environment, DEFAULT the user defaults, which a PJL reset
    // condition loads into the current environment (PJL TRM pp. 6-9 to 6-11)
    for (const name of misqualifiedVariables(c)) {
      this.report('pjlVariable', `${name} is a general PJL variable and cannot be set with ${c.modifier}; the line is ignored`, t.offset, { key: `pjlvar${c.modifier}${name}`, params: { name } });
    }
    if (c.command === 'SET') {
      applyPjlVariables(this.defaults, environmentVariables(c));
      this.pjlChanged = true;
    } else if (c.command === 'DEFAULT') {
      const user = { ...(this.defaults.user ?? {}) };
      applyPjlVariables(user, environmentVariables(c));
      this.defaults.user = user;
    } else if (c.command === 'INITIALIZE' || c.command === 'RESET' || c.command === 'JOB' || c.command === 'EOJ') {
      if (c.command === 'INITIALIZE') this.defaults.user = {};
      // JOB and EOJ pairs can be nested (PJL TRM p. 5-5)
      const jobs = this.defaults.pjlJobs ?? 0;
      if (c.command === 'JOB') this.defaults.pjlJobs = jobs + 1;
      else if (c.command === 'EOJ') this.defaults.pjlJobs = Math.max(0, jobs - 1);
      this.#loadUserDefaults();
      this.pjlChanged = true;
    } else if (c.command === 'ENTER' && !this.marked) {
      this.#reset(t.offset, false);
    }
    // the HP-GL/2 personality starts in HP-GL/2 and returns there after each reset
    if (c.command === 'ENTER') {
      this.defaults.glPersonality = HPGL_LANGUAGES.has(t.language);
      if (this.defaults.glPersonality) {
        if (this.indexing && this.depth === 0 && this.lastUel) this.glEntry = { ...this.lastUel, ejects: 0 };
        this.hpgl.enter(0);
      }
    }
    if (c.command === 'ENTER' && t.language === 'PCL3GUI') {
      this.report('pclDialect', 'PCL3GUI is read as PCL 5; inkjet-only commands may be ignored', t.offset, { key: 'PCL3GUI', params: { language: t.language } });
    }
  }

  /**
   * PJL reset condition: the user defaults (DEFAULT) replace the values of SET in the PJL current
   * environment, to which the next reset returns (PJL TRM pp. 6-3, 6-9).
   * @returns {void}
   */
  #loadUserDefaults() {
    for (const k of PJL_KEYS) delete this.defaults[k];
    Object.assign(this.defaults, this.defaults.user);
  }

  /**
   * The PCL 5 data that follows is part of a PCL XL stream (see resourceOffset()).
   * @param {number|null} base Offset of the page's ExecStream, or null for data of the page.
   * @returns {void}
   */
  enterStream(base) {
    if (base === this.streamBase) return;
    this.streamBase = base;
    this.streamStep = 0;
  }

  /**
   * Offset at which resources are looked up, defined and deleted. The commands of a macro take
   * effect where the macro is called (IG 18-2), one after the other: each one counts as a small
   * step behind the start of the call, before the next byte of the job. The same holds for PCL 5
   * data in a PCL XL stream, which runs at ExecStream.
   * @param {number} at Offset of the command or of its data.
   * @returns {number} The offset itself, or a position inside the outermost macro call or
   *   ExecStream.
   */
  resourceOffset(at) {
    if (this.streamBase !== null) return this.streamBase + Math.min(this.streamStep, MACRO_STEPS - 1) / MACRO_STEPS;
    return this.depth > 0 ? this.callOffset + Math.min(this.macroStep, MACRO_STEPS - 1) / MACRO_STEPS : at;
  }

  // ---------------------------------------------------------------- page handling

  /**
   * Ends the current page.
   * @param {number} end Offset where the page's bytes end.
   * @param {number} nextStart Offset where the next page starts.
   * @param {string} reason Why the page ends (ff, lf, row, reset, uel, format, pg, end).
   * @param {number|null} [y] Cursor on the next page in U (default: its first line).
   * @returns {void}
   */
  #eject(end, nextStart, reason, y = null) {
    this.#endRaster(end);
    this.underlineLine = null;
    const s = this.s;
    // an overstrike does not reach the next page
    s.overstrike = null;
    // look the overlay up just before the page end: a reset at `end` deletes temporary macros
    if (s.overlay !== null && !this.inOverlay) this.#runMacro(s.overlay, Math.max(0, (this.depth > 0 ? this.callOffset : end - 1)), this.row, 'overlay');
    // a page that ends inside a macro (IG 18.7 rule 1) ends after the macro's call; the next
    // one is drawn by running the macro again from its call, passing over the earlier ejects
    let resume = null;
    let reentry = this.#reentryAt(nextStart);
    if (this.depth > 0 && this.indexing) {
      reentry = this.callReentry;
      end = this.callEnd;
      nextStart = this.callOffset;
      resume = { state: this.macroEntry, skipEjects: ++this.macroEjects };
    } else if (this.dataToken && this.indexing) {
      end = this.dataToken.end;
      nextStart = this.dataToken.start;
      reentry = this.dataToken.reentry;
      resume = { state: this.dataToken.entry, skipEjects: ++this.dataToken.ejects };
    } else if (this.glEntry && this.indexing && reason === 'pg') {
      // inside an HP-GL/2 block the next page is drawn from the block's entry
      nextStart = this.glEntry.start;
      reentry = this.glEntry.reentry ?? null;
      resume = { state: this.glEntry.state, skipEjects: ++this.glEntry.ejects };
    }
    const skipped = !this.indexing && this.skipEjects > 0;
    if (!skipped) this.hooks.onPageEnd?.({ end, reason, marked: this.marked });
    // a page eject (except by a paper source command) defaults the HP-GL/2 pen (TRM 19-39)
    if (reason !== 'paper') this.hpgl.pageEjected();
    if (skipped) {
      this.skipEjects--;
      this.marks.length = 0;
      this.chars.length = 0;
    } else if (!this.indexing) {
      this.done = true;
      return;
    }
    this.marked = false;
    this.pageFonts = new Set();
    this.pageFontDefs = new Set();
    this.pageMacros = new Set();
    this.pageMacroDefs = new Set();
    // macros still running go on drawing on the new page
    for (const [id, def] of this.activeMacros) {
      this.pageMacros.add(id);
      this.pageMacroDefs.add(def);
    }
    // a form feed keeps the horizontal position (IG 5-5, 5-7); line termination modes 2 and 3
    // have already moved it to the left margin
    if (reason !== 'ff' && reason !== 'lf' && reason !== 'row') s.x = s.leftMargin;
    // text that runs off the page with perforation skip off goes on at the top of the next
    // page: the top margin is ignored (IG 7-22)
    s.y = y ?? (reason === 'lf' && !s.perforationSkip ? 0 : s.topMargin) + 0.75 * s.vmi;
    // form feeds, line feeds and row moves are cursor commands, which fix the cursor; after
    // other ejects it follows the margins again (IG 8-6)
    s.capFloating = reason !== 'ff' && reason !== 'lf' && reason !== 'row';
    s.side = 0;
    if (!skipped) this.hooks.onPageStart?.({ start: nextStart, resume, reentry });
  }

  /**
   * How the bytes of a page are read that starts at an offset: at a later part of a combined
   * sequence (`Esc&l0e26A` ejects before `26A`), or at an Esc after its null byte.
   * @param {number} at Offset where the page starts.
   * @returns {import('./tokenizer.js').Reentry|null} Reentry, or null for an ordinary start.
   */
  #reentryAt(at) {
    const t = this.current;
    if (!t) return null;
    if (at === t.offset) return t.reentry ?? null;
    return t.last === false && at === t.offset + t.length ? { cont: { param: t.param, group: t.group } } : null;
  }

  /**
   * Printer reset (Esc E, UEL; IG 6-2): temporary resources are deleted and the state returns
   * to the job defaults.
   * @param {number} at Offset.
   * @param {boolean} [resources] Also delete temporary resources (default true).
   * @returns {void}
   */
  #reset(at, resources = true) {
    if (this.indexing && resources) {
      const where = this.resourceOffset(at);
      for (const kind of ['font', 'fontRef', 'macro', 'pattern', 'symbolSet']) this.store.removeAll(kind, where, true);
      this.fontGen++;
    }
    this.pjlChanged = false;
    const fresh = createState(this.defaults);
    if (this.defaults.duplex !== undefined) fresh.duplex = this.defaults.duplex;
    if (this.defaults.copies !== undefined) fresh.copies = this.defaults.copies;
    for (const k of Object.keys(this.s)) delete this.s[k];
    Object.assign(this.s, fresh);
  }

  // ---------------------------------------------------------------- coordinates

  /**
   * Converts a logical page position (U) in the current print direction to device dots on the
   * physical page (IG 7-12, orientation and print direction).
   * @param {number} lx Logical x in U.
   * @param {number} ly Logical y in U (from the top of the logical page).
   * @returns {[number, number]} Device x and y in dots.
   */
  toDevice(lx, ly) {
    const s = this.s;
    if (s.printDirection === 0) return this.orientedToDevice(lx, ly);
    const [ox, oy] = fromDirection(s.printDirection, lx, ly, s.oriW, s.oriH);
    return this.orientedToDevice(ox, oy);
  }

  /**
   * Converts a logical page position at print direction 0 (U) to device dots (orientation only;
   * HP-GL/2 and the picture frame do not follow the print direction, TRM 17-17).
   * @param {number} lx Logical x in U.
   * @param {number} ly Logical y in U (from the top of the logical page).
   * @returns {[number, number]} Device x and y in dots.
   */
  orientedToDevice(lx, ly) {
    const s = this.s;
    const k = this.k;
    const x = s.logX + lx;
    ly += s.logY;
    // registration offsets move the image right and down on the physical page (IG 6-6); on the
    // back of a sheet they move it left with long-edge binding and up with short-edge binding
    // (TRM 4-7, 4-8)
    const rx = (s.registration?.[0] ?? 0) * k * (this.backSide && s.duplex === 1 ? -1 : 1);
    const ry = (s.registration?.[1] ?? 0) * k * (this.backSide && s.duplex === 2 ? -1 : 1);
    switch (s.orientation & 3) {
      case 1: return [ly * k + rx, (s.physH - x) * k + ry];
      case 2: return [(s.physW - x) * k + rx, (s.physH - ly) * k + ry];
      case 3: return [(s.physW - ly) * k + rx, x * k + ry];
      default: return [x * k + rx, ly * k + ry];
    }
  }

  /**
   * Tokenizer options that follow the text parsing method and display functions mode in force
   * (IG 5-11, 5-17).
   * @returns {{textMethod: () => number, displayMode: () => boolean}} Options.
   */
  textOptions() {
    return { textMethod: () => this.s.textParsing, displayMode: () => this.s.display };
  }

  /**
   * PG in the HP-GL/2 personality (TRM 19-26; standalone HP-GL/2): ends a marked page. In
   * HP-GL/2 inside PCL 5 the instruction is ignored.
   * @param {number} at Offset of the instruction.
   * @returns {void}
   */
  advancePage(at) {
    if (this.defaults.glPersonality && this.marked && !this.inOverlay) this.#eject(at, at, 'pg');
  }

  /**
   * The PCL cursor on the logical page at print direction 0 (for HP-GL/2 and the picture frame,
   * which do not follow the print direction).
   * @returns {[number, number]} Position in U.
   */
  cursorAtDirectionZero() {
    const s = this.s;
    return fromDirection(s.printDirection, s.x, s.y, s.oriW, s.oriH);
  }

  /**
   * Sets the PCL cursor from a position at print direction 0.
   * @param {number} x X in U.
   * @param {number} y Y in U.
   * @returns {void}
   */
  setCursorAtDirectionZero(x, y) {
    const s = this.s;
    [s.x, s.y] = toDirection(s.printDirection, x, y, s.oriW, s.oriH);
    s.capFloating = false;
  }

  /**
   * What a font ID names: a soft font, or a printer font assigned to it (`Esc*c6F`).
   * @param {number} id Font ID.
   * @param {number} at Offset.
   * @returns {{soft: object|null, ref: object|null}} Soft font or assigned font.
   */
  #fontOrRef(id, at) {
    const soft = this.#font(id, at);
    return { soft, ref: soft ? null : this.store.get('fontRef', id, this.resourceOffset(at)) };
  }

  /**
   * True if HP-GL/2 labels can use the font with an ID (FI, FN, TRM 23-54): a TrueType soft font or
   * a printer font assigned to the ID.
   * @param {number} id Font ID.
   * @param {number} at Offset.
   * @returns {boolean} Usable.
   */
  labelFontId(id, at) {
    const { soft, ref } = this.#fontOrRef(id, at);
    return !!ref || soft?.header.format === 15 || soft?.header.format === 16;
  }

  /**
   * Font for HP-GL/2 labels (TRM 23-15): a downloaded TrueType font or a printer font with an ID
   * (`Esc*c6F`) chosen by FI/FN (TRM 23-54), otherwise the printer font the definition (SD/AD)
   * describes. Printer fonts are replaced by a substitute like PCL text fonts (the Stick font by
   * a fixed-pitch font).
   * @param {number|null} id Font ID from FI/FN, or null.
   * @param {object} def Font definition (symbolSet, spacing, pitch, height, style, weight,
   *   typeface).
   * @param {number} at Offset.
   * @returns {object|null} Text font with `ttf`, `fixed` and `gid(code, at)`, or null.
   */
  hpglFont(id, def, at) {
    let sel = { id: null, ...def };
    if (id !== null && id !== undefined) {
      const { soft, ref } = this.#fontOrRef(id, at);
      if (ref) {
        // the size is that of the definition, since printer fonts are scalable (TRM 23-54)
        const { typeface, spacing, style, weight } = ref.sel;
        sel = { ...sel, typeface, spacing: residentCandidate(ref.sel).spacing, style, weight };
      } else if (this.labelFontId(id, at)) {
        const f = this.#softTextFont(soft, { ...sel, id }, at);
        if (f) return f;
      } else {
        this.report('hpglUnsupported', `HP-GL/2 FI/FN: font ID ${id} is ${soft ? 'not a TrueType font' : 'not downloaded'}; the font definition is used`, at, { key: `glfont${id}`, params: { command: 'FI' } });
      }
    }
    const key = `${sel.typeface}|${sel.spacing}|${sel.symbolSet}|${sel.style}|${sel.weight}`;
    // a downloaded symbol set may have changed since (`fontGen`)
    const cached = this.labelFonts.get(key);
    if (cached && cached.gen === this.fontGen && (cached.font.ttf || this.indexing)) return cached.font;
    const font = this.#residentFont(sel, { typeface: sel.typeface, spacing: sel.spacing === 0 ? 0 : 1 }, at);
    this.labelFonts.set(key, { gen: this.fontGen, font });
    return font;
  }

  /**
   * Right limit of the text at the cursor: the right margin, or the edge of the logical page once
   * the cursor is right of the margin (IG 5-13, 7-19).
   * @returns {number} X in U.
   */
  #textEdge() {
    const s = this.s;
    return s.x > s.rightMargin + 1e-6 ? s.logW : s.rightMargin;
  }

  /**
   * Quarter turns counter-clockwise of text and raster on the physical page: orientation plus
   * print direction.
   * @returns {number} 0–3.
   */
  #quarterTurns() {
    const s = this.s;
    return ((s.orientation & 3) + s.printDirection / 90) & 3;
  }

  // ---------------------------------------------------------------- control codes

  /**
   * Handles a control code (IG 5-4 … 5-7).
   * @param {number} b Byte.
   * @param {number} offset Offset.
   * @returns {void}
   */
  #control(b, offset) {
    const s = this.s;
    if (b !== 0x0e && b !== 0x0f) this.#endRasterImplicit(offset);
    if (CURSOR_CODES.has(b)) s.capFloating = false;
    // in display functions mode a CR prints, then acts as CR + LF (IG 5-11)
    if (s.display && b === 0x0d) {
      this.#text(Uint8Array.of(b), 0, 1, offset, true, null, true);
      s.x = s.leftMargin;
      this.#lineFeed(offset);
      return;
    }
    switch (b) {
      case 0x0d: // CR (line termination 1 and 3: CR = CR + LF; IG 5-7)
        s.x = s.leftMargin;
        if (s.lineTermination === 1 || s.lineTermination === 3) this.#lineFeed(offset);
        break;
      case 0x0a: // LF (line termination 2 and 3: LF = CR + LF)
        if (s.lineTermination === 2 || s.lineTermination === 3) s.x = s.leftMargin;
        this.#lineFeed(offset);
        break;
      case 0x0c: // FF (line termination 2 and 3: FF = CR + FF); allowed in macros (IG 18.7)
        if (this.inOverlay) return;
        if (s.lineTermination === 2 || s.lineTermination === 3) s.x = s.leftMargin;
        this.#eject(offset + 1, offset + 1, 'ff');
        break;
      case 0x08: { // BS (TRM 6-9)
        // beyond the right margin it goes just left of it
        const from = s.x > s.rightMargin ? s.rightMargin : s.x;
        // a fixed-spaced font moves back by the current HMI, a proportional one by the width
        // of the last character
        const font = this.#currentFont(offset);
        const proportional = !!font && !font.fixed;
        this.#syncHmi(offset);
        const back = proportional ? s.lastAdvance || s.hmi : s.hmi;
        // left of the left margin the edge of the logical page takes its place (IG 5-4)
        const limit = s.x < s.leftMargin ? 0 : s.leftMargin;
        // with a proportional font a single backspace centres the next character on the last
        // one and returns to where it was; a second one just moves back again
        s.overstrike = proportional && !s.overstrike && from === s.x && from - back >= limit
          ? { prevX: from, prevAdv: back, at: from - back, y: s.y } : null;
        if (s.x > limit) s.x = Math.max(limit, from - back);
        break;
      }
      case 0x09: { // HT (TRM 6-9): next tab stop every 8 columns from the left margin, at most
        // to the right margin; the move is underlined like other moves to the right
        this.#syncHmi(offset);
        const tab = 8 * s.hmi;
        if (tab > 0) {
          const x0 = s.x;
          // left of the left margin the first tab stop is the margin itself
          s.x = s.x < s.leftMargin ? s.leftMargin : s.leftMargin + (Math.floor((s.x - s.leftMargin) / tab) + 1) * tab;
          if (x0 <= s.rightMargin && s.x > s.rightMargin) s.x = s.rightMargin;
          // right of the right margin to the edge of the page at most (IG 5-5)
          else if (s.x > s.logW) s.x = Math.max(x0, s.logW);
          if (s.underline && s.x > x0) this.#underlineSpan(this.#currentFont(offset), x0, s.x, offset);
        }
        break;
      }
      case 0x0e: // SO
      case 0x0f: { // SI; switching fonts defaults the HMI (IG 7-14)
        const which = b === 0x0e ? 1 : 0;
        if (s.activeFont !== which) s.hmiFont = null;
        s.activeFont = which;
        break;
      }
      default: break;
    }
  }

  /**
   * Moves down one line (IG 5-6). A line feed that leaves the text area (perforation skip on:
   * top margin + text length; off: the logical page) ejects the page, and the cursor goes to
   * the first line of the next page (IG 5-6, 7-21, 7-22).
   * @param {number} offset Offset of the control code (its last byte).
   * @param {number} [lines] Lines (0.5 for a half-line feed, TRM 6-13).
   * @returns {void}
   */
  #lineFeed(offset, lines = 1) {
    const s = this.s;
    s.y += lines * s.vmi;
    const bottom = s.perforationSkip ? s.topMargin + s.textLength * s.vmi : s.logH;
    if (s.vmi > 0 && s.y > bottom + 1e-6 && !this.inOverlay) this.#eject(offset + 1, offset + 1, 'lf');
  }

  // ---------------------------------------------------------------- two-character sequences

  /**
   * Handles Esc + one character.
   * @param {import('./tokenizer.js').Token} t Token.
   * @returns {void}
   */
  #twoChar(t) {
    const s = this.s;
    // commands other than raster commands end raster mode (IG 13-4)
    if (t.char !== 'E') this.#endRasterImplicit(t.offset);
    switch (t.char) {
      case 'E': {
        // not allowed in a macro (IG 18-6), like the UEL
        if (this.depth > 0) return;
        const before = this.defaults.glPersonality && this.indexing ? structuredClone(this.s) : null;
        this.#endRaster(t.offset);
        if (this.marked) this.#eject(t.offset, t.offset, 'reset');
        this.#reset(t.offset);
        this.hooks.onReset?.();
        if (this.defaults.glPersonality) {
          if (before) this.glEntry = { start: t.offset, state: before, reentry: t.reentry, ejects: 0 };
          this.hpgl.enter(0);
        }
        return;
      }
      case '9':
        s.leftMargin = 0;
        s.rightMargin = s.logW;
        if (s.capFloating) homeCursor(s);
        return;
      case '=':
        s.capFloating = false;
        this.#lineFeed(t.offset + 1, 0.5);
        return;
      case 'Y':
        // display functions mode: control codes and escape sequences print (IG 5-11)
        s.display = true;
        return;
      case 'Z':
        // the sequence prints when it ends the mode
        if (s.display) {
          s.display = false;
          this.#text(Uint8Array.of(0x1b, 0x5a), 0, 2, t.offset, true, null, true);
        }
        return;
      default:
        if (!t.entry) this.report('unknownSequence', `Unknown escape sequence Esc${t.char}`, t.offset, { key: `esc2${t.char}`, params: { sequence: `Esc${t.char}` } });
    }
  }

  // ---------------------------------------------------------------- parameterized sequences

  /**
   * Handles one part of a parameterized escape sequence.
   * @param {import('./tokenizer.js').Token} t Token.
   * @returns {void}
   */
  #param(t) {
    const s = this.s;
    const key = t.entry?.key;
    if (!key) {
      const seq = `Esc${t.param}${t.group}${t.raw}${t.term}`;
      this.report('unknownSequence', `Unknown escape sequence ${seq}`, t.offset, { key: `${t.param}${t.group}${t.term}`, params: { sequence: seq } });
      return;
    }
    if (this.raster && RASTER_LOCKED_KEYS.has(key) && !(key === '*tR' && this.s.crd)) return;
    if (this.raster && !RASTER_MODE_KEYS.has(key)) this.#endRasterImplicit(t.offset);
    const v = t.value;
    const iv = Math.trunc(v);
    // only a value the command accepts ejects the page: ignored values change nothing (IG 7-4)
    if (CONDITIONAL_EJECT.has(key) && this.marked && !(key === '&lH' && iv === 0) && !this.inOverlay && this.#formatAccepted(key, iv)) {
      this.#eject(t.offset, t.offset, 'format');
    }
    switch (key) {
      // ---- job and page control (IG 6, 7)
      // a negative number of copies counts as its absolute value (IG 6-8)
      case '&lX': s.copies = Math.max(1, Math.abs(iv)); break;
      // values outside 0-2 are ignored (IG 6-4, 6-5)
      case '&lS': s.duplex = iv >= 0 && iv <= 2 ? iv : s.duplex; break;
      case '&aG': if (iv >= 0 && iv <= 2) s.side = iv; break;
      // registration shifts the logical page on the physical page, in decipoints (IG 6-6)
      case '&lU': s.registration = [v * (U / 720), s.registration?.[1] ?? 0]; break;
      case '&lZ': s.registration = [s.registration?.[0] ?? 0, v * (U / 720)]; break;
      case '&uD': if (v > 0) s.unit = U / v; break;
      case '&lA':
        // the sign selects the mounting position (IG 7-4); one-position devices ignore it
        if (this.#knownPageSize(Math.abs(iv))) {
          s.overlay = null; // IG 18.7 rule 5
          s.logicalPage = null;
          s.pageSize = Math.abs(iv);
          applyFormat(s);
          homeCursor(s);
        } else this.report('unsupportedValue', `Unknown page size ${iv}`, t.offset, { key: `pagesize${iv}` });
        break;
      // custom paper size in decipoints, used by the custom page sizes (PCLParaphernalia)
      case '&fI': if (v > 0) s.customSize = { width: v * (U / 720), length: s.customSize?.length ?? s.physH }; break;
      case '&fJ': if (v > 0) s.customSize = { width: s.customSize?.width ?? s.physW, length: v * (U / 720) }; break;
      case '&lP':
        // ignored while the line spacing is 0 (IG 7-3)
        if (iv >= 0 && s.vmi > 0) {
          // 0 selects the operator setting: the job's default paper (IG 7-3)
          const match = iv === 0 ? this.defaults.pageSize ?? 26 : this.#pageLengthSize(iv);
          if (match) {
            s.overlay = null;
            s.logicalPage = null;
            s.pageSize = match;
            applyFormat(s);
            homeCursor(s);
          }
        }
        break;
      case '&lO':
        // the current orientation is ignored; another one defaults the line spacing and the HMI
        // too (IG 7-11, TRM 5-5)
        if (iv >= 0 && iv <= 3 && iv !== s.orientation) {
          s.overlay = null;
          s.logicalPage = null;
          s.orientation = iv;
          s.vmi = U / 6;
          s.hmiFont = null;
          applyFormat(s);
          homeCursor(s);
        }
        break;
      // 0 prints the current page without changing the source (IG 7-8)
      case '&lH':
        // sources outside the range of the reference (-2 to 7) are not there: the paper comes
        // from the default source (IG 7-8)
        if (iv !== 0 && (iv < -2 || iv > 7)) {
          this.report('unsupportedValue', `Paper source ${iv} is outside -2 to 7; the default source is used`, t.offset, { key: `source${iv}` });
          s.paperSource = 1;
        } else if (iv !== 0) s.paperSource = iv;
        else if (this.marked && !this.inOverlay) this.#eject(t.offset + t.length, t.offset + t.length, 'paper');
        break;
      case '&aP': {
        // only 0, 90, 180 and 270 are defined (IG 7-12); other values are ignored
        if (iv === 0 || iv === 90 || iv === 180 || iv === 270) {
          this.#endRaster(t.offset);
          setPrintDirection(s, iv);
        } else this.report('unsupportedValue', `Print direction ${iv}° is not 0, 90, 180 or 270 and is ignored`, t.offset, { key: 'printdir' });
        break;
      }
      case '&lE':
        // a top margin beyond the logical page length is ignored, as is any value while the
        // line spacing is 0 (IG 7-21)
        if (s.vmi > 0 && iv >= 0 && iv * s.vmi <= s.logH + 1e-6) {
          s.topMargin = iv * s.vmi;
          s.textLength = defaultTextLength(s);
          if (s.capFloating) homeCursor(s);
        }
        break;
      case '&lF':
        // 0 defaults the text length; a length beyond the logical page is ignored, as is any
        // value while the line spacing is 0 (IG 7-21)
        if (s.vmi > 0 && iv >= 0) {
          if (iv === 0) s.textLength = defaultTextLength(s);
          else if (iv * s.vmi <= s.logH - s.topMargin + 1e-6) s.textLength = iv;
        }
        break;
      // values outside the range of a command are ignored here and below (IG 7-22)
      case '&lL': if (iv === 0 || iv === 1) s.perforationSkip = iv === 1; break;
      // a left margin right of the right margin, or a right margin left of the left margin, is
      // ignored; the cursor moves inside the new margins (IG 7-20)
      case '&aL': {
        if (iv < 0) break;
        this.#syncHmi(t.offset);
        const m = Math.min(s.logW, iv * s.hmi);
        if (m > s.rightMargin) break;
        s.leftMargin = m;
        if (s.capFloating) homeCursor(s);
        else if (s.x < m) s.x = m;
        break;
      }
      case '&aM': {
        if (iv < 0) break;
        this.#syncHmi(t.offset);
        const m = Math.min(s.logW, (iv + 1) * s.hmi);
        if (m < s.leftMargin) break;
        s.rightMargin = m;
        if (s.x > m) s.x = m;
        break;
      }
      // a line spacing beyond the logical page length is ignored (TRM 5-22)
      case '&lC':
        if (v >= 0 && v * (U / 48) <= s.logH + 1e-6) s.vmi = v * (U / 48);
        if (s.capFloating) homeCursor(s);
        break;
      // 0 lines per inch selects the default of 6 (IG 7-15); 0 VMI is set with Esc&l0C
      case '&lD':
        if (v > 0) s.vmi = U / v;
        else if (v === 0) s.vmi = U / 6;
        if (s.capFloating) homeCursor(s);
        break;
      // in force until another font is selected (IG 7-14)
      case '&kH':
        if (v >= 0) {
          s.hmi = v * (U / 120);
          s.hmiFont = HMI_SET;
        }
        break;
      case '&kG': if (iv >= 0 && iv <= 3) s.lineTermination = iv; break;
      case '&tP': s.textParsing = parsingMethod(iv); break;
      case '&sC': if (iv === 0 || iv === 1) s.wrap = iv === 0; break;
      // ---- cursor (IG 8)
      case '&aC':
        this.#syncHmi(t.offset);
        this.#moveX(t, v * s.hmi);
        break;
      case '&aH': this.#moveX(t, v * 10); break;
      case '*pX': this.#moveX(t, v * s.unit); break;
      case '&aR':
        s.capFloating = false;
        if (t.signed) {
          // a move past the bottom of the logical page prints the page and goes on on the next
          // one, down to its lower edge (IG 8-9)
          const past = s.y + v * s.vmi - s.logH;
          if (past > 1e-6 && !this.inOverlay) {
            this.#eject(t.offset + t.length, t.offset + t.length, 'row', Math.min(past, s.logH));
            break;
          }
          s.y += v * s.vmi;
        } else s.y = s.topMargin + 0.75 * s.vmi + v * s.vmi;
        this.#clampY();
        break;
      case '&aV': this.#moveY(t, v * 10); break;
      case '*pY': this.#moveY(t, v * s.unit); break;
      case '&fS':
        if (iv === 0) {
          if (s.posStack.length < 20) s.posStack.push([s.x, s.y]);
        } else if (iv === 1 && s.posStack.length) {
          [s.x, s.y] = s.posStack.pop();
          s.capFloating = false;
          // a position outside the logical page moves to its edge (IG 8-11)
          s.x = Math.max(0, Math.min(s.logW, s.x));
          this.#clampY();
        }
        break;
      // ---- underline
      // 0 fixed, 3 floating; other values are ignored (TRM 8-29)
      case '&dD': if (iv === 0 || iv === 3) s.underline = iv === 3 ? 3 : 1; break;
      case '&d@': s.underline = 0; break;
      // ---- font selection (IG 9)
      case '(X': this.#selectById(0, iv, t.offset); break;
      case ')X': this.#selectById(1, iv, t.offset); break;
      case '(ID': this.#selectCharacteristic(0, 'symbolSet', symbolSetValue(t.raw, t.term)); break;
      case ')ID': this.#selectCharacteristic(1, 'symbolSet', symbolSetValue(t.raw, t.term)); break;
      case '(sP': this.#selectCharacteristic(0, 'spacing', iv); break;
      case ')sP': this.#selectCharacteristic(1, 'spacing', iv); break;
      case '(sH': this.#selectCharacteristic(0, 'pitch', v); break;
      case ')sH': this.#selectCharacteristic(1, 'pitch', v); break;
      case '(sV': this.#selectCharacteristic(0, 'height', v); break;
      case ')sV': this.#selectCharacteristic(1, 'height', v); break;
      case '(sS': this.#selectCharacteristic(0, 'style', iv); break;
      case ')sS': this.#selectCharacteristic(1, 'style', iv); break;
      case '(sB': this.#selectCharacteristic(0, 'weight', iv); break;
      case ')sB': this.#selectCharacteristic(1, 'weight', iv); break;
      case '(sT': this.#selectCharacteristic(0, 'typeface', iv); break;
      case ')sT': this.#selectCharacteristic(1, 'typeface', iv); break;
      case '(@':
      case ')@': {
        const i = key[0] === '(' ? 0 : 1;
        if (iv === 3) {
          s.fontSel[i] = { ...createState().fontSel[i] };
          if (i === s.activeFont) s.hmiFont = null;
        }
        break;
      }
      // ---- soft fonts (IG 10, 11)
      case '*cD': s.fontId = iv; break;
      case '*cE': s.charCode = iv; break;
      case '*cF': this.#fontControl(iv, t.offset); break;
      case ')sW': this.#fontHeader(t); break;
      case '(sW': this.#charDescriptor(t); break;
      case '*cR': s.symbolSetId = iv; break;
      case '&nW': this.#alphanumericId(t); break;
      case '&aW': this.#defineLogicalPage(t); break;
      case '(fW':
        if (this.#defines() && t.data) {
          const err = symbolSetError(t.data, s.symbolSetId);
          if (err) this.report('invalidData', `Symbol set ${symbolSetName(s.symbolSetId)} cannot be used: ${err}`, t.offset, { key: `ssdef${s.symbolSetId}` });
          else this.store.define('symbolSet', s.symbolSetId, { bytes: t.data.slice() }, this.resourceOffset(t.offset));
        }
        // fonts chosen before take the new set (or the version in force when drawing)
        this.fontGen++;
        break;
      case '*cS': this.#symbolSetControl(iv, t.offset); break;
      case '&pX':
        this.#endRasterImplicit(t.offset);
        // the bytes there are printed; the missing rest is reported (TRM 8-28)
        if (t.truncated) this.report('truncated', `Transparent print data is cut off: ${t.dataLength} bytes announced`, t.offset);
        // offsets of the characters are those of the data bytes, after the command (a wrap that
        // ends the page starts the next one at a data byte)
        // a wrap may end the page inside the data, whose bytes are characters only after the
        // command: the next page is drawn by running the command again from its start, passing
        // over the earlier ejects (like a macro)
        this.dataToken = this.indexing && this.depth === 0 && this.s.wrap
          ? { start: t.offset, end: t.offset + t.length, entry: structuredClone(this.s), reentry: t.reentry, ejects: 0 } : null;
        if (t.data) this.#text(t.data, 0, t.data.length, t.dataOffset ?? t.offset, true);
        else if (t.bytes) this.#text(t.bytes, t.start, t.dataLength, t.dataOffset ?? t.offset, true);
        this.dataToken = null;
        break;
      case '&pW':
        this.#endRasterImplicit(t.offset);
        this.#encapsulatedText(t);
        break;
      // ---- macros (IG 18)
      case '&fY': s.macroId = iv; break;
      case '&fX': this.#macroControl(iv, t); break;
      // ---- raster (IG 13)
      case '*tR':
        if (v > 0) {
          s.rasterRes = v;
          if (s.crd) s.crd = crdAtResolution(s.crd, v);
          // both resolutions of a CRD format 6 block (IG 15-2)
          if (s.rgbRaster) s.rgbRaster = { h: v, v };
        }
        break;
      // an explicit 0 is kept apart from a size never set: raster data then prints nothing (IG 13-8)
      case '*rS': s.rasterSrcW = Math.max(0, iv); break;
      case '*rT': s.rasterSrcH = Math.max(0, iv); break;
      case '*rF': if (iv === 0 || iv === 3) s.rasterPresentation = iv; break;
      case '*tH': s.rasterDestW = Math.max(0, v) * 10; break;
      case '*tV': s.rasterDestH = Math.max(0, v) * 10; break;
      case '*rA': if (iv >= 0 && iv <= 3) this.#startRaster(iv, t.offset); break;
      case '*rB':
      case '*rC':
        this.#endRaster(t.offset, true);
        // Esc*rC also defaults the compression method and the left raster margin; Esc*rB and an
        // implicit end keep both (Color TRM 6-39, IG 13-4)
        if (key === '*rC') {
          s.rasterCompression = 0;
          s.rasterLeft = null;
        }
        break;
      case '*bM': s.rasterCompression = iv; if (this.raster) this.raster.method = iv; break;
      case '*bS': if (this.raster && iv >= 0 && iv <= this.raster.planes) this.raster.seedSource = iv; break;
      case '*bY': this.#rasterYOffset(iv, t.offset); break;
      case '*bV': this.#rasterData(t, false); break;
      case '*bW': this.#rasterData(t, true); break;
      // ---- rectangles and patterns (IG 16)
      // a negative size is out of range (IG 16-22, 16-23) and leaves the last one
      case '*cA': if (v >= 0) s.rectW = v * s.unit; break;
      case '*cB': if (v >= 0) s.rectH = v * s.unit; break;
      case '*cH': if (v >= 0) s.rectW = v * 10; break;
      case '*cV': if (v >= 0) s.rectH = v * 10; break;
      case '*cG': s.areaPattern = iv; break;
      case '*cP': this.#fillRect(iv, t.offset); break;
      case '*vT':
        if (iv < 0 || iv > 4) break;
        s.patternType = iv;
        s.patternId = s.areaPattern;
        break;
      case '*vN': if (iv === 0 || iv === 1) s.sourceTransparent = iv === 0; break;
      case '*vO': if (iv === 0 || iv === 1) s.patternTransparent = iv === 0; break;
      case '*lO': if (iv >= 0 && iv <= 255) s.rop = iv; break;
      case '*pR':
        // kept at print direction 0: the point stays in place when the direction changes
        if (iv === 0 || iv === 1) {
          const [x, y] = this.cursorAtDirectionZero();
          s.patternRef = { x, y, rotate: iv === 0 ? 1 : 0 };
        }
        break;
      case '*cW': this.#downloadPattern(t); break;
      case '*cQ': this.#patternControl(iv, t.offset); break;
      // ---- color (IG 14)
      case '*rU':
        if (iv === 1 || iv === 3 || iv === -3 || iv === -4) {
          resetPalette(s, iv);
          // Simple Color overrides a CRD configuration (IG 15-2)
          s.crd = null;
          s.rgbRaster = null;
        }
        else this.report('unsupportedValue', `Simple color mode ${iv} is not defined`, t.offset, { key: `rU${iv}` });
        break;
      case '*vW': this.#configureImageData(t); break;
      case '*gW': this.#configureRasterData(t); break;
      case '*vA': s.colorComponents[0] = v; break;
      case '*vB': s.colorComponents[1] = v; break;
      case '*vC': s.colorComponents[2] = v; break;
      case '*vI':
        // IN or BP made the palette of a reset modifiable: it becomes the 8-pen palette of
        // HP-GL/2 (IG 14-5, 14-31)
        if (s.palette.simple && s.palette.unlocked) s.palette = hpglPalette(8);
        if (!s.palette.simple && iv >= 0 && iv < s.palette.colors.length) {
          s.palette.colors[iv] = componentsToRGB(s.palette, s.colorComponents);
        }
        s.colorComponents = [0, 0, 0];
        break;
      case '*vS': s.fg = iv; s.fgRGB = paletteColor(s.palette, iv).slice(); break;
      // the page has ended before if it has marks (Color TRM 4-18)
      case '&bM': if (iv === 0 || iv === 1) s.monochrome = iv === 1; break;
      case '*pP':
        if (iv === 0 && s.paletteStack.length < 32) s.paletteStack.push(structuredClone(s.palette));
        else if (iv === 1 && s.paletteStack.length) s.palette = s.paletteStack.pop();
        break;
      // an ID out of range is ignored (Color TRM 3-8)
      case '&pI': if (iv >= 0 && iv <= 32767) s.paletteCtlId = iv; break;
      case '&pS':
        // the active palette stays in the store; an unknown ID or the active one is ignored
        // (Color TRM 3-7)
        if (iv < 0 || iv > 32767 || iv === s.paletteId || !s.savedPalettes[iv]) break;
        s.savedPalettes[s.paletteId] = s.palette;
        s.palette = s.savedPalettes[iv];
        delete s.savedPalettes[iv];
        s.paletteId = iv;
        break;
      case '&pC':
        // Palette Control (Color TRM 3-9): 0 deletes the store and the active palette, 1 the
        // stack, 2 the palette of the control ID, 6 copies the active palette to the control ID
        if (iv === 0) {
          s.savedPalettes = {};
          this.heldPalette = null;
          resetPalette(s, 1);
          s.paletteId = 0;
        } else if (iv === 1) s.paletteStack = [];
        else if (iv === 2) {
          if (s.paletteCtlId === s.paletteId) resetPalette(s, 1);
          else delete s.savedPalettes[s.paletteCtlId];
        } else if (iv === 6 && s.paletteCtlId !== s.paletteId) s.savedPalettes[s.paletteCtlId] = structuredClone(s.palette);
        break;
      // ---- HP-GL/2 and the picture frame (TRM 18)
      case '%B':
        if (this.indexing && this.depth === 0) this.glEntry = { start: t.offset, state: structuredClone(this.s), reentry: t.reentry, ejects: 0 };
        this.hpgl.enter(iv);
        break;
      case '%A': this.hpgl.leave(iv); break;
      case '*cX': s.pf.w = v > 0 ? v * 10 : s.oriW; frameChanged(s.gl, s.pf); break;
      case '*cY': s.pf.h = v > 0 ? v * 10 : Math.max(U / 10, s.oriH - U); frameChanged(s.gl, s.pf); break;
      case '*cT':
        if (iv === 0) {
          [s.pf.x, s.pf.y] = this.cursorAtDirectionZero();
          frameChanged(s.gl, s.pf);
        }
        break;
      case '*cK': s.pf.plotW = v > 0 ? v * U : 0; break;
      case '*cL': s.pf.plotH = v > 0 ? v * U : 0; break;
      default:
        break; // known command without effect on the page image (status, configuration, …)
    }
  }

  /**
   * True if a page format command takes its value, so that it ejects a marked page: unknown page
   * sizes, orientations, page lengths and duplex values are ignored (IG 6-4, 6-5, 7-3, 7-4, 7-10).
   * @param {string} key Command key.
   * @param {number} iv Value.
   * @returns {boolean} Accepted.
   */
  #formatAccepted(key, iv) {
    if (key === '&lA') return this.#knownPageSize(Math.abs(iv));
    if (key === '&lO') return iv >= 0 && iv <= 3 && iv !== this.s.orientation;
    if (key === '&lP') return this.s.vmi > 0 && (iv === 0 || (iv > 0 && this.#pageLengthSize(iv) !== null));
    if (key === '&lS' || key === '&aG') return iv >= 0 && iv <= 2;
    if (key === '&bM') return (iv === 0 || iv === 1) && (iv === 1) !== this.s.monochrome;
    return true;
  }

  /**
   * Page size whose length is a number of lines at the current line spacing (IG 7-3).
   * @param {number} lines Lines.
   * @returns {number|null} Page size code, or null if no common size has that length.
   */
  #pageLengthSize(lines) {
    const len = lines * this.s.vmi;
    return [2, 3, 26, 1, 6, 27, 25].find((c) => Math.abs((createState({ pageSize: c }).physH) - len) < U / 4) ?? null;
  }

  /**
   * True for page size codes neoPCL knows.
   * @param {number} code Page size code.
   * @returns {boolean} Known.
   */
  #knownPageSize(code) {
    return pageSize(code) !== null || CUSTOM_PAGE_SIZES.includes(code);
  }

  /**
   * Horizontal cursor move, absolute or relative (IG 8-4).
   * @param {import('./tokenizer.js').Token} t Token (sign = relative).
   * @param {number} d Distance in U.
   * @returns {void}
   */
  #moveX(t, d) {
    const s = this.s;
    const x0 = s.x;
    s.capFloating = false;
    s.x = t.signed ? s.x + d : d;
    if (s.x < 0) s.x = 0;
    if (s.x > s.logW) s.x = s.logW;
    // a move to the right while underlining is underlined (TRM 8-29)
    if (s.underline && s.x > x0) this.#underlineSpan(this.#currentFont(t.offset), x0, s.x, t.offset);
  }

  /**
   * Vertical cursor move; absolute positions count from the top margin (IG 8-8).
   * @param {import('./tokenizer.js').Token} t Token.
   * @param {number} d Distance in U.
   * @returns {void}
   */
  #moveY(t, d) {
    const s = this.s;
    s.capFloating = false;
    s.y = t.signed ? s.y + d : s.topMargin + d;
    this.#clampY();
  }

  /**
   * Keeps the cursor on the logical page (IG 8-8).
   * @returns {void}
   */
  #clampY() {
    const s = this.s;
    if (s.y < 0) s.y = 0;
    if (s.y > s.logH) s.y = s.logH;
  }

  // ---------------------------------------------------------------- fonts

  /**
   * True while resource definitions and deletions take effect: when indexing, except in the
   * overlay macro, which runs once per page and only draws.
   * @returns {boolean} Result.
   */
  #defines() {
    return this.indexing && !this.inOverlay;
  }

  /**
   * Selects a soft font by ID (IG 9-20). The font's pitch becomes the HMI.
   * @param {number} which 0 primary, 1 secondary.
   * @param {number} id Font ID.
   * @param {number} at Offset.
   * @returns {void}
   */
  #selectById(which, id, at) {
    const s = this.s;
    const font = this.#font(id, at);
    const ref = font ? null : this.store.get('fontRef', id, this.resourceOffset(at));
    if (ref) {
      // a printer font assigned to the ID (Esc*c6F): its characteristics, with the height and
      // pitch selected before, since it is scalable (IG 9-20), and the symbol set, to which an
      // assigned font is not bound (IG 10-39)
      const prev = s.fontSel[which];
      s.fontSel[which] = { ...ref.sel, symbolSet: prev.symbolSet, pitch: prev.pitch, height: prev.height, id: null, refId: id };
      if (which === s.activeFont) s.hmiFont = null;
      return;
    }
    if (!font) {
      // the current font and the HMI stay (TRM 8-24, IG 9-43)
      this.report('missingFontId', `Font ID ${id} is selected but was never downloaded`, at, { key: `id${id}`, params: { id } });
      return;
    }
    const h = font.header;
    const prev = s.fontSel[which];
    // a scalable font keeps the height or pitch selected before (IG 9-20), an unbound one also the
    // symbol set (IG 12-3)
    s.fontSel[which] = {
      id, symbolSet: isUnbound(h) ? prev.symbolSet : h.symbolSet, spacing: h.spacing,
      pitch: h.scalable ? prev.pitch : h.pitch ? (h.xResolution * 4) / h.pitch : 10,
      height: h.scalable ? prev.height : (h.height / 4) * (72 / h.yResolution),
      style: h.style, weight: h.strokeWeight, typeface: h.typeface,
    };
    if (which === s.activeFont) s.hmiFont = null;
  }

  /**
   * Changes one font characteristic (IG 9-8 … 9-18); the font is then chosen by
   * characteristics.
   * @param {number} which 0 primary, 1 secondary.
   * @param {string} field Characteristic.
   * @param {number} value Value.
   * @returns {void}
   */
  #selectCharacteristic(which, field, value) {
    const sel = { ...this.s.fontSel[which], [field]: value, id: null, refId: null };
    this.s.fontSel[which] = sel;
    // a change of any characteristic defaults the HMI (IG 7-14)
    if (which === this.s.activeFont) this.s.hmiFont = null;
  }

  /**
   * Finds a downloaded font by ID at an offset (macro bodies use the offset of the call).
   * @param {number} id Font ID.
   * @param {number} at Offset.
   * @returns {SoftFont|null} Font.
   */
  #font(id, at) {
    return this.store.get('font', id, this.resourceOffset(at));
  }

  /**
   * The font text is printed with now (IG 9-2): the font selected by ID, or the best match of
   * the selected characteristics among the soft fonts and the printer's fonts.
   * @param {number} at Offset.
   * @returns {object|null} Text font (fonts/text-font.js), or null if none can be used.
   */
  #currentFont(at) {
    const s = this.s;
    const sel = s.fontSel[s.activeFont];
    const where = this.resourceOffset(at);
    const cached = this.fontCache.get(sel);
    let soft = null;
    if (sel.id !== null) soft = this.#font(sel.id, at);
    if (cached && cached.gen === this.fontGen && (this.quiet || !cached.quiet) && (sel.id === null || cached.soft === soft)) return cached.font;
    let font = null;
    const ref = !soft && (sel.refId ?? null) !== null && this.store.get('fontRef', sel.refId, where);
    if (soft) font = this.#softTextFont(soft, sel, at);
    // a printer font selected by the ID assigned to it, whatever fonts the job downloaded
    else if (ref) font = this.#residentFont(sel, residentCandidate(sel), at);
    else {
      const candidates = [];
      for (const id of this.store.idsAt('font', where)) {
        const f = this.#font(id, at);
        if (!f) continue;
        const h = f.header;
        if (!h.bitmap && !(h.format === 15 || h.format === 16)) continue;
        candidates.push({
          kind: 'soft', id, soft: f, symbolSet: isUnbound(h) ? null : h.symbolSet, spacing: h.spacing,
          scalable: h.scalable, pitch: h.pitch ? (h.xResolution * 4) / h.pitch : 0,
          height: (h.height / 4) * (72 / h.yResolution), style: h.style, weight: h.strokeWeight, typeface: h.typeface,
        });
      }
      candidates.push(residentCandidate(sel));
      const c = chooseFont(sel, candidates, !!this.#symbolTable(sel.symbolSet, at));
      if (c?.kind === 'soft') font = this.#softTextFont(c.soft, sel, at);
      else if (c) font = this.#residentFont(sel, c, at);
    }
    this.fontCache.set(sel, { gen: this.fontGen, soft, font, quiet: this.quiet });
    return font;
  }

  /**
   * Text font for a soft font.
   * @param {SoftFont} soft Soft font.
   * @param {object} sel Selection (size of scalable fonts).
   * @param {number} at Offset.
   * @returns {object|null} Text font.
   */
  #softTextFont(soft, sel, at) {
    const h = soft.header;
    if (h.bitmap) return new BitmapTextFont(soft, U);
    if (h.format !== 15 && h.format !== 16) return null;
    const tt = trueTypeSoftFont(soft);
    if (!tt.ttf) {
      this.report('unsupportedFontFormat', `TrueType font ID ${soft.id} cannot be used: ${tt.error}`, at, { key: `tt${soft.id}`, params: { id: soft.id, format: h.format } });
      return null;
    }
    // unbound fonts (symbol set 1X = 56, IG 10-11; type 11 = characters downloaded by Unicode
    // number): text codes go through the selected symbol set to the downloaded characters; a
    // bound font has the symbol set and the type of its header (IG 10-11)
    const unbound = isUnbound(h);
    const symbolSet = unbound ? sel.symbolSet : h.symbolSet;
    const unicode = this.#symbolTable(symbolSet, at);
    if (unbound && !unicode) this.#unknownSymbolSet(sel.symbolSet, 'character codes are used as Unicode', at);
    const codeToGid = unbound && unicode
      ? (code, a) => {
        const cp = codePoint(unicode, code);
        return cp === 0xffff ? null : tt.codeToGid(cp, a);
      }
      : tt.codeToGid;
    return new ScalableTextFont({
      ttf: tt.ttf, source: 'soft', id: soft.id, definedAt: soft.definedAt, fixed: h.spacing === 0, height: sel.height, pitch: sel.pitch,
      unicode, codeToGid, bound: !unbound, underline: h.masterUnderline, ttfAt: (a) => trueTypeSoftFont(soft, a).ttf,
      printType: unbound ? this.#symbolSetType(symbolSet, at) : h.fontType, dpi: this.dpi, U, name: h.name?.trim() || `Font ID ${soft.id}`, symbolSet,
    });
  }

  /**
   * Code → Unicode table of a symbol set: one the job downloaded (IG 12-6, `Esc(f#W`), in force
   * at an offset, or a built-in one.
   * @param {number} value Symbol set value.
   * @param {number} at Offset.
   * @returns {Uint16Array|null} Table, or null if the set is unknown.
   */
  #symbolTable(value, at) {
    const def = this.store.get('symbolSet', value, this.resourceOffset(at));
    if (def) {
      def.table ??= decodeSymbolSet(def.bytes);
      return def.table;
    }
    return unicodeTable(value);
  }

  /**
   * Type of a downloaded symbol set (IG 12-7): it says which codes print as text; transparent
   * print data prints every code the set maps (IG 12-8).
   * @param {number} value Symbol set value.
   * @param {number} at Offset.
   * @returns {number|undefined} Type 0 to 2, or undefined for a built-in set.
   */
  #symbolSetType(value, at) {
    return this.store.get('symbolSet', value, this.resourceOffset(at))?.bytes[5];
  }

  /**
   * Symbol Set Control (IG 12-11, `Esc*c#S`): deletes downloaded symbol sets or makes the
   * current one (`Esc*c#R`) temporary or permanent.
   * @param {number} v Operation.
   * @param {number} at Offset.
   * @returns {void}
   */
  #symbolSetControl(v, at) {
    this.fontGen++;
    if (!this.#defines()) return;
    const st = this.store;
    const id = this.s.symbolSetId;
    const where = this.resourceOffset(at);
    switch (v) {
      case 0: st.removeAll('symbolSet', where, false); break;
      case 1: st.removeAll('symbolSet', where, true); break;
      case 2: st.remove('symbolSet', id, where); break;
      case 4:
      case 5: {
        const ver = st.version('symbolSet', id, where);
        if (ver) ver.permanent = v === 5;
        break;
      }
      default: break;
    }
  }

  /**
   * Reports a symbol set without a Unicode table: its characters cannot be mapped to the glyphs
   * of a substitute or unbound font.
   * @param {number} value Symbol set value.
   * @param {string} fallback What is done instead (English, for the message).
   * @param {number} at Offset.
   * @returns {void}
   */
  #unknownSymbolSet(value, fallback, at) {
    const id = symbolSetName(value);
    this.report('unsupportedSymbolSet', `Symbol set ${id} is not known; ${fallback}`, at, { key: `ss${value}`, params: { symbolSet: id } });
  }

  /**
   * Text font for a printer font the job did not download: a user font assigned to the
   * typeface, or a substitute (FR-040 … FR-042). Index mode records the request.
   * @param {object} sel Selection.
   * @param {object} c Chosen resident candidate.
   * @param {number} at Offset.
   * @returns {object} Text font.
   */
  #residentFont(sel, c, at) {
    const info = typefaceInfo(c.typeface);
    const bold = isBold(sel.weight);
    const italic = isItalic(sel.style);
    const user = this.fontEnv.user.find((u) => u.typeface === c.typeface && u.bold === bold && u.italic === italic)
      ?? this.fontEnv.user.find((u) => u.typeface === c.typeface);
    const file = substituteFile(info.cls, bold, italic);
    const key = `${c.typeface}:${bold ? 'b' : ''}${italic ? 'i' : ''}`;
    if (this.indexing && !this.quiet) {
      let r = this.fontRequests.get(key);
      if (!r) {
        r = {
          key, typeface: sel.typeface, typefaceName: typefaceInfo(sel.typeface).name, used: c.typeface, bold, italic,
          spacing: c.spacing, symbolSet: sel.symbolSet, sizes: new Set(), pages: new Set(), file,
        };
        this.fontRequests.set(key, r);
      }
      r.sizes.add(c.spacing === 0 ? `${round2(sel.pitch)} cpi` : `${round2(sel.height)} pt`);
      if (this.page) r.pages.add(this.page);
      const name = r.typefaceName ? `${r.typefaceName} (${sel.typeface})` : `typeface ${sel.typeface}`;
      this.report('fontSubstituted', `The printer font ${name} is not in the job; ${substituteLabel(file)} is used instead`, at, {
        key: `sub${key}`, params: { request: key, typeface: sel.typeface, name: r.typefaceName, substitute: substituteLabel(file), bold, italic },
      });
    }
    const table = this.#symbolTable(sel.symbolSet, at);
    if (this.indexing && !table) this.#unknownSymbolSet(sel.symbolSet, 'Roman-8 is used instead', at);
    const ttf = user?.ttf ?? this.fontEnv.face(file);
    return new ScalableTextFont({
      ttf, source: user ? 'user' : 'substitute', id: null, fixed: c.spacing === 0, height: sel.height, pitch: sel.pitch,
      unicode: table ?? unicodeTable(277), printType: this.#symbolSetType(sel.symbolSet, at), dpi: this.dpi, U,
      name: typefaceInfo(sel.typeface).name ?? `Typeface ${sel.typeface}`, symbolSet: sel.symbolSet,
    });
  }

  /**
   * Font control (IG 10-3, `Esc*c#F`).
   * @param {number} v Operation.
   * @param {number} at Offset.
   * @returns {void}
   */
  #fontControl(v, at) {
    // the font selected by characteristics is chosen again, also when drawing
    this.fontGen++;
    if (v === 3) this.#spaceChanges();
    if (!this.#defines()) return;
    const s = this.s;
    const st = this.store;
    const where = this.resourceOffset(at);
    switch (v) {
      // an ID assigned to a printer font goes with the downloaded fonts (IG 10-39)
      case 0: st.removeAll('font', where, false); st.removeAll('fontRef', where, false); break;
      case 1: st.removeAll('font', where, true); st.removeAll('fontRef', where, true); break;
      case 2: st.remove('font', s.fontId, where); st.remove('fontRef', s.fontId, where); break;
      case 3: st.get('font', s.fontId, where)?.deleteChar(s.charCode, where); break;
      case 4:
      case 5: {
        const ver = st.version('font', s.fontId, where) ?? st.version('fontRef', s.fontId, where);
        if (ver) ver.permanent = v === 5;
        break;
      }
      case 6: {
        // the current font, also one chosen by characteristics, is copied to the ID, made
        // temporary, and a font that had the ID is deleted; nothing happens if the current font
        // has this ID already (IG 10-39)
        const current = this.#currentFont(at);
        const sel = s.fontSel[s.activeFont];
        if (!current) break;
        const ref = (sel.refId ?? null) === null ? null : st.get('fontRef', sel.refId, where);
        // a printer font loses its ID when the ID is deleted or given to another font
        const hasRef = ref && ['typeface', 'spacing', 'style', 'weight'].every((k) => ref.sel[k] === sel[k]);
        if ((current.source === 'soft' ? current.id : hasRef ? sel.refId : null) === s.fontId) break;
        if (current.source === 'soft') {
          const f = st.get('font', current.id, where);
          if (!f) break;
          st.remove('fontRef', s.fontId, where);
          st.define('font', s.fontId, f.copy(s.fontId, where), where);
        } else {
          // a printer font gets the ID without a copy (a scalable TrueType font in ROM): selecting
          // the ID selects it again
          st.remove('font', s.fontId, where);
          st.define('fontRef', s.fontId, { sel: { ...sel, id: null, refId: null } }, where);
        }
        this.fontGen++;
        break;
      }
      default: break;
    }
  }

  /**
   * A character is downloaded or deleted: if it is the space, the HMI follows the width it has now
   * (IG 7-14), unless `Esc&k#H` set it.
   * @returns {void}
   */
  #spaceChanges() {
    const s = this.s;
    if (s.charCode === 0x20 && s.hmiFont !== HMI_SET) s.hmiFont = null;
  }

  /**
   * Font header download (IG 10-4): defines the font with the current font ID.
   * @param {import('./tokenizer.js').Token} t Token with the header data.
   * @returns {void}
   */
  #fontHeader(t) {
    this.fontGen++;
    if (!this.#defines()) return;
    if (!t.data || t.truncated) {
      this.report('truncated', 'Font header is cut off', t.offset);
      return;
    }
    const { header, error } = decodeFontHeader(t.data);
    if (!header) {
      this.report('invalidData', `Invalid font header: ${error}`, t.offset, { key: error });
      return;
    }
    if (!header.bitmap && header.format !== 15 && header.format !== 16) {
      this.report('unsupportedFontFormat', `Font ID ${this.s.fontId} is a ${header.scalable ? 'scalable' : ''} font of header format ${header.format}, which is not drawn yet`, t.offset, { key: `fmt${header.format}`, params: { format: header.format, id: this.s.fontId } });
    }
    const where = this.resourceOffset(t.offset);
    const font = new SoftFont(this.s.fontId, header, where);
    font.headerBytes = t.data.slice();
    font.headerOffset = t.offset;
    this.store.remove('fontRef', this.s.fontId, where);
    this.store.define('font', this.s.fontId, font, where);
  }

  /**
   * Character download (IG 11-4): adds a character to the font with the current font ID.
   * @param {import('./tokenizer.js').Token} t Token with the descriptor data.
   * @returns {void}
   */
  #charDescriptor(t) {
    this.#spaceChanges();
    if (!this.#defines()) return;
    if (!t.data || t.truncated) {
      this.report('truncated', 'Character data is cut off', t.offset);
      return;
    }
    const where = this.resourceOffset(t.offset);
    const font = this.store.get('font', this.s.fontId, where);
    if (!font) {
      this.report('invalidData', `Character for font ID ${this.s.fontId}, which has no header`, t.offset, { key: `nohdr${this.s.fontId}` });
      return;
    }
    const err = font.addChar(this.s.charCode, t.data, where);
    if (err) this.report('invalidData', err, t.offset, { key: err });
  }

  // ---------------------------------------------------------------- text

  /**
   * Prints text with the current font (IG 5-1): every character code selects a character (one
   * byte, or more with a text parsing method of n-byte characters, IG 5-17); the cursor moves by
   * the character's advance (proportional fonts) or the HMI (fixed pitch).
   * @param {Uint8Array} bytes Buffer.
   * @param {number} start First byte.
   * @param {number} length Number of bytes.
   * @param {number} offset Offset of the text in the job.
   * @param {boolean} [transparent] Transparent print data (`Esc&p#X`): every byte prints.
   * @param {Float64Array|null} [advances] Advance of every character in U, replacing the
   *   font's escapements (`Esc&p#W`); such text is not underlined.
   * @param {boolean} [single] One byte per character whatever the text parsing method is.
   * @returns {void}
   */
  #text(bytes, start, length, offset, transparent = false, advances = null, single = false) {
    const s = this.s;
    const font = this.#currentFont(offset);
    this.#notePageFont(font, offset);
    const at = this.resourceOffset(offset);
    if (!font) {
      const sel = s.fontSel[s.activeFont];
      if (length > 0) s.capFloating = false;
      this.report('missingFont', sel.id !== null ? `Text printed with font ID ${sel.id}, which cannot be used` : 'Text printed with a font that cannot be used', offset, { key: `nofont${sel.id}`, params: { id: sel.id } });
      for (let i = 0; i < length; i++) {
        if (bytes[start + i] !== 0x20) this.marked = true;
        s.x += advances ? advances[i] : s.hmi;
      }
      return;
    }
    this.#fontHmi(font, at);
    const q = this.#quarterTurns();
    const paint = this.indexing ? null : this.#paint(s.patternType, s.patternId, offset);
    let runStartX = s.x;
    if (!this.indexing && !this.textOnly) this.#noteLineFont(font);
    // characters of more than one byte (text spacing data is a list of codes already)
    const multi = !advances && !single && s.textParsing > 1 ? decodeText(bytes, start, length, s.textParsing) : null;
    const count = multi ? multi.codes.length : length;
    for (let i = 0; i < count; i++) {
      const c = multi ? multi.codes[i] : bytes[start + i];
      if (!transparent && !font.printable(c)) continue;
      // only a character that prints fixes the cursor (IG 5-18, 8-6)
      s.capFloating = false;
      let dx = font.advanceU(c, at);
      // the space of a proportional font has the width of the HMI, unless it is downloaded (IG 7-14)
      if (c === 0x20 && dx !== null && !font.fixed && s.hmiFont === HMI_SET && !font.ownSpace(at)) dx = s.hmi;
      // end-of-line wrap (TRM 24-12): a character that would pass the right margin goes to the
      // next line (CR + LF first); right of the margin the edge of the logical page counts (IG 7-19)
      if (s.wrap && !advances && s.x > s.leftMargin) {
        const w = dx === null || font.fixed ? s.hmi : dx;
        if (s.x + w > this.#textEdge() + 1e-6) {
          this.#underlineSpan(font, runStartX, s.x, offset);
          s.x = s.leftMargin;
          // the new line (and page) starts at this character's byte
          this.#lineFeed((this.depth > 0 ? this.callOffset : offset + (multi ? multi.at[i] : i)) - 1);
          // the page is drawn: the rest of the text belongs to the next one
          if (this.done) return;
          // a new page uses the font too
          this.#notePageFont(font, offset);
          // and so does the new line, for its floating underline
          if (!this.indexing && !this.textOnly) this.#noteLineFont(font);
          runStartX = s.x;
        }
      }
      let adv;
      if (dx === null) {
        if (this.indexing && c !== 0x20 && font.loaded) {
          const who = font.id !== null ? `font ID ${font.id}` : 'the substitute font';
          this.report('missingGlyph', `Character ${c} is not in ${who}`, offset, { key: `g${font.id}:${c}`, params: { id: font.id, code: c } });
        }
        // a code the font does not have prints as a space (TRM 8-28)
        adv = advances ? advances[i] : font.fixed || s.hmiFont === HMI_SET ? s.hmi : font.advanceU(0x20, at) ?? s.hmi;
      } else {
        adv = advances ? advances[i] : font.fixed ? s.hmi : dx;
      }
      // without end-of-line wrap (or on a line too short for it) a character that would pass the
      // right margin is not printed and the cursor stays at the margin (IG 5-13)
      if (!advances) {
        const right = this.#textEdge();
        if (s.x + adv > right + 1e-6) {
          s.x = right;
          s.overstrike = null;
          continue;
        }
      }
      if (dx !== null && c !== 0x20) this.marked = true;
      // the character after a single proportional backspace is centred on the last one, and the
      // cursor returns to where it was before the backspace (TRM 6-9)
      let back = null;
      const os = s.overstrike;
      if (os) {
        s.overstrike = null;
        if (!advances && Math.abs(s.x - os.at) < 1e-6 && Math.abs(s.y - os.y) < 1e-6) {
          s.x = os.prevX - (os.prevAdv + adv) / 2;
          back = os.prevX;
        }
      }
      if (this.textOnly && dx !== null) this.#collectChar(font, c, adv);
      if (!this.indexing && !this.textOnly && dx !== null) {
        const g = font.glyph(c, at);
        if (g && g.width > 0 && g.height > 0) {
          const [ax, ay] = this.toDevice(s.x, s.y);
          this.addMark({
            t: 'glyph', x: ax, y: ay, g, f: this.dpi / g.resolution, fy: this.dpi / (g.resolutionY ?? g.resolution),
            // the image of a bitmap character is already turned like its font (IG 11-11, 11-12)
            q: (q - (g.orientation ?? 0)) & 3, paint,
            row: this.row, callRow: this.callRow, fontId: font.id ?? -1, code: c,
          });
          this.marked = true;
        }
      }
      s.x += adv;
      if (back !== null) s.x = back;
      else s.lastAdvance = adv;
    }
    if (!advances) this.#underlineSpan(font, runStartX, s.x, offset);
  }

  /**
   * Notes a soft font the page prints with: its ID and the definition offset of the version in
   * use, so that a redefined ID does not share the pages of the old version.
   * @param {object|null} font Font.
   * @param {number} offset Offset of the text.
   * @returns {void}
   */
  #notePageFont(font, offset) {
    if (font?.id === null || font?.id === undefined) return;
    this.pageFonts.add(font.id);
    const v = this.store.version('font', font.id, this.resourceOffset(offset));
    if (v) this.pageFontDefs.add(v.definedAt);
  }

  /**
   * Underlines a stretch of the current line when underlining is on (TRM 8-29): printed text
   * and positive horizontal cursor moves are underlined. A fixed underline lies 5 dots below
   * the baseline and is 3 dots thick (300 dpi dots); a floating one takes the font's position
   * and thickness.
   * @param {object|null} font Current font (gives the floating underline position and thickness).
   * @param {number} x0 Start in U.
   * @param {number} x1 End in U.
   * @param {number} offset Offset.
   * @returns {void}
   */
  #underlineSpan(font, x0, x1, offset) {
    const s = this.s;
    if (!s.underline || x1 <= x0) return;
    // an underline alone prints the page (a later reset or the end of the job ejects it)
    this.marked = true;
    if (this.indexing || this.textOnly) return;
    const paint = this.#paint(s.patternType, s.patternId, offset);
    if (s.underline !== 3) {
      this.#rectMark(x0, s.y + 5 * (U / 300), x1 - x0, 3 * (U / 300), paint);
      return;
    }
    // floating: the whole line takes the lowest underline of the fonts printed on it
    const line = this.#noteLineFont(font);
    this.#rectMark(x0, s.y + line.pos, x1 - x0, line.thick, paint);
    line.spans.push({ mark: this.marks[this.marks.length - 1], x0, w: x1 - x0 });
  }

  /**
   * Notes a font printed on the current line for the floating underline (TRM 8-29): the line's
   * underline lies at the lowest underline position of its fonts, underlined or not, and the
   * parts drawn so far move down when a later font's underline lies deeper.
   * @param {object|null} font Font.
   * @returns {{y: number, pos: number, thick: number, marks: object[], spans: object[]}} The line.
   */
  #noteLineFont(font) {
    const s = this.s;
    const pos = font?.underlinePosition ?? 5 * (U / 300);
    const thick = font?.underlineThickness ?? 3 * (U / 300);
    let line = this.underlineLine;
    // a line in another print direction is another line (its underlines are placed already)
    if (!line || line.y !== s.y || line.marks !== this.marks || line.dir !== s.printDirection) {
      line = this.underlineLine = { y: s.y, dir: s.printDirection, pos, thick, marks: this.marks, spans: [] };
    }
    if (pos > line.pos) {
      line.pos = pos;
      line.thick = thick;
      for (const sp of line.spans) Object.assign(sp.mark, this.#rectGeometry(sp.x0, line.y + pos, sp.w, thick));
    }
    return line;
  }

  /**
   * Device geometry of a rectangle given in logical page units.
   * @param {number} lx Left.
   * @param {number} ly Top.
   * @param {number} w Width.
   * @param {number} h Height.
   * @returns {{x: number, y: number, w: number, h: number}} Device rectangle.
   */
  #rectGeometry(lx, ly, w, h) {
    const [ax, ay] = this.toDevice(lx, ly);
    const [bx, by] = this.toDevice(lx + w, ly + h);
    return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
  }

  /**
   * Escapement Encapsulated Text (IG 5-14, `Esc&p#W`): byte 0 is the format (only 0, "CAP
   * relative escapements", is defined; other formats are ignored), then every character is one
   * byte followed by a signed 16-bit escapement in PCL units that moves the cursor after the
   * character instead of the font's advance. The characters print like transparent data (no
   * control codes), without underline and without end-of-line wrap.
   * @param {object} t Token with the data block.
   * @returns {void}
   */
  #encapsulatedText(t) {
    const d = t.data ?? (t.bytes ? t.bytes.subarray(t.start, t.start + t.dataLength) : null);
    if (!d || d.length < 1) return;
    if (d[0] !== 0) {
      this.report('unsupportedValue', `Escapement encapsulated text format ${d[0]} is not defined; the data is ignored`, t.offset, { key: `eet${d[0]}`, params: { value: d[0] } });
      return;
    }
    const n = Math.floor((d.length - 1) / 3);
    if (n === 0) return;
    const codes = new Uint8Array(n);
    const advances = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = 1 + i * 3;
      codes[i] = d[p];
      advances[i] = ((((d[p + 1] << 8) | d[p + 2]) << 16) >> 16) * this.s.unit;
    }
    this.#text(codes, 0, n, t.offset, true, advances);
  }

  /**
   * Index of a font in the list of the page text's fonts. Fonts of one name that decode their
   * codes differently (another symbol set, or a symbol set downloaded anew) are separate fonts.
   * @param {{name: string, symbolSet: number|null, unicode: Uint16Array|null}} info `textInfo`.
   * @returns {number} Index into `textFonts`.
   */
  #textFont(info) {
    let same = this.textFontIndex.get(info.name);
    if (!same) this.textFontIndex.set(info.name, (same = []));
    for (const i of same) {
      const x = this.textFonts[i];
      if (x.unicode === info.unicode && x.symbolSet === info.symbolSet) return i;
    }
    same.push(this.textFonts.length);
    return this.textFonts.push(info) - 1;
  }

  /**
   * Records a character of an HP-GL/2 label for the page text (text-only mode, FR-070, FR-090).
   * @param {object} font Label font (a text font with `textInfo`).
   * @param {number} code Character code.
   * @param {number[]} box Device box of the character cell.
   * @param {number} x Position of the character origin along the label's baseline (device dots).
   * @param {number} y Position of the baseline across it (device dots).
   * @param {number} adv Advance in device dots.
   * @param {number} h Height in device dots.
   * @returns {void}
   */
  noteLabelChar(font, code, box, x, y, adv, h) {
    const info = font?.textInfo;
    if (!this.textOnly || !info) return;
    const f = this.#textFont(info);
    // positions in internal units like the characters of PCL text
    this.chars.push({ f, code, lx: x / this.k, ly: y / this.k, adv: adv / this.k, h: Math.max(1, h / this.k), box });
  }

  /**
   * Records a printed character for the page text (text-only mode).
   * @param {object} font Text font.
   * @param {number} code Character code.
   * @param {number} adv Advance (U).
   * @returns {void}
   */
  #collectChar(font, code, adv) {
    const s = this.s;
    const info = font.textInfo;
    const f = this.#textFont(info);
    const [ax, ay] = this.toDevice(s.x, s.y - info.ascent);
    const [bx, by] = this.toDevice(s.x + adv, s.y + info.descent);
    this.chars.push({
      f, code, lx: s.logX + s.x, ly: s.y, adv, h: info.ascent + info.descent,
      box: [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)],
    });
  }

  /**
   * Sets the HMI from a newly used font (IG 5-10: selecting a font sets the HMI to its pitch;
   * proportional fonts use the width of their space character). A later `Esc&k#H` stays in
   * force until another font is used.
   * @param {object} font Text font.
   * @param {number} at Offset.
   * @returns {void}
   */
  #fontHmi(font, at) {
    const s = this.s;
    const sel = s.fontSel[s.activeFont];
    // a font downloaded again with the same ID is another font (IG 7-14: the HMI follows the
    // characteristics of the font)
    const key = font.soft ? `soft:${font.id}:${font.soft.definedAt}` : `${font.source}:${font.id}:${font.definedAt}:${sel.typeface}:${sel.spacing}:${sel.pitch}:${sel.height}:${sel.style}:${sel.weight}`;
    if (s.hmiFont === key || s.hmiFont === HMI_SET) return;
    // while indexing the width of a substitute may not be known yet: drawing asks again
    s.hmiFont = font.fixed || font.loaded ? key : null;
    if (font.soft) {
      const h = font.soft.header;
      if (h.pitch > 0) s.hmi = (h.pitch / 4) * (U / h.xResolution);
    } else if (font.fixed) s.hmi = U / Math.max(0.1, sel.pitch);
    else {
      const w = font.advanceU(0x20, at);
      if (w) s.hmi = w;
    }
  }

  /**
   * Brings the HMI up to date with the selected font before a command uses it (IG 7-14: it
   * defaults as soon as a font is selected, not when the font first prints).
   * @param {number} at Offset.
   * @returns {void}
   */
  #syncHmi(at) {
    if (this.s.hmiFont === HMI_SET) return;
    const before = this.quiet;
    this.quiet = true;
    const font = this.#currentFont(at);
    this.quiet = before;
    if (font) this.#fontHmi(font, this.resourceOffset(at));
  }

  // ---------------------------------------------------------------- rectangles and patterns

  /**
   * Fills a rectangle at the cursor (IG 16-8, `Esc*c#P`); the cursor does not move.
   * @param {number} v Fill type: 0 solid (foreground), 1 white, 2 shading, 3 cross-hatch,
   *   4 user pattern, 5 current pattern.
   * @param {number} offset Offset.
   * @returns {void}
   */
  #fillRect(v, offset) {
    const s = this.s;
    if (s.rectW <= 0 || s.rectH <= 0 || v < 0 || v > 5) return;
    // a fill with a pattern that does not exist is ignored (IG 16-16, 16-20)
    if (v === 2 && shadingPercent(s.areaPattern) === null) return;
    if (v === 3 && !crossHatch(s.areaPattern)) return;
    if (v === 4 && !this.store.get('pattern', s.areaPattern, this.resourceOffset(offset))) {
      this.report('invalidData', `User pattern ${s.areaPattern} is not defined`, offset, { key: `pat${s.areaPattern}` });
      return;
    }
    this.marked = true;
    s.capFloating = false;
    if (this.indexing) return;
    let paint;
    switch (v) {
      case 0: paint = this.#paint(0, 0, offset); break;
      case 1: paint = this.#paint(1, 0, offset, true); break;
      case 2: paint = this.#paint(2, s.areaPattern, offset); break;
      case 3: paint = this.#paint(3, s.areaPattern, offset); break;
      case 4: paint = this.#paint(4, s.areaPattern, offset); break;
      case 5: paint = this.#paint(s.patternType, s.patternId, offset); break;
      default: return;
    }
    // rules are clipped to the logical page (IG 16-9)
    const x0 = Math.max(0, s.x);
    const y0 = Math.max(0, s.y);
    const x1 = Math.min(s.logW, s.x + s.rectW);
    const y1 = Math.min(s.logH, s.y + s.rectH);
    if (x1 > x0 && y1 > y0) this.#rectMark(x0, y0, x1 - x0, y1 - y0, paint);
  }

  /**
   * Adds a rectangle mark in logical coordinates.
   * @param {number} lx Left (U).
   * @param {number} ly Top (U).
   * @param {number} w Width (U).
   * @param {number} h Height (U).
   * @param {object} paint Paint.
   * @returns {void}
   */
  #rectMark(lx, ly, w, h, paint) {
    this.addMark({ t: 'rect', ...this.#rectGeometry(lx, ly, w, h), paint, row: this.row, callRow: this.callRow });
  }

  /**
   * Builds the paint (texture and print model settings) for a pattern.
   * @param {number} type Pattern type (as `Esc*v#T`; 1 = white).
   * @param {number} id Pattern ID / shading percentage / cross-hatch number.
   * @param {number} at Offset (for user patterns).
   * @param {boolean} [erase] White fill of `Esc*c1P`, which ignores pattern transparency.
   * @returns {object} Paint: {color, density, image, rop, st, pt}.
   */
  #paint(type, id, at, erase = false) {
    const s = this.s;
    // the reference point on the sheet follows the page format and the registration too
    const ref = this.orientedToDevice(s.patternRef.x, s.patternRef.y);
    const key = `${type}|${id}|${s.fgRGB}|${s.rop}|${s.sourceTransparent}|${s.patternTransparent}|${erase}|${ref}|${s.patternRef.rotate}|${s.orientation}|${s.printDirection}`;
    let p = type === 4 ? null : this.paintCache.get(key);
    if (p) return p;
    let color = s.fgRGB;
    let dens = 1;
    let image = null;
    /** Pixels of a pattern with colors of its own (format 1). */
    let texels = null;
    if (type === 1) {
      // all pixels of the pattern are white: they print only if it is opaque (IG 16-5, 16-10)
      color = WHITE;
      dens = 0;
    } else if (type === 2) dens = (shadingPercent(id) ?? 100) / 100; // no such shade: foreground color (IG 16-16)
    else if (type === 3) {
      image = crossHatch(id);
      dens = image ? density(image) : 1;
    } else if (type === 4) {
      const pat = this.store.get('pattern', id, this.resourceOffset(at));
      if (pat) {
        image = pat;
        if (pat.colored) texels = patternColors(pat, s.palette);
        else dens = density(pat);
        if (texels) color = texels.average;
      } else this.report('invalidData', `User pattern ${id} is not defined`, at, { key: `pat${id}` });
    }
    p = {
      color: color.slice(), density: dens, image, rop: s.rop,
      st: s.sourceTransparent, pt: erase ? false : s.patternTransparent,
    };
    // pattern dots are tiled from the pattern reference point (IG 16-20, `Esc*p#R`)
    if (image) {
      p.ref = ref;
      if (texels) p.texels = texels;
      p.dots = this.dpi / (image.resolution || 300);
      // the pattern turns with the orientation, and with the print direction when `Esc*p0R`
      // asked for it (IG 16-21): device dots per pattern dot along its rows and columns
      const map = s.patternRef.rotate ? (x, y) => this.toDevice(x, y) : (x, y) => this.orientedToDevice(x, y);
      const [ox, oy] = map(0, 0);
      const [ux, uy] = map(U / (image.resolution || 300), 0);
      const [vx, vy] = map(0, U / (image.resolutionY || image.resolution || 300));
      p.axes = [ux - ox, uy - oy, vx - ox, vy - oy];
    }
    if (type !== 4) this.paintCache.set(key, p);
    return p;
  }

  /**
   * Stores a user-defined pattern (IG 16-18) under the current pattern ID.
   * @param {import('./tokenizer.js').Token} t Token with pattern data.
   * @returns {void}
   */
  #downloadPattern(t) {
    if (!this.#defines()) return;
    if (!t.data || t.truncated) {
      this.report('truncated', 'Pattern data is cut off', t.offset);
      return;
    }
    const { pattern, error } = decodeUserPattern(t.data);
    if (!pattern) this.report('invalidData', `Invalid pattern: ${error}`, t.offset, { key: error });
    else this.store.define('pattern', this.s.areaPattern, pattern, this.resourceOffset(t.offset));
  }

  /**
   * Pattern control (IG 16-21).
   * @param {number} v 0 delete all, 1 delete temporary, 2 delete current, 4 temporary, 5 permanent.
   * @param {number} at Offset.
   * @returns {void}
   */
  #patternControl(v, at) {
    if (!this.#defines()) return;
    const st = this.store;
    const id = this.s.areaPattern;
    const where = this.resourceOffset(at);
    if (v === 0) st.removeAll('pattern', where, false);
    else if (v === 1) st.removeAll('pattern', where, true);
    else if (v === 2) st.remove('pattern', id, where);
    else if (v === 4 || v === 5) {
      const ver = st.version('pattern', id, where);
      if (ver) ver.permanent = v === 5;
    }
  }

  // ---------------------------------------------------------------- color

  /**
   * Configure Image Data (IG 14-15): creates a new palette.
   * @param {import('./tokenizer.js').Token} t Token with CID data.
   * @returns {void}
   */
  #configureImageData(t) {
    if (!t.data || t.truncated) {
      this.report('truncated', 'Configure Image Data is cut off', t.offset);
      return;
    }
    const { palette, error } = decodeCid(t.data);
    if (!palette) {
      this.report('invalidData', `Invalid Configure Image Data: ${error}`, t.offset, { key: error });
      return;
    }
    // the foreground color stays until the next Esc*v#S (Color TRM 3-18)
    this.s.palette = palette;
    this.s.crd = null; // CID overrides a CRD configuration (IG 15-2)
    this.s.rgbRaster = null;
  }

  /**
   * Configure Raster Data (IG 15, `Esc*g#W`). Format 2 (direct planar) is drawn; other formats
   * are reported and ignored. `Esc*g0W` ends a CRD configuration (75 ppi monochrome).
   * @param {import('./tokenizer.js').Token} t Token with CRD data.
   * @returns {void}
   */
  #configureRasterData(t) {
    const s = this.s;
    if (t.value === 0) {
      // resets the resolution to 75 ppi and the raster mode to one-bit monochrome (IG 15-2)
      s.crd = null;
      s.rgbRaster = null;
      s.rasterRes = 75;
      resetPalette(s, 1);
      return;
    }
    if (!t.data || t.truncated) {
      this.report('truncated', 'Configure Raster Data is cut off', t.offset);
      return;
    }
    const { crd, rgb, error, format } = decodeCrd(t.data);
    if (rgb) {
      // format 6: 24-bit RGB pixel by pixel, as Configure Image Data with direct by pixel
      // encoding sets it, at the resolution and with the compression of the block
      this.#configureImageData({ ...t, data: Uint8Array.of(0, 3, 24, 8, 8, 8) });
      // rows at the vertical resolution (rastertopclx)
      s.rgbRaster = { h: rgb.h, v: rgb.v };
      s.rasterRes = rgb.h;
      if ([0, 1, 2, 3, 9, 10].includes(rgb.compression)) {
        s.rasterCompression = rgb.compression;
        // the inspector shows the method this block sets
        if (this.indexing) this.store.crdMethods.set(t.offset, rgb.compression);
      }
      return;
    }
    if (format !== undefined) {
      this.report('unsupportedValue', `Configure Raster Data format ${format} is not supported`, t.offset, { key: `crd${format}`, params: { value: format } });
      return;
    }
    if (!crd) {
      this.report('invalidData', `Invalid Configure Raster Data: ${error}`, t.offset, { key: `crd:${error}` });
      return;
    }
    s.crd = crd;
    s.rgbRaster = null;
    s.rasterRes = crd.minH;
  }

  // ---------------------------------------------------------------- raster graphics

  /**
   * Start Raster Graphics (IG 13-5).
   * @param {number} mode 0 = at the default raster margin (the left edge of the logical page, see
   *   #rasterPlace), 1 = at the cursor; 2/3 the same with scaling (PCL 5c).
   * @param {number} at Offset.
   * @returns {void}
   */
  #startRaster(mode, at) {
    this.#endRaster(at);
    const s = this.s;
    s.rasterLeft = mode === 0 || mode === 2 ? null : this.#rasterPlace().turned ? s.y : s.x;
    this.#openRaster(mode >= 2, at);
  }

  /**
   * Where a raster image starts and which way it runs. In presentation mode 0 the rows follow the
   * logical page and its print direction; in mode 3 they run along the width of the sheet. When
   * the logical page is turned by a quarter against the sheet, a row then runs along +Y of the
   * logical page and the next one lies towards −X, and the raster margin is measured from the
   * top of the logical page. The default margin is 50 dots of 1/300 inch in the landscape
   * orientations, whose logical page reaches to the edges of the sheet in this direction, with
   * any print direction (TRM 15-8, 15-9, IG 13-5, 13-7).
   * @returns {{x: number, y: number, q: number, turned: boolean, room: number}} First corner of
   *   the image on the logical page (U), its quarter turns on the sheet, whether it is turned
   *   against the logical page, and the length left for a row (U).
   */
  #rasterPlace() {
    const s = this.s;
    const turns = this.#quarterTurns();
    const turned = s.rasterPresentation === 3 && (turns & 1) === 1;
    const left = s.rasterLeft ?? (s.rasterPresentation === 3 && (s.orientation & 1) === 1 ? U / 6 : 0);
    return {
      x: turned ? s.x : left, y: turned ? left : s.y, turned,
      q: s.rasterPresentation === 3 ? turns & 2 : turns, room: (turned ? s.logH : s.logW) - left,
    };
  }

  /**
   * Opens a raster image at the cursor with the current raster settings.
   * @param {boolean} scaled Raster scaling requested.
   * @param {number} at Offset.
   * @returns {void}
   */
  #openRaster(scaled, at) {
    const s = this.s;
    const p = s.palette;
    const dot = U / s.rasterRes;
    let width = s.rasterSrcW ?? 0;
    const { room, ...place } = this.#rasterPlace();
    const maxW = Math.max(0, Math.floor(room / dot));
    // a scaled image is clipped at its destination size: the source width is not limited by the
    // resolution, which scaling ignores (IG 13-3, 13-6)
    if (scaled && width) width = Math.min(width, MAX_SCALED_WIDTH);
    else if (!width || width > maxW) width = maxW;
    let planes = 1;
    let bits = 1;
    let kind = 'bits'; // 1 bit per pixel, palette index 0/1
    if (!p.simple || p.mode !== 1) {
      if (p.encoding === 0) {
        planes = p.bitsPerIndex;
        kind = planes === 1 ? 'bits' : 'index';
      } else if (p.encoding === 1) {
        bits = p.bitsPerIndex;
        kind = bits === 1 ? 'bits' : 'index';
      } else if (p.encoding === 2) {
        planes = 3;
        kind = 'rgb';
      } else {
        bits = (p.bitsPerPrimary[0] || 8) + (p.bitsPerPrimary[1] || 8) + (p.bitsPerPrimary[2] || 8);
        kind = 'rgb';
      }
    }
    if (s.crd) {
      this.#openCrdRaster(scaled, at, width, place);
      return;
    }
    const rowBytes = encodingRowBytes(p.encoding, width, bits);
    // CRD format 6: a vertical resolution of its own (rows left out: see #whiteBlankRows)
    const six = s.rgbRaster;
    this.raster = {
      ...place, dot: six ? U / six.v : dot, dotX: six ? dot : undefined, white: !!six,
      width, rows: 0, beyond: 0, moved: false, maxRows: this.#rasterRowLimit(1), none: this.#rasterRowLimit(1) === 0,
      planes, bits, kind, rowBytes, plane: 0, method: s.rasterCompression,
      seeds: Array.from({ length: planes }, () => new Uint8Array(rowBytes)),
      data: [], palette: p.colors.map((c) => c.slice()), encoding: p.encoding, pal: p,
      scaled, start: at, row: this.row,
      destW: scaled ? s.rasterDestW : 0, destH: scaled ? s.rasterDestH : 0,
    };
  }

  /**
   * True if the data of a raster transfer is needed while indexing: an adaptive (method 5) block
   * holds a number of rows that only its data tells (IG 13-19).
   * @param {object|null} entry Registry entry of the command.
   * @returns {boolean} Needed.
   */
  needsRasterData(entry) {
    if (entry?.key !== '*bW' && entry?.key !== '*bV') return false;
    return (this.raster ? this.raster.method : this.s.rasterCompression) === 5;
  }

  /**
   * Rows a raster image may take: the source height, none if the source width or height was set
   * to 0 (the printer ignores the raster data, IG 13-8), unlimited if no height was set.
   * @param {number} strip Rows per source row.
   * @returns {number} Row limit.
   */
  #rasterRowLimit(strip) {
    const s = this.s;
    if (s.rasterSrcW === 0 || s.rasterSrcH === 0) return 0;
    return s.rasterSrcH ? s.rasterSrcH * strip : Infinity;
  }

  /**
   * Opens a raster image for a CRD format 2 configuration: RGB rows at the highest resolution,
   * one seed row per plane slot of a strip (raster/crd.js).
   * @param {boolean} scaled Raster scaling requested.
   * @param {number} at Offset.
   * @param {number} width Width in pixels of the lowest horizontal resolution.
   * @param {{x: number, y: number, q: number, turned: boolean}} place Place (see #rasterPlace).
   * @returns {void}
   */
  #openCrdRaster(scaled, at, width, place) {
    const s = this.s;
    const c = s.crd;
    const strip = c.maxV / c.minV;
    this.raster = {
      ...place, dot: U / c.maxV, dotX: U / c.maxH, width: (width * c.maxH) / c.minH, rows: 0, beyond: 0, moved: false,
      maxRows: this.#rasterRowLimit(strip), none: this.#rasterRowLimit(1) === 0, strip, crd: c, srcWidth: width,
      planes: c.slots.length, bits: 1, kind: 'rgb', plane: 0, method: s.rasterCompression,
      seeds: c.slots.map((sl) => new Uint8Array(crdPlaneBytes(c, sl.comp, width))),
      data: [], palette: s.palette.colors.map((x) => x.slice()), encoding: 3, pal: s.palette,
      scaled, start: at, row: this.row,
      destW: scaled ? s.rasterDestW : 0, destH: scaled ? s.rasterDestH : 0,
    };
  }

  /**
   * Ends raster mode because a command that is not a raster command arrived (IG 13-4).
   * @param {number} at Offset.
   * @returns {void}
   */
  #endRasterImplicit(at) {
    if (this.raster) this.#endRaster(at);
  }

  /**
   * End Raster Graphics (IG 13-7): the image becomes a mark; the cursor moves below
   * the raster area, in every mode by the same rule.
   * @param {number} at Offset.
   * @param {boolean} [command] Ended by `Esc*rB` or `Esc*rC`.
   * @returns {void}
   */
  #endRaster(at, command = false) {
    const r = this.raster;
    if (!r) return;
    // a CRD strip sent in part is completed with zeros (IG 15-2: also when the raster
    // resolution changes, which ends raster mode here)
    if (r.crd && r.plane > 0) this.#crdEndStrip(r);
    // a row whose last plane is missing is not drawn but moves the cursor (IG 13-11); with a
    // raster height the cursor goes below the image anyway
    else if (command && r.plane > 0 && !Number.isFinite(r.maxRows)) r.beyond++;
    this.raster = null;
    if (r.block) {
      r.block.end = at;
      r.block.endCommand = command;
    }
    const s = this.s;
    // an image with a raster height set is that high: rows not sent are blank and the cursor
    // moves below them (IG 13-6 to 13-8; drivers leave out blank rows at the end)
    // (also with no row sent at all: the cursor still moves below the image)
    const height = r.height ?? (Number.isFinite(r.maxRows) ? r.maxRows : r.rows);
    const [px, py] = this.#rasterPixel(r, height);
    // rows sent past the height are clipped and do not move the cursor; a Y offset may move it
    // out of the raster area (IG 13-9), but not off the logical page (IG 13-2)
    const down = (height + r.beyond) * py;
    if (r.turned) s.x = Math.max(0, r.x - down);
    else s.y = Math.max(r.y, Math.min(s.logH, r.y + down));
    s.capFloating = false;
    // a row transfer leaves the cursor at the left raster margin (IG 13-11)
    if (r.moved && r.turned) s.y = r.y;
    else if (r.moved) s.x = r.x;
    if (height <= 0 || r.width <= 0) return;
    // rows that were not sent are filled too: an image without any transfer prints if the color
    // of its zeros shows (IG 13-10)
    const blank = this.#blankColor(r);
    if (!r.sent) {
      // a transparent white source leaves the page alone; otherwise the raster operation decides,
      // on a white page, with the color of the pattern (IG 13-10, Color TRM 5-5): ROP 0 turns
      // the white zeros black
      const white = blank.every((c) => c === 255);
      if (white && s.sourceTransparent) return;
      if (this.#showsOnWhite(blank, at)) this.marked = true;
    }
    if (this.indexing || this.textOnly) return;
    const stride = r.kind === 'bits' ? Math.ceil(r.width / 8) : r.kind === 'index' ? r.width : r.width * 3;
    // blank rows at the end, as far as memory allows (the height may be any 32-bit number)
    const room = Math.max(0, Math.floor(MAX_PADDED_BYTES / stride) - r.rows);
    r.rows += Math.min(height - r.rows, MAX_BLANK_ROWS, room);
    if (r.rows <= 0) return;
    const data = new Uint8Array(stride * r.rows);
    // palette images are filled with index 0, direct colors with the color of zero components
    const zeros = new Uint8Array(stride);
    if (r.kind === 'rgb') for (let i = 0; i < stride; i++) zeros[i] = blank[i % 3];
    for (let i = 0, o = 0; i < r.rows; i++, o += stride) {
      const row = r.data[i] ?? zeros;
      if (row === WHITE_ROW) data.fill(255, o, o + stride);
      else data.set(row, o);
    }
    const [ax, ay] = this.toDevice(r.x, r.y);
    const fx = px * this.k;
    const fy = py * this.k;
    this.addMark({
      t: 'raster', x: ax, y: ay, q: r.q, fx, fy, width: r.width, height: r.rows, kind: r.kind, stride, data,
      palette: r.palette, paint: this.#paint(s.patternType, s.patternId, at), row: r.row, callRow: this.callRow,
      ...this.#logicalPageClip(r, r.width * px, r.rows * py),
    });
  }

  /**
   * Clip rectangle of an image that reaches beyond the logical page: only the part inside prints
   * (TRM 15-11, IG 13-8).
   * @param {object} r Raster image.
   * @param {number} w Length of its rows in U.
   * @param {number} h Extent of all its rows in U.
   * @returns {{clip?: number[]}} The logical page as [x0, y0, x1, y1] in dots, or nothing.
   */
  #logicalPageClip(r, w, h) {
    const s = this.s;
    const [x0, y0, x1, y1] = r.turned ? [r.x - h, r.y, r.x, r.y + w] : [r.x, r.y, r.x + w, r.y + h];
    // half a dot of 600 dpi: an image as wide as the page may be longer by a rounding error
    const eps = U / 1200;
    if (x0 >= -eps && y0 >= -eps && x1 <= s.logW + eps && y1 <= s.logH + eps) return {};
    const g = this.#rectGeometry(0, 0, s.logW, s.logH);
    return { clip: [g.x, g.y, g.x + g.w, g.y + g.h] };
  }

  /**
   * True if a source color printed with the current pattern and raster operation leaves
   * something on a white page. The texture is the one of the pattern: white for `Esc*v1T`, the
   * colors of a user pattern with colors of its own (IG 16-5, 16-10, Color TRM 5-5).
   * @param {number[]} source Source color [r, g, b].
   * @param {number} at Offset (for user patterns).
   * @returns {boolean} Visible.
   */
  #showsOnWhite(source, at) {
    const s = this.s;
    const before = this.quiet;
    this.quiet = true;
    const p = this.#paint(s.patternType, s.patternId, at);
    this.quiet = before;
    const textures = [];
    if (p.texels) for (let i = 0; i < p.texels.rgb.length; i += 3) textures.push(p.texels.rgb.subarray(i, i + 3));
    else {
      if (p.density > 0) textures.push(p.color);
      if (p.density < 1) textures.push(WHITE);
    }
    // the white of a transparent pattern leaves the page alone unless the source is white
    const keeps = p.pt && !source.every((c) => c === 255);
    return textures.some((t) => !(keeps && t[0] === 255 && t[1] === 255 && t[2] === 255)
      && source.some((c, i) => rop3(s.rop, c, t[i], 255) !== 255));
  }

  /**
   * Size of an image's pixels on the page. With scaling on it follows from the destination size
   * (IG 13-22).
   * @param {object} r Raster image.
   * @param {number} rows Height of the raster area in rows.
   * @returns {number[]} Width and height in U.
   */
  #rasterPixel(r, rows) {
    const s = this.s;
    const dotX = r.dotX ?? r.dot;
    if (!r.scaled || !r.width || !rows) return [dotX, r.dot];
    if (r.destW || r.destH) {
      // one destination size only: the other follows with the shape of the source pixels
      const fx = r.destW ? r.destW / r.width : ((r.destH / rows) * dotX) / r.dot;
      return [fx, r.destH ? r.destH / rows : (fx * r.dot) / dotX];
    }
    // no destination size: scaled isotropically so that the whole image fits between the raster
    // margin and the right and bottom logical page boundaries (IG 13-22, Color LJ note)
    const [along, across] = r.turned ? [s.logH - r.y, r.x] : [s.logW - r.x, s.logH - r.y];
    const f = Math.min(along / (r.width * dotX), across / (rows * r.dot));
    return f > 0 && Number.isFinite(f) ? [dotX * f, r.dot * f] : [dotX, r.dot];
  }

  /**
   * True if rows left out of an image are white rather than zero: CRD format 2 has no ink there,
   * and the CUPS encoder leaves out white RGB rows with method 10, but zero (black) ones with
   * the other methods (rastertopclx.c).
   * @param {object} r Raster image.
   * @returns {boolean} White.
   */
  #whiteBlankRows(r) {
    return !!r.crd || (r.white && r.method === 10);
  }

  /**
   * Color of the rows of an image that were not sent (IG 13-10: zeros in the color
   * configuration in force).
   * @param {object} r Raster image.
   * @returns {number[]} [r, g, b].
   */
  #blankColor(r) {
    if (this.#whiteBlankRows(r)) return WHITE;
    return r.kind === 'rgb' ? pixelToRGB(r.pal, [0, 0, 0]) : r.palette[0] ?? WHITE;
  }

  /**
   * Rows of an image that fit on the logical page from its top to its bottom. The size of the
   * pixels of a scaled image without a height is not known before its end.
   * @param {object} r Raster image.
   * @returns {number} Number of rows (at most MAX_BLANK_ROWS).
   */
  #rowsOnPage(r) {
    const s = this.s;
    if (r.scaled && !Number.isFinite(r.maxRows)) return MAX_BLANK_ROWS;
    const py = this.#rasterPixel(r, r.maxRows)[1];
    return Math.min(MAX_BLANK_ROWS, Math.ceil((r.turned ? s.logW : s.logH) / py));
  }

  /**
   * Raster Y Offset (IG 13-12): skips rows, which are zero-filled, and clears the seed rows.
   * @param {number} n Number of rows.
   * @param {number} at Offset.
   * @returns {void}
   */
  #rasterYOffset(n, at) {
    if (!this.raster) this.#openRaster(false, at);
    const r = this.raster;
    // a CRD strip sent in part is completed with zeros first (IG 15-2)
    if (r.crd && r.plane > 0) this.#crdEndStrip(r);
    // the RGB rows of CRD format 6 with method 10 keep the last row sent as the seed: the CUPS
    // encoder compares the next row with it after leaving out blank rows (rastertopclx.c)
    if (!(r.white && r.method === 10)) for (const seed of r.seeds) seed.fill(0);
    r.plane = 0;
    if (n <= 0) return;
    // with CRD the offset counts strips (rows of the lowest vertical resolution)
    const rows = n * (r.strip ?? 1);
    const blank = this.#whiteBlankRows(r) ? WHITE_ROW : null;
    const inside = Math.min(rows, r.maxRows - r.rows);
    r.beyond += rows - inside;
    if (inside > 0 && r.rows + inside > this.#rowsOnPage(r)) {
      // the offset may be any number: an image that goes on below the page ends here, and the
      // rows that follow are not kept
      if (Number.isFinite(r.maxRows)) r.height ??= r.maxRows;
      else r.beyond += inside;
      r.maxRows = r.rows;
      return;
    }
    if (!this.indexing && !this.textOnly) for (let i = 0; i < inside; i++) r.data.push(blank);
    r.rows += inside;
  }

  /**
   * Transfer Raster Data by plane (`Esc*b#V`) or by row/block (`Esc*b#W`, IG 13-10/13-11).
   * @param {import('./tokenizer.js').Token} t Token.
   * @param {boolean} lastPlane True for `W` (completes the row).
   * @returns {void}
   */
  #rasterData(t, lastPlane) {
    if (!this.raster) this.#openRaster(false, t.offset);
    const r = this.raster;
    const mark = this.#noteTransfer(r, t.offset);
    this.#rasterTransfer(r, t, lastPlane);
    if (mark && lastPlane) mark.n++;
  }

  /**
   * Notes a transfer of the open raster image while indexing, for the command inspector: a new
   * mark when the method or the row is not the one the transfers before give. The transfers of a
   * mark take the same number of rows each: 1 as a rule, more with the strips of Configure
   * Raster Data and adaptive blocks, 0 past the raster height.
   * @param {object} r Raster image.
   * @param {number} at Offset of the transfer.
   * @returns {object|null} The current mark, or null when not indexing.
   */
  #noteTransfer(r, at) {
    if (!this.indexing) return null;
    if (!r.block) {
      r.block = { start: r.start, end: Infinity, endCommand: false, marks: [] };
      this.store.rasterBlocks.push(r.block);
    }
    let mark = r.block.marks[r.block.marks.length - 1];
    if (mark?.n === 1) mark.step = r.rows - mark.row; // as many rows as the first one took
    if (!mark || mark.method !== r.method || mark.row + mark.n * mark.step !== r.rows) {
      mark = { at, method: r.method, row: r.rows, n: 0, step: 1 };
      r.block.marks.push(mark);
    }
    return mark;
  }

  /**
   * Takes the data of a raster transfer (see #rasterData).
   * @param {object} r Raster image.
   * @param {import('./tokenizer.js').Token} t Token.
   * @param {boolean} lastPlane True for `W` (completes the row).
   * @returns {void}
   */
  #rasterTransfer(r, t, lastPlane) {
    // run-length data comes in pairs: an odd number of bytes is ignored (IG 13-13)
    if (r.method === 1 && (t.dataLength & 1) === 1) {
      this.report('invalidData', `Run-length raster data of ${t.dataLength} bytes is ignored: the number must be even`, t.offset, { key: 'rleodd' });
      return;
    }
    // a source width or height of 0: the raster data is ignored (IG 13-8)
    if (r.none) return;
    r.sent = true;
    if (lastPlane) r.moved = true;
    if (t.truncated) this.report('truncated', 'Raster data is cut off', t.offset);
    const method = r.method;
    if (![0, 1, 2, 3, 5, 9, 10].includes(method)) {
      this.report('unsupportedCompression', `Raster compression method ${method} is not defined`, t.offset, { key: `m${method}`, params: { method } });
    }
    if (r.width > 0) this.marked = true;
    if (r.crd) {
      this.#crdData(r, t, lastPlane);
      return;
    }
    if (this.indexing || this.textOnly) {
      if (method === 5) {
        // every row of the block moves the cursor, also repeated and empty ones (IG 13-19)
        const n = t.data ? adaptiveRows(t.data) : 1;
        r.rows = Math.min(r.maxRows, r.rows + n);
      } else if (!lastPlane) r.plane++;
      else {
        r.plane = 0;
        if (r.rows < r.maxRows) r.rows++;
      }
      return;
    }
    const data = t.data ?? new Uint8Array(0);
    if (method === 5) {
      // the seed row is zeroed before and after a block (IG 13-11)
      r.seeds[0].fill(0);
      decodeAdaptive(data, r.seeds[0], (seed) => this.#emitRow(r, [seed]));
      r.seeds[0].fill(0);
      return;
    }
    // planes beyond the pixel encoding's number are dropped (IG 13-10)
    if (r.plane < r.planes) {
      // another plane may be the seed row: the one sent `seedSource` planes before this one,
      // in this row or the last (IG 13-21)
      if (r.seedSource && (method === 3 || method === 9)) {
        const from = r.seeds[(r.plane - r.seedSource + r.planes) % r.planes];
        if (from !== r.seeds[r.plane]) r.seeds[r.plane].set(from);
      }
      decodeRow(method, data, r.seeds[r.plane]);
    }
    if (!lastPlane) {
      r.plane++;
      return;
    }
    // a row ended before its last plane: the planes not sent are zero, except with delta row
    // compression, where a plane not sent repeats its seed row like an empty one (IG 13-10)
    if (method !== 3 && method !== 9) for (let i = r.plane + 1; i < r.planes; i++) r.seeds[i].fill(0);
    this.#emitRow(r, r.seeds);
    r.plane = 0;
  }

  /**
   * One plane row of CRD raster data: decoded into the next slot of the strip; `Esc*b#W` ends
   * the strip, whose slots not sent are zero-filled (IG 15-2).
   * @param {object} r Raster image.
   * @param {import('./tokenizer.js').Token} t Token.
   * @param {boolean} lastPlane True for `W`.
   * @returns {void}
   */
  #crdData(r, t, lastPlane) {
    const draw = !this.indexing && !this.textOnly;
    if (draw && r.plane < r.planes) decodeRow(r.method, t.data ?? new Uint8Array(0), r.seeds[r.plane]);
    r.plane++;
    if (lastPlane) this.#crdEndStrip(r);
  }

  /**
   * Ends a CRD strip: plane slots not sent are zero-filled and the strip's rows are added.
   * @param {object} r Raster image.
   * @returns {void}
   */
  #crdEndStrip(r) {
    const draw = !this.indexing && !this.textOnly;
    if (draw) for (let i = r.plane; i < r.planes; i++) r.seeds[i].fill(0);
    r.plane = 0;
    const rows = draw ? crdStripRows(r.crd, r.seeds, r.width) : null;
    for (let j = 0; j < r.strip; j++) {
      if (r.rows >= r.maxRows) break;
      r.rows++;
      if (draw) r.data.push(rows[j]);
    }
  }

  /**
   * Adds a decoded row (all planes) to the open raster image.
   * @param {object} r Raster image.
   * @param {Uint8Array[]} seeds Seed rows per plane.
   * @returns {void}
   */
  #emitRow(r, seeds) {
    if (r.rows >= r.maxRows) return;
    r.rows++;
    const w = r.width;
    let out;
    if (r.kind === 'bits') {
      const stride = Math.ceil(w / 8);
      out = new Uint8Array(stride);
      out.set(seeds[0].subarray(0, stride));
      if (w & 7) out[stride - 1] &= 0xff << (8 - (w & 7));
    } else if (r.kind === 'index') {
      out = new Uint8Array(w);
      if (r.encoding === 0) {
        for (let p = 0; p < r.planes; p++) {
          const sd = seeds[p] ?? seeds[seeds.length - 1];
          for (let x = 0; x < w; x++) if (sd[x >> 3] & (0x80 >> (x & 7))) out[x] |= 1 << p;
        }
      } else {
        const b = r.bits;
        const sd = seeds[0];
        for (let x = 0; x < w; x++) {
          out[x] = bitsAt(sd, x * b, b);
        }
      }
    } else {
      out = new Uint8Array(w * 3);
      if (r.encoding === 3) {
        const sd = seeds[0];
        // 8 bits per component as the reference defines it, other depths packed without gaps
        const depth = r.pal.bitsPerPrimary.map((b) => b || 8);
        const bytes = depth.every((b) => b === 8);
        for (let x = 0; x < w; x++) {
          const at = x * r.bits;
          const v = bytes ? [sd[x * 3], sd[x * 3 + 1], sd[x * 3 + 2]]
            : [bitsAt(sd, at, depth[0]), bitsAt(sd, at + depth[0], depth[1]), bitsAt(sd, at + depth[0] + depth[1], depth[2])];
          const c = pixelToRGB(r.pal, v);
          out[x * 3] = c[0];
          out[x * 3 + 1] = c[1];
          out[x * 3 + 2] = c[2];
        }
      } else {
        for (let x = 0; x < w; x++) {
          const v = [0, 0, 0];
          for (let p = 0; p < 3; p++) {
            v[p] = ((seeds[p] ?? seeds[0])[x >> 3] >> (7 - (x & 7))) & 1;
          }
          const c = pixelToRGB(r.pal, v);
          out.set(c, x * 3);
        }
      }
    }
    r.data.push(out);
  }

  // ---------------------------------------------------------------- macros

  /**
   * Alphanumeric ID (IG A-2, Comparison Guide 2-78 to 2-80, `Esc&n#W`): operation 4 makes a
   * string the current macro ID, 5 makes the current macro ID a second name of the macro with
   * that string ID, used to execute, call or overlay it, and 21 removes the second name. String
   * IDs are kept apart from numeric ones. Font operations are reported as not supported.
   * @param {import('./tokenizer.js').Token} t Token.
   * @returns {void}
   */
  #alphanumericId(t) {
    const d = t.data;
    if (!d || d.length < 1) return;
    const op = d[0];
    const name = macroName(d.subarray(1));
    const s = this.s;
    if (op === 4) s.macroId = name;
    else if (op === 5) {
      // nothing to associate: the job has no macro of that name, and the ID names one itself
      const at = this.resourceOffset(t.offset);
      if (!this.store.get('macro', name, at) && this.store.get('macro', s.macroId, at)) return;
      if (s.macroId !== name) s.macroAlias = new Map(s.macroAlias).set(s.macroId, s.macroAlias?.get(name) ?? name);
    } else if (op === 21) this.#dropMacroAlias(s.macroId);
    else if (this.indexing) {
      this.report('unsupportedValue', `Alphanumeric ID operation ${op} is not supported`, t.offset, { key: `alpha${op}` });
    }
  }

  /**
   * Removes the association of a macro ID with a string ID; the macro itself stays. A string ID
   * loses the IDs associated with it (Comparison Guide 2-79, operation 21).
   * @param {number|string} id Macro ID.
   * @returns {void}
   */
  #dropMacroAlias(id) {
    const s = this.s;
    if (!s.macroAlias) return;
    const left = [...s.macroAlias].filter(([k, name]) => k !== id && (s.macroAlias.has(id) || name !== id));
    s.macroAlias = left.length ? new Map(left) : null;
  }

  /**
   * Define Logical Page (`Esc&a#W`, 10 bytes: left and top offset, orientation, reserved, width
   * and length, in decipoints; PCLParaphernalia, PCLWriter.defLogPage): replaces the logical
   * page of the paper size; margins and cursor are reset as by a change of orientation.
   * @param {import('./tokenizer.js').Token} t Token.
   * @returns {void}
   */
  #defineLogicalPage(t) {
    const d = t.data;
    if (!d || d.length !== 10) {
      this.report('invalidData', `Define Logical Page needs 10 data bytes, not ${d?.length ?? 0}`, t.offset, { key: 'logpage' });
      return;
    }
    const v = new DataView(d.buffer, d.byteOffset, 10);
    const k = U / 720;
    const width = v.getUint16(6) * k;
    const height = v.getUint16(8) * k;
    if (width <= 0 || height <= 0 || d[4] > 3) {
      this.report('invalidData', 'Define Logical Page has an empty size or an orientation above 3', t.offset, { key: 'logpage' });
      return;
    }
    // like every other change of the page format (IG 7-4)
    if (this.marked && !this.inOverlay) this.#eject(t.offset, t.offset, 'format');
    const s = this.s;
    s.overlay = null;
    s.orientation = d[4];
    s.logicalPage = { left: v.getInt16(0) * k, top: v.getInt16(2) * k, width, height };
    applyFormat(s);
    homeCursor(s);
  }

  /**
   * Macro control (IG 18-4, `Esc&f#X`).
   * @param {number} v Operation.
   * @param {import('./tokenizer.js').Token} t Token.
   * @returns {void}
   */
  #macroControl(v, t) {
    const s = this.s;
    const st = this.store;
    // a macro is run under its associated ID too, but managed under its own (Comparison Guide 2-79)
    const id = v >= 2 && v <= 4 ? s.macroAlias?.get(s.macroId) ?? s.macroId : s.macroId;
    const where = this.resourceOffset(t.offset);
    if (this.indexing && typeof id === 'string') st.macroNames.set(t.offset, id);
    // inside a macro only execute and call are allowed (IG 18.7 rule 3)
    if (this.depth > 0 && v !== 0 && v !== 2 && v !== 3) return;
    switch (v) {
      case 0:
        if (this.depth > 0) {
          this.report('unsupportedValue', 'A macro cannot be defined inside a macro', t.offset);
          return;
        }
        if (s.macroAlias?.has(id)) this.#dropMacroAlias(id); // the ID now names the new macro
        this.defining = { id, start: t.offset + t.length, firstRow: this.row + 1, at: this.streamBase === null ? null : where };
        if (this.indexing) this.hooks.onMacroStart?.(t.offset + t.length);
        break;
      case 2: this.#runMacro(id, t.offset, this.row, 'execute', t.length); break;
      case 3: this.#runMacro(id, t.offset, this.row, 'call', t.length); break;
      // a macro that does not exist disables the overlay (IG 18-8)
      case 4: s.overlay = st.get('macro', id, where) ? id : null; break;
      case 5: s.overlay = null; break;
      case 6: if (this.indexing) st.removeAll('macro', where, false); break;
      case 7: if (this.indexing) st.removeAll('macro', where, true); break;
      case 8: if (this.indexing) st.remove('macro', id, where); break;
      case 9:
      case 10: {
        if (!this.indexing) break;
        const ver = st.version('macro', id, where);
        if (ver) ver.permanent = v === 10;
        break;
      }
      default: break;
    }
    // deleting the overlay macro disables the overlay (IG 18-9)
    if (v >= 6 && v <= 8 && s.overlay !== null && !st.get('macro', s.overlay, where)) s.overlay = null;
  }

  /**
   * Ends a macro definition and stores the macro body.
   * @param {import('./tokenizer.js').Token} t The `Esc&f1X` token (or the reset that ends it).
   * @returns {void}
   */
  #endMacroDefinition(t) {
    const d = this.defining;
    this.defining = null;
    if (!this.indexing) return;
    const body = this.hooks.onMacroEnd?.(t.offset);
    if (!body) return;
    // a macro defined in a PCL XL stream has no bytes of its own in the job
    const [start, end] = d.at === null ? [d.start, t.offset] : [Math.floor(d.at), Math.floor(d.at)];
    this.store.define('macro', d.id, { id: d.id, bytes: body, start, end, firstRow: this.inlineMacroRows ? -1 : d.firstRow }, d.at ?? d.start);
  }

  /**
   * Gives an overlay macro its own environment (TRM 12-4, table 12-2; IG 18-8): the page format,
   * registration, paper source, number of copies, cursor stack and some HP-GL/2 settings are
   * those of the page, everything else has its default, such as fonts, margins, colors, patterns
   * and the unit of measure. The cursor is not part of the environment (note on TRM 12-5): it
   * stays where it is on the page.
   * @returns {void}
   */
  #overlayEnvironment() {
    // the default print direction, with the cursor and its stack at the same places (IG 7-12)
    setPrintDirection(this.s, 0);
    const old = { ...this.s };
    const fresh = createState();
    for (const key of ['pageSize', 'customSize', 'orientation', 'logicalPage', 'physW', 'physH']) fresh[key] = old[key];
    applyFormat(fresh);
    for (const key of ['registration', 'paperSource', 'duplex', 'side', 'copies', 'posStack', 'x', 'y', 'capFloating', 'overlay',
      // the names, the palettes and the gray printing of the page do not belong to the environment
      // of a macro (Color TRM 3-8, 4-18); the picture frame gives the hard-clip limits
      'macroAlias', 'paletteStack', 'savedPalettes', 'monochrome', 'pf']) fresh[key] = old[key];
    fresh.gl = this.hpgl.overlayState();
    // the active palette is the default one with ID 0; that of the page can be selected by its ID.
    // A palette the job stored under ID 0 is put aside until the overlay ends: no two palettes
    // have the same ID
    if (old.paletteId !== 0) {
      const { 0: held, ...stored } = old.savedPalettes;
      this.heldPalette = held ?? null;
      fresh.savedPalettes = { ...stored, [old.paletteId]: old.palette };
    }
    for (const key of Object.keys(this.s)) delete this.s[key];
    Object.assign(this.s, fresh);
  }

  /**
   * Runs a macro body (IG 18-2): `execute` changes the state; `call` restores it afterwards
   * except the cursor position (IG 18-4, 18-5); `overlay` runs in an environment of its own and
   * restores all of the state (IG 18.6).
   * @param {number} id Macro ID.
   * @param {number} at Offset of the command.
   * @param {number} row Command row of the command.
   * @param {'execute'|'call'|'overlay'} how Kind of run.
   * @param {number} [length] Length of the command.
   * @returns {void}
   */
  #runMacro(id, at, row, how, length = 0) {
    if (how === 'overlay' ? this.inOverlay : this.depth > MAX_MACRO_DEPTH) {
      this.report('macroDepth', `Macro ${id} is nested deeper than ${MAX_MACRO_DEPTH} levels`, at);
      return;
    }
    // an overlay runs just before the command that ends the page
    const before = how === 'overlay' && this.streamBase !== null ? 1 / MACRO_STEPS : 0;
    const version = this.store.version('macro', id, this.resourceOffset(at) - before);
    const m = version?.value;
    if (!m) {
      this.report('unknownMacro', `Macro ${id} is not defined`, at, { key: `m${id}`, params: { id } });
      return;
    }
    this.pageMacros.add(id);
    this.pageMacroDefs.add(version.definedAt);
    if (how === 'overlay') this.marked = true;
    const saved = how === 'execute' ? null : structuredClone(this.s);
    const prev = [this.callOffset, this.callRow, this.row, this.callEnd, this.macroEntry, this.macroEjects];
    if (this.depth === 0) {
      this.callOffset = at;
      this.callRow = row;
      this.callEnd = at + length;
      this.macroStep = 0;
      this.callReentry = this.#reentryAt(at);
      this.macroEjects = 0;
      // any macro may eject a page (FF, LF past the text area, a nested call): the following
      // pages are drawn from the state before the outermost call
      this.macroEntry = this.indexing ? (saved ?? structuredClone(this.s)) : null;
    }
    const { depth } = this;
    let outer = null;
    if (how === 'overlay') {
      this.inOverlay = true;
      // an HP-GL/2 block in which PG ended the page goes on behind the overlay
      outer = this.hpgl.suspend();
      this.#overlayEnvironment();
      // it starts at the top level, also from inside a macro (IG 18-8)
      this.depth = 0;
    } else this.activeMacros.push([id, version.definedAt]);
    this.depth++;
    let k = 0;
    // macros of PCL data inside PCL XL have no rows of their own: they trace to the call's row
    const tk = new Tokenizer((t) => this.token(t, m.firstRow < 0 ? row : m.firstRow + (t.kind === 'hpgldata' ? k : k++)), { keepData: true, ...this.textOptions() });
    tk.feed(m.bytes, m.start, true);
    tk.finish(m.end);
    this.#endRaster(m.end);
    // a call that leaves another page size or orientation closes the page and goes on at (0, 0)
    // of the original format (IG 18.7 rule 6)
    const reformatted = how === 'call' && ['pageSize', 'orientation', 'physW', 'physH', 'logW', 'logH', 'logX', 'logY']
      .some((key) => (key === 'logW' ? this.s.oriW !== saved.oriW : key === 'logH' ? this.s.oriH !== saved.oriH : this.s[key] !== saved[key]));
    if (reformatted && this.marked && !this.inOverlay) this.#eject(m.end, m.end, 'format');
    this.depth = depth;
    if (how === 'overlay') {
      this.inOverlay = false;
      this.hpgl.resume(outer);
    } else this.activeMacros.pop();
    [this.callOffset, this.callRow, this.row, this.callEnd, this.macroEntry, this.macroEjects] = prev;
    if (saved) {
      // positions stay at their place on the page when the print direction returns (IG 7-12)
      if (how === 'call' && !reformatted) setPrintDirection(this.s, saved.printDirection);
      const { x, y, capFloating, posStack, overlay, paletteId, palette, paletteStack, savedPalettes } = this.s;
      // the stack and the store of palettes belong to the printer, not to the environment; only
      // the active palette and its ID return, in place of a stored one with this ID (Color TRM
      // 3-4, 3-8); a palette selected from the store goes back there
      if (paletteId !== saved.paletteId) savedPalettes[paletteId] = palette;
      delete savedPalettes[saved.paletteId];
      // the default palette of an overlay does not replace the one the job stored under ID 0
      if (how === 'overlay' && saved.paletteId !== 0) {
        if (this.heldPalette) savedPalettes[0] = this.heldPalette;
        else delete savedPalettes[0];
        this.heldPalette = null;
      }
      for (const key of Object.keys(this.s)) delete this.s[key];
      Object.assign(this.s, saved, { paletteStack, savedPalettes });
      if (how === 'call') {
        // the cursor, its stack and the overlay are not part of the saved environment (IG 18-4)
        this.s.x = reformatted ? 0 : x;
        this.s.y = reformatted ? this.s.topMargin : y;
        this.s.capFloating = capFloating && !reformatted;
        // a cursor that still floats follows the margins that are back
        if (this.s.capFloating) homeCursor(this.s);
        this.s.posStack = posStack;
        this.s.overlay = overlay;
      }
    }
  }
}

/**
 * Reads a number from packed bits, most significant bit first.
 * @param {Uint8Array} d Bytes.
 * @param {number} bit Position of the first bit.
 * @param {number} n Number of bits.
 * @returns {number} Value (bits beyond the data are 0).
 */
function bitsAt(d, bit, n) {
  let v = 0;
  for (let b = bit; b < bit + n; b++) v = (v << 1) | (((d[b >> 3] ?? 0) >> (7 - (b & 7))) & 1);
  return v;
}

/**
 * The printer's own font for a selection, as a candidate of the font selection: the typeface
 * asked for, or Courier if the printer does not know it.
 * @param {object} sel Selection.
 * @returns {object} Candidate (see chooseFont()).
 */
function residentCandidate(sel) {
  const info = typefaceInfo(sel.typeface);
  return {
    kind: 'resident', id: Infinity, symbolSet: null, spacing: info.name ? (info.cls === 'mono' ? 0 : 1) : sel.spacing,
    scalable: true, pitch: sel.pitch, height: sel.height, style: sel.style, weight: sel.weight, typeface: info.name ? sel.typeface : 4099,
  };
}

/** Job defaults that PJL environment variables set. */
const PJL_KEYS = ['pageSize', 'orientation', 'duplex', 'binding', 'copies', 'customSize'];

/**
 * Applies the variables of a PJL SET or DEFAULT line to job defaults (PJL TRM ch. 6; PAPER,
 * ORIENTATION, DUPLEX, BINDING, COPIES, QTY; PAPERWIDTH and PAPERLENGTH in decipoints, the size
 * of the custom page sizes, as CUPS writes them).
 * @param {object} d Job defaults.
 * @param {Record<string,string>} v Variables.
 * @returns {void}
 */
function applyPjlVariables(d, v) {
  if (v.PAPER && PJL_PAPER[v.PAPER.toUpperCase()]) d.pageSize = PJL_PAPER[v.PAPER.toUpperCase()];
  if (v.ORIENTATION) d.orientation = v.ORIENTATION.toUpperCase() === 'LANDSCAPE' ? 1 : 0;
  if (v.DUPLEX) d.duplex = v.DUPLEX.toUpperCase() === 'ON' ? (d.binding === 2 ? 2 : 1) : 0;
  if (v.BINDING) {
    d.binding = v.BINDING.toUpperCase() === 'SHORTEDGE' ? 2 : 1;
    if (d.duplex) d.duplex = d.binding;
  }
  d.copies = copiesValue(v) ?? d.copies;
  const width = parseFloat(v.PAPERWIDTH);
  const length = parseFloat(v.PAPERLENGTH);
  if (width > 0 || length > 0) {
    d.customSize = {
      width: width > 0 ? width * (U / 720) : d.customSize?.width ?? 0,
      length: length > 0 ? length * (U / 720) : d.customSize?.length ?? 0,
    };
  }
}

/**
 * Bytes per raster row for a pixel encoding.
 * @param {number} encoding CID pixel encoding.
 * @param {number} width Pixels.
 * @param {number} bits Bits per pixel (data by pixel; data by plane has one per plane).
 * @returns {number} Bytes.
 */
function encodingRowBytes(encoding, width, bits) {
  return Math.ceil((encoding === 1 || encoding === 3 ? width * bits : width) / 8);
}

/**
 * Rounds to two decimals.
 * @param {number} v Value.
 * @returns {number} Rounded value.
 */
function round2(v) {
  return Math.round(v * 100) / 100;
}

/**
 * Symbol set value of a selection `Esc(8U` (IG 10-11: number × 32 + letter − 64).
 * @param {string} raw Value field.
 * @param {string} term Upper-case letter.
 * @returns {number} Value.
 */
function symbolSetValue(raw, term) {
  return Math.trunc(Number(raw) || 0) * 32 + (term.charCodeAt(0) - 64);
}

/**
 * Checks a symbol set definition (IG 12-6 to 12-8): an 18-byte header whose designator is the
 * symbol set code (`Esc*c#R`), type 0 to 2, codes from 0 to 255, and two bytes per code from the
 * first to the last code, mapped to Unicode (format 3; MSL numbers, format 1, cannot be mapped).
 * An invalid definition is ignored.
 * @param {Uint8Array} d Data block.
 * @param {number} code Symbol set code in force.
 * @returns {string|null} Problem, or null.
 */
function symbolSetError(d, code) {
  if (d.length < 18) return `the header has ${d.length} bytes, not 18`;
  const size = (d[0] << 8) | d[1];
  const designator = (d[2] << 8) | d[3];
  const first = (d[6] << 8) | d[7];
  const last = (d[8] << 8) | d[9];
  if (designator !== code) return `its designator ${symbolSetName(designator)} is not the symbol set code ${symbolSetName(code)}`;
  if (d[4] !== 3) return `format ${d[4]} is not Unicode (3)`;
  if (d[5] > 2) return `symbol set type ${d[5]} is not 0, 1 or 2`;
  if (size < 18) return `the header size ${size} is below 18`;
  if (last > 255 || last < first) return `the codes ${first} to ${last} are not within 0 to 255`;
  if (d.length < size + (last - first + 1) * 2) return `the codes ${first} to ${last} need ${(last - first + 1) * 2} bytes after the header`;
  return null;
}

/**
 * Code → Unicode table of a downloaded symbol set (IG 12-6 to 12-8, format 3). It holds every
 * code the set maps; which of them print as text depends on the set's type (#symbolSetType).
 * @param {Uint8Array} d Data block (checked by symbolSetError).
 * @returns {Uint16Array} Table of 256 codes (0xFFFF = not mapped).
 */
function decodeSymbolSet(d) {
  const size = (d[0] << 8) | d[1];
  const first = (d[6] << 8) | d[7];
  const last = (d[8] << 8) | d[9];
  const t = new Uint16Array(256).fill(0xffff);
  for (let c = first; c <= last; c++) {
    const i = size + (c - first) * 2;
    const cp = (d[i] << 8) | d[i + 1];
    t[c] = cp < 0x20 ? 0xffff : cp;
  }
  return t;
}
