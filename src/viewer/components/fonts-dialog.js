/**
 * Fonts dialog (FR-040 … FR-043): lists the printer fonts a job asks for without downloading
 * them, with the pages they are used on and the font drawn instead, and lets the user assign a
 * font file (or, where the browser allows it, an installed font) to each of them. The soft fonts
 * the job downloads are listed below.
 */

import { el } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { putUserFont, removeUserFontOf, findUserFont } from '../font-store.js';

/**
 * The kind of a downloaded font for the table.
 * @param {object} f Downloaded font (Job.fonts()).
 * @returns {string} Text.
 */
export function fontKind(f) {
  if (f.format === 'xl0') return f.bitmap ? t('fonts.xlBitmap', { resolution: f.resolution }) : t('fonts.xlTrueType');
  if (f.bitmap) return t('fonts.bitmap', { height: round(f.height) });
  return f.scalable ? t('fonts.scalable', { format: f.format }) : t('fonts.otherFormat', { format: f.format });
}

/**
 * The fonts dialog.
 */
export class FontsDialog {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {() => Promise<void>} onChange Called after user fonts were added or removed.
   */
  constructor(client, onChange) {
    this.client = client;
    this.onChange = onChange;
    this.body = el('div');
    this.message = el('p', { className: 'muted', attrs: { role: 'status' } });
    const close = el('button', { className: 'btn primary', i18n: 'fonts.close', attrs: { type: 'button' }, on: { click: () => this.element.close() } });
    this.element = el('dialog', { className: 'fonts', attrs: { 'aria-labelledby': 'fonts-title' } },
      el('h2', { i18n: 'fonts.title', attrs: { id: 'fonts-title' } }),
      el('p', { className: 'muted', i18n: 'fonts.intro' }),
      this.body, this.message,
      el('div', { className: 'actions' }, close));
  }

  /**
   * Opens the dialog for a job.
   * @param {number} jobId Job id.
   * @returns {Promise<void>} Done.
   */
  async open(jobId) {
    this.jobId = jobId;
    this.message.textContent = '';
    await this.refresh();
    if (!this.element.open) this.element.showModal();
  }

