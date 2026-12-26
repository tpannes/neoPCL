/**
 * Export dialog: saves the current page, a selection or all pages as PNG images or one PDF
 * document at a chosen resolution, drawn by the worker (FR-032). Blank pages, such as the empty
 * back sides of duplex jobs, can be left out.
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { download } from '../download.js';

/**
 * The export dialog.
 */
export class ExportDialog {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   */
  constructor(client) {
    this.client = client;
    this.which = el('select', { className: 'select' },
      el('option', { attrs: { value: 'current' }, i18n: 'export.current' }),
      el('option', { attrs: { value: 'all' }, i18n: 'export.all' }),
      el('option', { attrs: { value: 'range' }, i18n: 'export.range' }));
    this.range = el('input', { className: 'input', attrs: { type: 'text', placeholder: '1-3, 5', hidden: '' } });
    this.which.addEventListener('change', () => { this.range.hidden = this.which.value !== 'range'; });
    this.format = el('select', { className: 'select' },
      el('option', { attrs: { value: 'png' }, i18n: 'export.png' }),
      el('option', { attrs: { value: 'pdf' }, i18n: 'export.pdf' }));
    this.dpi = el('select', { className: 'select' }, ...[96, 150, 200, 300, 600].map((d) => el('option', { attrs: { value: String(d) }, text: String(d) })));
    this.dpi.value = '150';
    this.skipBlank = el('input', { attrs: { type: 'checkbox' } });
    this.progress = el('p', { className: 'muted' });
    this.startBtn = el('button', { className: 'btn primary', i18n: 'export.start', attrs: { type: 'button' }, on: { click: () => this.#run() } });
    const cancel = el('button', { className: 'btn', i18n: 'export.cancel', attrs: { type: 'button' }, on: { click: () => this.element.close() } });
    this.element = el('dialog', {},
      el('h2', { i18n: 'export.title' }),
      el('div', { className: 'row' }, this.which, this.range),
      el('div', { className: 'row' }, el('label', { i18n: 'export.format' }), this.format),
      el('div', { className: 'row' }, el('label', { i18n: 'export.dpi' }), this.dpi),
      el('div', { className: 'row' }, el('label', {}, this.skipBlank, ' ', el('span', { i18n: 'export.skipBlank' }))),
      this.progress,
      el('div', { className: 'actions' }, cancel, this.startBtn));
    // closing the dialog (Cancel, Escape or a finished export) ends the running export
    this.runId = 0;
    /** @type {number|null} Id of the worker request the export waits for. */
    this.requestId = null;
    this.element.addEventListener('close', () => {
      this.runId++;
      if (this.requestId !== null) this.client.cancel(this.requestId).catch(() => {});
      this.requestId = null;
    });
  }

  /**
   * Calls a job method for the export; closing the dialog cancels it.
   * @param {string} method Method.
   * @param {...any} args Arguments.
   * @returns {Promise<any>} The result.
   */
  async #call(method, ...args) {
    const request = this.client.request({ method, args, priority: 'normal' });
    this.requestId = request.requestId;
    try {
      return await request;
    } finally {
      if (this.requestId === request.requestId) this.requestId = null;
    }
  }

  /**
   * Opens the dialog.
   * @param {number} jobId Job id.
   * @param {object} job Job record (name, pages).
   * @param {number} current Current page.
   * @returns {void}
   */
  open(jobId, job, current) {
    this.jobId = jobId;
    this.job = job;
    this.current = current;
    this.progress.textContent = '';
    this.startBtn.disabled = false;
    this.element.showModal();
  }

  /**
   * Pages chosen in the dialog.
   * @returns {number[]} Page numbers.
   */
  #pages() {
    const count = this.job.pages.length;
    if (!count) return [];
    if (this.which.value === 'current') return [this.current];
    if (this.which.value === 'all') return Array.from({ length: count }, (_, i) => i + 1);
    const out = new Set();
    for (const part of this.range.value.split(',')) {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
      if (!m) continue;
      // a range may be written backwards (5-3)
      const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])].sort((x, y) => x - y);
      for (let n = Math.max(1, a); n <= Math.min(count, b); n++) out.add(n);
    }
    return [...out].sort((x, y) => x - y);
  }

  /**
   * Runs the export. Every run has its own id; cancelling or starting another run makes the
   * answers of this one stale, so they offer no download and do not touch the dialog.
   * @returns {Promise<void>} Done.
   */
  async #run() {
    let pages = this.#pages();
    if (!pages.length) {
      this.progress.textContent = t('export.noPages');
      return;
    }
    const run = ++this.runId;
    // the dialog closes at once, its close event comes later: a closed dialog ends the run too
    const live = () => this.runId === run && this.element.open;
    this.startBtn.disabled = true;
    const dpi = Number(this.dpi.value);
    const base = this.job.name.replace(/\.[^.]+$/, '');
    try {
      if (this.skipBlank.checked) {
        this.progress.textContent = t('export.checking');
        const blank = new Set(await this.#call('job.blankPages', this.jobId, pages));
        if (!live()) return;
        pages = pages.filter((n) => !blank.has(n));
        if (!pages.length) {
          this.progress.textContent = t('export.allBlank');
          return;
        }
      }
      if (this.format.value === 'pdf') {
        this.progress.textContent = t('export.progress', { page: 1, count: pages.length });
        const bytes = await this.#call('job.exportPdf', this.jobId, pages, { dpi });
        if (!live()) return;
        download(new Blob([bytes], { type: 'application/pdf' }), `${base}.pdf`);
      } else {
        for (let i = 0; i < pages.length; i++) {
          if (!live()) return;
          this.progress.textContent = t('export.progress', { page: i + 1, count: pages.length });
          const img = await this.#call('job.renderPage', this.jobId, pages[i], { dpi });
          if (!live()) return;
          const canvas = new OffscreenCanvas(img.width, img.height);
          canvas.getContext('2d').putImageData(new ImageData(img.pixels, img.width, img.height), 0, 0);
          const blob = await canvas.convertToBlob({ type: 'image/png' });
          if (!live()) return;
          download(blob, `${base}-page${String(pages[i]).padStart(3, '0')}.png`);
        }
      }
      this.element.close();
    } catch (err) {
      if (live()) this.progress.textContent = t('export.failed', { message: err?.message ?? String(err) });
    } finally {
      if (live()) this.startBtn.disabled = false;
    }
  }
}
