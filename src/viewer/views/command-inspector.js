/**
 * Command inspector: every PJL line, escape sequence, control code and text run of the job in
 * file order, with offset, decoded value and the bytes; it replaces the page view and the
 * Details panel while open (FR-050 … FR-055).
 *
 * The list is grouped (FR-051) into PJL, pages, and inside pages font downloads, macro
 * definitions, raster images and HP-GL/2 blocks; groups can be collapsed. It is virtual: only the
 * rows in view exist, fetched from the worker in windows, so jobs with millions of commands stay
 * responsive. With a filter (name, group, page, offset) the matching rows are listed flat.
 */

import { el, hex } from '../dom.js';
import { t } from '../i18n/i18n.js';
import { HexView } from '../components/hex-view.js';

const ROW = 24;
// PCL 5 groups, then the PCL XL operator groups (FR-053; `font` and `unknown` are shared)
const GROUPS = ['pjl', 'job', 'page', 'cursor', 'text', 'font', 'softfont', 'symbolset', 'macro', 'raster', 'area', 'printmodel', 'color', 'hpgl', 'control', 'status', 'misc', 'obsolete',
  'session', 'state', 'paint', 'image', 'stream', 'unknown'];
/** Pixels a preview is scaled to at least (small glyphs are enlarged). */
const PREVIEW_MIN = 96;
/** Pixels a preview is scaled to at most. */
const PREVIEW_MAX = 360;
/** Command views kept at most. */
const CACHE_ROWS = 20000;

/**
 * Parses an offset filter: "0x1A00", "6656", or a range "0x1A00-0x2000".
 * @param {string} s Text.
 * @returns {{from: number, to: number}|null} Range, or null if the text is not an offset.
 */
export function parseOffset(s) {
  const m = /^\s*(0x[0-9a-f]+|\d+)\s*(?:[-–]\s*(0x[0-9a-f]+|\d+))?\s*$/i.exec(s);
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] !== undefined ? Number(m[2]) : from;
  return { from: Math.min(from, to), to: Math.max(from, to) };
}

/**
 * The inspector screen.
 */
