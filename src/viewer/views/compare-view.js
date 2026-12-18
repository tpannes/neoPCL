/**
 * Compare view: two open jobs page by page, side by side or laid over each other, with the
 * differences marked (lib/compare/page-compare.js). It replaces the pages, thumbnails and Details
 * panel while open, like the command inspector.
 *
 * Pages are paired by number. Every pair is compared once in the background at a fixed resolution
 * (COMPARE_DPI); the list on the left shows the result per page and the boxes drawn over the pages
 * come from it, so what is marked does not depend on the zoom. The pages on screen are drawn at
 * the zoom; the overlay shows what only the left job prints in red, what only the right one
 * prints in green and changed ink in orange.
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { toolButton } from '../icons.js';

/** Resolution of the background comparison (the library's COMPARE_DPI). */
const COMPARE_DPI = 100;
/** Device dots per inch of the drawn pages. */
const DEVICE_DPI = 600;
/** CSS pixels per inch. */
const CSS_DPI = 96;
/** Zoom steps in percent (100 % = actual size). */
const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400];
/** Space around and between the pages in CSS pixels. */
const GAP = 16;

/**
 * The compare screen.
 */
export class CompareView {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {{jobs: () => {jobId: number, name: string, pages: object[], summary: object|null}[]}} o
   *   The open jobs (records of the app shell).
   */
  constructor(client, o) {
    this.client = client;
    this.o = o;
    this.leftId = null;
    this.rightId = null;
    this.current = 1;
    this.mode = 'side';
    this.zoom = null; // null = fit width, else percent
    /** @type {Map<number, {changed: number, boxes: object[]}>} Background results per page. */
    this.results = new Map();
    /** Counts the comparisons started: an answer for an earlier pair or zoom is out of date. */
    this.gen = 0;
    this.drawGen = 0;
    this.#build();
  }

