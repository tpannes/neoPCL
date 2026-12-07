/**
 * Log Viewer: every problem neoPCL found in the job, with severity, message, offset and page
 * (FR-061). Severities can be hidden (remembered); a row with an offset opens the command
 * inspector at that command, a page number shows the page.
 */

import { el, hex } from '../dom.js';
import { t, currentLanguage } from '../i18n/i18n.js';
import { loadPrefs, savePrefs } from '../prefs.js';

const SEVERITIES = ['error', 'warning', 'info'];
/** Rows drawn at most (the counts above still cover all). */
const MAX_ROWS = 2000;

/**
 * The message cell of a diagnostic: its kind in the interface language and the library's
 * English detail (offsets, values and names) below it; in English the detail alone.
 * @param {{code: string, message: string}} d Diagnostic.
 * @returns {HTMLTableCellElement} Cell.
 */
function messageCell(d) {
  const key = `diag.${d.code}`;
  const title = t(key);
  if (currentLanguage() === 'en' || title === key) return el('td', { text: d.message });
  return el('td', {}, el('div', { text: title }), el('div', { className: 'muted small', text: d.message, attrs: { lang: 'en' } }));
}

/**
 * The diagnostics list below the page view.
 */
export class LogViewer {
  /**
   * @param {(offset: number) => void} onOffset Called when a row with an offset is chosen.
   * @param {(page: number) => void} [onPage] Called when a page number is chosen.
   */
  constructor(onOffset, onPage) {
    this.onOffset = onOffset;
    this.onPage = onPage;
    this.items = [];
    this.shown = new Set(loadPrefs().logSeverities);
    this.filters = el('span', { className: 'log-filters' });
    this.body = el('div', { className: 'log-body' });
    this.element = el('section', { className: 'log', attrs: { hidden: '', 'aria-label': t('log.title') } },
      el('div', { className: 'log-bar' },
        el('strong', { i18n: 'log.title' }), this.filters,
        el('button', { className: 'btn', i18n: 'log.close', attrs: { type: 'button' }, on: { click: () => this.toggle(false) } })),
      this.body);
  }

  /**
   * Replaces the list.
   * @param {object[]} items Diagnostics.
   * @returns {void}
   */
  set(items) {
    this.items = [...items];
    if (!this.element.hidden) this.#draw();
  }

  /**
   * Adds one diagnostic.
   * @param {object} d Diagnostic.
   * @returns {void}
   */
  add(d) {
    this.items.push(d);
    if (!this.element.hidden) this.#draw();
  }

  /**
   * Shows or hides the list.
   * @param {boolean} [show] Desired state (default: toggle).
   * @returns {void}
   */
  toggle(show = this.element.hidden) {
    this.element.hidden = !show;
    if (show) this.#draw();
  }

  /**
   * Draws the severity filters and the table.
   * @returns {void}
   */
  #draw() {
    const counts = { error: 0, warning: 0, info: 0 };
    for (const d of this.items) counts[d.severity]++;
    this.filters.replaceChildren(...SEVERITIES.map((sev) => {
      const box = el('input', { attrs: { type: 'checkbox' }, on: { change: () => this.#setShown(sev, box.checked) } });
      box.checked = this.shown.has(sev);
      return el('label', { className: `sev-${sev}` }, box, ` ${t(`severity.${sev}`)} (${counts[sev]})`);
    }));
    if (!this.items.length) {
      this.body.replaceChildren(el('p', { className: 'muted pad', i18n: 'log.empty' }));
      return;
    }
    const items = this.items.filter((d) => this.shown.has(d.severity));
    if (!items.length) {
      this.body.replaceChildren(el('p', { className: 'muted pad', i18n: 'log.allHidden' }));
      return;
    }
    const table = el('table', {}, el('tr', {},
      el('th', { i18n: 'log.severity' }), el('th', { i18n: 'log.message' }), el('th', { i18n: 'log.offset' }),
      el('th', { i18n: 'log.page' }), el('th', { i18n: 'log.count' })));
    for (const d of items.slice(0, MAX_ROWS)) {
      const hasOffset = d.offset !== null && d.offset !== undefined;
      const pages = d.pages?.length ? d.pages : d.page ? [d.page] : [];
      const pageCell = el('td', {});
      pages.slice(0, 5).forEach((p, i) => {
        if (i) pageCell.append(', ');
        pageCell.append(this.onPage
          ? el('button', { className: 'btn link', text: String(p), attrs: { type: 'button' }, on: { click: (e) => { e.stopPropagation(); this.onPage(p); } } })
          : String(p));
      });
      if (pages.length > 5) pageCell.append(' …');
      if (!pages.length) pageCell.textContent = '—';
      const row = el('tr', { className: hasOffset ? 'clickable' : null, attrs: hasOffset ? { title: t('log.openCommand') } : {} },
        el('td', { className: `sev-${d.severity}`, text: t(`severity.${d.severity}`) }),
        messageCell(d),
        el('td', { className: 'mono', text: hasOffset ? hex(d.offset) : '—' }),
        pageCell,
        el('td', { text: String(d.count ?? 1) }));
      if (hasOffset) row.addEventListener('click', () => this.onOffset(d.offset));
      table.append(row);
    }
    const nodes = [table];
    if (items.length > MAX_ROWS) nodes.push(el('p', { className: 'muted pad', i18n: 'log.more', params: { count: items.length - MAX_ROWS } }));
    this.body.replaceChildren(...nodes);
  }

  /**
   * Shows or hides a severity and remembers the choice.
   * @param {string} sev Severity.
   * @param {boolean} on Shown.
   * @returns {void}
   */
  #setShown(sev, on) {
    if (on) this.shown.add(sev);
    else this.shown.delete(sev);
    savePrefs({ logSeverities: SEVERITIES.filter((s) => this.shown.has(s)) });
    this.#draw();
  }
}