  /**
   * Reloads the font lists.
   * @returns {Promise<void>} Done.
   */
  async refresh() {
    const fonts = await this.client.call('job.fonts', this.jobId);
    const parts = [el('h3', { i18n: 'fonts.requested' })];
    if (!fonts.requested.length) parts.push(el('p', { className: 'muted', i18n: 'fonts.noneRequested' }));
    else {
      parts.push(el('table', { className: 'font-table' },
        el('thead', {}, el('tr', {},
          el('th', { i18n: 'fonts.colRequested' }), el('th', { i18n: 'fonts.colPages' }),
          el('th', { i18n: 'fonts.colDrawnWith' }), el('th', { i18n: 'fonts.colActions' }))),
        el('tbody', {}, ...fonts.requested.map((r) => this.#requestRow(r)))));
    }
    parts.push(el('h3', { i18n: 'fonts.soft' }));
    if (!fonts.soft.length) parts.push(el('p', { className: 'muted', i18n: 'fonts.noneSoft' }));
    else {
      parts.push(el('table', { className: 'font-table' },
        el('thead', {}, el('tr', {},
          el('th', { i18n: 'fonts.colId' }), el('th', { i18n: 'fonts.colName' }), el('th', { i18n: 'fonts.colKind' }),
          el('th', { i18n: 'fonts.colSymbolSet' }), el('th', { i18n: 'fonts.colChars' }), el('th', { i18n: 'fonts.colPages' }))),
        el('tbody', {}, ...fonts.soft.map((f) => el('tr', {},
          el('td', { text: f.format === 'xl0' ? '—' : String(f.id) }),
          el('td', { text: f.name || '—' }),
          el('td', { text: fontKind(f) }),
          el('td', { text: f.symbolSet }),
          el('td', { text: String(f.characters) }),
          el('td', { text: pageList(f.pages) }))))));
    }
    this.body.replaceChildren(...parts);
  }

  /**
   * One row of the requested fonts table.
   * @param {object} r Requested font (Job.fonts()).
   * @returns {HTMLElement} Row.
   */
  #requestRow(r) {
    const style = [r.bold ? t('fonts.bold') : '', r.italic ? t('fonts.italic') : ''].filter(Boolean).join(', ');
    const xl = typeof r.typeface === 'string'; // PCL XL fonts are requested by name
    let name;
    if (xl) name = r.typeface;
    else name = r.typefaceName ? `${r.typefaceName} (${r.typeface})` : t('fonts.typeface', { number: r.typeface });
    const facts = [r.spacing === 'fixed' ? t('fonts.fixed') : t('fonts.proportional'), r.sizes.join(', '), r.symbolSet];
    if (xl && r.known === false) facts.push(t('fonts.styleHint'));
    const requested = el('td', {},
      el('div', { text: style && !xl ? `${name}, ${style}` : name }),
      el('div', { className: 'muted', text: facts.filter(Boolean).join(' · ') }));
    const user = r.substitute.source === 'user';
    const drawn = el('td', {},
      el('span', { text: r.substitute.name }),
      el('span', { className: `badge${user ? ' user' : ''}`, i18n: user ? 'fonts.userFont' : 'fonts.substitute' }),
      user ? el('div', { className: 'muted', text: r.substitute.fileName }) : null);
    const actions = el('td', { className: 'actions-cell' });
    // user fonts replace printer fonts chosen by typeface number (PCL 5) or by name (PCL XL)
    const target = { typeface: xl ? r.typeface : r.drawnAs, bold: r.bold, italic: r.italic };
    actions.append(el('button', { className: 'btn', i18n: 'fonts.addFile', attrs: { type: 'button' }, on: { click: () => this.#addFile(target) } }));
    if (typeof globalThis.queryLocalFonts === 'function') {
      actions.append(el('button', { className: 'btn', i18n: 'fonts.useInstalled', attrs: { type: 'button' }, on: { click: () => this.#pickInstalled(target, actions) } }));
    }
    if (user) {
      actions.append(el('button', { className: 'btn', i18n: 'fonts.remove', attrs: { type: 'button' }, on: { click: () => this.#remove(r.substitute.target) } }));
    }
    return el('tr', {}, requested, el('td', { text: pageList(r.pages) }), drawn, actions);
  }

  /**
   * Lets the user choose a font file for a printer font.
   * @param {{typeface: number|string, bold: boolean, italic: boolean}} target Printer font (typeface number, or PCL XL font name).
   * @returns {void}
   */
  #addFile(target) {
    const input = el('input', { attrs: { type: 'file', accept: '.ttf,.otf,.ttc,font/ttf,font/otf,font/collection' } });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      await this.#store(target, file.name, await file.arrayBuffer(), 'file');
    });
    input.click();
  }

  /**
   * Shows a list of installed fonts (Local Font Access, FR-043) to choose from.
   * @param {{typeface: number|string, bold: boolean, italic: boolean}} target Printer font (typeface number, or PCL XL font name).
   * @param {HTMLElement} cell Cell to show the list in.
   * @returns {Promise<void>} Done.
   */
  async #pickInstalled(target, cell) {
    let list;
    try {
      list = await globalThis.queryLocalFonts();
    } catch (e) {
      this.message.textContent = t('fonts.localDenied', { message: e.message });
      return;
    }
    if (!list.length) {
      this.message.textContent = t('fonts.localNone');
      return;
    }
    cell.querySelector('.local-font-picker')?.remove();
    const select = el('select', { className: 'select' }, ...list.map((f, i) => el('option', { attrs: { value: String(i) }, text: f.fullName })));
    const use = el('button', { className: 'btn primary', i18n: 'fonts.use', attrs: { type: 'button' }, on: {
      click: async () => {
        const f = list[Number(select.value)];
        const blob = await f.blob();
        await this.#store(target, f.fullName, await blob.arrayBuffer(), 'localFont');
      },
    } });
    cell.append(el('div', { className: 'local-font-picker' }, select, use));
    select.focus();
  }

  /**
   * Stores a user font and applies it.
   * @param {{typeface: number|string, bold: boolean, italic: boolean}} target Printer font (typeface number, or PCL XL font name).
   * @param {string} fileName Name.
   * @param {ArrayBuffer} bytes Font data.
   * @param {'file'|'localFont'} source Source.
   * @returns {Promise<void>} Done.
   */
  async #store(target, fileName, bytes, source) {
    // a file that cannot be read leaves the font assigned before in place
    const before = await findUserFont(target.typeface, target.bold, target.italic);
    await putUserFont({ ...target, fileName, bytes, source });
    const errors = await this.#apply();
    const mine = errors.find((e) => e.fileName === fileName);
    if (mine) {
      if (before) await putUserFont(before);
      else await removeUserFontOf(target.typeface, target.bold, target.italic);
      await this.#apply();
      this.message.textContent = t('fonts.invalid', { name: fileName, message: mine.message });
    } else this.message.textContent = t('fonts.added', { name: fileName });
    await this.refresh();
  }

  /**
   * Removes the user font of a printer font.
   * @param {{typeface: number|string, bold: boolean, italic: boolean}} target Printer font (typeface number, or PCL XL font name).
   * @returns {Promise<void>} Done.
   */
  async #remove(target) {
    await removeUserFontOf(target.typeface, target.bold, target.italic);
    await this.#apply();
    this.message.textContent = t('fonts.removed');
    await this.refresh();
  }

  /**
   * Gives the stored user fonts to every open job.
   * @returns {Promise<{fileName: string, message: string}[]>} Fonts that could not be read.
   */
  async #apply() {
    return (await this.onChange()) ?? [];
  }
}

/**
 * Writes page numbers compactly ("1–3, 7").
 * @param {number[]} pages Sorted page numbers.
 * @returns {string} Text.
 */
export function pageList(pages) {
  const out = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(j > i ? `${pages[i]}–${pages[j]}` : String(pages[i]));
    i = j;
  }
  return out.join(', ') || '—';
}

/**
 * Rounds to two decimals.
 * @param {number|null} v Value.
 * @returns {string} Text.
 */
function round(v) {
  return v === null ? '' : String(Math.round(v * 100) / 100);
}
