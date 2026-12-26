/**
 * Measuring on the pages (FR-033 to FR-037): rectangles the user drags around objects, with their
 * width and height in millimetres. A rectangle stays on its page and can be moved, resized at its
 * edges and corners, stepped with the arrow keys and removed.
 *
 * Rectangles are kept in device dots from the upper left corner of the sheet, per job and page, so
 * they do not depend on the zoom. They are elements over the page box, never part of the drawn
 * page or an export. The first part of the module is geometry only (no DOM, tested in Node).
 */

import { el } from '../dom.js';
import { t, currentLanguage } from '../i18n/i18n.js';
import { toolButton } from '../icons.js';

/** Millimetres per inch. */
const MM_PER_INCH = 25.4;
/** Step of the arrow keys in millimetres. */
const STEP_MM = 0.1;
/** Shortest drag in CSS pixels that draws a rectangle; anything shorter is a click. */
const MIN_DRAG = 3;
/** Sides in CSS pixels below which the handles in the middle of the edges are left out. */
const SMALL = 30;
/** Space in CSS pixels the size label needs below or above a rectangle. */
const LABEL_SPACE = 34;
/** Handles by the edges they move: n(orth), e(ast), s(outh), w(est). */
const HANDLES = ['n', 'e', 's', 'w', 'nw', 'ne', 'se', 'sw'];

/** @typedef {{x: number, y: number, w: number, h: number}} Rect A rectangle in device dots. */

// ------------------------------------------------------------------ geometry

/**
 * Limits a number to a range.
 * @param {number} v Value.
 * @param {number} min Smallest.
 * @param {number} max Largest.
 * @returns {number} Value in the range.
 */
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/**
 * The rectangle between two points, cut at the edges of the page.
 * @param {{x: number, y: number}} a One corner.
 * @param {{x: number, y: number}} b The opposite corner, in any direction.
 * @param {{w: number, h: number}} page Page size.
 * @returns {Rect} Rectangle.
 */
