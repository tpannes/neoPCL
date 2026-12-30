/**
 * <neopcl-app>: the viewer's frame. Top bar (logo, Open, open jobs, page navigation, zoom,
 * sheets, trace, commands, export, theme, language), the main area (thumbnails,
 * page view or command inspector, Details panel), the Log Viewer and the status bar with
 * indexing progress, problem counts, the version and the info button that opens About neoPCL.
 *
 * Several jobs can be open; the job menu switches between them (FR-002). Files can be dropped
 * anywhere (FR-001).
 */

import { el, formatBytes } from '../dom.js';
import { t, applyTranslations, onLanguageChange } from '../i18n/i18n.js';
import { pickFiles, enableDrop } from '../file-open.js';
import { PageView, ZOOM_STEPS } from '../views/page-view.js';
import { ThumbnailStrip } from './thumbnail-strip.js';
import { DetailsPanel } from './details-panel.js';
import { LogViewer } from './log-viewer.js';
import { CommandInspector } from '../views/command-inspector.js';
import { CompareView } from '../views/compare-view.js';
import { ExportDialog } from './export-dialog.js';
import { FontsDialog } from './fonts-dialog.js';
import { PageSearch } from './page-search.js';
import { listUserFonts, toLibraryFonts } from '../font-store.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { VERSION } from '../../version.js';
import './settings-menu.js';
import './release-notes.js';
import { icon, toolButton, panelRail, logo } from '../icons.js';
import { AboutDialog } from './about-dialog.js';

/**
 * The main features on the start page, each with a short title (`welcome.feature.<key>`) and a
 * sentence (`.text`). Two columns filled row by row: the second entry stands at the top right.
 */