export class CommandInspector {
  /**
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {{onShowOnPage: (row: number) => void}} o Callbacks.
   */
  constructor(client, o) {
    this.client = client;
    this.o = o;
    this.cache = new Map();
    this.rows = null; // filtered rows (Uint32Array), or null for the grouped list
    this.count = 0;
    this.selected = -1;
    this.sections = [];
    this.collapsed = new Set();
    this.segments = [];
    this.starts = [];
    this.total = 0;
    /** Counts the lists shown: an answer asked for under an earlier number is out of date. */
    this.listId = 0;
    this.drawId = 0;
    this.detailId = 0;
    this.filterText = el('input', { className: 'input', attrs: { type: 'search', 'data-i18n-attr': 'placeholder:inspector.filter,aria-label:inspector.filter' } });
    this.filterText.placeholder = t('inspector.filter');
    this.groupSelect = el('select', { className: 'select', title: 'inspector.group' });
    this.pageFilter = el('input', { className: 'input narrow', attrs: { type: 'number', min: '1', 'data-i18n-attr': 'placeholder:inspector.page,aria-label:inspector.page' } });
    this.pageFilter.placeholder = t('inspector.page');
    this.offsetFilter = el('input', { className: 'input', attrs: { type: 'search', 'data-i18n-attr': 'placeholder:inspector.offsetFilter,aria-label:inspector.offsetFilter' } });
    this.offsetFilter.placeholder = t('inspector.offsetFilter');
    this.countLabel = el('span', { className: 'muted' });
    this.spacer = el('div', { className: 'spacer' });
    this.list = el('div', { className: 'vlist', attrs: { tabindex: '0', role: 'listbox', 'aria-label': t('toolbar.inspector'), 'data-i18n-attr': 'aria-label:toolbar.inspector' } }, this.spacer);
    this.hexView = new HexView(client);
    this.detail = el('div', { className: 'detail-pane' }, el('p', { className: 'muted', i18n: 'inspector.noSelection' }));
    this.element = el('div', { className: 'inspector', attrs: { hidden: '' } },
      el('div', { className: 'list-pane' },
        el('div', { className: 'filterbar' }, this.filterText, this.groupSelect, this.pageFilter, this.offsetFilter, this.countLabel),
        this.list),
      this.detail);
    this.list.addEventListener('scroll', () => this.#draw(), { passive: true });
    this.list.addEventListener('keydown', (e) => this.#onKey(e));
    let timer = 0;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.#applyFilter(), 250);
    };
    this.filterText.addEventListener('input', later);
    this.pageFilter.addEventListener('input', later);
    this.offsetFilter.addEventListener('input', later);
    this.groupSelect.addEventListener('change', () => this.#applyFilter());
    this.#fillGroups();
  }

  /**
   * Shows a job's commands.
   * @param {number} jobId Job id.
   * @returns {Promise<void>} Done.
   */
  async setJob(jobId) {
    this.jobId = jobId;
    this.cache.clear();
    this.rows = null;
    this.selected = -1;
    for (const f of [this.filterText, this.pageFilter, this.offsetFilter]) f.value = '';
    this.groupSelect.value = '';
    const id = ++this.listId;
    this.detailId++;
    const [count, sections] = await Promise.all([
      this.client.call('job.commandCount', jobId),
      this.client.call('job.outline', jobId),
    ]);
    if (id !== this.listId) return;
    this.count = count;
    this.sections = sections;
    // blocks inside pages start collapsed: a page shows its own commands and one line per block
    this.collapsed = new Set(sections.flatMap((s, i) => (s.level === 1 ? [i] : [])));
    this.detail.replaceChildren(el('p', { className: 'muted', i18n: 'inspector.noSelection' }));
    this.#layout();
  }

  /**
   * Loads the command list of the same job again (indexing has finished since it was shown);
   * filter, selection and open groups stay.
   * @returns {Promise<void>} Done.
   */
  async refresh() {
    const id = ++this.listId;
    const [count, sections] = await Promise.all([
      this.client.call('job.commandCount', this.jobId),
      this.client.call('job.outline', this.jobId),
    ]);
    if (id !== this.listId) return;
    const key = (s) => `${s.level}:${s.first}`;
    const open = new Map(this.sections.map((s, i) => [key(s), !this.collapsed.has(i)]));
    this.collapsed = new Set(sections.flatMap((s, i) => ((open.get(key(s)) ?? s.level !== 1) ? [] : [i])));
    this.count = count;
    this.sections = sections;
    this.cache.clear();
    if (this.#filter()) await this.#applyFilter(true);
    else this.#layout();
  }

  /**
   * Selects and shows a row.
   * @param {number} row Command row.
   * @param {{callRow?: number|null}} [o] The macro call that ran the command, if it was traced
   *   from a mark drawn by a macro.
   * @returns {Promise<void>} Done.
   */
  async select(row, o = {}) {
    if (this.rows && !this.rows.includes(row)) this.#clearFilter();
    this.selected = row;
    let index;
    if (this.rows) index = this.rows.indexOf(row);
    else {
      this.#expandTo(row);
      index = this.#indexOfRow(row);
    }
    const top = index * ROW - this.list.clientHeight / 3;
    this.list.scrollTop = Math.max(0, top);
    this.#draw();
    await this.#showDetail(row, o.callRow ?? null);
  }

  /**
   * Fills the group filter (after a language change too).
   * @returns {void}
   */
  #fillGroups() {
    const keep = this.groupSelect.value;
    this.groupSelect.replaceChildren(el('option', { attrs: { value: '' }, i18n: 'inspector.allGroups' }), ...GROUPS.map((g) => el('option', { attrs: { value: g }, text: g })));
    this.groupSelect.value = keep;
  }

  /**
   * Removes every filter (back to the grouped list).
   * @returns {void}
   */
  #clearFilter() {
    for (const f of [this.filterText, this.pageFilter, this.offsetFilter]) f.value = '';
    this.groupSelect.value = '';
    this.rows = null;
    this.#layout();
  }

  /**
   * The current filter, or null if none is set.
   * @returns {object|null} Filter for job.findCommands.
   */
  #filter() {
    const f = {};
    const text = this.filterText.value.trim();
    if (text) f.name = text;
    if (this.groupSelect.value) f.group = this.groupSelect.value;
    const page = Number.parseInt(this.pageFilter.value, 10);
    if (page > 0) f.page = page;
    const off = parseOffset(this.offsetFilter.value);
    this.offsetFilter.classList.toggle('invalid', this.offsetFilter.value.trim() !== '' && !off);
    if (off) {
      f.offsetFrom = off.from;
      f.offsetTo = off.to;
    }
    return Object.keys(f).length ? f : null;
  }

