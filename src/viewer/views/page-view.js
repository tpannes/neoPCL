/**
 * Page view: all pages of the job one below the other (or duplex sheets side by side), drawn
 * lazily by the worker when they come near the visible area (FR-018, FR-019, FR-020).
 *
 * Zoom is kept as CSS pixels per device dot. The worker draws at most one output pixel per
 * device dot; larger views are enlarged by the browser with sharp device dots (FR-020).
 *
 * Over the pages lie the search hits, the millimetre grid and the measurements (measure.js).
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { mmGrid } from './mm-grid.js';
import { MeasureLayer } from './measure.js';

/** CSS pixels per inch at 100 %. */
const CSS_DPI = 96;
/** Zoom steps in percent. */
export const ZOOM_STEPS = [10, 25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400, 600, 800];

/**
 * The scrollable page area.
 */
export class PageView {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {{onPageChange?: (n: number) => void, onPick?: (n: number, hit: object|null) => void,
   *   onZoomChange?: () => void, onMeasureChange?: () => void}} [o]
   *   Callbacks.
   */
  constructor(client, o = {}) {
    this.client = client;
    this.o = o;
    this.element = el('div', { className: 'pages', attrs: { tabindex: '0' } });
    this.jobId = null;
    this.pages = [];
    this.sheets = null;
    this.sheetMode = true;
    this.zoomMode = 'fit-width';
    this.z = CSS_DPI / 600;
    this.pick = false;
    this.grid = false;
    /** Position of the mouse in millimetres from the sheet corner, shown while the grid is on. */
    this.readout = el('div', { className: 'mm-readout', attrs: { hidden: '' } });
    document.body.append(this.readout);
    this.deviceDpi = 600;
    /** @type {Map<number, {box: HTMLElement, canvas: HTMLCanvasElement|null, scale: number, pending: any, visible: boolean}>} */
    this.boxes = new Map();
    this.current = 1;
    this.measure = new MeasureLayer({
      element: this.element,
      pageOf: (n) => {
        const p = this.#page(n);
        const box = this.boxes.get(n)?.box;
        return p && box ? { box, w: p.widthDots, h: p.heightDots } : null;
      },
      scale: () => this.z,
      dpi: () => this.deviceDpi,
      onChange: () => this.o.onMeasureChange?.(),
    });
    this.observer = new IntersectionObserver((entries) => this.#onIntersect(entries), {
      root: this.element, rootMargin: '60% 0px',
    });
    this.element.addEventListener('scroll', () => this.#onScroll(), { passive: true });
    this.element.addEventListener('click', (e) => this.#onClick(e));
    this.element.addEventListener('pointermove', (e) => this.#onPointerMove(e));
    this.element.addEventListener('pointerleave', () => { this.readout.hidden = true; });
    new ResizeObserver(() => {
      // hidden (inspector open): nothing to lay out; when shown again, stay on the current page
      if (this.element.clientWidth === 0) return;
      if (this.zoomMode === 'percent') {
        // the labels of the measurements could not be placed while they were hidden
        this.measure.relabel();
        return;
      }
      const keep = this.current;
      this.#layout();
      this.goTo(keep);
    }).observe(this.element);
  }

  /**
   * Shows a job.
   * @param {number} jobId Job id.
   * @param {object[]} pages Page infos known so far.
   * @returns {void}
   */
  setJob(jobId, pages) {
    this.jobId = jobId;
    this.pages = [...pages];
    this.sheets = null;
    this.current = 1;
    this.hl = null;
    this.search = null;
    this.measure.setJob(jobId, this.pages.length);
    this.#layout();
  }

  /**
   * Adds a page found while indexing.
   * @param {object} page Page info.
   * @returns {void}
   */
  addPage(page) {
    this.pages.push(page);
    const z = this.z;
    // only a page that changes the fit zoom needs a new layout (the first 50 decide it); the width
    // is read last, since reading it makes the browser lay out all pages added so far
    const fits = this.pages.length > 1 && this.pages.length <= 50 && this.element.clientWidth > 0;
    if (fits) this.#computeZoom();
    if (this.pages.length === 1 || Math.abs(this.z - z) > 1e-9) {
      const top = this.element.scrollTop / z;
      this.#layout();
      if (top > 0) this.element.scrollTop = top * this.z;
    } else this.#appendRow([page.number]);
  }

  /**
   * Sets the sheet grouping once indexing is complete.
   * @param {{front: number|null, back: number|null}[]} sheets Sheets.
   * @returns {void}
   */
  setSheets(sheets) {
    this.sheets = sheets;
    this.#relayout();
  }

  /**
   * Switches between sheets side by side and one page after another.
   * @param {boolean} on Sheets side by side.
   * @returns {void}
   */
  setSheetMode(on) {
    this.sheetMode = on;
    this.#relayout();
  }

  /**
   * Lays the pages out again and keeps the current page in view.
   * @returns {void}
   */
  #relayout() {
    const keep = this.current;
    this.#layout();
    if (keep > 1 || this.element.scrollTop > 0) this.goTo(keep, false);
  }

  /**
   * Sets the zoom.
   * @param {'fit-page'|'fit-width'|number} zoom Fit mode or percent.
   * @returns {void}
   */
  setZoom(zoom) {
    if (typeof zoom === 'number') {
      this.zoomMode = 'percent';
      this.percent = zoom;
    } else this.zoomMode = zoom;
    const keep = this.current;
    this.#layout();
    this.goTo(keep, false);
  }

  /**
   * The zoom in percent (100 % = actual size).
   * @returns {number} Percent.
   */
  get zoomPercent() {
    return (this.z * this.deviceDpi * 100) / CSS_DPI;
  }

  /**
   * Turns trace mode on or off (a click on the page asks which command drew the mark).
   * @param {boolean} on Trace mode.
   * @returns {void}
   */
  setPick(on) {
    this.pick = on;
    this.element.classList.toggle('pick', on);
  }

  /**
   * Shows or hides the millimetre grid over the pages.
   * @param {boolean} on Grid shown.
   * @returns {void}
   */
  setGrid(on) {
    this.grid = on;
    this.element.classList.toggle('with-grid', on);
    for (const [n, b] of this.boxes) {
      b.box.querySelector('.mm-grid')?.remove();
      if (on) this.#addGrid(n, b.box);
    }
    if (!on) this.readout.hidden = true;
  }

  /**
   * Adds the millimetre grid to a page box.
   * @param {number} n Page number.
   * @param {HTMLElement} box Page box.
   * @returns {void}
   */
  #addGrid(n, box) {
    const p = this.#page(n);
    if (p) box.append(mmGrid(p.widthDots, p.heightDots, this.deviceDpi, this.z));
  }

