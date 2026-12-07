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
import { applyFormat, homeCursor, pageSize, U } from '../pcl/state.js';
import { measureUnit } from './media.js';

/** PCL 5 page control commands a snippet may not use (XL30 §2.2.1.2.2). */
const PAGE_CONTROL = new Set(['&lA', '&lO', '&lS', '&lH', '&lM', '&lG', '&lT', '&lU', '&lZ', '&lX']);

/**
 * PCL 5 state and marks of the passthrough snippets of one PCL XL page.
 */
export class Passthrough {
  /**
   * @param {{store: object, page: object, deviceDpi: number, textOnly?: boolean,
   *   wholeJob?: boolean, index?: boolean, onEject?: (geometry: object) => void}} o The job's
   *   resources, the PCL XL page entry, the device resolution and text-only mode; for
   *   whole-job passthrough `wholeJob`, and in the index `index` with `onEject`, called with the
   *   paper of each page the data ejects.
   */
  constructor(o) {
    // a page split by whole-job passthrough keeps the PCL XL page's paper in `passBase`
    const p = o.page.passBase ? { ...o.page, ...o.page.passBase } : o.page;
    this.page = p;
    this.wholeJob = !!o.wholeJob;
    /** @type {Tokenizer|null} Tokenizer of the open run of PassThrough blocks. */
    this.tk = null;
    /** @type {Uint8Array|null} Bytes of a command that continues in the next block. */
    this.rest = null;
    this.restOffset = 0;
    this.endOffset = 0;
    this.row = -1;
    const defaults = { pageSize: p.pageSize ?? 2, orientation: p.orientation ?? 0 };
    const hooks = o.index ? { onPageEnd: () => o.onEject?.(this.geometry()) } : {};
    this.interp = new Interpreter({
      mode: o.index ? 'index' : 'render', store: o.store, deviceDpi: o.deviceDpi, textOnly: o.textOnly, defaults, hooks,
      // drawing one page of whole-job passthrough: pass over the pages before it
      skipEjects: this.wholeJob && !o.index ? o.page.passPage ?? 0 : 0,
    });
    this.interp.page = p.number;
    const s = this.interp.s;
    applyFormat(s);
    if (!p.pageSize && p.size) {
      // custom paper: the default offsets of Letter, the size of the XL page
      const dw = p.size.width - s.physW;
      const dl = p.size.length - s.physH;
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
    }
    // PCL unit = UnitsPerMeasure; top margin 1/6 inch (XL30 §2.2.2)
    const units = p.xl?.units?.[0];
    if (units > 0) s.unit = measureUnit(p.xl.measure ?? 0) / units;
    s.topMargin = U / 6;
    homeCursor(s);
  }

  /**
   * Paper of the PCL 5 page being printed (whole-job passthrough may change it).
   * @returns {{pageSize: number, orientation: number, size: {width: number, length: number}}}
   *   Page size code, orientation and size in U.
   */
  geometry() {
    const s = this.interp.s;
    const ps = pageSize(s.pageSize);
    return {
      pageSize: s.pageSize, orientation: s.orientation,
      size: ps ? { width: ps.width, length: ps.length } : { width: s.physW, length: s.physH },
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
   * Sets the PCL cursor to a device position (the PCL XL cursor).
   * @param {number[]|null} cur Device position, or null for the top of the text area.
   * @returns {void}
   */
  #enter(cur) {
    const s = this.interp.s;
    if (!cur) return;
    const [lx, ly] = this.#toLogical(cur[0], cur[1]);
    s.x = lx;
    s.y = ly;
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
   * @param {number[]|null} cur PCL XL cursor (device dots), or null if it is not set.
   * @returns {object[]} New marks (device dots on the physical page).
   */
  run(data, offset, row, cur) {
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
    const onToken = this.wholeJob
      // whole-job passthrough: page control, form feeds and resets act as in a PCL 5 job
      ? (t) => {
        if (t.kind !== 'uel' && t.kind !== 'pjl') it.token(t, this.row);
      }
      : (t) => {
        if (t.kind === 'param' && PAGE_CONTROL.has(t.entry?.key)) return;
        if (t.kind === 'uel' || t.kind === 'pjl') return;
        if (t.kind === 'control' && t.byte === 0x0c) {
          homeCursor(it.s); // a form feed does not eject the XL page
          return;
        }
        it.done = false;
        // a reset (Esc E) returns to the defaults, which hold the page's paper and orientation
        it.token(t, this.row);
      };
    this.tk = new Tokenizer(onToken, { keepData: true });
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
    const first = it.marks.length;
    this.row = row;
    const tk = this.#tokenizer();
    let buf = data;
    let base = offset;
    if (this.rest) {
      buf = new Uint8Array(this.rest.length + data.length);
      buf.set(this.rest);
      buf.set(data, this.rest.length);
      base = this.restOffset;
      this.rest = null;
    }
    this.endOffset = offset + data.length;
    const used = tk.feed(buf, base, final);
    if (final) {
      tk.finish(this.endOffset);
      this.tk = null;
    } else if (used < buf.length) {
      this.rest = buf.slice(used);
      this.restOffset = base + used;
    }
    if (!this.wholeJob) it.done = false;
    return it.marks.slice(first);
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
   * @returns {{marks: object[], cursor: number[]}} Marks and the cursor after the text.
   */
  text(select, codes, cur, next, offset, row) {
    const marks = this.close();
    marks.push(...this.#feed(select, offset, row, true));
    let p = cur ?? this.cursor();
    for (let i = 0; i < codes.length; i++) {
      this.#enter(p);
      // transparent print data: every code is a character, not a control code (IG 5-7)
      const b = Uint8Array.of(0x1b, 0x26, 0x70, 0x31, 0x58, codes[i] & 0xff);
      marks.push(...this.#feed(b, offset, row, true));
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