  /**
   * Builds the elements.
   * @returns {void}
   */
  #build() {
    const sideSelect = (key) => el('select', { className: 'select compare-job', attrs: { 'aria-label': t(key), 'data-i18n-attr': `aria-label:${key}` }, on: { change: () => this.#pickJobs() } });
    this.leftSelect = sideSelect('compare.left');
    this.rightSelect = sideSelect('compare.right');
    const swap = toolButton('swap', 'compare.swap', () => this.setJobs(this.rightId, this.leftId));
    const jobs = el('span', { className: 'group compare-jobs' },
      el('span', { className: 'compare-side left', i18n: 'compare.left' }), this.leftSelect, swap,
      el('span', { className: 'compare-side right', i18n: 'compare.right' }), this.rightSelect);
    this.sideBtn = toolButton('sheetSides', 'compare.sideBySide', () => this.setMode('side'));
    this.overlayBtn = toolButton('overlay', 'compare.overlay', () => this.setMode('overlay'));
    const modes = el('span', { className: 'segmented', attrs: { role: 'group' } }, this.sideBtn, this.overlayBtn);

    this.prevBtn = toolButton('previous', 'toolbar.prev', () => this.goTo(this.current - 1));
    this.nextBtn = toolButton('next', 'toolbar.next', () => this.goTo(this.current + 1));
    this.pageInput = el('input', { className: 'input page-input', attrs: { type: 'text', inputmode: 'numeric', 'aria-label': t('toolbar.pageNumber'), 'data-i18n-attr': 'aria-label:toolbar.pageNumber' },
      on: { change: () => this.goTo(Number(this.pageInput.value) || this.current) } });
    this.pageOf = el('span', { className: 'muted' });
    this.prevDiffBtn = toolButton('diffUp', 'compare.prevDiff', () => this.#stepDiff(-1));
    this.nextDiffBtn = toolButton('diffDown', 'compare.nextDiff', () => this.#stepDiff(1));
    const nav = el('span', { className: 'group' }, this.prevBtn, this.pageInput, this.pageOf, this.nextBtn, this.prevDiffBtn, this.nextDiffBtn);

    this.zoomSelect = el('select', { className: 'select zoom-select', attrs: { 'aria-label': t('toolbar.zoom'), 'data-i18n-attr': 'aria-label:toolbar.zoom' },
      on: { change: () => this.setZoom(this.zoomSelect.value === 'fit' ? null : Number(this.zoomSelect.value)) } });
    const zoomOut = toolButton('zoomOut', 'toolbar.zoomOut', () => this.#stepZoom(-1));
    const zoomIn = toolButton('zoomIn', 'toolbar.zoomIn', () => this.#stepZoom(1));
    const zoom = el('span', { className: 'group' }, zoomOut, this.zoomSelect, zoomIn);

    const swatch = (cls, key) => el('span', { className: 'compare-key' }, el('span', { className: `swatch ${cls}`, attrs: { 'aria-hidden': 'true' } }), el('span', { i18n: key }));
    this.legend = el('span', { className: 'compare-legend' }, swatch('only-left', 'compare.onlyLeft'), swatch('only-right', 'compare.onlyRight'), swatch('changed', 'compare.changedInk'));
    this.summary = el('span', { className: 'compare-summary muted', attrs: { role: 'status' } });
    this.bar = el('div', { className: 'pagebar compare-bar', attrs: { role: 'toolbar', 'aria-label': t('compare.title'), 'data-i18n-attr': 'aria-label:compare.title' } },
      jobs, modes, nav, zoom, this.legend, this.summary);

    this.list = el('div', { className: 'compare-list', attrs: { role: 'listbox', 'aria-label': t('compare.pages'), 'data-i18n-attr': 'aria-label:compare.pages' } });
    this.pages = el('div', { className: 'compare-pages' });
    this.pane = el('div', { className: 'compare-pane' }, this.pages);
    this.empty = el('div', { className: 'compare-empty', attrs: { hidden: '' } }, el('h2', { i18n: 'compare.title' }), el('p', { className: 'muted', i18n: 'compare.needTwo' }));
    this.body = el('div', { className: 'compare-body' }, this.list, this.pane);
    this.element = el('section', { className: 'compare', attrs: { hidden: '' } }, this.bar, this.body, this.empty);
    new ResizeObserver(() => {
      if (!this.element.hidden && this.zoom === null) this.#draw();
    }).observe(this.pane);
    this.#showMode();
    this.#fillZoom();
  }

  /**
   * Shows the view for the open jobs: the job on screen on the left, the next one on the right,
   * unless a pair was chosen before and both jobs are still open.
   * @param {number|null} currentId The job on screen.
   * @returns {void}
   */
  open(currentId) {
    const ids = this.#ids();
    if (ids.includes(this.leftId) && ids.includes(this.rightId) && this.leftId !== this.rightId) {
      this.#fillJobs();
      this.#fillList();
      this.#draw();
      this.#compareAll();
      return;
    }
    const left = ids.includes(currentId) ? currentId : ids[0] ?? null;
    const right = ids.find((id) => id !== left) ?? null;
    this.setJobs(left, right);
  }

  /**
   * The ids of the open jobs that can be compared (indexed, in a language neoPCL shows).
   * @returns {number[]} Job ids.
   */
  #ids() {
    return this.o.jobs().filter((j) => j.summary && j.summary.state !== 'rejected').map((j) => j.jobId);
  }

  /**
   * A job was opened or finished indexing: offers it in the lists, and compares as soon as two
   * jobs are there.
   * @returns {void}
   */
  jobsChanged() {
    if (this.element.hidden) return;
    if (this.leftId === null || this.rightId === null) this.open(this.leftId);
    else this.#fillJobs();
  }

  /**
   * Compares two jobs.
   * @param {number|null} leftId Left job.
   * @param {number|null} rightId Right job.
   * @returns {void}
   */
  setJobs(leftId, rightId) {
    this.leftId = leftId;
    this.rightId = rightId;
    this.current = 1;
    this.#fillJobs();
    this.invalidate();
    this.pane.scrollTop = 0;
  }

  /**
   * Takes the jobs chosen in the lists; choosing the job of the other side swaps the two.
   * @returns {void}
   */
  #pickJobs() {
    let left = Number(this.leftSelect.value);
    let right = Number(this.rightSelect.value);
    if (left === right) {
      if (left === this.leftId) left = this.rightId;
      else right = this.leftId;
    }
    this.setJobs(left, right);
  }

  /**
   * Fills the job lists and shows the hint when fewer than two jobs are open.
   * @returns {void}
   */
  #fillJobs() {
    const jobs = this.o.jobs().filter((j) => this.#ids().includes(j.jobId));
    for (const [select, id] of [[this.leftSelect, this.leftId], [this.rightSelect, this.rightId]]) {
      select.replaceChildren(...jobs.map((j) => el('option', { attrs: { value: String(j.jobId) }, text: j.name })));
      if (id !== null) select.value = String(id);
    }
    const ready = this.leftId !== null && this.rightId !== null;
    this.empty.hidden = ready;
    this.body.hidden = !ready;
    this.bar.hidden = !ready;
  }

  /**
   * Number of pages of a job.
   * @param {number|null} id Job id.
   * @returns {number} Pages.
   */
  #pageCount(id) {
    return this.o.jobs().find((j) => j.jobId === id)?.pages.length ?? 0;
  }

  /**
   * Page entry of a job.
   * @param {number|null} id Job id.
   * @param {number} n Page number.
   * @returns {object|undefined} Page entry.
   */
  #page(id, n) {
    return this.o.jobs().find((j) => j.jobId === id)?.pages[n - 1];
  }

  /**
   * Pages to compare: the longer job's count.
   * @returns {number} Pages.
   */
  #count() {
    return Math.max(this.#pageCount(this.leftId), this.#pageCount(this.rightId));
  }

  /**
   * State of a page pair.
   * @param {number} n Page number.
   * @returns {'pending'|'same'|'changed'|'onlyLeft'|'onlyRight'} State.
   */
  #state(n) {
    if (n > this.#pageCount(this.rightId)) return 'onlyLeft';
    if (n > this.#pageCount(this.leftId)) return 'onlyRight';
    const r = this.results.get(n);
    if (!r) return 'pending';
    return r.changed ? 'changed' : 'same';
  }

  /**
   * Forgets all comparisons and starts again (other jobs, user fonts, hidden test print).
   * @returns {void}
   */
  invalidate() {
    this.results.clear();
    this.gen++;
    this.#fillList();
    this.#draw();
    if (!this.element.hidden) this.#compareAll();
  }

  /**
   * Builds the page list.
   * @returns {void}
   */
  #fillList() {
    const count = this.#count();
    this.items = [];
    for (let n = 1; n <= count; n++) {
      const label = el('span', { className: 'compare-state' });
      const item = el('button', { className: 'compare-item', attrs: { type: 'button', role: 'option' }, on: { click: () => this.goTo(n) } },
        el('span', { text: t('compare.page', { page: n }) }), label);
      this.items.push({ item, label });
    }
    this.list.replaceChildren(...this.items.map((x) => x.item));
    for (let n = 1; n <= count; n++) this.#showState(n);
    this.#showCurrent();
    this.#showSummary();
  }

  /**
   * Shows the state of a page in the list.
   * @param {number} n Page number.
   * @returns {void}
   */
  #showState(n) {
    const x = this.items?.[n - 1];
    if (!x) return;
    const state = this.#state(n);
    x.item.dataset.state = state;
    x.label.textContent = t(`compare.state.${state}`);
  }

  /**
   * Compares every page pair in the background, the page on screen first.
   * @returns {Promise<void>} Done when all pages are compared or the pair changed.
   */
  async #compareAll() {
    const gen = this.gen;
    // one run per pair at a time
    if (this.running === gen) return;
    this.running = gen;
    try {
      await this.#compareRun(gen);
    } finally {
      if (this.running === gen) this.running = null;
    }
  }

