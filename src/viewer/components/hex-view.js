/**
 * Hex view (FR-052), adapted from neoAFP: offset column, 16 bytes in hexadecimal and a text
 * column in a chosen code page (Latin-1 by default, EBCDIC for Papyrus text). Rows are virtual and
 * the bytes are read from the worker in 64 KB windows, so data blocks of any size stay fast.
 */

import { el } from '../dom.js';
import { t, applyTranslations } from '../i18n/i18n.js';
import { codePages, decode } from '../../lib/codepages/index.js';
import { loadPrefs, savePrefs } from '../prefs.js';

const ROW = 18;
const WINDOW = 65536;
const PER_ROW = 16;

/**
 * Hex dump of a byte range of the job.
 */
export class HexView {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   */
  constructor(client) {
    this.client = client;
    this.windows = new Map();
    this.codePage = loadPrefs().hexCodePage;
    this.select = el('select', { className: 'select', title: 'hex.codePage' },
      ...[{ id: 'latin1', label: 'ISO 8859-1 (Latin 1)' }, ...codePages()].map((cp) => el('option', { attrs: { value: cp.id }, text: cp.label })));
    this.select.value = this.codePage;
    this.select.addEventListener('change', () => {
      this.codePage = this.select.value;
      savePrefs({ hexCodePage: this.codePage });
      this.#draw();
    });
    this.info = el('span', { className: 'muted' });
    this.spacer = el('div', { className: 'spacer' });
    this.list = el('div', { className: 'hex-list', attrs: { tabindex: '0', 'aria-label': t('hex.label'), 'data-i18n-attr': 'aria-label:hex.label' } }, this.spacer);
    this.list.addEventListener('scroll', () => this.#draw(), { passive: true });
    this.element = el('div', { className: 'hex-view' }, el('div', { className: 'hex-bar' }, this.info, this.select), this.list);
  }

  /**
   * Shows a byte range.
   * @param {number} jobId Job id.
   * @param {number} offset First byte.
   * @param {number} length Number of bytes.
   * @param {number} [mark] Offset from which bytes are shown as data (the data block).
   * @returns {void}
   */
  show(jobId, offset, length, mark = Infinity) {
    this.jobId = jobId;
    this.offset = offset;
    this.length = length;
    this.mark = mark;
    this.windows.clear();
    this.token = (this.token ?? 0) + 1;
    const rows = Math.ceil(length / PER_ROW);
    this.spacer.style.height = `${rows * ROW}px`;
    this.list.style.height = `${Math.min(rows, 16) * ROW + 2}px`;
    this.list.scrollTop = 0;
    this.info.dataset.i18n = 'hex.range';
    this.info.dataset.i18nParams = JSON.stringify({ count: length });
    // the language may have changed while the view was not on the page
    applyTranslations(this.element);
    this.#draw();
  }

  /**
   * Draws the rows in view, reading missing windows.
   * @returns {Promise<void>} Done.
   */
  async #draw() {
    if (this.length === undefined) return;
    const token = this.token;
    const rows = Math.ceil(this.length / PER_ROW);
    const first = Math.max(0, Math.floor(this.list.scrollTop / ROW) - 4);
    const last = Math.min(rows, Math.ceil((this.list.scrollTop + this.list.clientHeight) / ROW) + 4);
    const w0 = Math.floor((first * PER_ROW) / WINDOW);
    const w1 = Math.floor((Math.max(first, last - 1) * PER_ROW) / WINDOW);
    for (let w = w0; w <= w1; w++) {
      if (this.windows.has(w)) continue;
      const len = Math.min(WINDOW, this.length - w * WINDOW);
      const bytes = await this.client.call('job.readBytes', this.jobId, this.offset + w * WINDOW, len);
      if (token !== this.token) return;
      this.windows.set(w, bytes);
      if (this.windows.size > 8) this.windows.delete(this.windows.keys().next().value);
    }
    const nodes = [];
    for (let r = first; r < last; r++) {
      const rel = r * PER_ROW;
      const win = this.windows.get(Math.floor(rel / WINDOW));
      if (!win) continue;
      const part = win.subarray(rel % WINDOW, Math.min(win.length, (rel % WINDOW) + PER_ROW));
      const at = this.offset + rel;
      const hexCells = [];
      for (let i = 0; i < part.length; i++) {
        hexCells.push(el('span', { className: at + i >= this.mark ? 'data' : null, text: part[i].toString(16).toUpperCase().padStart(2, '0') }));
      }
      const text = [...decode(part, this.codePage)].map((ch) => (ch < ' ' || ch === '\x7f' || (ch >= '\x80' && ch < '\xa0') ? '.' : ch)).join('');
      nodes.push(el('div', { className: 'hex-row', attrs: { style: `top:${r * ROW}px` } },
        el('span', { className: 'muted', text: at.toString(16).toUpperCase().padStart(8, '0') }),
        el('span', { className: 'hex-bytes' }, ...hexCells),
        el('span', { className: 'hex-text', text })));
    }
    this.spacer.replaceChildren(...nodes);
  }
}
