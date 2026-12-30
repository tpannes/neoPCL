/**
 * PCL 5 passthrough inside PCL XL (XL30 §2.2, §2.3; research X12): the data of a `PassThrough`
 * operator is PCL 5. One PCL 5 interpreter belongs to the PCL XL page being drawn. Each snippet
 * is drawn on that page with the page's paper and orientation; on entry the PCL cursor takes
 * the PCL XL cursor and the PCL unit is the session's UnitsPerMeasure; the top margin is 1/6
 * inch. The PCL 5 state is kept from one snippet to the next on the page.
 *
 * Passthrough data that comes after BeginPage and before the page has marks is "whole-job
 * passthrough" (XL30 §2.2.1.2.1): it may change the paper, and form feeds and resets eject pages,
 * so one PCL XL page can hold several PCL 5 pages. The index runs that data once to find the
 * ejects (`index` mode, `onEject`); each resulting page is drawn by running it again and keeping
 * only what falls between the ejects before and after it (`passPage`).
 * Other passthrough data is a "snippet" (XL30 §2.2.1.2.2): page control commands are ignored, a
 * form feed returns the cursor to the top of the text area and a reset does not end the page.
 * Fonts selected with PCLSelectFont (§2.3) are shared with the PCL 5 snippets.
 */

import { Interpreter } from '../pcl/interpreter.js';
import { Tokenizer } from '../pcl/tokenizer.js';
import { applyFormat, homeCursor, pageSize, U, CUSTOM_PAGE_SIZES } from '../pcl/state.js';
import { measureUnit } from './media.js';

/** PCL 5 page control commands a snippet may not use (XL30 §2.2.1.2.2). */
const PAGE_CONTROL = new Set(['&lA', '&lO', '&lS', '&lH', '&lM', '&lG', '&lT', '&lU', '&lZ', '&lX', '&lP', '&aG', '&aW']);

/**
 * PCL 5 state and marks of the passthrough snippets of one PCL XL page.
 */
