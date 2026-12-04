/**
 * Thumbnails: a small image of every page, drawn on the worker's low lane when it scrolls into
 * view; clicking one shows that page (FR-021).
 *
 * As in neoAFP, the header switches between one thumbnail per page (simplex icon) and one per
 * sheet with front and back side by side (duplex icon), independently of the page view; the
 * choice is remembered (preference `thumbMode`). A sheet thumbnail goes to the sheet's first
 * page, and the sheet that holds the current page is marked. Jobs without duplex sheets show
 * one thumbnail per page in both modes.
 *
 * Unlike neoAFP there are no zoom buttons: the grip at the panel's right edge changes the panel
 * width steplessly and the thumbnails follow it; once the drag ends they are drawn again at the
 * new size. The width is remembered (preference `thumbWidth`).
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { toolButton } from '../icons.js';

/** Panel width limits in CSS pixels. */
export const THUMB_WIDTH = Object.freeze({ min: 96, max: 480, initial: 168 });
/** Horizontal space in the panel besides the thumbnail images (padding, border). */
const CHROME = 32;
/** Gap between front and back in a sheet thumbnail. */
const SIDE_GAP = 4;

/**
 * The thumbnail column.
 */
export class ThumbnailStrip {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {(n: number) => void} onSelect Called with the page number clicked.
   * @param {HTMLElement} collapseButton Button in the header that hides the panel.
   */
  constructor(client, onSelect, collapseButton) {
    this.client = client;
    this.onSelect = onSelect;
    this.mode = loadPrefs().thumbMode;
    this.pages = [];
    this.sheets = null;
    this.current = 1;
    this.list = el('nav', { className: 'thumbs', attrs: { 'aria-label': t('details.pages'), 'data-i18n-attr': 'aria-label:details.pages' } });
    this.pagesBtn = toolButton('page', 'thumbs.modePages', () => this.#setMode('pages'));
    this.sheetsBtn = toolButton('sheetSides', 'thumbs.modeSheets', () => this.#setMode('sheets'));
    const modes = el('span', { className: 'segmented', attrs: { role: 'group', 'aria-label': t('thumbs.mode'), 'data-i18n-attr': 'aria-label:thumbs.mode' } }, this.pagesBtn, this.sheetsBtn);
    const header = el('div', { className: 'panel-header' }, modes, el('span', { className: 'spacer' }), collapseButton);
    this.grip = el('div', {
      className: 'thumb-resizer',
      title: 'thumbs.resize',
      attrs: { role: 'separator', 'aria-orientation': 'vertical', tabindex: '0', 'aria-valuemin': String(THUMB_WIDTH.min), 'aria-valuemax': String(THUMB_WIDTH.max) },
    });
    this.element = el('aside', { className: 'thumbs-panel' }, header, this.list, this.grip);
    /** @type {Map<number, {canvas: HTMLCanvasElement, page: object, scale: number, drawn: boolean, item: HTMLElement}>} */
    this.cells = new Map();
    /** @type {HTMLElement[]} */
    this.rows = [];
    this.visible = new Set();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) {
        for (const n of e.target.dataset.pages.split(',').map(Number)) {
          if (e.isIntersecting) {
            this.visible.add(n);
            this.#draw(n);
          } else this.visible.delete(n);
        }
      }
    }, { root: this.list, rootMargin: '200px 0px' });
    this.#showMode();
    this.#setWidth(loadPrefs().thumbWidth);
    this.#enableResize();
  }

  /**
   * Shows the thumbnails of a job.
   * @param {number} jobId Job id.
   * @param {object[]} pages Page infos.
   * @returns {void}
   */
  setJob(jobId, pages) {
    this.jobId = jobId;
    this.pages = [...pages];
    this.sheets = null;
    this.current = 1;
    this.#fill();
  }

  /**
   * Adds the thumbnail of a page (while the job is indexed: one row per page until the sheets
   * are known).
   * @param {object} p Page info.
   * @returns {void}
   */
  add(p) {
    this.pages.push(p);
    if (!this.#sheetRows()) this.#appendRow([p.number]);
  }

  /**
   * Sets the sheets once indexing is complete; in sheet mode the list is built again.
   * @param {{number: number, front: number|null, back: number|null, duplex: number}[]} sheets Sheets.
   * @returns {void}
   */
  setSheets(sheets) {
    this.sheets = sheets;
    if (this.mode === 'sheets') this.#fill();
  }

  /**
   * Marks the thumbnail of the current page (in sheet mode the sheet that holds it).
   * @param {number} n Page number.
   * @returns {void}
   */
  setActive(n) {
    this.current = n;
    const cur = this.cells.get(n)?.item;
    for (const row of this.rows) row.classList.toggle('active', row === cur);
    if (cur) {
      const r = cur.getBoundingClientRect();
      const box = this.list.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) cur.scrollIntoView({ block: 'nearest' });
    }
  }

  /**
   * Redraws all thumbnails.
   * @returns {void}
   */
  invalidate() {
    for (const v of this.cells.values()) v.drawn = false;
  }

  // ---------------------------------------------------------------- mode and rows

  /**
   * Switches between one thumbnail per page and one per sheet.
   * @param {'pages'|'sheets'} mode Mode.
   * @returns {void}
   */
  #setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    savePrefs({ thumbMode: mode });
    this.#showMode();
    this.#fill();
  }

  /** Shows the pressed mode button. */
  #showMode() {
    this.pagesBtn.setAttribute('aria-pressed', String(this.mode === 'pages'));
    this.sheetsBtn.setAttribute('aria-pressed', String(this.mode === 'sheets'));
  }

  /**
   * The sheets to show as rows: in sheet mode when the job has duplex sheets, else null.
   * @returns {object[]|null} Sheets.
   */
  #sheetRows() {
    return this.mode === 'sheets' && this.sheets?.some((s) => s.front && s.back) ? this.sheets : null;
  }

  /**
   * Builds the list for the current mode.
   * @returns {void}
   */
  #fill() {
    this.observer.disconnect();
    this.cells.clear();
    this.rows = [];
    this.visible.clear();
    this.list.replaceChildren();
    const sheets = this.#sheetRows();
    this.list.classList.toggle('sheet-mode', Boolean(sheets));
    if (sheets) for (const s of sheets) this.#appendRow([s.front, s.back], s);
    else for (const p of this.pages) this.#appendRow([p.number]);
    this.setActive(this.current);
  }

  /**
   * Adds one row: a page, or a sheet with front and back (an empty back is shown as a dashed
   * placeholder on a duplex sheet).
   * @param {(number|null)[]} numbers Page numbers (sheet: front, back).
   * @param {{number: number, front: number|null, back: number|null, duplex: number}} [sheet] Sheet.
   * @returns {void}
   */
  #appendRow(numbers, sheet) {
    const present = numbers.filter((n) => n);
    if (!present.length) return;
    const sides = el('span', { className: 'sides' });
    const item = el('button', {
      className: 'thumb',
      attrs: { 'data-pages': present.join(','), type: 'button' },
      on: { click: () => this.onSelect(present[0]) },
    }, sides);
    for (const n of sheet ? numbers : present) {
      const p = n ? this.pages[n - 1] : null;
      if (!p) {
        if (sheet?.duplex) sides.append(el('span', { className: 'blank-side' }));
        continue;
      }
      const scale = this.#scale(p);
      const canvas = el('canvas', { attrs: { width: String(Math.max(1, Math.round(p.widthDots * scale))), height: String(Math.max(1, Math.round(p.heightDots * scale))) } });
      sides.append(canvas);
      this.cells.set(n, { canvas, page: p, scale, drawn: false, item });
    }
    const first = present[0];
    const last = present[present.length - 1];
    item.append(el('span', { className: 'caption', text: sheet ? t('thumbs.sheetLabel', { sheet: sheet.number, pages: first === last ? first : `${first}–${last}` }) : String(first) }));
    this.rows.push(item);
    this.list.append(item);
    this.observer.observe(item);
    if (present.includes(this.current)) item.classList.add('active');
  }

  // ---------------------------------------------------------------- width

  /**
   * Sets the panel width (the thumbnails scale with it in CSS).
   * @param {number} w Width in CSS pixels.
   * @returns {void}
   */
  #setWidth(w) {
    this.width = Math.round(Math.min(THUMB_WIDTH.max, Math.max(THUMB_WIDTH.min, w || THUMB_WIDTH.initial)));
    this.element.style.setProperty('--thumb-panel-width', `${this.width}px`);
    this.grip.setAttribute('aria-valuenow', String(this.width));
  }

  /**
   * Dragging the grip (or the arrow keys on it) changes the width; at the end the thumbnails are
   * drawn again at the new size and the width is stored.
   * @returns {void}
   */
  #enableResize() {
    const done = () => {
      this.element.classList.remove('resizing');
      savePrefs({ thumbWidth: this.width });
      this.#redrawAtNewSize();
    };
    this.grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = this.width;
      this.grip.setPointerCapture?.(e.pointerId);
      this.element.classList.add('resizing');
      const move = (ev) => this.#setWidth(startW + ev.clientX - startX);
      const up = () => {
        this.grip.removeEventListener('pointermove', move);
        this.grip.removeEventListener('pointerup', up);
        this.grip.removeEventListener('pointercancel', up);
        done();
      };
      this.grip.addEventListener('pointermove', move);
      this.grip.addEventListener('pointerup', up);
      this.grip.addEventListener('pointercancel', up);
    });
    this.grip.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -16, ArrowRight: 16, Home: -Infinity, End: Infinity }[e.key];
      if (step === undefined) return;
      e.preventDefault();
      this.#setWidth(Number.isFinite(step) ? this.width + step : step < 0 ? THUMB_WIDTH.min : THUMB_WIDTH.max);
      clearTimeout(this.keyTimer);
      this.keyTimer = setTimeout(done, 300);
    });
  }

  /**
   * Output pixels per device dot for a page so that its thumbnail fills its place: the panel
   * width, or half of it per side in sheet mode.
   * @param {{widthDots: number}} p Page info.
   * @returns {number} Scale.
   */
  #scale(p) {
    let css = Math.max(40, this.width - CHROME);
    if (this.#sheetRows()) css = (css - SIDE_GAP) / 2;
    return Math.min(0.5, (css * (globalThis.devicePixelRatio || 1)) / p.widthDots);
  }

  /**
   * After a width change: draws the visible thumbnails again at the new size, the others when
   * they come into view.
   * @returns {void}
   */
  #redrawAtNewSize() {
    for (const [n, v] of this.cells) {
      if (Math.abs(v.scale - this.#scale(v.page)) / v.scale < 0.05) continue;
      v.drawn = false;
      if (this.visible.has(n)) this.#draw(n);
    }
  }

  // ---------------------------------------------------------------- drawing

  /**
   * Draws one page thumbnail.
   * @param {number} n Page number.
   * @returns {Promise<void>} Done.
   */
  async #draw(n) {
    const v = this.cells.get(n);
    if (!v || v.drawn) return;
    v.drawn = true;
    const scale = this.#scale(v.page);
    try {
      const img = await this.client.request({ method: 'job.renderPage', args: [this.jobId, n, { scale }], priority: 'low' });
      if (this.cells.get(n) !== v) return; // the list was built again meanwhile
      v.scale = scale;
      v.canvas.width = img.width;
      v.canvas.height = img.height;
      v.canvas.getContext('2d').putImageData(new ImageData(img.pixels, img.width, img.height), 0, 0);
    } catch {
      v.drawn = false;
    }
  }
}
