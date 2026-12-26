/**
 * Compare view: two open jobs page by page, side by side or laid over each other, with the
 * differences marked (lib/compare/page-compare.js). It replaces the pages, thumbnails and Details
 * panel while open, like the command inspector.
 *
 * Pages are paired by their content (lib/compare/page-match.js), so a page added to one job does
 * not make all later pages differ; `current` is the position in the list of pairs. Every pair is compared once in the background at a fixed resolution
 * (COMPARE_DPI); the list on the left shows the result per page and the boxes drawn over the pages
 * come from it, so what is marked does not depend on the zoom. The pages on screen are drawn at
 * the zoom; the overlay shows what only the left job prints in red, what only the right one
 * prints in green and changed ink in orange.
 *
 * Two bases: by image (every pixel counts) or by text (the words of the pages and their settings;
 * a line moved by some millimetres is no change). Areas can be left out of the comparison on all
 * pages (a print date, a page counter): drawn with the mouse over a page. The panel on the right
 * lists what differs on the page on screen (settings, removed and added words) and the facts of
 * the two jobs side by side; it can be folded away to a rail.
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { toolButton, panelRail } from '../icons.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { languageName } from '../components/details-panel.js';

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
/** Text changes listed per page at most. */
const MAX_LISTED = 200;
/** Text keys naming the facts of the comparison. */
const FACT_KEYS = {
  pages: 'details.pages', sheets: 'details.sheets', copies: 'details.copies', language: 'details.language',
  duplex: 'details.duplex', resolution: 'details.resolution', paper: 'details.paper', mediaSource: 'details.source',
  orientation: 'details.orientation', jobName: 'compare.fact.jobName', softFonts: 'details.fonts',
  printerFonts: 'compare.fact.printerFonts', macros: 'details.macros', side: 'compare.fact.side',
  mediaType: 'details.mediaType', mediaDestination: 'compare.fact.mediaDestination',
};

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
    const prefs = loadPrefs();
    this.basis = prefs.compareBasis;
    /** @type {{x: number, y: number, w: number, h: number}[]} Areas left out (fractions of the frame). */
    this.ignore = prefs.compareIgnore;
    /** @type {{left: number, right: number}[]} Page pairs; 0: the page is only in the other job. */
    this.pairs = [];
    /** Whether the pairs come from the content; until then they are paired by number. */
    this.matched = false;
    /** Pages read for matching. */
    this.pagesRead = 0;
    this.picking = false;
    /** @type {object[]|null} Facts of the two jobs (compare.jobs). */
    this.jobFacts = null;
    /** Index of the text change marked on the pages, or -1. */
    this.focus = -1;
    /**
     * Background results per pair; failed: the pages could not be compared.
     * @type {Map<number, {changed: number, boxes: object[], text: object[], facts: object[], failed?: boolean}>}
     */
    this.results = new Map();
    /** Counts the comparisons started: an answer for an earlier pair or zoom is out of date. */
    this.gen = 0;
    this.drawGen = 0;
    /** Whether the pages on screen are drawn. */
    this.drawn = false;
    /** @type {(Promise<object> & {requestId: number})|null} The drawing under way. */
    this.drawReq = null;
    /** @type {(() => void)|null} Ends drawing an area without keeping it. */
    this.endPick = null;
    this.#build();
  }

  /**
   * Builds the elements.
   * @returns {void}
   */
  #build() {
    const sideSelect = (key) => el('select', { className: 'select compare-job', attrs: { 'aria-label': t(key), 'data-i18n-attr': `aria-label:${key}` }, on: { change: () => this.#pickJobs() } });
    this.leftSelect = sideSelect('compare.left');
    this.leftSelect.classList.add('left');
    this.rightSelect = sideSelect('compare.right');
    this.rightSelect.classList.add('right');
    const swap = toolButton('swap', 'compare.swap', () => this.setJobs(this.rightId, this.leftId));
    const jobs = el('span', { className: 'group compare-jobs' },
      el('span', { className: 'compare-side left', i18n: 'compare.left' }), this.leftSelect, swap,
      el('span', { className: 'compare-side right', i18n: 'compare.right' }), this.rightSelect);
    // left out when the toolbar is narrow (base.css): the page list and the zoom list do the same
    const optional = (b) => {
      b.classList.add('optional');
      return b;
    };
    this.sideBtn = toolButton('sheetSides', 'compare.sideBySide', () => this.setMode('side'));
    this.overlayBtn = toolButton('overlay', 'compare.overlay', () => this.setMode('overlay'));
    const modes = el('span', { className: 'segmented', attrs: { role: 'group' } }, this.sideBtn, this.overlayBtn);
    this.pixelsBtn = toolButton('page', 'compare.basisPixels', () => this.setBasis('pixels'));
    this.textBtn = toolButton('textCompare', 'compare.basisText', () => this.setBasis('text'));
    const bases = el('span', { className: 'segmented', attrs: { role: 'group' } }, this.pixelsBtn, this.textBtn);
    this.pickBtn = toolButton('ignoreArea', 'compare.ignoreAdd', () => this.#setPicking(!this.picking));

    this.prevBtn = optional(toolButton('previous', 'toolbar.prev', () => this.goTo(this.current - 1)));
    this.nextBtn = optional(toolButton('next', 'toolbar.next', () => this.goTo(this.current + 1)));
    this.pageInput = el('input', { className: 'input page-input', attrs: { type: 'text', inputmode: 'numeric', 'aria-label': t('toolbar.pageNumber'), 'data-i18n-attr': 'aria-label:toolbar.pageNumber' },
      on: { change: () => this.#goToPage(Number(this.pageInput.value)) } });
    this.pageOf = el('span', { className: 'muted' });
    this.prevDiffBtn = toolButton('diffUp', 'compare.prevDiff', () => this.#stepDiff(-1));
    this.nextDiffBtn = toolButton('diffDown', 'compare.nextDiff', () => this.#stepDiff(1));
    const nav = el('span', { className: 'group' }, this.prevBtn, this.pageInput, this.pageOf, this.nextBtn, this.prevDiffBtn, this.nextDiffBtn);

    this.zoomSelect = el('select', { className: 'select zoom-select', attrs: { 'aria-label': t('toolbar.zoom'), 'data-i18n-attr': 'aria-label:toolbar.zoom' },
      on: { change: () => this.setZoom(this.zoomSelect.value === 'fit' ? null : Number(this.zoomSelect.value)) } });
    const zoomOut = optional(toolButton('zoomOut', 'toolbar.zoomOut', () => this.#stepZoom(-1)));
    const zoomIn = optional(toolButton('zoomIn', 'toolbar.zoomIn', () => this.#stepZoom(1)));
    const zoom = el('span', { className: 'group' }, zoomOut, this.zoomSelect, zoomIn);

    const swatch = (cls, key) => el('span', { className: 'compare-key' }, el('span', { className: `swatch ${cls}`, attrs: { 'aria-hidden': 'true' } }), el('span', { i18n: key }));
    this.legend = el('span', { className: 'compare-legend' }, swatch('only-left', 'compare.onlyLeft'), swatch('only-right', 'compare.onlyRight'), swatch('changed', 'compare.changedInk'));
    this.summary = el('span', { className: 'compare-summary muted', attrs: { role: 'status' } });
    this.bar = el('div', { className: 'pagebar compare-bar', attrs: { role: 'toolbar', 'aria-label': t('compare.title'), 'data-i18n-attr': 'aria-label:compare.title' } },
      jobs, modes, bases, this.pickBtn, nav, zoom);

    this.list = el('div', { className: 'compare-list', attrs: { role: 'listbox', 'aria-label': t('compare.pages'), 'data-i18n-attr': 'aria-label:compare.pages' } });
    this.pages = el('div', { className: 'compare-pages' });
    this.pane = el('div', { className: 'compare-pane' }, this.legend, this.pages);
    this.empty = el('div', { className: 'compare-empty', attrs: { hidden: '' } }, el('h2', { i18n: 'compare.title' }), el('p', { className: 'muted', i18n: 'compare.needTwo' }));
    this.hideBtn = toolButton('collapseRight', 'compare.hideChanges', () => this.showChanges(false));
    this.changes = el('div', { className: 'compare-changes' });
    this.changesPanel = el('aside', { className: 'compare-changes-panel', attrs: { 'aria-label': t('compare.changesTitle'), 'data-i18n-attr': 'aria-label:compare.changesTitle' } },
      el('div', { className: 'panel-header' }, el('h2', { i18n: 'compare.changesTitle' }), el('span', { className: 'spacer' }), this.hideBtn), this.changes);
    this.changesRail = panelRail('right', 'compare.showChanges', () => this.showChanges(true));
    this.body = el('div', { className: 'compare-body' }, el('div', { className: 'compare-side-list' }, this.summary, this.list), this.pane, this.changesPanel, this.changesRail);
    this.element = el('section', { className: 'compare', attrs: { hidden: '' } }, this.bar, this.body, this.empty);
    // fitted to the width, the pages follow the pane: once per frame, and only if its width changed
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!this.element.hidden && this.zoom === null && this.pane.clientWidth !== this.paneWidth) this.#draw();
      });
    }).observe(this.pane);
    this.pages.addEventListener('pointerdown', (e) => this.#pickStart(e));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.picking) this.#setPicking(false);
    });
    this.#showMode();
    this.#fillZoom();
    this.#updateChangesPanel(loadPrefs().compareChanges);
  }

  /**
   * Shows the panel with the differences or the rail in its place.
   * @param {boolean} show True to show the panel.
   * @returns {void}
   */
  #updateChangesPanel(show) {
    this.changesPanel.hidden = !show;
    this.changesRail.hidden = show;
  }

  /**
   * Shows or hides the panel with the differences and remembers the choice.
   * @param {boolean} show True to show it.
   * @returns {void}
   */
  showChanges(show) {
    savePrefs({ compareChanges: show });
    this.#updateChangesPanel(show);
    if (!show) this.changesRail.classList.add('pulse');
    (show ? this.hideBtn : this.changesRail).focus();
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
      this.#fillChanges();
      this.#compareAll();
      this.#compareJobs();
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
    this.pairs = [];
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
      // the whole name when the list is too narrow for it
      select.title = jobs.find((j) => j.jobId === id)?.name ?? '';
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
   * Number of page pairs.
   * @returns {number} Pairs.
   */
  #count() {
    return this.pairs.length;
  }

  /**
   * The pair on screen.
   * @returns {{left: number, right: number}} Page numbers (0: no such page).
   */
  #pair() {
    return this.pairs[this.current - 1] ?? { left: 0, right: 0 };
  }

  /**
   * Name of a pair: the page number, or both when they differ.
   * @param {number} n Position of the pair.
   * @returns {string} Text.
   */
  #pairName(n) {
    const { left, right } = this.pairs[n - 1];
    return left && right && left !== right ? t('compare.pagePair', { left, right }) : t('compare.page', { page: left || right });
  }

  /**
   * State of a page pair.
   * @param {number} n Position of the pair.
   * @returns {'pending'|'same'|'changed'|'onlyLeft'|'onlyRight'|'failed'} State.
   */
  #state(n) {
    if (!this.matched) return 'pending';
    const { left, right } = this.pairs[n - 1];
    if (!right) return 'onlyLeft';
    if (!left) return 'onlyRight';
    const r = this.results.get(n);
    if (!r) return 'pending';
    if (r.failed) return 'failed';
    return r.changed || r.facts?.length ? 'changed' : 'same';
  }

  /**
   * The pages or texts of a job changed (user fonts, code pages).
   * @param {number} jobId Job id.
   * @returns {void}
   */
  jobChanged(jobId) {
    if (jobId === this.leftId || jobId === this.rightId) this.invalidate();
  }

  /**
   * Matches the pages and compares them again (other jobs, user fonts, code pages, hidden test
   * print, other areas left out).
   * @returns {void}
   */
  invalidate() {
    this.matched = false;
    this.pagesRead = 0;
    const left = this.#pageCount(this.leftId);
    const right = this.#pageCount(this.rightId);
    // until the pages are read: the pairs known so far while the jobs have the same pages (so the
    // page on screen stays), else by number
    const known = (side) => this.pairs.reduce((n, p) => Math.max(n, p[side]), 0);
    if (known('left') !== left || known('right') !== right) {
      this.pairs = Array.from({ length: Math.max(left, right) }, (_, i) => ({ left: i < left ? i + 1 : 0, right: i < right ? i + 1 : 0 }));
    }
    this.current = Math.max(1, Math.min(this.current, this.pairs.length));
    this.#restart();
  }

  /**
   * Compares the same page pairs again (other basis).
   * @returns {void}
   */
  #restart() {
    this.results.clear();
    this.gen++;
    this.focus = -1;
    this.#fillList();
    this.#draw();
    this.#fillChanges();
    if (!this.element.hidden) {
      this.#compareAll();
      this.#compareJobs();
    }
  }

  /**
   * Fetches the facts of the two jobs side by side.
   * @returns {Promise<void>} Done when they are shown.
   */
  async #compareJobs() {
    const gen = this.gen;
    this.jobFacts = null;
    if (this.leftId === null || this.rightId === null) return;
    try {
      const facts = await this.client.request({ method: 'compare.jobs', args: [this.leftId, this.rightId], priority: 'low' });
      if (gen === this.gen) this.jobFacts = facts;
    } catch {
      return;
    }
    this.#fillChanges();
  }

  /**
   * Compares by image or by text (remembered on this device).
   * @param {'pixels'|'text'} basis Basis.
   * @returns {void}
   */
  setBasis(basis) {
    this.basis = basis;
    savePrefs({ compareBasis: basis });
    this.#showMode();
    this.#restart();
  }

  /**
   * Leaves the areas out of the comparison on every page (remembered on this device); areas not
   * given are compared again. The pages are matched again too: what is left out does not decide
   * which pages belong together.
   * @param {{x: number, y: number, w: number, h: number}[]} areas Areas (fractions of the frame).
   * @returns {void}
   */
  setIgnore(areas) {
    this.ignore = areas.map((a) => ({ ...a }));
    savePrefs({ compareIgnore: this.ignore });
    this.invalidate();
  }

  /**
   * Button that removes an area left out, so that it is compared again.
   * @param {number} i Index of the area.
   * @returns {HTMLButtonElement} The button.
   */
  #removeButton(i) {
    return toolButton('close', 'compare.ignoreRemove', () => this.setIgnore(this.ignore.filter((_, k) => k !== i)));
  }

  /**
   * Switches drawing an area to leave out on or off; off also gives up the area being drawn.
   * @param {boolean} on True to draw one.
   * @returns {void}
   */
  #setPicking(on) {
    if (!on) this.endPick?.();
    this.picking = on;
    this.pickBtn.setAttribute('aria-pressed', String(on));
    this.pages.classList.toggle('picking', on);
  }

  /**
   * Starts drawing an area on a page: the area follows the pointer until the button is released.
   * @param {PointerEvent} e Pointer event on the pages.
   * @returns {void}
   */
  #pickStart(e) {
    if (!this.picking || e.button !== 0) return;
    const canvas = e.target.closest?.('.compare-canvas');
    if (!canvas) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const rect = canvas.getBoundingClientRect();
    const at = (ev) => ({ x: Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height)) });
    const start = at(e);
    const area = (ev) => {
      const p = at(ev);
      return { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    };
    const move = (ev) => {
      this.#drawBoxes();
      const a = area(ev);
      for (const b of this.boxes ?? []) this.#strokeArea(b.canvas, a, true);
    };
    const end = () => {
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      this.endPick = null;
    };
    const up = (ev) => {
      end();
      this.#setPicking(false);
      const a = area(ev);
      if (ev.type === 'pointerup' && a.w > 0.004 && a.h > 0.004) this.setIgnore([...this.ignore, a]);
      else this.#drawBoxes();
    };
    this.endPick = () => {
      end();
      this.#drawBoxes();
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  }

  /**
   * Draws an area left out over a page.
   * @param {HTMLCanvasElement} canvas Page.
   * @param {{x: number, y: number, w: number, h: number}} a Area (fractions of the frame).
   * @param {boolean} [drawing] The area being drawn (stronger outline).
   * @returns {void}
   */
  #strokeArea(canvas, a, drawing = false) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.save();
    ctx.fillStyle = 'rgba(90, 90, 110, 0.16)';
    ctx.fillRect(a.x * w, a.y * h, a.w * w, a.h * h);
    ctx.setLineDash([Math.max(3, w / 200), Math.max(2, w / 300)]);
    ctx.lineWidth = Math.max(1, w / (drawing ? 400 : 700));
    ctx.strokeStyle = drawing ? 'rgba(60, 60, 80, 0.95)' : 'rgba(60, 60, 80, 0.7)';
    ctx.strokeRect(a.x * w, a.y * h, a.w * w, a.h * h);
    ctx.restore();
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
        el('span', { text: this.#pairName(n) }), label);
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
   * Matches the pages if needed and compares every pair in the background, the pair on screen
   * first.
   * @returns {Promise<void>} Done when all pages are compared or the jobs changed.
   */
  async #compareAll() {
    const gen = this.gen;
    // one run per pair at a time
    if (this.running === gen) return;
    this.running = gen;
    try {
      if (!this.matched) await this.#match(gen);
      if (this.matched) await this.#compareRun(gen);
    } finally {
      if (this.running === gen) this.running = null;
    }
  }

  /**
   * Reads the pages of both jobs one by one and matches them by their content. The page on
   * screen stays on screen.
   * @param {number} gen Number of the comparison.
   * @returns {Promise<void>} Done when the pairs are known, the jobs changed or the view closed.
   */
  async #match(gen) {
    if (this.leftId === null || this.rightId === null) return;
    let pairs = this.pairs;
    this.pagesRead = 0;
    try {
      for (const id of [this.leftId, this.rightId]) {
        for (let n = 1; n <= this.#pageCount(id); n++) {
          await this.client.request({ method: 'compare.readPage', args: [id, n, { ignore: this.ignore }], priority: 'low' });
          if (gen !== this.gen || this.element.hidden) return;
          this.pagesRead++;
          this.#showSummary();
        }
      }
      pairs = await this.client.request({ method: 'compare.match', args: [this.leftId, this.rightId, { ignore: this.ignore }], priority: 'low' });
    } catch {
      // a page that cannot be read: the pages stay paired as they are
    }
    if (gen !== this.gen) return;
    const shown = this.#pair();
    this.pairs = pairs;
    this.matched = true;
    const at = pairs.findIndex((p) => (shown.left ? p.left === shown.left : p.right === shown.right));
    this.current = Math.max(1, at + 1);
    const now = this.#pair();
    this.#fillList();
    if (now.left !== shown.left || now.right !== shown.right) this.#draw();
    this.#fillChanges();
  }

  /**
   * Compares the pages not compared yet, the page on screen first.
   * @param {number} gen Number of the comparison.
   * @returns {Promise<void>} Done when all pages are compared, the pair changed or the view closed.
   */
  async #compareRun(gen) {
    const count = this.#count();
    if (!count) return;
    const order = [this.current, ...Array.from({ length: count }, (_, i) => i + 1).filter((n) => n !== this.current)];
    for (const n of order) {
      if (gen !== this.gen || this.element.hidden) return;
      if (this.results.has(n) || this.#state(n) !== 'pending') continue;
      let r;
      try {
        r = await this.client.request({ method: 'compare.pages', args: [this.leftId, this.pairs[n - 1].left, this.rightId, this.pairs[n - 1].right, { dpi: COMPARE_DPI, details: true, basis: this.basis, ignore: this.ignore }], priority: 'low' });
      } catch {
        r = null;
      }
      if (gen !== this.gen) return;
      this.results.set(n, r ? { changed: r.changed, boxes: r.boxes, text: r.text ?? [], facts: r.facts ?? [] } : { changed: 0, boxes: [], text: [], facts: [], failed: true });
      this.#showState(n);
      this.#showSummary();
      if (n === this.current) {
        this.#drawBoxes();
        this.#fillChanges();
      }
    }
  }

  /**
   * Compares the pages again that could not be compared.
   * @returns {void}
   */
  #retry() {
    for (const [n, r] of [...this.results]) if (r.failed) this.results.delete(n);
    // a run under way may be past them: it ends, and a new one starts with the page on screen
    this.gen++;
    this.#fillList();
    this.#draw();
    this.#fillChanges();
    this.#compareAll();
    if (!this.jobFacts) this.#compareJobs();
  }

  /**
   * Shows how many pages differ, or how far the comparison is.
   * @returns {void}
   */
  #showSummary() {
    this.prevDiffBtn.disabled = !this.#findDiff(-1);
    this.nextDiffBtn.disabled = !this.#findDiff(1);
    if (!this.matched) {
      this.summary.textContent = t('compare.matching', { done: this.pagesRead, count: this.#pageCount(this.leftId) + this.#pageCount(this.rightId) });
      return;
    }
    const count = this.#count();
    let done = 0;
    let differ = 0;
    let failed = 0;
    for (let n = 1; n <= count; n++) {
      const s = this.#state(n);
      if (s !== 'pending') done++;
      if (s === 'failed') failed++;
      else if (s !== 'same' && s !== 'pending') differ++;
    }
    if (!count) this.summary.textContent = t('compare.noPages');
    else if (done < count) this.summary.textContent = t('compare.checking', { done, count });
    else {
      const result = differ ? t('compare.differ', { differ, count }) : failed ? '' : t('compare.allSame', { count });
      this.summary.textContent = [result, failed ? t('compare.failed', { count: failed }) : ''].filter(Boolean).join(' · ');
    }
  }

  /**
   * The next page with a difference in a direction.
   * @param {1|-1} dir Direction.
   * @returns {number} Position of the pair, or 0 if there is none.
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
   * Shows the pair with a page number (of the left job first).
   * @param {number} page Page number.
   * @returns {void}
   */
  #goToPage(page) {
    // 0 stands for a missing page in the pairs
    if (!Number.isInteger(page) || page < 1) {
      this.#showCurrent();
      return;
    }
    const at = this.pairs.findIndex((p) => p.left === page);
    const i = at < 0 ? this.pairs.findIndex((p) => p.right === page) : at;
    if (i >= 0) this.goTo(i + 1);
    else this.#showCurrent();
  }

  /**
   * Shows a page pair.
   * @param {number} n Position of the pair.
   * @param {boolean} [toChange] Scroll to the first difference.
   * @returns {void}
   */
  goTo(n, toChange = false) {
    const count = this.#count();
    if (!count) return;
    this.current = Math.max(1, Math.min(count, Math.round(n)));
    this.pane.scrollTop = 0;
    this.scrollToChange = toChange;
    this.focus = -1;
    this.#showCurrent();
    this.#showSummary();
    this.#draw();
    this.#fillChanges();
  }

  /**
   * Shows the page number and marks the page in the list.
   * @returns {void}
   */
  #showCurrent() {
    const count = this.#count();
    const { left, right } = this.#pair();
    this.pageInput.value = String(left || right || 1);
    this.pageOf.textContent = t('toolbar.pageOf', { count: Math.max(this.#pageCount(this.leftId), this.#pageCount(this.rightId)) });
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
    this.pixelsBtn.setAttribute('aria-pressed', String(this.basis === 'pixels'));
    this.textBtn.setAttribute('aria-pressed', String(this.basis === 'text'));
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
    const a = this.#page(this.leftId, this.#pair().left);
    const b = this.#page(this.rightId, this.#pair().right);
    return { w: Math.max(a?.widthDots ?? 0, b?.widthDots ?? 0, 1), h: Math.max(a?.heightDots ?? 0, b?.heightDots ?? 0, 1) };
  }

  /**
   * Gives up the drawing under way and the pages drawn.
   * @returns {void}
   */
  #endDraw() {
    this.endPick?.();
    if (this.drawReq) this.client.cancel(this.drawReq.requestId).catch(() => {});
    this.drawReq = null;
    this.drawGen++;
    this.drawn = false;
    this.boxes = null;
  }

  /**
   * Draws the page pair on screen.
   * @returns {void}
   */
  #draw() {
    this.#endDraw();
    if (this.element.hidden || this.leftId === null || this.rightId === null || !this.#count()) {
      this.pages.replaceChildren();
      return;
    }
    const gen = this.drawGen;
    const pair = this.#pair();
    const frame = this.#frame();
    const columns = this.mode === 'side' ? 2 : 1;
    this.paneWidth = this.pane.clientWidth;
    const avail = Math.max(100, (this.paneWidth - GAP * (columns + 1)) / columns);
    this.cssPerDot = this.zoom === null ? avail / frame.w : (this.zoom / 100) * (CSS_DPI / DEVICE_DPI);
    const cssW = Math.round(frame.w * this.cssPerDot);
    const cssH = Math.round(frame.h * this.cssPerDot);
    const scale = Math.min(1, this.cssPerDot * (devicePixelRatio || 1));
    const box = (side) => {
      const canvas = el('canvas', { className: 'compare-canvas' });
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      const name = this.o.jobs().find((j) => j.jobId === (side === 'left' ? this.leftId : this.rightId))?.name ?? '';
      const label = side === 'overlay' ? t('compare.overlay') : [`${t(`compare.${side}`)}: ${pair[side] ? t('compare.page', { page: pair[side] }) : '—'}`, name].filter(Boolean).join(' · ');
      // a button on every area left out removes it
      const remove = this.ignore.map((a, i) => {
        const b = this.#removeButton(i);
        b.classList.add('compare-area-remove');
        b.style.left = `${(a.x + a.w) * 100}%`;
        b.style.top = `${a.y * 100}%`;
        return b;
      });
      return { side, canvas, element: el('figure', { className: `compare-page ${side}` }, el('figcaption', { className: 'muted', text: label }), el('div', { className: 'compare-sheet' }, canvas, ...remove)) };
    };
    this.boxes = this.mode === 'side' ? [box('left'), box('right')] : [box('overlay')];
    this.pages.replaceChildren(...this.boxes.map((b) => b.element));
    this.pages.classList.toggle('overlay', this.mode === 'overlay');
    const req = this.client.request({ method: 'compare.pages', args: [this.leftId, pair.left, this.rightId, pair.right, { scale, images: this.mode === 'side' ? 'sides' : 'overlay', ignore: this.ignore }], priority: 'high' });
    this.drawReq = req;
    req.then((r) => {
      if (gen !== this.drawGen) return;
      this.drawReq = null;
      this.drawn = true;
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
   * The areas to mark on one page: the changed pixels (and the words of the change picked in the
   * list), or with the text basis the lines of the words only that side has (both sides in the
   * overlay).
   * @param {{changed: number, boxes: object[], text: object[]}} r Result of the page.
   * @param {'left'|'right'|'overlay'} side Page.
   * @returns {{box: object, change: number}[]} Areas (fractions of the frame) and the index of
   *   their text change (−1 for pixels).
   */
  #marks(r, side) {
    const out = this.basis === 'pixels' ? r.boxes.map((box) => ({ box, change: -1 })) : [];
    for (const [i, c] of r.text.entries()) {
      // by image, only the change picked in the list is marked by its words
      if (this.basis === 'pixels' && i !== this.focus) continue;
      if (side !== 'right') for (const box of c.leftLines) out.push({ box, change: i });
      if (side !== 'left') for (const box of c.rightLines) out.push({ box, change: i });
    }
    return out;
  }

  /**
   * Marks the changed areas (from the background comparison) and the areas left out over the
   * pages on screen.
   * @returns {void}
   */
  #drawBoxes() {
    const r = this.results.get(this.current);
    if (!this.boxes || !this.drawn) return;
    for (const b of this.boxes) {
      if (!b.image) continue;
      const ctx = b.canvas.getContext('2d');
      ctx.putImageData(b.image, 0, 0);
      for (const a of this.ignore) this.#strokeArea(b.canvas, a);
      if (!r) continue;
      const w = b.canvas.width;
      const h = b.canvas.height;
      const pad = Math.max(2, Math.round(w / 300));
      for (const { box: x, change } of this.#marks(r, b.side)) {
        const focused = change >= 0 && change === this.focus;
        ctx.lineWidth = Math.max(1.5, w / (focused ? 250 : 600));
        ctx.strokeStyle = focused ? 'rgba(37, 99, 235, 0.95)' : 'rgba(214, 40, 120, 0.9)';
        ctx.fillStyle = focused ? 'rgba(37, 99, 235, 0.14)' : b.side === 'overlay' ? 'rgba(214, 40, 120, 0.04)' : 'rgba(214, 40, 120, 0.1)';
        const rx = x.x * w - pad;
        const ry = x.y * h - pad;
        const rw = x.w * w + 2 * pad;
        const rh = x.h * h + 2 * pad;
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx, ry, rw, rh);
      }
    }
    const first = r ? this.#marks(r, this.boxes[0].side)[0]?.box ?? this.#marks(r, 'overlay')[0]?.box : null;
    if (this.scrollToChange && first) {
      this.scrollToChange = false;
      // only when the first change lies below what is in view
      const canvas = this.boxes[0].canvas;
      const top = this.#offset(canvas).top + first.y * canvas.getBoundingClientRect().height;
      if (top > this.pane.scrollTop + this.pane.clientHeight - 40) this.pane.scrollTop = Math.max(0, top - 60);
    }
  }

  /**
   * Position of a page in the scrolled content of the pane.
   * @param {HTMLCanvasElement} canvas Page.
   * @returns {{top: number, left: number}} CSS pixels.
   */
  #offset(canvas) {
    const c = canvas.getBoundingClientRect();
    const p = this.pane.getBoundingClientRect();
    return { top: c.top - p.top + this.pane.scrollTop, left: c.left - p.left + this.pane.scrollLeft };
  }

  /**
   * Marks a text change on the pages and scrolls it into view.
   * @param {number} i Index of the change on the page on screen.
   * @returns {void}
   */
  #focusChange(i) {
    this.focus = i;
    this.#drawBoxes();
    for (const x of this.changes.querySelectorAll('.compare-change')) x.setAttribute('aria-current', String(Number(x.dataset.index) === i));
    const c = this.results.get(this.current)?.text[i];
    const box = c?.left ?? c?.right;
    // an added text is only on the right page
    const side = c?.left ? 'left' : 'right';
    const canvas = (this.boxes?.find((b) => b.side === side) ?? this.boxes?.[0])?.canvas;
    if (!box || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const offset = this.#offset(canvas);
    const top = offset.top + box.y * rect.height;
    const left = offset.left + box.x * rect.width;
    if (top < this.pane.scrollTop + 20 || top > this.pane.scrollTop + this.pane.clientHeight - 40) this.pane.scrollTop = Math.max(0, top - this.pane.clientHeight / 3);
    if (left < this.pane.scrollLeft || left > this.pane.scrollLeft + this.pane.clientWidth - 40) this.pane.scrollLeft = Math.max(0, left - 40);
  }

  /**
   * A fact value as text.
   * @param {string} key Fact.
   * @param {any} v Value.
   * @returns {string} Text.
   */
  #factValue(key, v) {
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return '—';
    if (Array.isArray(v)) return v.map((x) => (key === 'language' ? languageName(x) : x)).join(', ');
    if (key === 'language') return languageName(v);
    if (key === 'orientation' && typeof v === 'string' && /^[a-z ]+$/.test(v)) return t(`orientation.${v}`);
    if (key === 'duplex') return /^(off|long|short)$/.test(v) ? t(`details.duplex.${v}`) : /^[a-z ]+$/.test(v) ? t(`duplex.${v}`) : String(v);
    if (key === 'side') return t(`details.${v}`);
    if (key === 'resolution') return `${v} dpi`;
    return String(v);
  }

  /**
   * Fills the panel on the right: the changes of the page on screen, the areas left out and the
   * facts of the two jobs.
   * @returns {void}
   */
  #fillChanges() {
    if (this.element.hidden || this.leftId === null || this.rightId === null) {
      this.changes.replaceChildren();
      return;
    }
    const n = this.current;
    const none = !this.pairs.length;
    const state = none ? null : this.#state(n);
    const r = this.results.get(n);
    const page = none ? [el('p', { className: 'muted', i18n: 'compare.noPages' })] : [el('h3', { text: this.#pairName(n) })];
    if (state === 'failed') {
      page.push(el('p', { className: 'muted', i18n: 'compare.failedPage' }),
        el('button', { className: 'btn', i18n: 'compare.retry', attrs: { type: 'button' }, on: { click: () => this.#retry() } }));
    } else if (state === 'pending') page.push(el('p', { className: 'muted', i18n: 'compare.state.pending' }));
    else if (state === 'onlyLeft' || state === 'onlyRight') page.push(el('p', { className: 'muted', i18n: `compare.missing.${state}` }));
    else if (state === 'same') page.push(el('p', { className: 'muted', i18n: 'compare.noChanges' }));
    if (r?.facts?.length) {
      page.push(el('dl', { className: 'compare-facts' }, ...r.facts.flatMap((f) => [
        el('dt', { i18n: FACT_KEYS[f.key] ?? f.key }),
        el('dd', {}, el('del', { text: this.#factValue(f.key, f.left) }), ' → ', el('ins', { text: this.#factValue(f.key, f.right) })),
      ])));
    }
    if (r && state === 'changed') {
      if (r.text.length) {
        const items = r.text.slice(0, MAX_LISTED).map((c, i) => el('li', {},
          el('button', { className: 'compare-change', attrs: { type: 'button', 'data-index': String(i), 'aria-current': String(i === this.focus) }, on: { click: () => this.#focusChange(i) } },
            c.removed ? el('del', { text: c.removed }) : null, c.added ? el('ins', { text: c.added }) : null)));
        page.push(el('p', { className: 'muted', text: t('compare.textChanges', { count: r.text.length }) }), el('ol', { className: 'compare-text' }, ...items));
        if (r.text.length > MAX_LISTED) page.push(el('p', { className: 'muted', text: t('compare.moreChanges', { count: r.text.length - MAX_LISTED }) }));
      } else if (r.changed && this.basis === 'pixels') page.push(el('p', { className: 'muted', i18n: 'compare.graphicsOnly' }));
    }
    const frame = this.#frame();
    const mm = (f, dots) => Math.round((f * dots * 25.4) / DEVICE_DPI);
    const areas = [el('h3', { i18n: 'compare.ignoreTitle' })];
    if (this.ignore.length) {
      areas.push(el('ul', { className: 'compare-areas' }, ...this.ignore.map((a, i) => el('li', {},
        el('span', { text: t('compare.ignoreArea', { x: mm(a.x, frame.w), y: mm(a.y, frame.h), w: mm(a.w, frame.w), h: mm(a.h, frame.h) }) }),
        this.#removeButton(i)))));
      if (this.ignore.length > 1) areas.push(el('button', { className: 'btn', i18n: 'compare.ignoreRemoveAll', attrs: { type: 'button' }, on: { click: () => this.setIgnore([]) } }));
    } else areas.push(el('p', { className: 'muted', i18n: 'compare.ignoreHint' }));
    const job = [el('h3', { i18n: 'compare.jobTitle' })];
    if (this.jobFacts) {
      job.push(el('table', { className: 'compare-job-facts' },
        el('tr', {}, el('th', {}), el('th', { className: 'left', i18n: 'compare.left' }), el('th', { className: 'right', i18n: 'compare.right' })),
        ...this.jobFacts.map((f) => el('tr', { className: f.same ? '' : 'differs' },
          el('th', { i18n: FACT_KEYS[f.key] ?? f.key }), el('td', { text: this.#factValue(f.key, f.left) }), el('td', { text: this.#factValue(f.key, f.right) })))));
    } else job.push(el('p', { className: 'muted', i18n: 'compare.state.pending' }));
    this.changes.replaceChildren(el('section', {}, ...page), el('section', {}, ...areas), el('section', {}, ...job));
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
    else {
      this.#endDraw();
      this.pages.replaceChildren();
      this.#setPicking(false);
    }
  }

  /**
   * Writes the texts made here again after a language change.
   * @returns {void}
   */
  relabel() {
    this.#fillZoom();
    if (this.element.hidden) return;
    for (const [i, x] of (this.items ?? []).entries()) {
      x.item.firstChild.textContent = this.#pairName(i + 1);
      this.#showState(i + 1);
    }
    this.#showCurrent();
    this.#showSummary();
    this.#draw();
    this.#fillChanges();
  }
}