const WELCOME_FEATURES = ['view', 'performance', 'languages', 'large', 'inspect', 'structure', 'fonts', 'problems', 'search', 'sheets', 'grid', 'export', 'international', 'app'];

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
    await this.settings.attach(this);
    client.on('progress', (e) => this.#onProgress(e));
    client.on('page', (e) => this.#onPage(e));
    client.on('ready', (e) => this.#onReady(e));
    client.on('diagnostic', (e) => this.#onDiagnostic(e));
    client.on('pagesInvalidated', (e) => {
      // a code page change only changes the page text, not the drawing
      if (e.jobId === this.jobId && !e.textOnly) {
        this.pageView.invalidate();
        this.thumbs.invalidate();
      }
      this.compare.jobChanged(e.jobId);
    });
    client.on('pagesChanged', (e) => this.#onPagesChanged(e));
    client.on('error', ({ message }) => this.#status(() => t('error.workerFailed', { message })));
    onLanguageChange(() => {
      this.details.refresh();
      this.pageView.relabel();
      this.compare.relabel();
      if (!this.log.element.hidden) this.log.toggle(true);
      this.#status(this.statusText.source);
      this.#updateStatus();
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
    const brand = el('span', { className: 'brand' }, ...logo());
    // top bar as in neoAFP: logo, the views (Pages, Commands) and Fonts, the job dropdown; on the
    // right Open, language and theme. Everything about the pages is in the page toolbar below.
    const openBtn = el('button', { className: 'btn', title: 'toolbar.openTitle', attrs: { type: 'button' }, on: { click: () => pickFiles((f) => this.openFiles(f)) } });
    openBtn.append(icon('open'), el('span', { i18n: 'toolbar.open' }));
    const viewButton = (iconName, key, titleKey, onClick) => {
      const b = el('button', { className: 'view-tab', title: titleKey, attrs: { type: 'button' }, on: { click: onClick } });
      b.append(icon(iconName), el('span', { i18n: key }));
      return b;
    };
    this.pagesTab = viewButton('pages', 'toolbar.pages', 'toolbar.pagesTitle', () => this.toggleInspector(false));
    this.inspectorBtn = viewButton('table', 'toolbar.inspector', 'toolbar.inspectorTitle', () => this.toggleInspector(true));
    this.compareBtn = viewButton('compare', 'toolbar.compare', 'toolbar.compareTitle', () => this.toggleCompare(true));
    this.fontsBtn = viewButton('font', 'toolbar.fonts', 'toolbar.fontsTitle', () => this.fontsDialog.open(this.jobId));
    this.fontsBtn.setAttribute('aria-haspopup', 'dialog');
    const views = el('span', { className: 'segmented views', attrs: { role: 'group', 'aria-label': t('toolbar.views'), 'data-i18n-attr': 'aria-label:toolbar.views' } }, this.pagesTab, this.inspectorBtn, this.compareBtn, this.fontsBtn);
    this.jobSelect = el('select', { className: 'select', title: 'toolbar.job', attrs: { hidden: '' }, on: { change: () => this.showJob(Number(this.jobSelect.value)) } });

    // page navigation and zoom, built like the view toolbar of neoAFP (page-nav.js there)
    this.pageInput = el('input', { className: 'input page-input', attrs: { type: 'text', inputmode: 'numeric', 'aria-label': t('toolbar.pageNumber'), 'data-i18n-attr': 'aria-label:toolbar.pageNumber' } });
    this.pageInput.addEventListener('change', () => this.goTo(Number(this.pageInput.value)));
    this.pageOf = el('span', {});
    this.firstBtn = toolButton('first', 'toolbar.first', () => this.goTo(1));
    this.prevBtn = toolButton('previous', 'toolbar.prev', () => this.goTo(this.pageView.current - 1));
    this.nextBtn = toolButton('next', 'toolbar.next', () => this.goTo(this.pageView.current + 1));
    this.lastBtn = toolButton('last', 'toolbar.last', () => this.goTo(this.#job()?.pages.length ?? 1));
    this.navGroup = el('span', { className: 'group nav-group' }, this.firstBtn, this.prevBtn, this.pageInput, this.pageOf, this.nextBtn, this.lastBtn);

    this.fitPageBtn = toolButton('fitPage', 'toolbar.fitPage', () => this.#setZoom('fit-page'));
    this.fitWidthBtn = toolButton('fitWidth', 'toolbar.fitWidth', () => this.#setZoom('fit-width'));
    this.actualBtn = toolButton('actualSize', 'toolbar.actualSize', () => this.#setZoom(100));
    this.zoomSelect = el('select', { className: 'select zoom-select', attrs: { 'aria-label': t('toolbar.zoom'), 'data-i18n-attr': 'aria-label:toolbar.zoom' }, on: { change: () => this.#setZoom(Number(this.zoomSelect.value)) } });
    const zoomOut = toolButton('zoomOut', 'toolbar.zoomOut', () => this.#stepZoom(-1));
    const zoomIn = toolButton('zoomIn', 'toolbar.zoomIn', () => this.#stepZoom(1));
    // page layout as neoAFP's view-toggle: simplex (every page alone) left, duplex (sheets) right
    this.simplexBtn = toolButton('page', 'toolbar.viewSimplex', () => this.#setPageLayout('simplex'));
    this.duplexBtn = toolButton('sheetSides', 'toolbar.viewDuplex', () => this.#setPageLayout('auto'));
    this.layoutGroup = el('span', { className: 'segmented', attrs: { role: 'group', 'aria-label': t('toolbar.viewLayout'), 'data-i18n-attr': 'aria-label:toolbar.viewLayout' } }, this.simplexBtn, this.duplexBtn);
    this.zoomGroup = el('span', { className: 'group zoom-group' }, this.fitPageBtn, this.fitWidthBtn, this.actualBtn, zoomOut, this.zoomSelect, zoomIn);

    this.pickBtn = toolButton('inspect', 'toolbar.pickTitle', () => this.#togglePick());
    this.pickBtn.setAttribute('aria-pressed', 'false');
    this.gridBtn = toolButton('grid', 'toolbar.gridTitle', () => this.#toggleGrid());
    this.gridBtn.setAttribute('aria-pressed', 'false');
    this.measureBtn = toolButton('measure', 'toolbar.measureTitle', () => this.pageView.measure.setDrawing(!this.pageView.measure.drawing));
    this.measureBtn.setAttribute('aria-pressed', 'false');
    // shown while the job has measurements; its place stays free, so that the toolbar never wraps
    // (and the page never jumps) because of it
    this.measureClearBtn = toolButton('measureClear', 'measure.removeAll', () => this.#clearMeasures());
    this.measureClearBtn.classList.add('unused');
    this.testPrintBtn = toolButton('testPrint', 'toolbar.hideTestPrintTitle', () => this.#toggleTestPrint());
    this.testPrintBtn.setAttribute('aria-pressed', String(this.prefs.hideTestPrint));
    this.exportBtn = toolButton('download', 'toolbar.export', () => this.exportDialog.open(this.jobId, this.#job(), this.pageView.current));
    const switches = el('span', { className: 'group' }, this.layoutGroup, this.testPrintBtn, this.pickBtn, this.gridBtn, this.measureBtn, this.measureClearBtn);
    this.search = new PageSearch(this.client, {
      currentPage: () => this.pageView.current,
      onHits: (hits, position, reveal) => this.#onSearchHits(hits, position, reveal),
    });

    // language, theme, release notes and About neoPCL (as in neoAFP)
    this.settings = el('settings-menu');

    const bar = el('header', { className: 'topbar', attrs: { role: 'toolbar' } },
      brand, views, this.jobSelect, el('span', { className: 'spacer' }), openBtn, this.settings);
    // the page toolbar above the page view (neoAFP's viewer-toolbar)
    this.pageBar = el('div', { className: 'pagebar', attrs: { role: 'toolbar', 'aria-label': t('toolbar.pages'), 'data-i18n-attr': 'aria-label:toolbar.pages' } },
      this.navGroup, this.zoomGroup, switches, el('span', { className: 'group search-group' }, this.search.element, this.exportBtn));

    // main area
    this.welcome = this.#buildWelcome();
    // side panels that can be hidden (as in neoAFP): a button in the panel header hides it, the
    // rail left at the screen edge shows it again; the choice is remembered
    this.showThumbs = this.prefs.showThumbnails && !matchMedia('(max-width: 600px)').matches;
    this.showDetails = this.prefs.showDetails;
    const hideThumbs = toolButton('collapseLeft', 'panel.hideThumbnails', () => this.#showPanel('thumbs', false));
    hideThumbs.classList.add('panel-collapse');
    this.thumbs = new ThumbnailStrip(this.client, (n) => this.#onThumb(n), hideThumbs);
    this.thumbsRail = panelRail('left', 'panel.showThumbnails', () => this.#showPanel('thumbs', true));
    this.detailsRail = panelRail('right', 'panel.showDetails', () => this.#showPanel('details', true));
    this.pageView = new PageView(this.client, {
      onPageChange: (n) => this.#onPageChange(n),
      onPick: (n, hit) => this.#onPick(n, hit),
      onZoomChange: () => this.#showZoom(),
      onMeasureChange: () => this.#showMeasuring(),
    });
    this.pageView.sheetMode = this.prefs.pageView !== 'simplex';
    this.pageView.setGrid(this.prefs.showGrid);
    this.gridBtn.setAttribute('aria-pressed', String(this.prefs.showGrid));
    this.simplexBtn.setAttribute('aria-pressed', String(this.prefs.pageView === 'simplex'));
    this.duplexBtn.setAttribute('aria-pressed', String(this.prefs.pageView !== 'simplex'));
    this.details = new DetailsPanel(this.client, {
      onShowLog: () => this.log.toggle(true), onShowFonts: () => this.fontsDialog.open(this.jobId), onEncodingChange: (font, codePage) => this.#setEncoding(font, codePage),
    });
    this.inspector = new CommandInspector(this.client, {
      onShowOnPage: (row) => this.#showOnPage(row),
    });
    this.compare = new CompareView(this.client, { jobs: () => [...this.jobs.values()] });
    this.rejectedText = el('p', {});
    this.rejected = el('div', { className: 'rejected', attrs: { hidden: '', role: 'alert' } },
      el('h2', { i18n: 'rejected.title' }), this.rejectedText, el('p', { className: 'muted', i18n: 'rejected.hint' }));
    const hideDetails = toolButton('collapseRight', 'panel.hideDetails', () => this.#showPanel('details', false));
    hideDetails.classList.add('panel-collapse');
    this.details.element.querySelector('.tabs').append(hideDetails);
    this.main = el('main', { className: 'main' }, this.thumbs.element, this.thumbsRail, this.pageBar, this.pageView.element, this.welcome, this.rejected, this.details.element, this.detailsRail, this.inspector.element, this.compare.element);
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
    // About neoPCL (author, AI development, license) and the release notes, opened from the
    // settings menu as in neoAFP
    this.about = new AboutDialog();
    this.releaseNotes = el('release-notes');
    const status = el('footer', { className: 'statusbar' }, this.statusText, this.progress, this.logBtn, version);

    // before a job is open the start page takes the place of the pages (as in neoAFP)
    this.pageView.element.hidden = true;
    this.replaceChildren(bar, this.banner, this.main, this.log.element, status, this.exportDialog.element, this.fontsDialog.element, this.about.element, this.releaseNotes);
    this.#updatePanels();
    this.#showZoom();
    this.#setJobControls(false);
    this.#status(() => t('status.ready'));
  }

  /**
   * Builds the start page shown in place of the pages before a job is open (FR-004), drawn like
   * the start page of neoAFP: a printed sheet with the page shadow on the viewer's background,
   * holding the large logo, the title and summary, the drop area with the Open button, the main
   * features (title and one sentence each) and the privacy note. The thumbnails beside it show
   * sample pages and the Details panel waits for a job, so the whole viewer is visible at once.
   * @returns {HTMLElement} Start page.
   */
  #buildWelcome() {
    const drop = el('div', { className: 'drop' },
      el('span', { className: 'drop-badge', attrs: { 'aria-hidden': 'true' } }, icon('open')),
      el('p', { i18n: 'welcome.text' }),
      el('button', { className: 'btn primary', i18n: 'welcome.open', attrs: { type: 'button' }, on: { click: () => pickFiles((f) => this.openFiles(f)) } }));
    const features = el('ul', { className: 'welcome-features', attrs: { 'aria-label': t('welcome.featuresLabel'), 'data-i18n-attr': 'aria-label:welcome.featuresLabel' } },
      ...WELCOME_FEATURES.map((key) => el('li', {}, icon('check'),
        el('span', { className: 'welcome-feature' }, el('strong', { i18n: `welcome.feature.${key}` }), el('span', { i18n: `welcome.feature.${key}.text` })))));
    const sheet = el('article', { className: 'welcome-sheet', attrs: { 'aria-labelledby': 'welcome-title' } },
      shiningLogo(),
      el('h1', { i18n: 'welcome.title', attrs: { id: 'welcome-title' } }),
      drop, features,
      el('p', { className: 'privacy' }, icon('lock'), el('span', { i18n: 'welcome.privacy' })));
    return el('section', { className: 'welcome' }, sheet);
  }

  /**
   * Shows the zoom in effect (as neoAFP): the menu lists the percent steps and, when the zoom is
   * none of them (fit modes), the zoom itself in its place; the button of the mode is pressed.
   * @returns {void}
   */
  #showZoom() {
    const pv = this.pageView;
    const zoom = Math.round(pv.zoomPercent);
    const option = (z) => el('option', { attrs: { value: String(z) }, text: `${z} %` });
    const steps = ZOOM_STEPS.map(option);
    const at = ZOOM_STEPS.indexOf(zoom);
    if (at >= 0) steps[at].selected = true;
    else {
      const own = option(zoom);
      own.selected = true;
      const before = ZOOM_STEPS.findIndex((z) => z > zoom);
      steps.splice(before < 0 ? steps.length : before, 0, own);
    }
    this.zoomSelect.replaceChildren(...steps);
    this.fitPageBtn.setAttribute('aria-pressed', String(pv.zoomMode === 'fit-page'));
    this.fitWidthBtn.setAttribute('aria-pressed', String(pv.zoomMode === 'fit-width'));
    this.actualBtn.setAttribute('aria-pressed', String(pv.zoomMode === 'percent' && pv.percent === 100));
  }

  /**
   * Enables or disables the controls that need a job.
   * @param {boolean} on Job shown.
   * @returns {void}
   */
  #setJobControls(on) {
    if (!on) this.banner.hidden = true;
    this.#updateBars();
  }

  /**
   * Shows the state of the views in the top bar and the page toolbar: Commands and Fonts need a
   * job; the page toolbar is shown with the pages only (not for the command inspector or a job
   * in another language).
   * @returns {void}
   */
  #updateBars() {
    const job = this.#job();
    const rejected = job?.summary?.state === 'rejected';
    const inspector = !this.inspector.element.hidden;
    const compare = !this.compare.element.hidden;
    this.pageBar.hidden = !job || rejected || inspector || compare;
    this.inspectorBtn.disabled = !job || rejected;
    this.compareBtn.disabled = !job;
    this.fontsBtn.disabled = !job;
    this.pagesTab.disabled = !job || (rejected && !compare);
    this.pagesTab.setAttribute('aria-pressed', String(!inspector && !compare));
    this.inspectorBtn.setAttribute('aria-pressed', String(inspector));
    this.compareBtn.setAttribute('aria-pressed', String(compare));
  }

  /**
   * Shows or hides the thumbnails or the Details panel and remembers the choice.
   * @param {'thumbs'|'details'} panel Panel.
   * @param {boolean} show True to show it.
   * @returns {void}
   */
  #showPanel(panel, show) {
    if (panel === 'thumbs') {
      this.showThumbs = show;
      savePrefs({ showThumbnails: show });
    } else {
      this.showDetails = show;
      savePrefs({ showDetails: show });
    }
    this.#updatePanels();
    const rail = panel === 'thumbs' ? this.thumbsRail : this.detailsRail;
    if (show) (panel === 'thumbs' ? this.thumbs.element : this.details.element).querySelector('.panel-collapse')?.focus();
    else {
      rail.classList.add('pulse');
      rail.focus();
    }
  }

  /**
   * Shows the side panels or their rails: the thumbnails unless the job is rejected, the Details
   * panel unless the command inspector takes its place; each as the user chose.
   * @returns {void}
   */
  #updatePanels() {
    const compare = !this.compare.element.hidden;
    const rejected = Boolean(this.rejectedShown) || compare;
    const inspector = !this.inspector.element.hidden || compare;
    this.thumbs.element.hidden = rejected || !this.showThumbs;
    this.thumbsRail.hidden = rejected || this.showThumbs;
    this.details.element.hidden = inspector || !this.showDetails;
    this.detailsRail.hidden = inspector || this.showDetails;
    if (compare) this.rejected.hidden = true;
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
        // code pages the user chose per font name (FR-072)
        const { jobId } = await this.client.call('open', file, file.name, { userFonts, encodingOverrides: loadPrefs().encodings ?? {}, hideTestPrint: loadPrefs().hideTestPrint });
        // Register the job before awaiting anything else: the worker indexes right after the
        // reply, and the events of a small job arrive while a later call is still pending.
        const job = { jobId, name: file.name, pages: [], summary: null, diagnostics: [], done: 0, total: file.size };
        this.jobs.set(jobId, job);
        this.jobSelect.append(el('option', { attrs: { value: String(jobId) }, text: file.name }));
        if (firstId === null) {
          firstId = jobId;
          // the compare view stays open: the new job is offered there once it is indexed
          if (this.compare.element.hidden) this.showJob(jobId);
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
    this.welcome.hidden = true;
    this.toggleCompare(false);
    this.toggleInspector(false);
    this.#setJobControls(true);
    this.thumbs.setJob(jobId, job.pages);
    this.pageView.setJob(jobId, job.pages);
    if (job.summary?.sheetCount !== undefined) this.#loadSheets(job);
    this.details.setJob(jobId, job.summary ?? { name: job.name, size: job.total, pageCount: job.pages.length, settings: {}, counts: { error: 0, warning: 0, info: 0 } });
    this.log.set(job.diagnostics);
    this.inspector.loaded = false;
    this.pageOf.textContent = t('toolbar.pageOf', { count: job.pages.length });
    this.#onPageChange(1);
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
    job.sheets = sheets;
    if (this.jobId === job.jobId) {
      this.pageView.setSheets(sheets);
      this.thumbs.setSheets(sheets);
      this.#updateStatus();
    }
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
    this.nextBtn.disabled = this.lastBtn.disabled = this.pageView.current >= job.pages.length;
    this.details.setPageCount(job.pages.length);
    if (job.pages.length === 1) {
      this.thumbs.setActive(1);
      this.details.setPage(1);
    }
  }

  /**
   * The pages of a job begin or end elsewhere (user fonts with other widths): the views take
   * the new pages, and the page on screen stays if it still exists.
   * @param {{jobId: number, pages: object[], summary?: object}} e Event.
   * @returns {void}
   */
  #onPagesChanged(e) {
    const job = this.jobs.get(e.jobId);
    if (!job) return;
    job.pages = e.pages;
    job.sheets = null;
    if (e.summary) job.summary = e.summary;
    this.compare.jobChanged(e.jobId);
    if (e.jobId !== this.jobId) return;
    const keep = Math.min(this.pageView.current, job.pages.length);
    this.thumbs.setJob(e.jobId, job.pages);
    this.pageView.setJob(e.jobId, job.pages);
    if (job.summary) {
      this.details.setJob(e.jobId, job.summary);
      this.#loadSheets(job);
    } else this.details.setPageCount(job.pages.length);
    this.pageOf.textContent = t('toolbar.pageOf', { count: job.pages.length });
    if (keep > 1) this.pageView.goTo(keep, false);
    this.#onPageChange(Math.max(1, keep));
    this.#updateStatus();
    this.search.refresh();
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
    await this.#loadDiagnostics(job);
    this.compare.jobsChanged();
    if (e.jobId !== this.jobId) return;
    this.details.setJob(e.jobId, e.summary);
    this.#loadSheets(job);
    this.#updateStatus();
    this.#updateBanner(job);
    this.#updateRejected(job);
    this.search.refresh();
    // commands listed while indexing: show the complete list
    if (this.inspector.loaded && job.summary.state !== 'rejected') this.inspector.refresh();
  }

  /**
   * Loads the whole list of diagnostics of an indexed job.
   * @param {object} job Job record.
   * @returns {Promise<void>} Done.
   */
  async #loadDiagnostics(job) {
    job.diagnostics = await this.client.call('job.diagnostics', job.jobId);
    if (job.summary) job.summary.counts = countSeverities(job.diagnostics);
    if (job.jobId === this.jobId) this.log.set(job.diagnostics);
  }

  /**
   * Shows, in place of the pages, why a job in another language cannot be shown (FR-090).
   * @param {object} job Job record.
   * @returns {void}
   */
  #updateRejected(job) {
    const rejected = job.summary?.state === 'rejected';
    const compare = !this.compare.element.hidden;
    this.rejected.hidden = !rejected || compare;
    this.pageView.element.hidden = rejected || compare || !this.inspector.element.hidden;
    this.rejectedShown = rejected;
    this.#updatePanels();
    if (rejected) {
      const lang = job.summary.language;
      const key = lang === 'unknown' ? 'rejected.notPcl' : 'rejected.language';
      const name = { pclxl: 'PCL XL', postscript: 'PostScript', pdf: 'PDF' }[lang] ?? String(lang).toUpperCase();
      this.rejectedText.dataset.i18n = key;
      this.rejectedText.dataset.i18nParams = JSON.stringify({ name: job.name, language: name });
      this.rejectedText.textContent = t(key, { name: job.name, language: name });
    }
    this.#updateBars();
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
      const params = { count: subst.length, names: [...new Set(names)].join(', ') };
      // kept up to date on language changes
      this.bannerText.dataset.i18n = 'banner.substituted';
      this.bannerText.dataset.i18nParams = JSON.stringify(params);
      this.bannerText.textContent = t('banner.substituted', params);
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
      // a job still being indexed gets them too
      if (job.summary?.state === 'rejected') continue;
      const res = await this.client.call('job.setUserFonts', job.jobId, fonts);
      if (job.jobId === this.jobId) errors = res.errors;
      // the list names the fonts drawn instead of the printer fonts
      if (job.summary) await this.#loadDiagnostics(job);
    }
    const cur = this.#job();
    if (cur) {
      this.#updateBanner(cur);
      this.#updateStatus();
    }
    return errors;
  }

  /**
   * Sets or clears the code page of a font name in all open jobs (FR-072).
   * @param {string} font Font name.
   * @param {string|null} codePage Code page id, or null for the automatic choice.
   * @returns {Promise<void>} Done when the jobs use it.
   */
  async #setEncoding(font, codePage) {
    for (const job of this.jobs.values()) {
      if (job.summary?.state === 'rejected') continue;
      await this.client.call('job.setEncoding', job.jobId, font, codePage);
    }
    this.search.refresh();
  }

  /**
   * A diagnostic arrived: a new one, or one of the list that was found again. After indexing
   * they come from drawing pages.
   * @param {{jobId: number, index: number, diagnostic: object}} e Event.
   * @returns {void}
   */
  #onDiagnostic(e) {
    const job = this.jobs.get(e.jobId);
    if (!job) return;
    job.diagnostics[Math.min(e.index, job.diagnostics.length)] = e.diagnostic;
    if (job.summary) job.summary.counts = countSeverities(job.diagnostics);
    if (e.jobId !== this.jobId) return;
    this.log.set(job.diagnostics);
    if (job.summary) this.details.refresh();
    this.#updateStatus();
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
    else {
      // the number of sheets when the job prints duplex sheets
      const sheets = job.sheets?.some((s) => s.front && s.back) ? ` · ${t('status.sheets', { sheets: job.sheets.length })}` : '';
      this.#status(`${t('status.opened', { name: job.name, pages: job.pages.length })}${sheets} · ${formatBytes(job.total)}`);
    }
    const counts = countSeverities(job.diagnostics);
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
   * Shows a page, in place of the compare view or the inspector if one of them is open.
   * @param {number} n Page number.
   * @param {boolean} [smooth] Smooth scrolling.
   * @returns {void}
   */
  goTo(n, smooth = false) {
    const job = this.#job();
    if (!job || !job.pages.length) return;
    const k = Math.max(1, Math.min(job.pages.length, Math.trunc(n) || 1));
    if (!this.compare.element.hidden) this.toggleCompare(false);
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
    const count = this.#job()?.pages.length ?? 0;
    this.firstBtn.disabled = this.prevBtn.disabled = n <= 1;
    this.nextBtn.disabled = this.lastBtn.disabled = n >= count;
    this.thumbs.setActive(n);
    this.details.setPage(n);
  }

  /**
   * Sets the zoom.
   * @param {'fit-page'|'fit-width'|number} v Fit mode or percent.
   * @returns {void}
   */
  #setZoom(v) {
    this.pageView.setZoom(v);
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
    this.pageView.setZoom(z);
  }

  /**
   * Sets the page layout (FR-018): 'auto' shows duplex sheets side by side, 'simplex' every page
   * alone; the choice is remembered.
   * @param {'auto'|'simplex'} layout Layout.
   * @param {boolean} [save] Store the choice.
   * @returns {void}
   */
  #setPageLayout(layout, save = true) {
    this.simplexBtn.setAttribute('aria-pressed', String(layout === 'simplex'));
    this.duplexBtn.setAttribute('aria-pressed', String(layout !== 'simplex'));
    this.pageView.setSheetMode(layout !== 'simplex');
    if (save) savePrefs({ pageView: layout });
  }

  /**
   * Turns trace mode on or off.
   * @returns {void}
   */
  #togglePick() {
    this.#setPick(this.pickBtn.getAttribute('aria-pressed') !== 'true');
    // a drag on the page can only do one of both
    if (this.pageView.pick) this.pageView.measure.setDrawing(false);
  }

  /**
   * Sets trace mode.
   * @param {boolean} on True to trace the marks clicked.
   * @returns {void}
   */
  #setPick(on) {
    this.pickBtn.setAttribute('aria-pressed', String(on));
    this.pageView.setPick(on);
    if (!on) this.pageView.highlight(0, null);
  }

  /**
   * Shows the state of the measuring tool, which ends trace mode, and the button that removes all
   * measurements while there are some.
   * @returns {void}
   */
  #showMeasuring() {
    const { drawing, count } = this.pageView.measure;
    if (drawing && this.pageView.pick) this.#setPick(false);
    this.measureBtn.setAttribute('aria-pressed', String(drawing));
    this.measureClearBtn.classList.toggle('unused', count === 0);
  }

  /**
   * Removes all measurements of the job on screen.
   * @returns {void}
   */
  #clearMeasures() {
    this.pageView.measure.clear();
    // its button is gone now
    this.measureBtn.focus();
  }

  /**
   * Shows or hides the millimetre grid over the pages; the choice is remembered.
   * @returns {void}
   */
  #toggleGrid() {
    const on = this.gridBtn.getAttribute('aria-pressed') !== 'true';
    this.gridBtn.setAttribute('aria-pressed', String(on));
    this.pageView.setGrid(on);
    savePrefs({ showGrid: on });
  }

  /**
   * Hides or shows the word "TEST" drawn as a test print on the pages of every open job (as in
   * neoAFP); pages, thumbnails and exports follow. The choice is remembered.
   * @returns {Promise<void>} Done when the pages are drawn again.
   */
  async #toggleTestPrint() {
    const hide = this.testPrintBtn.getAttribute('aria-pressed') !== 'true';
    this.testPrintBtn.setAttribute('aria-pressed', String(hide));
    savePrefs({ hideTestPrint: hide });
    for (const job of this.jobs.values()) {
      if (job.summary?.state === 'rejected') continue;
      await this.client.call('job.setHideTestPrint', job.jobId, hide);
    }
    this.pageView.invalidate();
    this.thumbs.invalidate();
    this.compare.invalidate();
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
    if (!this.compare.element.hidden) this.toggleCompare(false);
    this.inspector.element.hidden = !show;
    this.pageView.element.hidden = show || !job || job.summary?.state === 'rejected';
    this.#updatePanels();
    this.#updateBars();
    if (show && !this.inspector.loaded) {
      this.inspector.loaded = true;
      await this.inspector.setJob(this.jobId);
    }
    if (!show) this.pageView.goTo(this.pageView.current);
  }

  /**
   * Shows or hides the compare view in place of the pages, thumbnails and Details panel.
   * @param {boolean} show True to show it.
   * @returns {void}
   */
  toggleCompare(show) {
    if (show === !this.compare.element.hidden) return;
    if (show && !this.#job()) return;
    if (show && !this.inspector.element.hidden) {
      this.inspector.element.hidden = true;
    }
    this.compare.show(show, this.jobId);
    const job = this.#job();
    const rejected = job?.summary?.state === 'rejected';
    this.pageView.element.hidden = show || !job || rejected || !this.inspector.element.hidden;
    if (!show && job) this.#updateRejected(job);
    this.#updatePanels();
    this.#updateBars();
    if (!show && job && !rejected && this.inspector.element.hidden) this.pageView.goTo(this.pageView.current);
  }

  /**
   * A click in trace mode found a mark: open its command.
   * @param {number} n Page number.
   * @param {object|null} hit Hit result.
   * @returns {Promise<void>} Done.
   */
  async #onPick(n, hit) {
    if (!hit) return;
    const { jobId } = this;
    await this.toggleInspector(true);
    if (jobId !== this.jobId) return; // another job was opened meanwhile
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
    const { jobId } = this;
    const row = await this.client.call('job.firstRowOfPage', jobId, n);
    if (jobId !== this.jobId) return;
    await this.inspector.select(row);
  }

  /**
   * Opens the inspector at the command containing a byte offset (from the Log Viewer).
   * @param {number} offset Byte offset.
   * @returns {Promise<void>} Done.
   */
  async #openAtOffset(offset) {
    const job = this.#job();
    // the inspector shows no job in another language
    if (!job || job.summary?.state === 'rejected') return;
    const { jobId } = this;
    const row = await this.client.call('job.rowAt', jobId, offset);
    if (row < 0 || jobId !== this.jobId) return;
    await this.toggleInspector(true);
    if (jobId !== this.jobId) return;
    await this.inspector.select(row);
  }

  /**
   * "Show on page": scrolls to the marks a command drew (FR-053).
   * @param {number} row Command row.
   * @returns {Promise<void>} Done.
   */
  async #showOnPage(row) {
    const { jobId } = this;
    const res = await this.client.call('job.marksOf', jobId, row, this.pageView.current);
    if (!res || jobId !== this.jobId) return;
    await this.toggleInspector(false);
    this.pageView.goTo(res.page);
    this.#onPageChange(res.page);
    if (res.bounds.length) {
      const b = res.bounds.reduce((a, c) => [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[2], c[2]), Math.max(a[3], c[3])]);
      this.pageView.highlight(res.page, b);
    }
  }
}

/**
 * Counts diagnostics by severity.
 * @param {{severity: 'error'|'warning'|'info'}[]} diagnostics Diagnostics.
 * @returns {{error: number, warning: number, info: number}} Counts.
 */
function countSeverities(diagnostics) {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const d of diagnostics) counts[d.severity]++;
  return counts;
}

customElements.define('neopcl-app', AppShell);
export { applyTranslations };

/**
 * The large logo with a slow glint of light gliding across it (base.css `.welcome-shine`): a
 * layer over the image, masked with the logo's own shape so the light falls only on the logo,
 * not on the box around it. Without motion when the system asks for reduced motion.
 * @returns {HTMLElement} Logo.
 */
function shiningLogo() {
  const shine = el('span', { className: 'welcome-shine', attrs: { 'aria-hidden': 'true' } });
  // the light and the dark logo have the same shape
  const mask = 'url("src/viewer/assets/logos/neopcl-logo.svg")';
  shine.style.maskImage = mask;
  shine.style.webkitMaskImage = mask;
  return el('span', { className: 'welcome-logo' }, ...logo(), shine);
}