  /**
   * While the grid is on, shows the mouse position on the page in millimetres from the upper
   * left corner of the sheet.
   * @param {PointerEvent} e Move.
   * @returns {void}
   */
  #onPointerMove(e) {
    if (!this.grid) return;
    const box = e.target.closest?.('.page');
    if (!box) {
      this.readout.hidden = true;
      return;
    }
    const r = box.getBoundingClientRect();
    const mm = (px) => (px / this.z / this.deviceDpi) * 25.4;
    const x = mm(e.clientX - r.left);
    const y = mm(e.clientY - r.top);
    this.readout.textContent = t('page.gridPosition', { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    this.readout.style.left = `${e.clientX + 14}px`;
    this.readout.style.top = `${e.clientY + 16}px`;
    this.readout.hidden = false;
  }

  /**
   * Scrolls to a page.
   * @param {number} n Page number.
   * @param {boolean} [smooth] Smooth scrolling.
   * @returns {void}
   */
  goTo(n, smooth = false) {
    const b = this.boxes.get(n);
    if (!b) return;
    const top = b.box.parentElement.offsetTop - 16;
    this.element.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    this.#setCurrent(n);
  }

  /**
   * Highlights a mark's bounds on a page.
   * @param {number} n Page number.
   * @param {number[]|null} bounds Device bounds [x0, y0, x1, y1], or null to clear.
   * @returns {void}
   */
  highlight(n, bounds) {
    for (const old of this.element.querySelectorAll('.hit')) old.remove();
    // kept, so that a new layout (zoom, the view becoming visible again) draws it again
    this.hl = bounds ? { n, bounds } : null;
    if (!bounds) return;
    const b = this.boxes.get(n);
    if (!b) return;
    const z = this.z;
    b.box.append(el('div', {
      className: 'hit',
      attrs: { style: `left:${bounds[0] * z}px;top:${bounds[1] * z}px;width:${Math.max(2, (bounds[2] - bounds[0]) * z)}px;height:${Math.max(2, (bounds[3] - bounds[1]) * z)}px` },
    }));
  }

  /**
   * Shows search hits (FR-070): every occurrence on the pages, the current one in another color.
   * @param {{page: number, rects: number[][]}[]} hits Hits (rects [x, y, w, h] in device dots).
   * @param {number} position Index of the current hit (−1: none).
   * @returns {void}
   */
  setSearchHits(hits, position) {
    this.search = { hits, position, byPage: new Map() };
    hits.forEach((h, i) => {
      if (!this.search.byPage.has(h.page)) this.search.byPage.set(h.page, []);
      this.search.byPage.get(h.page).push(i);
    });
    for (const old of this.element.querySelectorAll('.search-hit')) old.remove();
    for (const n of this.search.byPage.keys()) this.#drawSearch(n);
  }

  /**
   * Scrolls a search hit into view.
   * @param {{page: number, bounds: number[]}} hit Hit.
   * @returns {void}
   */
  revealHit(hit) {
    const b = this.boxes.get(hit.page);
    if (!b) return;
    const box = b.box;
    const top = box.parentElement.offsetTop + hit.bounds[1] * this.z - this.element.clientHeight / 3;
    const left = box.offsetLeft + hit.bounds[0] * this.z - this.element.clientWidth / 3;
    this.element.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior: 'auto' });
    this.#setCurrent(hit.page);
  }

  /**
   * Draws the search hits of one page.
   * @param {number} n Page number.
   * @returns {void}
   */
  #drawSearch(n) {
    const list = this.search?.byPage.get(n);
    const b = this.boxes.get(n);
    if (!list || !b) return;
    const z = this.z;
    for (const i of list) {
      for (const r of this.search.hits[i].rects) {
        b.box.append(el('div', {
          className: `search-hit${i === this.search.position ? ' current' : ''}`,
          attrs: { style: `left:${r[0] * z - 1}px;top:${r[1] * z - 1}px;width:${Math.max(2, r[2] * z + 2)}px;height:${Math.max(2, r[3] * z + 2)}px` },
        }));
      }
    }
  }

  /**
   * Redraws all pages (after fonts or encodings change).
   * @returns {void}
   */
  invalidate() {
    for (const b of this.boxes.values()) {
      // a drawing on its way still shows the old fonts
      this.#cancel(b);
      b.scale = 0;
    }
    this.#renderVisible();
  }

  // ---------------------------------------------------------------- layout

  /**
   * Rows of page numbers to show; in sheet mode each row is one sheet (front and back side by
   * side) and carries the sheet for the labels.
   * @returns {number[][] & {sheet?: object}[]} Rows.
   */
  #rows() {
    if (this.sheetMode && this.sheets && this.sheets.some((s) => s.front && s.back)) {
      return this.sheets.map((s) => Object.assign([s.front, s.back].filter((n) => n), { sheet: s }));
    }
    return this.pages.map((p) => [p.number]);
  }

  /**
   * Computes the zoom for the fit modes.
   * @returns {void}
   */
  #computeZoom() {
    if (this.zoomMode === 'percent') {
      this.z = (this.percent / 100) * (CSS_DPI / this.deviceDpi);
      return;
    }
    const rows = this.#rows();
    const first = rows.find((r) => r.includes(this.current)) ?? rows[0];
    if (!first) return;
    const gap = 12;
    const widest = Math.max(...rows.slice(0, 50).map((r) => r.reduce((w, n) => w + (this.#page(n)?.widthDots ?? 4960), 0) + (r.length - 1) * gap * (this.deviceDpi / CSS_DPI)));
    const availW = Math.max(100, this.element.clientWidth - 40);
    const availH = Math.max(100, this.element.clientHeight - 40);
    const zw = availW / widest;
    if (this.zoomMode === 'fit-width') this.z = zw;
    else {
      const tallest = Math.max(...first.map((n) => this.#page(n)?.heightDots ?? 7016));
      this.z = Math.min(zw, availH / tallest);
    }
  }

  /**
   * Page info by number.
   * @param {number} n Page number.
   * @returns {object|undefined} Page info.
   */
  #page(n) {
    return this.pages[n - 1];
  }

  /**
   * Builds the page boxes for the current zoom.
   * @returns {void}
   */
  #layout() {
    this.#computeZoom();
    this.o.onZoomChange?.();
    for (const b of this.boxes.values()) {
      this.#cancel(b);
      this.observer.unobserve(b.box);
    }
    this.boxes.clear();
    this.element.replaceChildren();
    for (const row of this.#rows()) this.#appendRow(row);
    if (this.hl) this.highlight(this.hl.n, this.hl.bounds);
    this.#renderVisible();
  }

  /**
   * Adds one row of page boxes.
   * @param {number[]} row Page numbers.
   * @returns {void}
   */
  #appendRow(row) {
    const sheet = el('div', { className: 'sheet' });
    for (const n of row) {
      const p = this.#page(n);
      if (!p) continue;
      const box = el('div', {
        className: 'page',
        attrs: { style: `width:${p.widthDots * this.z}px;height:${p.heightDots * this.z}px`, 'data-page': String(n) },
      });
      box.append(el('span', { className: 'label', text: this.#label(n, row.sheet) }));
      if (this.grid) this.#addGrid(n, box);
      sheet.append(box);
      this.boxes.set(n, { box, canvas: null, scale: 0, pending: null, visible: false, sheet: row.sheet });
      this.observer.observe(box);
      this.#drawSearch(n);
    }
    this.element.append(sheet);
    // on the page, so that the labels can be measured
    for (const n of row) this.measure.draw(n);
  }

  /**
   * Writes the page labels again (after a language change).
   * @returns {void}
   */
  relabel() {
    for (const [n, b] of this.boxes) {
      const label = b.box.querySelector('.label');
      if (label) label.textContent = this.#label(n, b.sheet);
    }
    this.measure.relabel();
  }

  /**
   * The label under a page: in sheet mode with the sheet number and side, otherwise the page.
   * @param {number} n Page number.
   * @param {{number: number, front: number|null, back: number|null, duplex: number}} [sheet] Sheet.
   * @returns {string} Label.
   */
  #label(n, sheet) {
    if (!sheet) return t('page.label', { page: n });
    const p = { sheet: sheet.number, page: n };
    if (!sheet.duplex) return t('page.sheetSimplex', p);
    if (n === sheet.back) return t(sheet.front ? 'page.sheetBack' : 'page.sheetBackOnly', p);
    return t(sheet.back ? 'page.sheetFront' : 'page.sheetNoBack', p);
  }

  // ---------------------------------------------------------------- drawing

  /**
   * Tracks which boxes are near the view.
   * @param {IntersectionObserverEntry[]} entries Changes.
   * @returns {void}
   */
  #onIntersect(entries) {
    for (const e of entries) {
      const n = Number(e.target.dataset.page);
      const b = this.boxes.get(n);
      if (!b) continue;
      b.visible = e.isIntersecting;
      if (!b.visible) this.#cancel(b);
    }
    this.#renderVisible();
  }

  /**
   * Ends the drawing of a page that is on its way: it is not shown any more.
   * @param {object} b Box record.
   * @returns {void}
   */
  #cancel(b) {
    if (b.pending) this.client.cancel(b.pending.requestId).catch(() => {});
    b.pending = null;
  }

  /**
   * Requests drawings for the boxes near the view that are not drawn at the current zoom.
   * @returns {void}
   */
  #renderVisible() {
    const want = Math.min(1, this.z * (globalThis.devicePixelRatio || 1));
    for (const [n, b] of this.boxes) {
      if (!b.visible || b.pending || Math.abs(b.scale - want) < 1e-6) continue;
      this.#render(n, b, want);
    }
  }

  /**
   * Draws one page.
   * @param {number} n Page number.
   * @param {object} b Box record.
   * @param {number} scale Output pixels per device dot.
   * @returns {void}
   */
  #render(n, b, scale) {
    const req = this.client.request({ method: 'job.renderPage', args: [this.jobId, n, { scale }], priority: 'high' });
    b.pending = req;
    req.then((img) => {
      if (b.pending !== req) return;
      b.pending = null;
      b.scale = scale;
      const canvas = el('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext('2d').putImageData(new ImageData(img.pixels, img.width, img.height), 0, 0);
      b.canvas?.remove();
      b.canvas = canvas;
      b.box.prepend(canvas);
    }).catch(() => {
      if (b.pending === req) b.pending = null;
    });
  }

  // ---------------------------------------------------------------- current page and tracing

  /**
   * Finds the page at the top of the view.
   * @returns {void}
   */
  #onScroll() {
    if (this.scrollFrame) return;
    this.scrollFrame = requestAnimationFrame(() => {
      this.scrollFrame = 0;
      if (this.element.clientWidth === 0) return; // hidden: keep the current page
      const top = this.element.getBoundingClientRect().top + this.element.clientHeight * 0.3;
      let best = this.current;
      for (const [n, b] of this.boxes) {
        if (!b.visible) continue;
        const r = b.box.getBoundingClientRect();
        if (r.top <= top && r.bottom >= top) {
          best = n;
          break;
        }
      }
      this.#setCurrent(best);
    });
  }

  /**
   * Sets the current page and notifies.
   * @param {number} n Page number.
   * @returns {void}
   */
  #setCurrent(n) {
    if (n === this.current) return;
    this.current = n;
    this.o.onPageChange?.(n);
  }

  /**
   * In trace mode, asks the worker which mark is under the click.
   * @param {MouseEvent} e Click.
   * @returns {Promise<void>} Done.
   */
  async #onClick(e) {
    if (!this.pick) return;
    const box = e.target.closest('.page');
    if (!box) return;
    const n = Number(box.dataset.page);
    const r = box.getBoundingClientRect();
    const x = (e.clientX - r.left) / this.z;
    const y = (e.clientY - r.top) / this.z;
    const { jobId } = this;
    const hit = await this.client.request({ method: 'job.hitTest', args: [jobId, n, x, y], priority: 'high' });
    // another job, or trace mode is off
    if (jobId !== this.jobId || !this.pick) return;
    this.highlight(n, hit?.bounds ?? null);
    this.o.onPick?.(n, hit);
  }
}