  /**
   * Compares the pages not compared yet, the page on screen first.
   * @param {number} gen Number of the comparison.
   * @returns {Promise<void>} Done when all pages are compared, the pair changed or the view closed.
   */
  async #compareRun(gen) {
    const count = this.#count();
    const order = [this.current, ...Array.from({ length: count }, (_, i) => i + 1).filter((n) => n !== this.current)];
    for (const n of order) {
      if (gen !== this.gen || this.element.hidden) return;
      if (this.results.has(n) || this.#state(n) !== 'pending') continue;
      let r;
      try {
        r = await this.client.request({ method: 'compare.pages', args: [this.leftId, n, this.rightId, n, { dpi: COMPARE_DPI }], priority: 'low' });
      } catch {
        r = null;
      }
      if (gen !== this.gen) return;
      this.results.set(n, r ? { changed: r.changed, boxes: r.boxes } : { changed: 1, boxes: [] });
      this.#showState(n);
      this.#showSummary();
      if (n === this.current) this.#drawBoxes();
    }
  }

  /**
   * Shows how many pages differ, or how far the comparison is.
   * @returns {void}
   */
  #showSummary() {
    const count = this.#count();
    let done = 0;
    let differ = 0;
    for (let n = 1; n <= count; n++) {
      const s = this.#state(n);
      if (s !== 'pending') done++;
      if (s !== 'same' && s !== 'pending') differ++;
    }
    this.summary.textContent = done < count ? t('compare.checking', { done, count }) : differ ? t('compare.differ', { differ, count }) : t('compare.allSame', { count });
    this.prevDiffBtn.disabled = !this.#findDiff(-1);
    this.nextDiffBtn.disabled = !this.#findDiff(1);
  }

  /**
   * The next page with a difference in a direction.
   * @param {1|-1} dir Direction.
   * @returns {number} Page number, or 0 if there is none.
   */
  #findDiff(dir) {
    const count = this.#count();
    for (let n = this.current + dir; n >= 1 && n <= count; n += dir) {
      const s = this.#state(n);
      if (s === 'changed' || s === 'onlyLeft' || s === 'onlyRight') return n;
    }
    return 0;
  }

  /**
   * Goes to the previous or next page with a difference.
   * @param {1|-1} dir Direction.
   * @returns {void}
   */
  #stepDiff(dir) {
    const n = this.#findDiff(dir);
    if (n) this.goTo(n, true);
  }

  /**
   * Shows a page pair.
   * @param {number} n Page number.
   * @param {boolean} [toChange] Scroll to the first difference.
   * @returns {void}
   */
  goTo(n, toChange = false) {
    const count = this.#count();
    if (!count) return;
    this.current = Math.max(1, Math.min(count, Math.round(n)));
    this.pane.scrollTop = 0;
    this.scrollToChange = toChange;
    this.#showCurrent();
    this.#showSummary();
    this.#draw();
  }

  /**
   * Shows the page number and marks the page in the list.
   * @returns {void}
   */
  #showCurrent() {
    const count = this.#count();
    this.pageInput.value = String(this.current);
    this.pageOf.textContent = t('toolbar.pageOf', { count });
    this.prevBtn.disabled = this.current <= 1;
    this.nextBtn.disabled = this.current >= count;
    for (const [i, x] of (this.items ?? []).entries()) x.item.setAttribute('aria-selected', String(i + 1 === this.current));
    this.items?.[this.current - 1]?.item.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Side by side or laid over each other.
   * @param {'side'|'overlay'} mode Mode.
   * @returns {void}
   */
  setMode(mode) {
    this.mode = mode;
    this.#showMode();
    this.#draw();
  }

  /**
   * Shows the mode on its buttons and the legend for the overlay.
   * @returns {void}
   */
  #showMode() {
    this.sideBtn.setAttribute('aria-pressed', String(this.mode === 'side'));
    this.overlayBtn.setAttribute('aria-pressed', String(this.mode === 'overlay'));
    this.legend.hidden = this.mode !== 'overlay';
  }

  /**
   * Fills the zoom list.
   * @returns {void}
   */
  #fillZoom() {
    this.zoomSelect.replaceChildren(
      el('option', { attrs: { value: 'fit' }, i18n: 'toolbar.fitWidth' }),
      ...ZOOM_STEPS.map((z) => el('option', { attrs: { value: String(z) }, text: `${z} %` })),
    );
    this.zoomSelect.value = this.zoom === null ? 'fit' : String(this.zoom);
  }

  /**
   * Sets the zoom.
   * @param {number|null} zoom Percent, or null to fit the width.
   * @returns {void}
   */
  setZoom(zoom) {
    this.zoom = zoom;
    this.zoomSelect.value = zoom === null ? 'fit' : String(zoom);
    this.#draw();
  }

  /**
   * One zoom step smaller or larger.
   * @param {1|-1} dir Direction.
   * @returns {void}
   */
  #stepZoom(dir) {
    const now = this.zoom ?? Math.round((this.cssPerDot ?? CSS_DPI / DEVICE_DPI) * DEVICE_DPI / CSS_DPI * 100);
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > now) : ZOOM_STEPS.findLast((z) => z < now);
    if (next) this.setZoom(next);
  }

  /**
   * Size of the frame both pages are laid on, in device dots.
   * @returns {{w: number, h: number}} Size.
   */
  #frame() {
    const a = this.#page(this.leftId, this.current);
    const b = this.#page(this.rightId, this.current);
    return { w: Math.max(a?.widthDots ?? 0, b?.widthDots ?? 0, 1), h: Math.max(a?.heightDots ?? 0, b?.heightDots ?? 0, 1) };
  }

  /**
   * Draws the page pair on screen.
   * @returns {void}
   */
  #draw() {
    if (this.element.hidden || this.leftId === null || this.rightId === null || !this.#count()) {
      this.pages.replaceChildren();
      return;
    }
    const gen = ++this.drawGen;
    const frame = this.#frame();
    const columns = this.mode === 'side' ? 2 : 1;
    const avail = Math.max(100, (this.pane.clientWidth - GAP * (columns + 1)) / columns);
    this.cssPerDot = this.zoom === null ? avail / frame.w : (this.zoom / 100) * (CSS_DPI / DEVICE_DPI);
    const cssW = Math.round(frame.w * this.cssPerDot);
    const cssH = Math.round(frame.h * this.cssPerDot);
    const scale = Math.min(1, this.cssPerDot * (devicePixelRatio || 1));
    const box = (side) => {
      const canvas = el('canvas', { className: 'compare-canvas' });
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      const label = side === 'overlay' ? t('compare.overlay') : `${t(`compare.${side}`)}: ${this.o.jobs().find((j) => j.jobId === (side === 'left' ? this.leftId : this.rightId))?.name ?? ''}`;
      return { side, canvas, element: el('figure', { className: `compare-page ${side}` }, el('figcaption', { className: 'muted', text: label }), canvas) };
    };
    this.boxes = this.mode === 'side' ? [box('left'), box('right')] : [box('overlay')];
    this.pages.replaceChildren(...this.boxes.map((b) => b.element));
    this.pages.classList.toggle('overlay', this.mode === 'overlay');
    const req = this.client.request({ method: 'compare.pages', args: [this.leftId, this.current, this.rightId, this.current, { scale, images: true }], priority: 'high' });
    req.then((r) => {
      if (gen !== this.drawGen) return;
      this.drawn = r;
      for (const b of this.boxes) {
        b.canvas.width = r.width;
        b.canvas.height = r.height;
        const ctx = b.canvas.getContext('2d');
        const img = b.side === 'overlay' ? r.overlay : r[b.side];
        // the frame beyond the page (a smaller page, or no page at all) is gray
        ctx.fillStyle = '#d9d6de';
        ctx.fillRect(0, 0, r.width, r.height);
        if (img) ctx.putImageData(new ImageData(img.pixels, img.width, img.height), 0, 0);
        b.image = ctx.getImageData(0, 0, r.width, r.height);
      }
      this.#drawBoxes();
    }).catch(() => {});
  }

  /**
   * Marks the changed areas (from the background comparison) over the pages on screen.
   * @returns {void}
   */
  #drawBoxes() {
    const r = this.results.get(this.current);
    if (!this.boxes || !this.drawn) return;
    for (const b of this.boxes) {
      if (!b.image) continue;
      const ctx = b.canvas.getContext('2d');
      ctx.putImageData(b.image, 0, 0);
      if (!r) continue;
      const w = b.canvas.width;
      const h = b.canvas.height;
      const pad = Math.max(2, Math.round(w / 300));
      ctx.lineWidth = Math.max(1.5, w / 600);
      ctx.strokeStyle = 'rgba(214, 40, 120, 0.9)';
      ctx.fillStyle = b.side === 'overlay' ? 'rgba(214, 40, 120, 0.04)' : 'rgba(214, 40, 120, 0.1)';
      for (const x of r.boxes) {
        const rx = x.x * w - pad;
        const ry = x.y * h - pad;
        const rw = x.w * w + 2 * pad;
        const rh = x.h * h + 2 * pad;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
    }
    if (this.scrollToChange && r?.boxes.length) {
      this.scrollToChange = false;
      // only when the first change lies below what is in view
      const canvas = this.boxes[0].canvas;
      const top = canvas.offsetTop + r.boxes[0].y * canvas.getBoundingClientRect().height;
      if (top > this.pane.scrollTop + this.pane.clientHeight - 40) this.pane.scrollTop = Math.max(0, top - 60);
    }
  }

  /**
   * Shows or hides the view.
   * @param {boolean} show True to show it.
   * @param {number|null} currentId The job on screen.
   * @returns {void}
   */
  show(show, currentId) {
    this.element.hidden = !show;
    if (show) this.open(currentId);
    else this.pages.replaceChildren();
  }

  /**
   * Writes the texts made here again after a language change.
   * @returns {void}
   */
  relabel() {
    this.#fillZoom();
    if (this.element.hidden) return;
    for (const [i, x] of (this.items ?? []).entries()) {
      x.item.firstChild.textContent = t('compare.page', { page: i + 1 });
      this.#showState(i + 1);
    }
    this.#showCurrent();
    this.#showSummary();
    this.#draw();
  }
}