  /**
   * Applies the filter: the matching rows are collected in the worker. A single offset jumps to
   * the command containing it instead.
   * @param {boolean} [keep] Keep the scroll position and do not jump (the list is loaded again).
   * @returns {Promise<void>} Done.
   */
  async #applyFilter(keep = false) {
    const f = this.#filter();
    const id = ++this.listId;
    const single = f?.offsetFrom !== undefined && f.offsetFrom === f.offsetTo;
    const jump = single && Object.keys(f).length === 2;
    // after a jump the grouped list stays
    if (keep && jump && !this.rows) {
      this.#layout();
      return;
    }
    if (!keep && jump) {
      const row = await this.client.call('job.rowAt', this.jobId, f.offsetFrom);
      if (id !== this.listId) return;
      if (row >= 0) {
        this.rows = null;
        this.#layout();
        await this.select(row);
        return;
      }
    }
    if (single) {
      // a single offset with other filters: the command containing it
      const row = await this.client.call('job.rowAt', this.jobId, f.offsetFrom);
      if (id !== this.listId) return;
      if (row >= 0) {
        const [v] = await this.client.call('job.commands', this.jobId, row, 1);
        if (id !== this.listId) return;
        if (v) {
          f.offsetFrom = v.offset;
          f.offsetTo = v.offset;
        }
      }
    }
    const rows = f ? (await this.client.call('job.findCommands', this.jobId, f)).rows : null;
    if (id !== this.listId) return;
    this.rows = rows;
    if (!keep) this.list.scrollTop = 0;
    this.#layout();
  }

  /**
   * Builds the visible items of the grouped list (headers and row ranges) and sizes the list.
   * @returns {void}
   */
  #layout() {
    const segs = [];
    if (!this.rows) {
      let cur = -1;
      let topCollapsed = false;
      let topEnd = -1;
      this.sections.forEach((s, i) => {
        if (s.level === 0) {
          if (cur >= 0 && cur <= topEnd && !topCollapsed) segs.push({ from: cur, to: topEnd });
          segs.push({ header: i });
          topCollapsed = this.collapsed.has(i);
          cur = s.first;
          topEnd = s.last;
          return;
        }
        if (topCollapsed) return;
        if (s.first > cur) segs.push({ from: cur, to: s.first - 1 });
        segs.push({ header: i });
        if (!this.collapsed.has(i)) segs.push({ from: s.first, to: s.last });
        cur = s.last + 1;
      });
      if (cur >= 0 && cur <= topEnd && !topCollapsed) segs.push({ from: cur, to: topEnd });
    }
    this.segments = segs;
    this.starts = [];
    let n = 0;
    for (const s of segs) {
      this.starts.push(n);
      n += s.header !== undefined ? 1 : s.to - s.from + 1;
    }
    this.total = this.rows ? this.rows.length : n;
    this.spacer.style.height = `${this.total * ROW}px`;
    const params = { count: this.rows ? this.rows.length : this.count };
    // texts with values are kept up to date on language changes (i18n.js applyTranslations)
    this.countLabel.dataset.i18n = 'inspector.count';
    this.countLabel.dataset.i18nParams = JSON.stringify(params);
    this.countLabel.textContent = t('inspector.count', params);
    this.#draw();
  }

  /**
   * The item at a list position.
   * @param {number} i Position.
   * @returns {{row?: number, header?: number}} A command row or a section header.
   */
  #itemAt(i) {
    if (this.rows) return { row: this.rows[i] };
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (this.starts[mid] <= i) lo = mid;
      else hi = mid - 1;
    }
    const s = this.segments[lo];
    return s.header !== undefined ? { header: s.header } : { row: s.from + (i - this.starts[lo]) };
  }

  /**
   * The list position of a row in the grouped list (−1 if hidden in a collapsed group).
   * @param {number} row Row.
   * @returns {number} Position.
   */
  #indexOfRow(row) {
    for (let k = 0; k < this.segments.length; k++) {
      const s = this.segments[k];
      if (s.header === undefined && row >= s.from && row <= s.to) return this.starts[k] + row - s.from;
    }
    return -1;
  }

  /**
   * Opens the groups that contain a row.
   * @returns {void}
   * @param {number} row Row.
   */
  #expandTo(row) {
    let changed = false;
    this.sections.forEach((s, i) => {
      if (row >= s.first && row <= s.last && this.collapsed.delete(i)) changed = true;
    });
    if (changed) this.#layout();
  }

  /**
   * Opens or closes a group.
   * @param {number} i Section index.
   * @returns {void}
   */
  #toggle(i) {
    if (!this.collapsed.delete(i)) this.collapsed.add(i);
    this.#layout();
  }

  /**
   * Label of a section header.
   * @param {object} s Section.
   * @returns {HTMLElement} Label.
   */
  #sectionLabel(s) {
    return el('span', { i18n: `inspector.section.${s.type}`, params: { page: s.page, id: s.id ?? '?', count: s.count } });
  }

  /**
   * Draws the items in view, fetching missing command views.
   * @returns {Promise<void>} Done.
   */
  async #draw() {
    const first = Math.max(0, Math.floor(this.list.scrollTop / ROW) - 10);
    const last = Math.min(this.total, Math.ceil((this.list.scrollTop + this.list.clientHeight) / ROW) + 10);
    const items = [];
    for (let i = first; i < last; i++) items.push(this.#itemAt(i));
    // fetch the missing rows in runs of consecutive rows
    if (this.cache.size > CACHE_ROWS) {
      // forget the rows out of view
      const keep = new Set(items.map((it) => it.row));
      for (const row of this.cache.keys()) if (!keep.has(row)) this.cache.delete(row);
    }
    const id = ++this.drawId;
    const { jobId, listId } = this;
    const need = items.filter((it) => it.row !== undefined && !this.cache.has(it.row)).map((it) => it.row);
    for (let k = 0; k < need.length;) {
      let e = k;
      while (e + 1 < need.length && need[e + 1] === need[e] + 1) e++;
      const views = await this.client.call('job.commands', this.jobId, need[k], need[e] - need[k] + 1);
      // another job or list
      if (jobId !== this.jobId || listId !== this.listId) return;
      for (const v of views) this.cache.set(v.row, v);
      k = e + 1;
    }
    // scrolled on meanwhile: the later call draws
    if (id !== this.drawId) return;
    const nodes = [];
    items.forEach((it, k) => {
      const top = `top:${(first + k) * ROW}px`;
      if (it.header !== undefined) {
        const s = this.sections[it.header];
        const open = !this.collapsed.has(it.header);
        nodes.push(el('div', {
          className: `vrow section level${s.level}`,
          attrs: { style: top, role: 'treeitem', 'aria-expanded': String(open) },
          on: { click: () => this.#toggle(it.header) },
        },
        el('span', { className: 'twisty', text: open ? '▾' : '▸', attrs: { 'aria-hidden': 'true' } }),
        this.#sectionLabel(s),
        el('span', { className: 'muted', i18n: 'inspector.rows', params: { first: s.first, last: s.last } })));
        return;
      }
      const v = this.cache.get(it.row);
      if (!v) return;
      nodes.push(el('div', {
        className: `vrow${it.row === this.selected ? ' selected' : ''}${v.inMacro ? ' in-macro' : ''}${this.rows ? '' : ' nested'}`,
        attrs: { style: top, role: 'option', 'aria-selected': String(it.row === this.selected) },
        on: { click: () => this.select(it.row) },
      },
      el('span', { className: 'muted', text: String(it.row) }),
      el('span', { className: 'muted', text: hex(v.offset) }),
      el('span', { text: v.text }),
      el('span', { text: v.params[0]?.meaning ? `${v.name}: ${v.params[0].meaning}` : v.name }),
      el('span', { className: 'muted', text: v.page ? String(v.page) : '' })));
    });
    this.spacer.replaceChildren(...nodes);
  }

  /**
   * Moves the selection with the arrow keys (section headers are skipped).
   * @param {KeyboardEvent} e Key event.
   * @returns {void}
   */
  #onKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    let i = this.rows ? this.rows.indexOf(this.selected) : this.#indexOfRow(this.selected);
    for (i += dir; i >= 0 && i < this.total; i += dir) {
      const it = this.#itemAt(i);
      if (it.row !== undefined) {
        this.select(it.row);
        return;
      }
    }
  }

  /**
   * Shows the details of a row.
   * @param {number} row Command row.
   * @param {number|null} callRow Macro call that ran it, if traced from the page.
   * @returns {Promise<void>} Done.
   */
  async #showDetail(row, callRow) {
    const id = ++this.detailId;
    const d = await this.client.call('job.commandDetail', this.jobId, row);
    if (id !== this.detailId || row !== this.selected) return;
    const v = d.view;
    const facts = el('dl', {},
      el('dt', { i18n: 'inspector.row' }), el('dd', { text: String(v.row) }),
      el('dt', { i18n: 'inspector.offset' }), el('dd', { text: `${hex(v.offset)} (${v.offset})` }),
      el('dt', { i18n: 'inspector.length' }), el('dd', { text: String(v.length) }),
      el('dt', { i18n: 'inspector.group' }), el('dd', { text: v.group }),
      el('dt', { i18n: 'inspector.page' }), el('dd', { text: v.page ? String(v.page) : '—' }),
      el('dt', { i18n: 'inspector.reference' }), el('dd', { text: d.spec ?? '—' }));
    if (v.inMacro) facts.append(el('dt', {}), el('dd', { i18n: 'inspector.inMacro' }));
    const fields = el('dl');
    for (const f of d.fields ?? []) fields.append(el('dt', { text: f.name }), el('dd', { text: String(f.value) }));
    const links = (d.links ?? []).map((l) => ({ label: el('span', { text: l.label }), row: l.row }));
    if (callRow !== null && callRow !== undefined) links.unshift({ label: el('span', { i18n: v.inStream ? 'inspector.calledFromStream' : 'inspector.calledFrom' }), row: callRow });
    const linkBar = links.length ? el('div', { className: 'links' }, ...links.map((l) => el('button', {
      className: 'btn link', attrs: { type: 'button' }, on: { click: () => this.select(l.row) },
    }, l.label, ' → ', el('span', { i18n: 'inspector.rowN', params: { row: l.row } })))) : null;
    const actions = d.drawsOn ? el('div', { className: 'links' },
      el('button', { className: 'btn', i18n: 'inspector.showOnPage', attrs: { type: 'button' }, on: { click: () => this.o.onShowOnPage(row) } })) : null;
    // replaceChildren() would write a missing part as the text "null"
    this.detail.replaceChildren(...[
      el('h3', { text: `${v.text} — ${v.name}` }),
      el('div', { className: 'facts' }, facts, d.fields?.length ? fields : null),
      linkBar,
      actions,
      d.preview ? this.#preview(d.preview) : null,
      el('h3', { i18n: d.dataBlock ? 'inspector.hexData' : 'inspector.hex' }),
      this.hexView.element,
    ].filter(Boolean));
    // the whole command; bytes of the data block are marked
    this.hexView.show(this.jobId, v.offset, v.length, d.dataBlock ? d.dataBlock.offset : Infinity);
    this.detail.classList.add('open');
  }

  /**
   * A picture of a glyph, raster image or pattern.
   * @param {{kind: string, width: number, height: number, pixels: Uint8ClampedArray,
   *   sourceWidth?: number, sourceHeight?: number}} p Preview.
   * @returns {HTMLElement} Figure.
   */
  #preview(p) {
    const canvas = el('canvas', { className: `preview ${p.kind}` });
    canvas.width = p.width;
    canvas.height = p.height;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(p.pixels), p.width, p.height), 0, 0);
    const long = Math.max(p.width, p.height);
    let k = long < PREVIEW_MIN ? Math.ceil(PREVIEW_MIN / long) : 1;
    if (long * k > PREVIEW_MAX) k = PREVIEW_MAX / long;
    canvas.style.width = `${Math.round(p.width * k)}px`;
    canvas.style.height = `${Math.round(p.height * k)}px`;
    const size = `${p.sourceWidth ?? p.width} × ${p.sourceHeight ?? p.height}`;
    return el('figure', { className: 'preview-box' }, canvas,
      el('figcaption', { className: 'muted', i18n: `inspector.preview.${p.kind}`, params: { size } }));
  }
}
