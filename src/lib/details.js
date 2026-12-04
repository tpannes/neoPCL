/**
 * Job and page details for the Details panel (FR-060): the job's PJL settings, page and sheet
 * count, copies, downloaded fonts and macros and its problems; for a page its size, orientation,
 * paper source, duplex side, resolution and the fonts and macros it uses.
 */

import { pageSize, U } from './pcl/state.js';
import { HEADER_FORMATS, symbolSetName } from './fonts/soft-font.js';
import { typefaceInfo } from './fonts/typefaces.js';

const ORIENTATIONS = ['portrait', 'landscape', 'reverse portrait', 'reverse landscape'];
const DUPLEX = ['simplex', 'duplex long edge', 'duplex short edge'];
/** Paper sources (IG 7-8). */
const SOURCES = { 0: 'Eject page', 1: 'Main tray', 2: 'Manual feed', 3: 'Manual envelope feed', 4: 'Alternate tray', 5: 'Optional large tray', 6: 'Envelope feeder', 7: 'Auto select', 8: 'Tray 1' };

/**
 * The pages each resource ID is used on.
 * @param {object[]} pages Page entries.
 * @param {'fonts'|'macros'} key List on the page entry.
 * @returns {Map<number, number[]>} ID → page numbers.
 */
function pagesById(pages, key) {
  const out = new Map();
  for (const p of pages) {
    for (const id of p[key]) {
      if (!out.has(id)) out.set(id, []);
      out.get(id).push(p.number);
    }
  }
  return out;
}

/**
 * One downloaded font for the details.
 * @param {number} id Font ID.
 * @param {object} version Resource version.
 * @param {number[]} pages Pages using it.
 * @returns {object} Font facts.
 */
function fontFacts(id, version, pages) {
  const f = version.value;
  const h = f.header;
  return {
    id,
    name: h.name,
    format: h.format,
    formatName: HEADER_FORMATS[h.format] ?? 'unknown',
    bitmap: h.bitmap,
    scalable: h.scalable,
    height: h.bitmap ? round((h.height / 4) * (72 / h.yResolution), 2) : null,
    pitch: h.spacing === 0 && h.pitch ? round((4 * h.xResolution) / h.pitch, 2) : null,
    spacing: h.spacing === 0 ? 'fixed' : 'proportional',
    symbolSet: symbolSetName(h.symbolSet),
    typeface: h.typeface,
    typefaceName: typefaceInfo(h.typeface).name,
    resolution: h.bitmap ? h.xResolution : null,
    characters: f.charCount,
    bytes: (f.headerBytes?.length ?? h.size ?? 0) + f.charBytes,
    definedAt: version.definedAt,
    permanent: version.permanent,
    pages,
  };
}

/**
 * Job facts (FR-060).
 * @param {import('./job.js').Job} job Job.
 * @returns {object} Summary: name, size, state, language, page and sheet count, copies, PJL
 *   settings, counts of commands, fonts and macros, diagnostics by severity, and the lists of
 *   downloaded fonts and macros.
 */
export function jobSummary(job) {
  const ix = job.ix;
  const fontPages = pagesById(ix.pages, 'fonts');
  const macroPages = pagesById(ix.pages, 'macros');
  const fonts = ix.store.list('font').filter(({ version }) => version.value?.header)
    .map(({ id, version }) => fontFacts(id, version, fontPages.get(id) ?? []));
  const macros = ix.store.list('macro').map(({ id, version }) => ({
    id,
    bytes: version.value.end - version.value.start,
    definedAt: version.definedAt,
    permanent: version.permanent,
    pages: macroPages.get(id) ?? [],
  }));
  const settings = { ...ix.pjl.settings };
  const pageCopies = [...new Set(ix.pages.map((p) => p.copies))];
  return {
    name: job.name,
    size: job.source.size,
    state: job.state,
    language: job.language,
    pageCount: ix.pages.length,
    sheetCount: job.state === 'rejected' ? 0 : job.sheets().length,
    copies: settings.copies ?? (pageCopies.length === 1 ? pageCopies[0] : pageCopies.length ? pageCopies : 1),
    settings,
    pjlCount: ix.pjl.commands.length,
    commandCount: ix.commands.length,
    fontCount: fonts.length,
    macroCount: macros.length,
    printerFontCount: ix.fontRequests?.size ?? 0,
    fonts,
    macros,
    counts: ix.diagnostics.counts(),
  };
}

/**
 * Facts about one page (FR-060).
 * @param {import('./job.js').Job} job Job.
 * @param {object} p Page entry.
 * @returns {object} Page details.
 */
export function pageFacts(job, p) {
  const ix = job.ix;
  const n = p.number;
  const size = pageSize(p.pageSize);
  const sheet = job.sheets().find((s) => s.front === n || s.back === n);
  const fonts = p.fonts.map((id) => {
    const v = ix.store.version('font', id, p.end - 1) ?? ix.store.list('font').filter((x) => x.id === id).pop()?.version;
    return v?.value?.header ? fontFacts(id, v, [n]) : { id, name: null };
  });
  const printerFonts = [...(ix.fontRequests?.values() ?? [])].filter((r) => r.pages.has(n)).map((r) => ({
    typeface: r.typeface, typefaceName: r.typefaceName, bold: r.bold, italic: r.italic,
    spacing: r.spacing === 0 ? 'fixed' : 'proportional', symbolSet: symbolSetName(r.symbolSet), sizes: [...r.sizes],
  }));
  const snap = p.snapshot;
  return {
    number: n,
    size: size ? { code: size.code, name: size.name, widthMm: Math.round((size.width / U) * 25.4), heightMm: Math.round((size.length / U) * 25.4) } : null,
    orientation: ORIENTATIONS[p.orientation & 3],
    duplex: DUPLEX[p.duplex] ?? 'simplex',
    sheet: sheet?.number ?? null,
    side: sheet ? (sheet.back === n ? 'back' : 'front') : null,
    copies: p.copies,
    paperSource: p.paperSource ?? snap.paperSource,
    paperSourceName: SOURCES[p.paperSource ?? snap.paperSource] ?? `Tray ${p.paperSource ?? snap.paperSource}`,
    resolution: {
      pjl: ix.pjl.settings.resolution,
      unitsPerInch: Math.round(U / (p.unit ?? snap.unit)),
      raster: p.rasterRes ?? snap.rasterRes,
    },
    fonts,
    printerFonts,
    macros: [...p.macros],
    start: p.start,
    end: p.end,
    diagnostics: ix.diagnostics.list({ page: n }).length,
  };
}

/**
 * Rounds to a number of decimals.
 * @param {number} v Value.
 * @param {number} d Decimals.
 * @returns {number} Rounded value.
 */
function round(v, d) {
  const k = 10 ** d;
  return Math.round(v * k) / k;
}