export function rectBetween(a, b, page) {
  const [x0, x1] = [clamp(a.x, 0, page.w), clamp(b.x, 0, page.w)];
  const [y0, y1] = [clamp(a.y, 0, page.h), clamp(b.y, 0, page.h)];
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

/**
 * A rectangle moved by a distance; it keeps its size and stops at the edges of the page.
 * @param {Rect} r Rectangle.
 * @param {number} dx Distance to the right.
 * @param {number} dy Distance down.
 * @param {{w: number, h: number}} page Page size.
 * @returns {Rect} Moved rectangle.
 */
export function moveRect(r, dx, dy, page) {
  return { ...r, x: clamp(r.x + dx, 0, page.w - r.w), y: clamp(r.y + dy, 0, page.h - r.h) };
}

/**
 * A rectangle with some of its edges moved by a distance. An edge dragged past the opposite one
 * turns the rectangle over.
 * @param {Rect} r Rectangle.
 * @param {string} edges Edges that move, letters of "nesw", e.g. "se" for the lower right corner.
 * @param {number} dx Distance to the right.
 * @param {number} dy Distance down.
 * @param {{w: number, h: number}} page Page size.
 * @returns {Rect} Resized rectangle.
 */
export function resizeRect(r, edges, dx, dy, page) {
  return rectBetween(
    { x: r.x + (edges.includes('w') ? dx : 0), y: r.y + (edges.includes('n') ? dy : 0) },
    { x: r.x + r.w + (edges.includes('e') ? dx : 0), y: r.y + r.h + (edges.includes('s') ? dy : 0) },
    page,
  );
}

/**
 * Converts device dots to millimetres.
 * @param {number} dots Device dots.
 * @param {number} dpi Device dots per inch.
 * @returns {number} Millimetres.
 */
export function dotsToMm(dots, dpi) {
  return (dots / dpi) * MM_PER_INCH;
}

/**
 * Writes a length with one decimal in the number format of a language.
 * @param {number} mm Millimetres.
 * @param {string} language Language tag.
 * @returns {string} E.g. "42.0", in German "42,0".
 */
export function formatMm(mm, language) {
  return new Intl.NumberFormat(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mm);
}

// ------------------------------------------------------------------ the rectangles on the pages

/**
 * The measurements over the pages of a page view.
 */
export class MeasureLayer {
  /**
   * @param {{element: HTMLElement, pageOf: (n: number) => ({box: HTMLElement, w: number, h: number}|null),
   *   scale: () => number, dpi: () => number, onChange?: () => void}} o The scrolling element with the page
   *   boxes (`.page`, data-page); the box and size in device dots of a page; CSS pixels per device
   *   dot; device dots per inch; called when the tool is switched on or off and when measurements
   *   are added or removed.
   */
  constructor(o) {
    this.o = o;
    /** Whether the next drag on a page draws a rectangle. */
    this.drawing = false;
    /** @type {Map<number, Map<number, Rect[]>>} Rectangles by job and page. */
    this.jobs = new Map();
    /** @type {Map<number, Rect[]>} Rectangles of the job on screen by page. */
    this.byPage = new Map();
    /** @type {Map<Rect, HTMLElement>} Elements of the rectangles on screen. */
    this.nodes = new Map();
    /** The drag going on: `edges` is '' to move; `rect` is null until a new one is large enough. */
    this.drag = null;
    const root = o.element;
    root.addEventListener('pointerdown', (e) => this.#down(e));
    root.addEventListener('pointermove', (e) => this.#move(e));
    root.addEventListener('pointerup', (e) => this.#up(e));
    root.addEventListener('pointercancel', () => this.#cancel());
    // the page moves under the pointer
    root.addEventListener('scroll', () => { if (this.drag) this.#move(this.drag.last); }, { passive: true });
    root.addEventListener('keydown', (e) => this.#key(e));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.drag) this.#cancel();
      else if (this.drawing) this.setDrawing(false);
    });
  }

  /**
   * Shows the measurements of a job; those of the others are kept.
   * @param {number} jobId Job id.
   * @param {number} pages Number of pages: measurements on pages the job no longer has go (user
   *   fonts can move the page breaks).
   * @returns {void}
   */
  setJob(jobId, pages) {
    this.#cancel();
    if (!this.jobs.has(jobId)) this.jobs.set(jobId, new Map());
    this.byPage = this.jobs.get(jobId);
    for (const n of [...this.byPage.keys()]) if (n > pages) this.byPage.delete(n);
    this.nodes.clear();
    this.o.onChange?.();
  }

  /**
   * Number of measurements of the job on screen.
   * @returns {number} Count.
   */
  get count() {
    return [...this.byPage.values()].reduce((n, list) => n + list.length, 0);
  }

  /**
   * Switches the tool on or off; it switches itself off after a rectangle is drawn.
   * @param {boolean} on True to draw one.
   * @returns {void}
   */
  setDrawing(on) {
    this.drawing = on;
    this.o.element.classList.toggle('measuring', on);
    this.o.onChange?.();
  }

  /**
   * Removes all measurements of the job on screen.
   * @returns {void}
   */
  clear() {
    this.#cancel();
    for (const list of this.byPage.values()) for (const r of list) this.nodes.get(r)?.remove();
    this.nodes.clear();
    this.byPage.clear();
    this.o.onChange?.();
  }

  /**
   * Adds the elements of a page's measurements to its box (after the pages were laid out).
   * @param {number} n Page number.
   * @returns {void}
   */
  draw(n) {
    for (const r of this.byPage.get(n) ?? []) this.#add(n, r);
    this.#stack(n);
  }

  /**
   * Writes the sizes again (after a language change).
   * @returns {void}
   */
  relabel() {
    for (const [n, list] of this.byPage) for (const r of list) this.#place(n, r);
  }

  // ---------------------------------------------------------------- elements

  /**
   * Creates the element of a rectangle: the area, its handles and the label with the size and
   * the button that removes it.
   * @param {number} n Page number.
   * @param {Rect} r Rectangle.
   * @returns {void}
   */
  #add(n, r) {
    const page = this.o.pageOf(n);
    if (!page) return;
    const remove = toolButton('close', 'measure.remove', () => this.#remove(n, r));
    remove.classList.add('measure-remove');
    const node = el('div', { className: 'measure', attrs: { tabindex: '0', role: 'group' } },
      ...HANDLES.map((h) => el('span', { className: `measure-handle ${h}`, attrs: { 'data-edges': h, 'aria-hidden': 'true' } })),
      el('span', { className: 'measure-label' }, el('span', { className: 'measure-size' }), remove));
    this.nodes.get(r)?.remove();
    this.nodes.set(r, node);
    page.box.append(node);
    this.#place(n, r);
  }

  /**
   * Puts the element of a rectangle in its place and writes its size.
   * @param {number} n Page number.
   * @param {Rect} r Rectangle.
   * @returns {void}
   */
  #place(n, r) {
    const node = this.nodes.get(r);
    const page = this.o.pageOf(n);
    if (!node || !page) return;
    const z = this.o.scale();
    const [w, h] = [r.w * z, r.h * z];
    Object.assign(node.style, { left: `${r.x * z}px`, top: `${r.y * z}px`, width: `${w}px`, height: `${h}px` });
    node.classList.toggle('narrow', w < SMALL);
    node.classList.toggle('flat', h < SMALL);
    const mm = (dots) => formatMm(dotsToMm(dots, this.o.dpi()), currentLanguage());
    const size = { w: mm(r.w), h: mm(r.h) };
    node.querySelector('.measure-size').textContent = t('measure.size', size);
    const name = t('measure.name', { ...size, x: mm(r.x), y: mm(r.y) });
    node.setAttribute('aria-label', name);
    node.title = `${name}\n${t('measure.hint')}`;
    // the label lies below the rectangle, near the lower edge of the page above it, and within a
    // rectangle that leaves no room for either; it does not reach over the sides of the page
    const label = node.querySelector('.measure-label');
    const below = (r.y + r.h) * z + LABEL_SPACE <= page.h * z;
    label.classList.toggle('above', !below && r.y * z >= LABEL_SPACE);
    label.classList.toggle('inside', !below && r.y * z < LABEL_SPACE);
    const width = label.offsetWidth;
    label.style.left = `${clamp(r.x * z + (w - width) / 2, 0, Math.max(0, page.w * z - width)) - r.x * z}px`;
  }

  /**
   * Puts smaller rectangles of a page over larger ones, so that every one can be reached.
   * @param {number} n Page number.
   * @returns {void}
   */
  #stack(n) {
    [...this.byPage.get(n) ?? []].sort((a, b) => b.w * b.h - a.w * a.h)
      .forEach((r, i) => { const node = this.nodes.get(r); if (node) node.style.zIndex = String(3 + i); });
  }

  /**
   * Removes a rectangle.
   * @param {number} n Page number.
   * @param {Rect} r Rectangle.
   * @returns {void}
   */
  #remove(n, r) {
    const list = (this.byPage.get(n) ?? []).filter((x) => x !== r);
    if (list.length) this.byPage.set(n, list);
    else this.byPage.delete(n);
    const node = this.nodes.get(r);
    const focused = node?.contains(document.activeElement);
    node?.remove();
    this.nodes.delete(r);
    if (focused) this.o.element.focus({ preventScroll: true });
    this.o.onChange?.();
  }

  // ---------------------------------------------------------------- pointer and keys

  /**
   * The place of the pointer on a page.
   * @param {{clientX: number, clientY: number}} e Pointer event.
   * @param {number} n Page number.
   * @returns {{x: number, y: number}|null} Device dots from the corner of the sheet (also outside of it).
   */
  #at(e, n) {
    const page = this.o.pageOf(n);
    if (!page) return null;
    const r = page.box.getBoundingClientRect();
    const z = this.o.scale();
    return { x: (e.clientX - r.left) / z, y: (e.clientY - r.top) / z };
  }

  /**
   * Starts drawing a rectangle, or moving or resizing the one under the pointer.
   * @param {PointerEvent} e Pointer pressed on the pages.
   * @returns {void}
   */
  #down(e) {
    if (this.drag || e.button !== 0 || !e.isPrimary || e.target.closest?.('.measure-remove')) return;
    const n = Number(e.target.closest?.('.page')?.dataset.page);
    const node = this.drawing ? null : e.target.closest?.('.measure');
    if (!n || (!this.drawing && !node)) return;
    const from = this.#at(e, n);
    if (!from) return;
    e.preventDefault();
    const last = { clientX: e.clientX, clientY: e.clientY };
    if (node) {
      const rect = this.byPage.get(n)?.find((r) => this.nodes.get(r) === node);
      if (!rect) return;
      node.focus({ preventScroll: true });
      this.drag = { n, from, last, rect, before: { ...rect }, edges: e.target.dataset.edges ?? '', id: e.pointerId };
    } else this.drag = { n, from, last, rect: null, before: null, edges: '', id: e.pointerId };
    this.o.element.setPointerCapture(e.pointerId);
    this.o.element.style.cursor = getComputedStyle(e.target).cursor;
  }

  /**
   * Follows the pointer during a drag.
   * @param {{clientX: number, clientY: number, pointerId?: number}} e Pointer event, or its last place when the pages scroll.
   * @returns {void}
   */
  #move(e) {
    const d = this.drag;
    if (!d || (e.pointerId !== undefined && e.pointerId !== d.id)) return;
    const at = this.#at(e, d.n);
    if (!at) return;
    d.last = { clientX: e.clientX, clientY: e.clientY };
    const page = this.o.pageOf(d.n);
    if (d.before) {
      const [dx, dy] = [at.x - d.from.x, at.y - d.from.y];
      Object.assign(d.rect, d.edges ? resizeRect(d.before, d.edges, dx, dy, page) : moveRect(d.before, dx, dy, page));
    } else {
      const r = rectBetween(d.from, at, page);
      if (!d.rect) {
        if (Math.max(r.w, r.h) * this.o.scale() < MIN_DRAG) return;
        d.rect = r;
        const list = [...this.byPage.get(d.n) ?? [], r];
        this.byPage.set(d.n, list);
        this.#add(d.n, r);
        // over the others until it is done
        const node = this.nodes.get(r);
        if (node) node.style.zIndex = String(3 + list.length);
      } else Object.assign(d.rect, r);
    }
    this.#place(d.n, d.rect);
  }

  /**
   * Ends a drag. A new rectangle is selected and the tool switched off; after a click without a
   * drag the tool stays on.
   * @param {PointerEvent} e Pointer released.
   * @returns {void}
   */
  #up(e) {
    if (!this.drag || e.pointerId !== this.drag.id) return;
    this.#move(e);
    const d = this.#endDrag();
    if (!d.rect) return;
    this.#stack(d.n);
    if (d.before) return;
    this.nodes.get(d.rect)?.focus({ preventScroll: true });
    this.setDrawing(false);
  }

  /**
   * Gives up a drag: a new rectangle goes, a changed one gets its old place and size back.
   * @returns {void}
   */
  #cancel() {
    if (!this.drag) return;
    const d = this.#endDrag();
    if (!d.rect) return;
    if (d.before) {
      Object.assign(d.rect, d.before);
      this.#place(d.n, d.rect);
    } else this.#remove(d.n, d.rect);
  }

  /**
   * Lets go of the pointer.
   * @returns {object} The drag that ended.
   */
  #endDrag() {
    const d = this.drag;
    this.drag = null;
    const root = this.o.element;
    root.style.cursor = '';
    if (root.hasPointerCapture(d.id)) root.releasePointerCapture(d.id);
    return d;
  }

  /**
   * Keys on a selected rectangle: the arrows move it by a tenth of a millimetre, with Shift they
   * change its size; Delete removes it.
   * @param {KeyboardEvent} e Key.
   * @returns {void}
   */
  #key(e) {
    if (!e.target.classList?.contains('measure') || this.drag || e.ctrlKey || e.metaKey || e.altKey) return;
    const n = Number(e.target.closest('.page')?.dataset.page);
    const r = this.byPage.get(n)?.find((x) => this.nodes.get(x) === e.target);
    const page = this.o.pageOf(n);
    if (!r || !page) return;
    if (e.key === 'Delete' || e.key === 'Backspace') this.#remove(n, r);
    else {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir) return;
      const [dx, dy] = dir.map((v) => (v * STEP_MM * this.o.dpi()) / MM_PER_INCH);
      // a side does not turn over at zero
      Object.assign(r, e.shiftKey ? resizeRect(r, 'se', Math.max(dx, -r.w), Math.max(dy, -r.h), page) : moveRect(r, dx, dy, page));
      this.#place(n, r);
      this.#stack(n);
    }
    e.preventDefault();
  }
}
