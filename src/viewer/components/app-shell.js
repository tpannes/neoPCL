/**
 * <neopcl-app>: the viewer's frame. Top bar (logo, Open, open jobs, page navigation, zoom,
 * sheets, trace, commands, export, theme, language), the main area (thumbnails,
 * page view or command inspector, Details panel), the Log Viewer and the status bar with
 * indexing progress, problem counts and the version.
 *
 * Several jobs can be open; the job menu switches between them (FR-002). Files can be dropped
 * anywhere (FR-001).
 */

import { el, formatBytes } from '../dom.js';
import { t, applyTranslations, availableLanguages, setLanguage, currentLanguage, onLanguageChange } from '../i18n/i18n.js';
import { pickFiles, enableDrop } from '../file-open.js';
import { PageView, ZOOM_STEPS } from '../views/page-view.js';
import { ThumbnailStrip } from './thumbnail-strip.js';
import { DetailsPanel } from './details-panel.js';
import { LogViewer } from './log-viewer.js';
import { CommandInspector } from '../views/command-inspector.js';
import { ExportDialog } from './export-dialog.js';
import { FontsDialog } from './fonts-dialog.js';
import { PageSearch } from './page-search.js';
import { listUserFonts, toLibraryFonts } from '../font-store.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { storedTheme, nextTheme, setTheme } from '../theme.js';
import { VERSION } from '../../version.js';
import './language-menu.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Line icons on a 24 × 24 grid, same drawings as in neoAFP (icons.js there). */
const ICONS = {
  // crosshair in a circle: pick an element on the page
  inspect: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  // arrow down onto a line: export (download)
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
};

/**
 * Creates a line icon drawn with the text color.
 * @param {keyof ICONS} name Icon name.
 * @returns {SVGSVGElement} Icon (decorative; the button's tooltip names it).
 */
function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ico');
  svg.innerHTML = ICONS[name];
  return svg;
}

/**
 * The written-out neoPCL logo: one image per theme; CSS shows the one that fits the theme in effect.
 * @returns {HTMLImageElement[]} Light and dark logo.
 */
function logo() {
  return [
    el('img', { className: 'logo-light', attrs: { src: 'src/viewer/assets/logos/neopcl-logo.svg', alt: 'neoPCL' } }),
    el('img', { className: 'logo-dark', attrs: { src: 'src/viewer/assets/logos/neopcl-logo-dark.svg', alt: 'neoPCL' } }),
  ];
}

/**
 * The application frame.
 */
