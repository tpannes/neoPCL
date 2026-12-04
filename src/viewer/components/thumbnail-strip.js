/**
 * Thumbnails: a small image of every page, drawn on the worker's low lane when it scrolls into
 * view; clicking one shows that page (FR-021).
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';

/** Thumbnail scale: output pixels per device dot (about 18 dpi at 600 dpi). */
const THUMB_SCALE = 0.03;

/**
 * The thumbnail column.
 */
export class ThumbnailStrip {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {(n: number) => void} onSelect Called with the page number clicked.
   */
  constructor(client, onSelect) {
    this.client = client;
    this.onSelect = onSelect;
    this.element = el('nav', { className: 'thumbs', attrs: { 'aria-label': t('details.pages'), 'data-i18n-attr': 'aria-label:details.pages' } });
    this.items = new Map();
    this.observer = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this.#draw(Number(e.target.dataset.page));
    }, { root: this.element, rootMargin: '200px 0px' });
  }

  /**
   * Shows the thumbnails of a job.
   * @param {number} jobId Job id.
   * @param {object[]} pages Page infos.
   * @returns {void}
   */
  setJob(jobId, pages) {
    this.jobId = jobId;
    this.items.clear();
    this.element.replaceChildren();
    for (const p of pages) this.add(p);
  }

  /**
   * Adds the thumbnail of a page.
   * @param {object} p Page info.
   * @returns {void}
   */
  add(p) {
    const w = Math.round(p.widthDots * THUMB_SCALE);
    const h = Math.round(p.heightDots * THUMB_SCALE);
    const canvas = el('canvas', { attrs: { width: String(w), height: String(h) } });
    const item = el('button', { className: 'thumb', attrs: { 'data-page': String(p.number), type: 'button' }, on: { click: () => this.onSelect(p.number) } },
      canvas, el('span', { text: String(p.number) }));
    this.items.set(p.number, { item, canvas, drawn: false });
    this.element.append(item);
    this.observer.observe(item);
  }

  /**
   * Marks the current page.
   * @param {number} n Page number.
   * @returns {void}
   */
  setActive(n) {
    for (const [k, v] of this.items) v.item.classList.toggle('active', k === n);
    const cur = this.items.get(n)?.item;
    if (cur) {
      const r = cur.getBoundingClientRect();
      const box = this.element.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) cur.scrollIntoView({ block: 'nearest' });
    }
  }

  /**
   * Redraws all thumbnails.
   * @returns {void}
   */
  invalidate() {
    for (const v of this.items.values()) v.drawn = false;
  }

  /**
   * Draws one thumbnail.
   * @param {number} n Page number.
   * @returns {Promise<void>} Done.
   */
  async #draw(n) {
    const v = this.items.get(n);
    if (!v || v.drawn) return;
    v.drawn = true;
    try {
      const img = await this.client.request({ method: 'job.renderPage', args: [this.jobId, n, { scale: THUMB_SCALE }], priority: 'low' });
      v.canvas.width = img.width;
      v.canvas.height = img.height;
      v.canvas.getContext('2d').putImageData(new ImageData(img.pixels, img.width, img.height), 0, 0);
    } catch {
      v.drawn = false;
    }
  }
}
