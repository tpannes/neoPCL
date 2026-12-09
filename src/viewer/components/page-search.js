/**
 * Page search (FR-070, adapted from neoAFP's page-search): a search box in the toolbar, the
 * position among the hits ("2 / 7": every occurrence of the search words) and buttons for the
 * previous and next hit; Enter goes to the next hit, Shift+Enter to the previous one. A word
 * matches when it contains the search term, ignoring case and accents (src/lib/text/search.js).
 * After the user scrolled elsewhere, the next hit is searched from the page shown.
 */

import { el } from '../dom.js';
import { t, onLanguageChange } from '../i18n/i18n.js';
import { icon, toolButton } from '../icons.js';

/** Delay after typing before the search runs. */
const DEBOUNCE_MS = 250;

/**
 * The search controls.
 */
export class PageSearch {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {{currentPage: () => number, onHits: (hits: object[], position: number) => void}} o
   *   The page on screen, and a callback when the hits or the current hit change.
   */
  constructor(client, o) {
    this.client = client;
    this.o = o;
    this.jobId = null;
    this.hits = [];
    this.position = -1;
    this.unsearchable = [];
    this.busy = false;
    this.seq = 0;
    this.input = el('input', { title: 'search.placeholder', attrs: { type: 'search', placeholder: t('search.placeholder'), 'data-i18n-attr': 'placeholder:search.placeholder,title:search.placeholder,aria-label:search.placeholder' } });
    this.count = el('span', { className: 'search-count muted', attrs: { 'aria-live': 'polite' } });
    // previous and next hit with neoAFP's chevrons, right next to the box
    this.prev = toolButton('up', 'search.previous', () => this.step(-1));
    this.next = toolButton('down', 'search.next', () => this.step(1));
    this.prev.disabled = this.next.disabled = true;
    let timer = null;
    this.input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.run(), DEBOUNCE_MS);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.input.value = '';
        this.run();
        return;
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      clearTimeout(timer);
      if (this.query !== this.input.value.trim()) this.run();
      else this.step(e.shiftKey ? -1 : 1);
    });
    const box = el('span', { className: 'search-box' }, icon('search'), this.input);
    this.element = el('span', { className: 'page-search', attrs: { role: 'search' } }, box, this.prev, this.next, this.count);
    onLanguageChange(() => this.#showCount());
    this.#showCount();
  }

  /**
   * Switches to another job (the query stays and runs again there).
   * @param {number} jobId Job id.
   * @returns {void}
   */
  setJob(jobId) {
    this.jobId = jobId;
    this.run();
  }

  /**
   * Runs the query again (after indexing finished or an encoding changed).
   * @returns {void}
   */
  refresh() {
    if (this.query) this.run(true);
  }

  /**
   * Runs the query in the box.
   * @param {boolean} [keep] Keep the current hit if it still exists.
   * @returns {Promise<void>} Done.
   */
  async run(keep = false) {
    const query = this.input.value.trim();
    const seq = ++this.seq;
    const before = keep ? this.hits[this.position] : null;
    this.query = query;
    if (!query || this.jobId === null) {
      // a search still running is dropped, and so is its status
      this.busy = false;
      this.hits = [];
      this.position = -1;
      this.unsearchable = [];
      this.#showCount();
      this.o.onHits(this.hits, this.position);
      return;
    }
    this.busy = true;
    this.#showCount();
    let r;
    try {
      r = await this.client.call('job.search', this.jobId, query, { from: this.o.currentPage() });
    } catch {
      r = { hits: [], first: -1, unsearchableFonts: [] };
    }
    if (seq !== this.seq) return;
    this.busy = false;
    this.hits = r.hits;
    this.unsearchable = r.unsearchableFonts;
    const same = before ? this.hits.findIndex((h) => h.page === before.page && h.start === before.start) : -1;
    // no hit on or after the page shown: start again at the first hit
    this.position = same >= 0 ? same : r.first >= 0 ? r.first : this.hits.length ? 0 : -1;
    this.#showCount();
    this.o.onHits(this.hits, this.position, !keep);
  }

  /**
   * Goes to the next or previous hit. If the page on screen is not the current hit's page, the
   * next hit is the first one on or after that page (the previous: the last one before it).
   * @param {number} dir +1 or −1.
   * @returns {void}
   */
  step(dir) {
    const n = this.hits.length;
    if (!n) return;
    const page = this.o.currentPage();
    const cur = this.hits[this.position];
    if (cur && cur.page !== page) {
      if (dir > 0) {
        const i = this.hits.findIndex((h) => h.page >= page);
        this.position = i >= 0 ? i : 0;
      } else {
        let i = -1;
        for (let k = n - 1; k >= 0; k--) if (this.hits[k].page < page) { i = k; break; }
        this.position = i >= 0 ? i : n - 1;
      }
    } else this.position = (this.position + dir + n) % n;
    this.#showCount();
    this.o.onHits(this.hits, this.position, true);
  }

  /**
   * Shows the position among the hits.
   * @returns {void}
   */
  #showCount() {
    const n = this.hits.length;
    let text = '';
    if (this.busy) text = t('search.busy');
    else if (this.query && !n) text = t('search.none');
    else if (n) text = t('search.count', { current: this.position + 1, total: n });
    this.count.textContent = text;
    this.count.title = this.unsearchable.length ? t('search.unsearchable', { fonts: this.unsearchable.join(', ') }) : '';
    this.input.classList.toggle('invalid', !!this.query && !this.busy && !n);
    this.prev.disabled = n < 1;
    this.next.disabled = n < 1;
  }
}