export class Passthrough {
  /**
   * @param {{store: object, page: object, deviceDpi: number, textOnly?: boolean,
   *   wholeJob?: boolean, index?: boolean, onEject?: (geometry: object) => void,
   *   state?: object, skipEjects?: number, diagnostics?: object}} o The job's resources, the PCL
   *   XL page entry, the device resolution and text-only mode; `diagnostics` takes what the PCL
   *   data does wrong; `wholeJob` for whole-job passthrough (it can change
   *   between runs); in the index `index` with `onEject`, called with the page settings of each
   *   page whole-job data ejects; `state` is the PCL state left by the session's earlier pages
   *   and `skipEjects` the whole-job ejects to pass over when drawing a later part of a page.
   */
  constructor(o) {
    this.wholeJob = !!o.wholeJob;
    /** @type {Tokenizer|null} Tokenizer of the open run of PassThrough blocks. */
    this.tk = null;
    /** @type {Uint8Array|null} Bytes of a command that continues in the next block. */
    this.rest = null;
    this.restOffset = 0;
    this.endOffset = 0;
    /** @type {{from: number, to: number}[]} Where the bytes fed jump to a later block. */
    this.gaps = [];
    /** Current token: its start and end as the tokenizer counts them, and its job offset. */
    this.tokenAt = 0;
    this.tokenEnd = 0;
    this.tokenJob = 0;
    /** @type {{at: number, to: number}[]} Block boundaries inside `rest`. */
    this.restGaps = [];
    /** ExecStream the bytes in `rest` and the bytes being fed belong to (null: the page), and the
     * position where the latter start. */
    this.restStream = null;
    this.stream = null;
    this.split = 0;
    this.row = -1;
    // in the index only whole-job data ejects pages; a snippet's reset does not (XL30 §2.2.1.2.2)
    /** @type {{from: number|null, parts: Uint8Array[]}|null} Macro body being captured (index). */
    this.capture = null;
    /** Bytes being fed and the job offset of their first byte. */
    this.buf = new Uint8Array(0);
    this.base = 0;
    const hooks = o.index ? {
      onPageEnd: () => {
        if (!this.wholeJob) return;
        o.onEject?.(this.geometry());
        this.interp.page++; // the data that follows is on the next page (diagnostics)
      },
      // macro definitions in the PCL data (IG 18-2): the index stores their bodies
      onMacroStart: (offset) => { this.capture = { from: this.#tokenOffset(offset), parts: [] }; },
      onMacroEnd: (offset) => this.#endCapture(this.#tokenOffset(offset)),
    } : {};
    this.interp = new Interpreter({
      mode: o.index ? 'index' : 'render', store: o.store, diagnostics: o.diagnostics, deviceDpi: o.deviceDpi, textOnly: o.textOnly, hooks,
      state: o.state, defaults: {}, skipEjects: o.skipEjects ?? 0, inlineMacroRows: true,
    });
    this.beginPage(o.page, !o.state);
  }

  /**
   * Starts a PCL XL page (XL30 §2.2.2): the PCL state stays from the session's earlier pages,
   * but the page settings, margins and cursor are those of the new page. Its paper and
   * orientation are also what a reset (Esc E) returns to.
   * @param {object} page PCL XL page entry.
   * @param {boolean} [first] The session's first page with PCL data: the PCL unit starts as the
   *   session's UnitsPerMeasure; later pages keep the unit the PCL data set.
   * @returns {void}
   */
  beginPage(page, first = false) {
    // a page split by whole-job passthrough keeps the PCL XL page's settings in `passBase`
    const p = page.passBase ? { ...page, ...page.passBase } : page;
    this.page = p;
    const it = this.interp;
    it.page = p.number;
    // the PCL XL page ejected the earlier page with its PCL marks: the new page is unmarked
    it.marked = false;
    const d = { pageSize: p.pageSize ?? 2, orientation: p.orientation ?? 0, duplex: p.duplex ?? 0, copies: p.copies ?? 1 };
    // the paper source is the PCL XL page's until the PCL data selects one (`Esc&l#H`): PCL and
    // PCL XL number their sources differently
    d.paperSource = p.pclPaperSource ?? -1;
    // a custom size PJL set (PAPER=CUSTOM) has a PCL 5 size code, but only the page knows its size
    d.customSize = CUSTOM_PAGE_SIZES.includes(p.pageSize) && p.size ? { width: p.size.width, length: p.size.length } : null;
    Object.assign(it.defaults, d);
    const s = it.s;
    Object.assign(s, d, { customSize: d.customSize ?? s.customSize });
    s.side = p.side ?? 0;
    applyFormat(s);
    this.#paper();
    // PCL unit = UnitsPerMeasure at first; top margin 1/6 inch on every page (XL30 §2.2.2)
    const units = p.xl?.units?.[0];
    if (first && units > 0) s.unit = measureUnit(p.xl.measure ?? 0) / units;
    // and so is the bottom margin
    s.topMargin = U / 6;
    s.textLength = Math.floor((s.logH - U / 3) / (s.vmi || U / 6));
    homeCursor(s);
  }

  /**
   * Paper without a PCL 5 size code (custom and some Japanese sizes): the logical page has the
   * default offsets of Letter and the size of the PCL XL page.
   * @returns {void}
   */
  #paper() {
    const { page: p, interp: { s } } = this;
    if (p.pageSize || s.pageSize || !p.size) return;
    const dw = p.size.width - s.physW;
    const dl = p.size.length - s.physH;
    if (!dw && !dl) return;
    s.physW = p.size.width;
    s.physH = p.size.length;
    if (s.orientation & 1) {
      s.logW += dl;
      s.logH += dw;
    } else {
      s.logW += dw;
      s.logH += dl;
    }
    s.oriW = s.logW;
    s.oriH = s.logH;
    s.rightMargin = s.logW;
    s.textLength = Math.floor((s.logH - U) / (s.vmi || U / 6));
  }

  /**
   * Settings of the PCL 5 page being printed (whole-job passthrough may change them).
   * @returns {{pageSize: number, orientation: number, size: {width: number, length: number},
   *   duplex: number, side: number, copies: number, paperSource: number|null}} Page size code,
   *   orientation, size in U, duplex mode, side (`Esc&a#G`), copies and the PCL paper source
   *   (`Esc&l#H`; null while the PCL XL page's source applies).
   */
  geometry() {
    const s = this.interp.s;
    const ps = pageSize(s.pageSize);
    return {
      pageSize: s.pageSize, orientation: s.orientation,
      size: ps ? { width: ps.width, length: ps.length } : { width: s.physW, length: s.physH },
      duplex: s.duplex, side: s.side, copies: s.copies, paperSource: s.paperSource >= 0 ? s.paperSource : null,
    };
  }

  /**
   * True once the page this passthrough draws is complete (whole-job passthrough).
   * @returns {boolean} Done.
   */
  get done() {
    return this.wholeJob && this.interp.done;
  }

  /**
   * Sets the PCL cursor to a device position (the PCL XL cursor, XL30 §2.2.2).
   * @param {number[]|null|undefined} cur Device position, null for the top of the text area (no
   *   valid PCL XL cursor), or undefined to leave the PCL cursor where it is.
   * @returns {void}
   */
  #enter(cur) {
    const s = this.interp.s;
    if (cur === null) homeCursor(s);
    if (!cur) return;
    const [lx, ly] = this.#toLogical(cur[0], cur[1]);
    s.x = lx;
    s.y = ly;
    s.capFloating = false;
  }

