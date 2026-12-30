/**
 * Details panel: facts about the job (PJL settings, pages, fonts, macros, problems) and about the
 * current page (size, orientation, sheet and side, fonts and macros used) (FR-060). Before a job
 * is open it says what it will show and lists the facts to come with empty values.
 */

import { el, formatBytes } from '../dom.js';
import { t, currentLanguage } from '../i18n/i18n.js';
import { pageList, fontKind } from './fonts-dialog.js';
import { codePages } from '../../lib/codepages/index.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { icon } from '../icons.js';

/** Code pages offered for the text of a font (FR-071, FR-072). */
const ENCODING_CHOICES = ['ebcdic-1141', 'ebcdic-500', 'windows-1252', 'ibm-850', 'iso-8859-15'];

/** The facts listed, with empty values, before a job is open (locale keys `details.<key>`). */
const PREVIEW_FACTS = {
  job: ['file', 'size', 'language', 'pages', 'sheets', 'copies', 'duplex', 'resolution', 'paper', 'fonts', 'macros', 'diagnostics'],
  page: ['pageSize', 'orientation', 'sheetSide', 'source', 'resolution', 'fonts', 'macros'],
};

/**
 * The panel on the right of the page view.
 */
export class DetailsPanel {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {{onShowLog?: () => void, onShowFonts?: () => void, onEncodingChange?: (font: string, codePage: string|null) => Promise<void>}} [o]
   *   Callbacks for the links to the Log Viewer and the fonts dialog, and after the user changed
   *   the code page of a font.
   */
  constructor(client, o = {}) {
    this.client = client;
    this.o = o;
    this.tab = 'job';
    this.jobTab = el('button', { i18n: 'details.job', attrs: { role: 'tab', type: 'button' }, on: { click: () => this.#select('job') } });
    this.pageTab = el('button', { i18n: 'details.page', attrs: { role: 'tab', type: 'button' }, on: { click: () => this.#select('page') } });
    this.body = el('div', { className: 'facts' });
    this.element = el('aside', { className: 'details' }, el('div', { className: 'tabs', attrs: { role: 'tablist' } }, this.jobTab, this.pageTab), this.body);
    this.#select('job');
  }

  /**
   * Shows a job.
   * @param {number} jobId Job id.
   * @param {object} summary Job summary.
   * @returns {void}
   */
  setJob(jobId, summary) {
    // the same job again (its index is complete): the page shown stays
    this.page = jobId === this.jobId ? Math.max(1, Math.min(this.page, summary.pageCount || 1)) : 1;
    this.jobId = jobId;
    this.summary = summary;
    this.#draw();
  }

  /**
   * Counts the pages found so far while the job is indexed.
   * @param {number} count Number of pages.
   * @returns {void}
   */
  setPageCount(count) {
    this.summary.pageCount = count;
  }

  /**
   * Shows the facts of a page.
   * @param {number} n Page number.
   * @returns {void}
   */
  setPage(n) {
    this.page = n;
    if (this.tab === 'page') this.#draw();
  }

  /**
   * Redraws (after a language change).
   * @returns {void}
   */
  refresh() {
    this.#draw();
  }

  /**
   * Switches tabs.
   * @param {'job'|'page'} tab Tab.
   * @returns {void}
   */
  #select(tab) {
    this.tab = tab;
    this.jobTab.setAttribute('aria-selected', String(tab === 'job'));
    this.pageTab.setAttribute('aria-selected', String(tab === 'page'));
    this.#draw();
  }

  /**
   * Fills the active tab.
   * @returns {Promise<void>} Done.
   */
  async #draw() {
    const body = this.body;
    // a later call (other tab, job, page or language) ends the ones still waiting for data
    this.drawing = (this.drawing ?? 0) + 1;
    if (!this.summary) {
      body.replaceChildren(this.#empty());
      return;
    }
    if (this.tab === 'job') await this.#drawJob(body);
    else await this.#drawPage(body);
  }

  /**
   * What the panel shows before a job is open: a short note and the facts of the active tab with
   * placeholder bars where their values will stand.
   * @returns {HTMLElement} Content.
   */
  #empty() {
    const rows = PREVIEW_FACTS[this.tab].flatMap((key, i) => [
      el('dt', { text: t(`details.${key}`) }),
      el('dd', {}, el('span', { className: 'placeholder-bar', attrs: { style: `--w: ${[70, 45, 60, 35, 55, 40][i % 6]}%` } })),
    ]);
    return el('div', { className: 'details-empty' },
      el('div', { className: 'details-empty-note' },
        el('span', { className: 'details-empty-badge', attrs: { 'aria-hidden': 'true' } }, icon('details')),
        el('strong', { text: t('details.noJob') }),
        el('span', { text: t(this.tab === 'job' ? 'details.noJobHint' : 'details.noPageHint') })),
      el('dl', { attrs: { 'aria-hidden': 'true' } }, ...rows));
  }

  /**
   * The job tab: file, pages, copies, problems, PJL settings and lines, fonts and macros.
   * @param {HTMLElement} body Tab body.
   * @returns {Promise<void>} Done.
   */
  async #drawJob(body) {
    const drawing = this.drawing;
    const s = this.summary;
    const st = s.settings ?? {};
    const c = s.counts ?? { error: 0, warning: 0, info: 0 };
    const problems = el('button', {
      className: 'btn small', text: t('status.diagnostics', { errors: c.error, warnings: c.warning, infos: c.info }),
      attrs: { type: 'button' }, on: { click: () => this.o.onShowLog?.() },
    });
    if (s.state === 'rejected') {
      body.replaceChildren(
        list([['details.file', s.name], ['details.size', formatBytes(s.size)], ['details.language', languageName(s.language)]]),
        el('p', { className: 'notice', i18n: 'details.rejected', params: { language: languageName(s.language) } }),
        el('dl', {}, el('dt', { i18n: 'details.diagnostics' }), el('dd', {}, problems)),
      );
      return;
    }
    const nodes = [
      list([
        ['details.file', s.name], ['details.size', formatBytes(s.size)], ['details.language', languageName(s.language)], ['details.pages', s.pageCount],
        ['details.sheets', s.sheetCount], ['details.copies', Array.isArray(s.copies) ? s.copies.join(', ') : s.copies],
        ['details.commands', s.commandCount === undefined ? undefined : formatNumber(s.commandCount)],
      ]),
      el('dl', {}, el('dt', { i18n: 'details.diagnostics' }), el('dd', {}, problems)),
      el('h3', { i18n: 'details.pjl' }),
      list([
        ['details.jobName', st.jobName ?? '—'], ['details.language', st.language ?? '—'], ['details.copies', st.copies ?? '—'],
        ['details.duplex', st.duplex ? t(`details.duplex.${st.duplex}`) : '—'], ['details.resolution', st.resolution ? `${st.resolution} dpi` : '—'],
        ['details.paper', st.paper ?? '—'], ['details.mediaSource', st.mediaSource ?? '—'],
      ]),
    ];
    if (this.jobId !== undefined && s.pjlCount) {
      const pjl = await this.client.call('job.pjl', this.jobId);
      if (drawing !== this.drawing) return;
      const lines = el('details', {}, el('summary', { i18n: 'details.pjlLines', params: { count: pjl.length } }),
        el('pre', { className: 'hex', text: pjl.map((p) => p.text).join('\n') }));
      nodes.push(lines);
    }
    nodes.push(el('h3', { i18n: 'details.fonts' }));
    if (s.fonts?.length) {
      nodes.push(table(['details.fontId', 'details.fontName', 'details.fontKind', 'details.fontChars', 'details.size', 'details.pages'],
        s.fonts.map((f) => [f.id, f.name || '—', fontKind(f), f.characters, formatBytes(f.bytes), pageList(f.pages)])));
    } else nodes.push(el('p', { className: 'muted', i18n: 'details.none' }));
    if (s.printerFontCount) {
      nodes.push(el('p', {}, el('span', { i18n: 'details.printerFonts', params: { count: s.printerFontCount } }), ' ',
        el('button', { className: 'btn link', i18n: 'banner.showFonts', attrs: { type: 'button' }, on: { click: () => this.o.onShowFonts?.() } })));
    }
    nodes.push(el('h3', { i18n: 'details.macros' }));
    if (s.macros?.length) {
      nodes.push(table(['details.macroId', 'details.size', 'details.pages'],
        s.macros.map((m) => [m.id, formatBytes(m.bytes), m.pages.length ? pageList(m.pages) : t('details.unused')])));
    } else nodes.push(el('p', { className: 'muted', i18n: 'details.none' }));
    body.replaceChildren(...nodes);
    if (this.jobId !== undefined) {
      const enc = await this.client.call('job.encodings', this.jobId).catch(() => []);
      if (enc.length && drawing === this.drawing && body.isConnected) body.append(...this.#encodings(enc));
    }
  }

  /**
   * The text encoding of every font, with a choice of code page (FR-071, FR-072).
   * @param {import('../../lib/text/encoding.js').EncodingChoice[]} enc Choices.
   * @returns {HTMLElement[]} Heading and list.
   */
  #encodings(enc) {
    const labels = new Map(codePages().map((c) => [c.id, c.label]));
    const dl = el('dl', { className: 'encodings' });
    for (const c of enc) {
      const auto = c.automatic ?? c;
      const autoText = auto.reason === 'glyphs' || auto.reason === 'cmap' ? t(`encoding.${auto.reason}`) : auto.codePage ? labels.get(auto.codePage) ?? auto.codePage : t('encoding.symbolSetValue', { symbolSet: auto.symbolSet });
      const select = el('select', { className: 'select', attrs: { 'aria-label': t('encoding.for', { font: c.font }) }, on: { change: () => this.#setEncoding(c.font, select.value) } },
        el('option', { attrs: { value: '' }, text: t('encoding.auto', { choice: autoText }) }),
        ...ENCODING_CHOICES.map((id) => el('option', { attrs: { value: id }, text: labels.get(id) ?? id })));
      select.value = c.reason === 'user' ? c.codePage : '';
      const reason = c.symbolFont && c.reason !== 'user' && c.reason !== 'glyphs' ? t('encoding.symbolFont') : t(`encoding.reason.${c.reason}`, { symbolSet: c.symbolSet ?? '' });
      dl.append(el('dt', { text: c.font }), el('dd', {}, select, el('div', { className: 'muted small', text: reason })));
    }
    return [el('h3', { i18n: 'encoding.title' }), el('p', { className: 'muted small', i18n: 'encoding.hint' }), dl];
  }

  /**
   * Sets or clears the code page of a font name, remembered on the device (FR-072).
   * @param {string} font Font name.
   * @param {string} codePage Code page id, or '' for the automatic choice.
   * @returns {Promise<void>} Done.
   */
  async #setEncoding(font, codePage) {
    const encodings = { ...loadPrefs().encodings };
    if (codePage) encodings[font] = codePage;
    else delete encodings[font];
    savePrefs({ encodings });
    await this.o.onEncodingChange?.(font, codePage || null);
    this.#draw();
  }

  /**
   * The page tab: size, orientation, tray, sheet side, resolution, fonts and macros of a page.
   * @param {HTMLElement} body Tab body.
   * @returns {Promise<void>} Done.
   */
  async #drawPage(body) {
    if (!this.summary.pageCount) {
      body.replaceChildren(el('p', { className: 'muted', i18n: 'details.noPages' }));
      return;
    }
    const n = this.page;
    const drawing = this.drawing;
    const d = await this.client.request({ method: 'job.pageDetails', args: [this.jobId, n], priority: 'high' });
    if (drawing !== this.drawing) return;
    const r = d.resolution;
    const nodes = [
      list([
        ['details.page', String(n)],
        ['details.pageSize', d.size ? `${d.size.name} (${d.size.widthMm} × ${d.size.heightMm} mm)` : '—'],
        ['details.orientation', t(`orientation.${d.orientation}`)],
        ['details.source', `${d.paperSourceName} (${d.paperSource})`],
        ['details.duplex', t(`duplex.${d.duplex}`)],
        ['details.sheetSide', d.sheet ? `${d.sheet} / ${t(`details.${d.side}`)}` : '—'],
        ['details.copies', d.copies],
        d.xl
          ? ['details.xlUnits', d.xl.units]
          : ['details.resolution', t('details.resolutionValue', { pjl: r.pjl ? `${r.pjl} dpi` : '—', units: r.unitsPerInch, raster: r.raster })],
        ['details.language', d.xl ? `PCL XL ${d.xl.protocol}` : 'PCL 5'],
        ...(d.xl ? [['details.mediaType', d.xl.mediaType || '—']] : []),
        ['details.bytes', `${formatNumber(d.start)} – ${formatNumber(d.end)}`],
        ['details.diagnostics', d.diagnostics],
      ]),
      el('h3', { i18n: 'details.fonts' }),
    ];
    if (d.fonts.length) {
      nodes.push(table(['details.fontId', 'details.fontName', 'details.fontKind', 'details.symbolSet'],
        d.fonts.map((f) => [f.id, f.name || '—', f.format !== undefined ? fontKind(f) : t('details.notDownloaded'), f.symbolSet ?? '—'])));
    } else nodes.push(el('p', { className: 'muted', i18n: 'details.none' }));
    if (d.printerFonts.length) {
      nodes.push(el('h3', { i18n: 'details.printerFontsTitle' }),
        table(['details.typeface', 'details.fontStyle', 'details.symbolSet', 'details.fontSizes'],
          d.printerFonts.map((f) => [f.typefaceName ? `${f.typefaceName} (${f.typeface})` : f.typeface,
            [t(`fonts.${f.spacing === 'fixed' ? 'fixed' : 'proportional'}`), f.bold ? t('fonts.bold') : '', f.italic ? t('fonts.italic') : ''].filter(Boolean).join(', '),
            f.symbolSet, f.sizes.join(', ') || '—'])));
    }
    nodes.push(el('h3', { i18n: 'details.macros' }),
      d.macros.length ? el('p', { text: d.macros.join(', ') }) : el('p', { className: 'muted', i18n: 'details.none' }));
    body.replaceChildren(...nodes);
  }
}

/**
 * A number in the notation of the interface language.
 * @param {number} n Number.
 * @returns {string} Number with thousands separators.
 */
function formatNumber(n) {
  return new Intl.NumberFormat(currentLanguage()).format(n);
}

/**
 * Display name of a printer language.
 * @param {string} lang Language id from detection.
 * @returns {string} Name.
 */
export function languageName(lang) {
  return { pcl5: 'PCL 5', pclxl: 'PCL XL', mixed: t('details.mixedLanguage'), postscript: 'PostScript', pdf: 'PDF', unknown: t('details.unknownLanguage') }[lang] ?? lang;
}

/**
 * Builds a table.
 * @param {string[]} heads Text keys of the column heads.
 * @param {any[][]} rows Cell values.
 * @returns {HTMLElement} The table.
 */
function table(heads, rows) {
  return el('table', {}, el('tr', {}, ...heads.map((h) => el('th', { i18n: h }))),
    ...rows.map((r) => el('tr', {}, ...r.map((v) => el('td', { text: String(v ?? '—') })))));
}

/**
 * Builds a definition list.
 * @param {[string, any][]} rows Pairs of text key and value.
 * @returns {HTMLElement} The list.
 */
function list(rows) {
  const dl = el('dl');
  for (const [k, v] of rows) dl.append(el('dt', { i18n: k }), el('dd', { text: String(v ?? '—') }));
  return dl;
}