export class AppShell extends HTMLElement {
  /**
   * Connects the frame to the worker and builds the interface.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @returns {Promise<void>} Done.
   */
  async attach(client) {
    this.client = client;
    this.prefs = loadPrefs();
    /** @type {Map<number, {jobId: number, name: string, pages: object[], summary: object|null, diagnostics: object[], done: number, total: number}>} */
    this.jobs = new Map();
    this.jobId = null;
    this.#build();
    await this.#fillLanguages();
    client.on('progress', (e) => this.#onProgress(e));
    client.on('page', (e) => this.#onPage(e));
    client.on('ready', (e) => this.#onReady(e));
    client.on('diagnostic', (e) => this.#onDiagnostic(e));
    client.on('pagesInvalidated', (e) => {
      if (e.jobId === this.jobId) {
        this.pageView.invalidate();
        this.thumbs.invalidate();
      }
    });
    client.on('error', ({ message }) => this.#status(() => t('error.workerFailed', { message })));
    onLanguageChange(() => {
      this.details.refresh();
      if (!this.log.element.hidden) this.log.toggle(true);
      this.#status(this.statusText.source);
      this.#updateStatus();
      this.#updateThemeButton();
      this.pageOf.textContent = t('toolbar.pageOf', { count: this.#job()?.pages.length ?? 0 });
    });
    enableDrop(document.body, (files) => this.openFiles(files), () => el('div', { className: 'drop-overlay', i18n: 'drop.here' }));
  }

  // ---------------------------------------------------------------- building

  /**
   * Builds the frame's elements.
   * @returns {void}
   */
  #build() {
    const brand = el('span', { className: 'brand' }, ...logo(), el('span', { className: 'beta-badge', i18n: 'app.beta', title: 'app.betaHint' }));
    const openBtn = el('button', { className: 'btn primary', i18n: 'toolbar.open', title: 'toolbar.openTitle', attrs: { type: 'button' }, on: { click: () => pickFiles((f) => this.openFiles(f)) } });
    this.jobSelect = el('select', { className: 'select', title: 'toolbar.job', attrs: { hidden: '' }, on: { change: () => this.showJob(Number(this.jobSelect.value)) } });

    this.pageInput = el('input', { className: 'input page-input', attrs: { type: 'text', inputmode: 'numeric', 'aria-label': t('inspector.page'), 'data-i18n-attr': 'aria-label:inspector.page' } });
    this.pageInput.addEventListener('change', () => this.goTo(Number(this.pageInput.value)));
    this.pageOf = el('span', { className: 'muted' });
    const prev = el('button', { className: 'btn icon', text: '‹', title: 'toolbar.prev', attrs: { type: 'button' }, on: { click: () => this.goTo(this.pageView.current - 1) } });
    const next = el('button', { className: 'btn icon', text: '›', title: 'toolbar.next', attrs: { type: 'button' }, on: { click: () => this.goTo(this.pageView.current + 1) } });
    this.navGroup = el('span', { className: 'group' }, prev, this.pageInput, this.pageOf, next);

    this.zoomSelect = el('select', { className: 'select', on: { change: () => this.#setZoom(this.zoomSelect.value) } });
    const zoomOut = el('button', { className: 'btn icon', text: '−', title: 'toolbar.zoomOut', attrs: { type: 'button' }, on: { click: () => this.#stepZoom(-1) } });
    const zoomIn = el('button', { className: 'btn icon', text: '+', title: 'toolbar.zoomIn', attrs: { type: 'button' }, on: { click: () => this.#stepZoom(1) } });
    this.sheetBtn = el('button', { className: 'btn', i18n: 'toolbar.sheets', title: 'toolbar.sheetsTitle', attrs: { type: 'button', 'aria-pressed': String(this.prefs.pageView !== 'simplex') }, on: { click: () => this.#toggleSheets() } });
    this.zoomGroup = el('span', { className: 'group' }, zoomOut, this.zoomSelect, zoomIn, this.sheetBtn);

    this.pickBtn = el('button', { className: 'btn icon', title: 'toolbar.pickTitle', attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: () => this.#togglePick() } });
    this.pickBtn.append(icon('inspect'));
    this.inspectorBtn = el('button', { className: 'btn', i18n: 'toolbar.inspector', title: 'toolbar.inspectorTitle', attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: () => this.toggleInspector() } });
    this.exportBtn = el('button', { className: 'btn icon', title: 'toolbar.export', attrs: { type: 'button' }, on: { click: () => this.exportDialog.open(this.jobId, this.#job(), this.pageView.current) } });
    this.exportBtn.append(icon('download'));
    this.fontsBtn = el('button', { className: 'btn', i18n: 'toolbar.fonts', title: 'toolbar.fontsTitle', attrs: { type: 'button' }, on: { click: () => this.fontsDialog.open(this.jobId) } });
    this.jobGroup = el('span', { className: 'group' }, this.pickBtn, this.inspectorBtn, this.fontsBtn, this.exportBtn);
    this.search = new PageSearch(this.client, {
      currentPage: () => this.pageView.current,
      onHits: (hits, position, reveal) => this.#onSearchHits(hits, position, reveal),
    });

    this.themeBtn = el('button', { className: 'btn icon', attrs: { type: 'button' }, on: { click: () => { setTheme(nextTheme()); this.#updateThemeButton(); } } });
    this.languageMenu = el('language-menu');
    this.languageMenu.addEventListener('change', (e) => setLanguage(e.detail.tag));

    const bar = el('header', { className: 'topbar', attrs: { role: 'toolbar' } },
      brand, openBtn, this.jobSelect, el('span', { className: 'sep' }), this.navGroup, el('span', { className: 'sep' }),
      this.zoomGroup, el('span', { className: 'sep' }), this.jobGroup, el('span', { className: 'sep' }), this.search.element, el('span', { className: 'spacer' }), this.themeBtn, this.languageMenu);

    // main area
    this.welcome = this.#buildWelcome();
    this.thumbs = new ThumbnailStrip(this.client, (n) => this.#onThumb(n));
    this.pageView = new PageView(this.client, {
      onPageChange: (n) => this.#onPageChange(n),
      onPick: (n, hit) => this.#onPick(n, hit),
    });
    this.pageView.sheetMode = this.prefs.pageView !== 'simplex';
    this.details = new DetailsPanel(this.client, {
      onShowLog: () => this.log.toggle(true), onShowFonts: () => this.fontsDialog.open(this.jobId), onEncodingChange: () => this.search.refresh(),
    });
    this.inspector = new CommandInspector(this.client, {
      onBack: () => this.toggleInspector(false),
      onShowOnPage: (row) => this.#showOnPage(row),
    });
    this.rejectedText = el('p', {});
    this.rejected = el('div', { className: 'rejected', attrs: { hidden: '', role: 'alert' } },
      el('h2', { i18n: 'rejected.title' }), this.rejectedText, el('p', { className: 'muted', i18n: 'rejected.hint' }));
    this.main = el('main', { className: 'main' }, this.thumbs.element, this.pageView.element, this.rejected, this.details.element, this.inspector.element);
    this.log = new LogViewer((offset) => this.#openAtOffset(offset), (n) => this.goTo(n, true));
    this.exportDialog = new ExportDialog(this.client);
    this.fontsDialog = new FontsDialog(this.client, () => this.#applyUserFonts());
    this.bannerText = el('span', { className: 'grow' });
    this.banner = el('div', { className: 'banner', attrs: { hidden: '', role: 'status' } },
      el('span', { className: 'icon', text: '⚠', attrs: { 'aria-hidden': 'true' } }), this.bannerText,
      el('button', { className: 'btn', i18n: 'banner.showFonts', attrs: { type: 'button' }, on: { click: () => this.fontsDialog.open(this.jobId) } }));

    // status bar
    this.statusText = el('span', { className: 'grow' });
    this.progressBar = el('div');
    this.progress = el('div', { className: 'progress', attrs: { hidden: '' } }, this.progressBar);
    this.logBtn = el('button', { attrs: { type: 'button' }, on: { click: () => this.log.toggle() } });
    const version = el('span', { i18n: 'status.version', params: { version: VERSION } });
    const status = el('footer', { className: 'statusbar' }, this.statusText, this.progress, this.logBtn, version);

    this.replaceChildren(bar, this.banner, this.welcome, this.log.element, status, this.exportDialog.element, this.fontsDialog.element);
    this.#fillZoom();
    this.#setJobControls(false);
    this.#updateThemeButton();
    this.#status(() => t('status.ready'));
  }

  /**
   * Builds the welcome panel shown before a job is open (FR-004).
   * @returns {HTMLElement} Panel.
   */
  #buildWelcome() {
    const drop = el('div', { className: 'drop' },
      el('span', { className: 'welcome-logo' }, ...logo()),
      el('h1', { i18n: 'welcome.title' }),
      el('p', { i18n: 'welcome.text' }),
      el('button', { className: 'btn primary', i18n: 'welcome.open', attrs: { type: 'button' }, on: { click: () => pickFiles((f) => this.openFiles(f)) } }),
      el('p', { className: 'privacy', i18n: 'welcome.privacy' }));
    return el('section', { className: 'welcome' }, drop);
  }

  /**
   * Fills the language menu.
   * @returns {Promise<void>} Done.
   */
  async #fillLanguages() {
    const langs = await availableLanguages();
    this.languageMenu.setLanguages(langs, currentLanguage());
    this.languageMenu.hidden = langs.length < 2;
  }

  /**
   * Fills the zoom menu.
   * @returns {void}
   */
  #fillZoom() {
    const opts = [el('option', { attrs: { value: 'fit-page' }, i18n: 'toolbar.fitPage' }), el('option', { attrs: { value: 'fit-width' }, i18n: 'toolbar.fitWidth' })];
    for (const z of ZOOM_STEPS) opts.push(el('option', { attrs: { value: String(z) }, text: `${z} %` }));
    this.zoomSelect.replaceChildren(...opts);
    this.zoomSelect.value = 'fit-width';
  }

  /**
   * Shows the theme button's state.
   * @returns {void}
   */
  #updateThemeButton() {
    const th = storedTheme();
    this.themeBtn.textContent = th === 'dark' ? '☾' : th === 'light' ? '☀' : '◐';
    const key = th === 'dark' ? 'toolbar.themeDark' : th === 'light' ? 'toolbar.themeLight' : 'toolbar.themeSystem';
    this.themeBtn.title = t(key);
    this.themeBtn.setAttribute('aria-label', t(key));
  }

  /**
   * Enables or disables the controls that need a job.
   * @param {boolean} on Job shown.
   * @returns {void}
   */
  #setJobControls(on) {
    if (!on) this.banner.hidden = true;
    this.navGroup.hidden = !on;
    this.zoomGroup.hidden = !on;
    this.jobGroup.hidden = !on;
    this.search.element.hidden = !on;
    for (const sep of this.querySelectorAll('.topbar .sep')) sep.hidden = !on;
  }

  // ---------------------------------------------------------------- jobs

  /**
   * Opens files in the worker.
   * @param {File[]} files Files.
   * @returns {Promise<void>} Done.
   */
  async openFiles(files) {
    let firstId = null;
    const userFonts = toLibraryFonts(await listUserFonts());
    for (const file of files) {
      try {
        const { jobId } = await this.client.call('open', file, file.name, userFonts);
        // Register the job before awaiting anything else: the worker indexes right after the
        // reply, and the events of a small job arrive while a later call is still pending.
        const job = { jobId, name: file.name, pages: [], summary: null, diagnostics: [], done: 0, total: file.size };
        this.jobs.set(jobId, job);
        // code pages the user chose per font name (FR-072)
        this.client.call('job.setEncodings', jobId, loadPrefs().encodings).catch(() => {});
        this.jobSelect.append(el('option', { attrs: { value: String(jobId) }, text: file.name }));
        if (firstId === null) {
          firstId = jobId;
          this.showJob(jobId);
        }
      } catch (error) {
        this.#status(() => t('error.open', { name: file.name, message: error.message }));
      }
    }
    this.jobSelect.hidden = this.jobs.size < 2;
  }

  /**
   * The job on screen.
   * @returns {object|undefined} Job record.
   */
  #job() {
    return this.jobs.get(this.jobId);
  }

  /**
   * Shows a job.
   * @param {number} jobId Job id.
   * @returns {void}
   */
  showJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return;
    this.jobId = jobId;
    this.jobSelect.value = String(jobId);
    if (this.welcome.isConnected) this.welcome.replaceWith(this.main);
    this.toggleInspector(false);
    this.#setJobControls(true);
    this.thumbs.setJob(jobId, job.pages);
    this.pageView.setJob(jobId, job.pages);
    if (job.summary?.sheetCount !== undefined) this.#loadSheets(job);
    this.details.setJob(jobId, job.summary ?? { name: job.name, size: job.total, pageCount: job.pages.length, settings: {}, counts: { error: 0, warning: 0, info: 0 } });
    this.log.set(job.diagnostics);
    this.inspector.loaded = false;
    this.pageOf.textContent = t('toolbar.pageOf', { count: job.pages.length });
    this.pageInput.value = '1';
    this.#updateStatus();
    this.#updateBanner(job);
    this.#updateRejected(job);
    this.search.setJob(jobId);
  }

  /**
   * Loads the sheet grouping of a fully indexed job.
   * @param {object} job Job record.
   * @returns {Promise<void>} Done.
   */
  async #loadSheets(job) {
    const sheets = await this.client.call('job.sheets', job.jobId);
    if (this.jobId === job.jobId) this.pageView.setSheets(sheets);
  }

  /**
   * Indexing progress.
   * @param {{jobId: number, done: number, total: number}} e Event.
   * @returns {void}
   */
  #onProgress(e) {
    const job = this.jobs.get(e.jobId);
    if (!job) return;
    job.done = e.done;
    job.total = e.total;
    if (e.jobId === this.jobId) this.#updateStatus();
  }

  /**
   * A page was found while indexing.
   * @param {{jobId: number, page: object}} e Event.
   * @returns {void}
   */
  #onPage(e) {
    const job = this.jobs.get(e.jobId);
    if (!job) return;
    job.pages.push(e.page);
    if (e.jobId !== this.jobId) return;
    this.thumbs.add(e.page);
    this.pageView.addPage(e.page);
    this.pageOf.textContent = t('toolbar.pageOf', { count: job.pages.length });
    if (job.pages.length === 1) {
      this.thumbs.setActive(1);
      this.details.setPage(1);
    }
  }

  /**
   * Indexing finished.
   * @param {{jobId: number, summary: object}} e Event.
   * @returns {Promise<void>} Done.
   */
  async #onReady(e) {
    const job = this.jobs.get(e.jobId);
    if (!job) return;
    job.summary = e.summary;
    job.done = job.total;
    // the complete list (repeats collapsed; rejected jobs send no events while indexing)
    job.diagnostics = await this.client.call('job.diagnostics', e.jobId);
    if (e.jobId !== this.jobId) return;
    this.log.set(job.diagnostics);
    this.details.setJob(e.jobId, e.summary);
    this.#loadSheets(job);
    this.#updateStatus();
    this.#updateBanner(job);
    this.#updateRejected(job);
    this.search.refresh();
  }

  /**
   * Shows, in place of the pages, why a job in another language cannot be shown (FR-090).
   * @param {object} job Job record.
   * @returns {void}
   */
  #updateRejected(job) {
    const rejected = job.summary?.state === 'rejected';
    this.rejected.hidden = !rejected;
    this.pageView.element.hidden = rejected || !this.inspector.element.hidden;
    this.thumbs.element.hidden = rejected;
    if (rejected) {
      const lang = job.summary.language;
      const key = lang === 'unknown' ? 'rejected.notPcl' : 'rejected.language';
      const name = { pclxl: 'PCL XL', postscript: 'PostScript', pdf: 'PDF' }[lang] ?? lang;
      this.rejectedText.dataset.i18n = key;
      this.rejectedText.dataset.i18nParams = JSON.stringify({ name: job.name, language: name });
      this.rejectedText.textContent = t(key, { name: job.name, language: name });
      this.navGroup.hidden = true;
      this.zoomGroup.hidden = true;
      this.jobGroup.hidden = true;
      this.search.element.hidden = true;
      for (const sep of this.querySelectorAll('.topbar .sep')) sep.hidden = true;
    }
  }

  /**
   * Shows the search hits on the pages and scrolls to the current one (FR-070).
   * @param {object[]} hits Hits.
   * @param {number} position Current hit (−1: none).
   * @param {boolean} reveal Scroll to the current hit.
   * @returns {void}
   */
  #onSearchHits(hits, position, reveal) {
    if (!this.inspector.element.hidden && reveal && position >= 0) this.toggleInspector(false);
    this.pageView.setSearchHits(hits, position);
    if (reveal && position >= 0) this.pageView.revealHit(hits[position]);
  }

  /**
   * Shows the font warning when the job's printer fonts are drawn with substitutes (FR-040).
   * @param {object} job Job record.
   * @returns {Promise<void>} Done.
   */
  async #updateBanner(job) {
    if (!job.summary || job.summary.state === 'rejected') {
      this.banner.hidden = true;
      return;
    }
    const { requested } = await this.client.call('job.fonts', job.jobId);
    if (this.jobId !== job.jobId) return;
    const subst = requested.filter((r) => r.substitute.source === 'substitute');
    this.banner.hidden = subst.length === 0;
    if (subst.length) {
      const names = subst.map((r) => r.typefaceName ?? String(r.typeface));
      this.bannerText.textContent = t('banner.substituted', { count: subst.length, names: [...new Set(names)].join(', ') });
    }
  }

  /**
   * Gives the stored user fonts to every open job (after the fonts dialog changed them).
   * @returns {Promise<{fileName: string, message: string}[]>} Fonts the current job could not read.
   */
  async #applyUserFonts() {
    const fonts = toLibraryFonts(await listUserFonts());
    let errors = [];
    for (const job of this.jobs.values()) {
      if (!job.summary || job.summary.state === 'rejected') continue;
      const res = await this.client.call('job.setUserFonts', job.jobId, fonts);
      if (job.jobId === this.jobId) errors = res.errors;
    }
    const cur = this.#job();
    if (cur) this.#updateBanner(cur);
    return errors;
  }

  /**
   * A diagnostic arrived.
   * @param {{jobId: number, diagnostic: object}} e Event.
   * @returns {void}
   */
  #onDiagnostic(e) {
    const job = this.jobs.get(e.jobId);
    if (!job) return;
    job.diagnostics.push(e.diagnostic);
    if (e.jobId === this.jobId) {
      this.log.add(e.diagnostic);
      this.#updateStatus();
    }
  }

  /**
   * Updates the status bar for the job on screen.
   * @returns {void}
   */
  #updateStatus() {
    const job = this.#job();
    if (!job) {
      this.logBtn.hidden = true;
      return;
    }
    const indexing = !job.summary;
    this.progress.hidden = !indexing;
    this.progressBar.style.width = `${job.total ? (100 * job.done) / job.total : 0}%`;
    if (indexing) this.#status(t('status.indexing', { name: job.name, percent: Math.round(job.total ? (100 * job.done) / job.total : 0) }));
    else if (job.summary.state === 'rejected') this.#status([t('status.rejected', { name: job.name }), job.diagnostics[0]?.message].filter(Boolean).join(' — '));
    else this.#status(`${t('status.opened', { name: job.name, pages: job.pages.length })} · ${formatBytes(job.total)}`);
    const counts = { error: 0, warning: 0, info: 0 };
    for (const d of job.diagnostics) counts[d.severity]++;
    this.logBtn.hidden = false;
    this.logBtn.textContent = t('status.diagnostics', { errors: counts.error, warnings: counts.warning, infos: counts.info });
  }

  /**
   * Sets the status text. A function is called again when the interface language changes, so
   * a status without a job ("Ready", an error) is translated too.
   * @param {string|(() => string)} text Text, or a function returning the translated text.
   * @returns {void}
   */
  #status(text) {
    const source = typeof text === 'function' ? text : () => text;
    this.statusText.source = source;
    this.statusText.textContent = source();
  }

  // ---------------------------------------------------------------- navigation and view

  /**
   * Shows a page.
   * @param {number} n Page number.
   * @param {boolean} [smooth] Smooth scrolling.
   * @returns {void}
   */
  goTo(n, smooth = false) {
    const job = this.#job();
    if (!job || !job.pages.length) return;
    const k = Math.max(1, Math.min(job.pages.length, Math.trunc(n) || 1));
    if (!this.inspector.element.hidden) this.toggleInspector(false);
    this.pageView.goTo(k, smooth);
    this.#onPageChange(k);
  }

  /**
   * The current page changed.
   * @param {number} n Page number.
   * @returns {void}
   */
  #onPageChange(n) {
    this.pageInput.value = String(n);
    this.thumbs.setActive(n);
    this.details.setPage(n);
  }

  /**
   * Sets the zoom from the zoom menu value.
   * @param {string} v 'fit-page', 'fit-width' or a percentage.
   * @returns {void}
   */
  #setZoom(v) {
    this.pageView.setZoom(v === 'fit-page' || v === 'fit-width' ? v : Number(v));
  }

  /**
   * Zooms one step in or out.
   * @param {number} dir +1 or −1.
   * @returns {void}
   */
  #stepZoom(dir) {
    const cur = this.pageView.zoomPercent;
    const steps = dir > 0 ? ZOOM_STEPS.filter((z) => z > cur + 0.5) : ZOOM_STEPS.filter((z) => z < cur - 0.5).reverse();
    const z = steps[0];
    if (!z) return;
    this.zoomSelect.value = String(z);
    this.pageView.setZoom(z);
  }

  /**
   * Switches between duplex sheets side by side and one page after another (FR-018).
   * @returns {void}
   */
  #toggleSheets() {
    const on = this.sheetBtn.getAttribute('aria-pressed') !== 'true';
    this.sheetBtn.setAttribute('aria-pressed', String(on));
    this.pageView.setSheetMode(on);
    savePrefs({ pageView: on ? 'auto' : 'simplex' });
  }

  /**
   * Turns trace mode on or off.
   * @returns {void}
   */
  #togglePick() {
    const on = this.pickBtn.getAttribute('aria-pressed') !== 'true';
    this.pickBtn.setAttribute('aria-pressed', String(on));
    this.pageView.setPick(on);
    if (!on) this.pageView.highlight(0, null);
  }

  // ---------------------------------------------------------------- inspector

  /**
   * Shows or hides the command inspector in place of the page view and Details panel (FR-055).
   * @param {boolean} [show] Desired state (default: toggle).
   * @returns {Promise<void>} Done.
   */
  async toggleInspector(show = this.inspector.element.hidden) {
    const job = this.#job();
    if (show && (!job || job.summary?.state === 'rejected')) return;
    this.inspector.element.hidden = !show;
    this.pageView.element.hidden = show;
    this.details.element.hidden = show;
    this.inspectorBtn.setAttribute('aria-pressed', String(show));
    if (show && !this.inspector.loaded) {
      this.inspector.loaded = true;
      await this.inspector.setJob(this.jobId);
    }
    if (!show) this.pageView.goTo(this.pageView.current);
  }

  /**
   * A click in trace mode found a mark: open its command.
   * @param {number} n Page number.
   * @param {object|null} hit Hit result.
   * @returns {Promise<void>} Done.
   */
  async #onPick(n, hit) {
    if (!hit) return;
    await this.toggleInspector(true);
    await this.inspector.select(hit.commandRow, { callRow: hit.macroCallRow });
  }

  /**
   * A thumbnail was clicked: show the page, or in the inspector its first command (FR-055).
   * @param {number} n Page number.
   * @returns {Promise<void>} Done.
   */
  async #onThumb(n) {
    if (this.inspector.element.hidden) {
      this.goTo(n, true);
      return;
    }
    this.pageView.current = n;
    this.#onPageChange(n);
    const row = await this.client.call('job.firstRowOfPage', this.jobId, n);
    await this.inspector.select(row);
  }

  /**
   * Opens the inspector at the command containing a byte offset (from the Log Viewer).
   * @param {number} offset Byte offset.
   * @returns {Promise<void>} Done.
   */
  async #openAtOffset(offset) {
    const row = await this.client.call('job.rowAt', this.jobId, offset);
    if (row < 0) return;
    await this.toggleInspector(true);
    await this.inspector.select(row);
  }

  /**
   * "Show on page": scrolls to the marks a command drew (FR-053).
   * @param {number} row Command row.
   * @returns {Promise<void>} Done.
   */
  async #showOnPage(row) {
    const res = await this.client.call('job.marksOf', this.jobId, row);
    if (!res) return;
    await this.toggleInspector(false);
    this.pageView.goTo(res.page);
    this.#onPageChange(res.page);
    if (res.bounds.length) {
      const b = res.bounds.reduce((a, c) => [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[2], c[2]), Math.max(a[3], c[3])]);
      this.pageView.highlight(res.page, b);
    }
  }
}

customElements.define('neopcl-app', AppShell);
export { applyTranslations };