  /**
   * Logical page position (U) of a device position: the inverse of the interpreter's affine
   * toDevice() in the current orientation and print direction.
   * @param {number} dx Device x.
   * @param {number} dy Device y.
   * @returns {number[]} Logical x and y.
   */
  #toLogical(dx, dy) {
    const it = this.interp;
    const [ox, oy] = it.toDevice(0, 0);
    const [ax, ay] = it.toDevice(U, 0);
    const [bx, by] = it.toDevice(0, U);
    const m = [(ax - ox) / U, (ay - oy) / U, (bx - ox) / U, (by - oy) / U];
    const det = m[0] * m[3] - m[1] * m[2];
    const x = dx - ox;
    const y = dy - oy;
    return [(m[3] * x - m[2] * y) / det, (m[0] * y - m[1] * x) / det];
  }

  /**
   * The PCL cursor as a device position.
   * @returns {number[]} Device x and y.
   */
  cursor() {
    const s = this.interp.s;
    return this.interp.toDevice(s.x, s.y);
  }

  /**
   * Draws one PassThrough data block. Consecutive blocks are one stream of PCL 5 (XL30 §2.2):
   * a command may continue in the next block, so the stream stays open until close().
   * @param {Uint8Array} data PCL 5 bytes.
   * @param {number} offset Job offset of the bytes.
   * @param {number} row Command row the marks are traced to (the PassThrough operator).
   * @param {number[]|null|undefined} cur PCL XL cursor (device dots), null if there is none, or
   *   undefined if it is not known (see #enter()).
   * @param {number|null} [stream] Offset of the page's ExecStream for data inside a stream.
   * @returns {object[]} New marks (device dots on the physical page).
   */
  run(data, offset, row, cur, stream = null) {
    this.stream = stream;
    if (!this.tk) this.#enter(cur);
    return this.#feed(data, offset, row, false);
  }

  /**
   * True while a run of PassThrough blocks is open (see run()).
   * @returns {boolean} Open.
   */
  get open() {
    return this.tk !== null;
  }

  /**
   * Ends a run of PassThrough blocks: a command still incomplete at its end is finished as it
   * stands.
   * @returns {object[]} New marks.
   */
  close() {
    if (!this.tk) return [];
    return this.#feed(new Uint8Array(0), this.endOffset, this.row, true);
  }

  /**
   * The tokenizer of the open run of blocks, leaving out what a snippet may not do.
   * @returns {Tokenizer} Tokenizer.
   */
  #tokenizer() {
    if (this.tk) return this.tk;
    const it = this.interp;
    // whole-job passthrough: page control, form feeds and resets act as in a PCL 5 job; a
    // snippet leaves them out (XL30 §2.2.1.2)
    const onToken = (t) => {
      if (t.kind === 'uel' || t.kind === 'pjl') return;
      // offsets in the joined bytes of two blocks become job offsets; the token's own offsets
      // are kept to find positions in the bytes (a macro body starts after its header)
      this.tokenAt = t.offset;
      this.tokenEnd = t.offset + t.length;
      it.enterStream(t.offset < this.split ? this.restStream : this.stream);
      t.offset = this.#jobOffset(t.offset);
      this.tokenJob = t.offset;
      if (t.dataOffset !== undefined) t.dataOffset = this.#jobOffset(t.dataOffset);
      if (this.wholeJob) {
        it.token(t, this.row);
        this.#paper(); // a reset returned to the page's paper
        return;
      }
      if (t.kind === 'param' && PAGE_CONTROL.has(t.entry?.key)) return;
      if (t.kind === 'control' && t.byte === 0x0c) {
        homeCursor(it.s); // a form feed does not eject the XL page
        it.s.capFloating = false;
        return;
      }
      it.done = false;
      // a reset (Esc E) returns to the defaults, which hold the page's paper and orientation
      it.token(t, this.row);
      this.#paper();
    };
    this.tk = new Tokenizer(onToken, { keepData: true, holdData: true, ...it.textOptions() });
    this.tk.atStart = false; // PCL 5 data, never a PCL XL stream header
    return this.tk;
  }

  /**
   * Feeds PCL 5 bytes to the interpreter; bytes of an incomplete command wait for the next block.
   * @param {Uint8Array} data Bytes.
   * @param {number} offset Job offset of the bytes.
   * @param {number} row Command row.
   * @param {boolean} final True to end the run of blocks.
   * @returns {object[]} New marks.
   */
  #feed(data, offset, row, final) {
    const it = this.interp;
    const last = it.marks.at(-1);
    this.row = row;
    const tk = this.#tokenizer();
    let buf = data;
    let base = offset;
    this.gaps = [];
    if (this.rest) {
      // the bytes left from earlier blocks, then this block: the tokenizer counts offsets on
      // as if they were contiguous; `gaps` map the parts after each block boundary to the job
      buf = new Uint8Array(this.rest.length + data.length);
      buf.set(this.rest);
      buf.set(data, this.rest.length);
      base = this.restOffset;
      this.gaps = [...this.restGaps.map((g) => ({ from: base + g.at, to: g.to })), { from: base + this.rest.length, to: offset }];
      this.rest = null;
    }
    this.endOffset = offset + data.length;
    this.split = base + buf.length - data.length;
    this.buf = buf;
    this.base = base;
    if (this.capture && this.capture.from === null) this.capture.from = base;
    const used = tk.feed(buf, base, final);
    if (this.capture) {
      // a macro body that goes on in the next block: keep what this one holds
      this.capture.parts.push(buf.slice(this.capture.from - base, used));
      this.capture.from = null;
    }
    if (final) {
      tk.finish(base + buf.length);
      this.tk = null;
    } else if (used < buf.length) {
      this.rest = buf.slice(used);
      this.restOffset = this.#jobOffset(base + used);
      if (base + used >= this.split) this.restStream = this.stream;
      this.restGaps = this.gaps.filter((g) => g.from > base + used).map((g) => ({ at: g.from - base - used, to: g.to }));
    }
    if (!this.wholeJob) it.done = false;
    // (the marks before an eject that is passed over are gone)
    return it.marks.slice(it.marks.lastIndexOf(last) + 1);
  }

  /**
   * Job offset of a position in the bytes being fed (see #feed).
   * @param {number} v Offset as the tokenizer counts it.
   * @returns {number} Job offset.
   */
  #jobOffset(v) {
    let r = v;
    for (const g of this.gaps) if (v >= g.from) r = v - g.from + g.to;
    return r;
  }

  /**
   * Offset as the tokenizer counts it of a job offset in the bytes being fed (inverse of
   * #jobOffset).
   * @param {number} at Job offset.
   * @returns {number} Offset in the bytes being fed, counted from `base`.
   */
  #bufferOffset(at) {
    let r = at;
    for (const g of this.gaps) if (at >= g.to) r = at - g.to + g.from;
    return r;
  }

  /**
   * Offset as the tokenizer counts it of an offset the interpreter gives for the current token:
   * its start, or its start plus its length (which may cross a block boundary).
   * @param {number} at Offset from the interpreter.
   * @returns {number} Offset in the bytes being fed, counted from `base`.
   */
  #tokenOffset(at) {
    if (at === this.tokenJob) return this.tokenAt;
    if (at === this.tokenJob + (this.tokenEnd - this.tokenAt)) return this.tokenEnd;
    return this.#bufferOffset(at);
  }

  /**
   * Ends the capture of a macro body (index mode).
   * @param {number} offset Job offset where the body ends.
   * @returns {Uint8Array|null} The body, or null if none was being captured.
   */
  #endCapture(offset) {
    const c = this.capture;
    if (!c) return null;
    this.capture = null;
    const from = c.from ?? this.base;
    const parts = [...c.parts, this.buf.slice(from - this.base, offset - this.base)];
    const body = new Uint8Array(parts.reduce((n, q) => n + q.length, 0));
    let k = 0;
    for (const q of parts) {
      body.set(q, k);
      k += q.length;
    }
    return body;
  }

  /**
   * Selects a PCL 5 font for PCL XL text (PCLSelectFont); later PassThrough data prints in it too
   * (XL30 §2.3).
   * @param {Uint8Array} select PCL font selection commands.
   * @param {number} offset Offset for diagnostics.
   * @param {number} row Command row.
   * @param {number|null} [stream] Offset of the page's ExecStream for a SetFont inside a stream.
   * @returns {void}
   */
  select(select, offset, row, stream = null) {
    this.close();
    this.#aside(stream, () => this.#feedSelect(select, offset, row));
  }

  /**
   * Feeds commands that are not part of the PCL 5 data of the job. They find the resources as the
   * data before them left them: in a stream they do not count as steps (see
   * Interpreter.resourceOffset()), since the index does not run all of them.
   * @template T
   * @param {number|null} stream Offset of the page's ExecStream, null outside a stream.
   * @param {() => T} feed Feeds the commands.
   * @returns {T} What `feed` returns.
   */
  #aside(stream, feed) {
    this.stream = stream;
    this.interp.enterStream(stream);
    this.interp.holdStep = true;
    const r = feed();
    this.interp.holdStep = false;
    return r;
  }

  /**
   * Runs text that does not mark the page while whole-job passthrough goes on (XL30 §2.2.1.2.1):
   * it moves the cursor, but nothing of it stays with the PCL 5 page, which goes on after it.
   * @template T
   * @param {() => T} print Prints the text.
   * @returns {T} What `print` returns.
   */
  unmarked(print) {
    const it = this.interp;
    const { wholeJob } = this;
    const { done, marked } = it;
    const marks = it.marks.length;
    const chars = it.chars.length;
    this.wholeJob = false;
    const r = print();
    it.marks.length = marks;
    it.chars.length = chars;
    Object.assign(it, { done, marked });
    this.wholeJob = wholeJob;
    return r;
  }

  /**
   * Feeds a font selection string as PCL commands: 2-byte text parsing and display functions,
   * which earlier PassThrough data may have turned on, would take its escape characters as text
   * (IG 5-17, 18-3); they are back as they were after it, unless the string itself sets them.
   * @param {Uint8Array} select PCL font selection commands.
   * @param {number} offset Offset for diagnostics.
   * @param {number} row Command row.
   * @returns {object[]} Marks.
   */
  #feedSelect(select, offset, row) {
    const { s } = this.interp;
    const method = s.textParsing;
    const display = s.display;
    s.textParsing = 0;
    s.display = false;
    const marks = this.#feed(select, offset, row, true);
    if (s.textParsing === 0) s.textParsing = method;
    if (!s.display) s.display = display;
    return marks;
  }

  /**
   * Draws PCL XL text with a PCL 5 font (XL30 §2.3): the selection string, then each character
   * printed transparently at the PCL XL cursor.
   * @param {Uint8Array} select PCL font selection commands (PCLSelectFont).
   * @param {number[]} codes Character codes.
   * @param {number[]|null} cur PCL XL cursor (device dots).
   * @param {(i: number, p: number[], pcl: number[]) => number[]} next Position of the next
   *   character from the character's position and the PCL cursor after it.
   * @param {number} offset Offset for the marks.
   * @param {number} row Command row.
   * @param {number|null} [stream] Offset of the page's ExecStream for text inside a stream.
   * @returns {{marks: object[], cursor: number[]}} Marks and the cursor after the text.
   */
  text(select, codes, cur, next, offset, row, stream = null) {
    const marks = this.close();
    return this.#aside(stream, () => this.#print(marks, select, codes, cur, next, offset, row));
  }

  /**
   * Prints the characters of text() one by one.
   * @param {object[]} marks Marks so far; the new ones are added.
   * @param {Uint8Array} select PCL font selection commands.
   * @param {number[]} codes Character codes.
   * @param {number[]|null} cur PCL XL cursor (device dots).
   * @param {(i: number, p: number[], pcl: number[]) => number[]} next See text().
   * @param {number} offset Offset for the marks.
   * @param {number} row Command row.
   * @returns {{marks: object[], cursor: number[]}} Marks and the cursor after the text.
   */
  #print(marks, select, codes, cur, next, offset, row) {
    marks.push(...this.#feedSelect(select, offset, row));
    let p = cur ?? this.cursor();
    for (let i = 0; i < codes.length; i++) {
      this.#enter(p);
      // transparent print data: every code is a character, not a control code (IG 5-7), of one
      // or two bytes whatever text parsing method the PCL data chose (with two bytes a command
      // follows a null byte, IG 5-17)
      const wide = codes[i] > 0xff;
      const { s } = this.interp;
      const method = s.textParsing;
      const { display } = s;
      s.textParsing = wide ? 2 : 0;
      s.display = false; // display functions mode would print the command itself (IG 18-3)
      const b = wide
        ? Uint8Array.of(0, 0x1b, 0x26, 0x70, 0x32, 0x58, (codes[i] >> 8) & 0xff, codes[i] & 0xff)
        : Uint8Array.of(0x1b, 0x26, 0x70, 0x31, 0x58, codes[i] & 0xff);
      marks.push(...this.#feed(b, offset, row, true));
      s.textParsing = method;
      s.display = display;
      p = next(i, p, this.cursor());
    }
    return { marks, cursor: p };
  }

  /**
   * Characters the snippets printed (for page text and search).
   * @returns {object[]} Characters.
   */
  get chars() {
    return this.interp.chars;
  }
}
