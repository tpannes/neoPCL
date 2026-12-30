/**
 * Job and page details for the Details panel (FR-060): the job's PJL settings, page and sheet
 * count, copies, downloaded fonts and macros and its problems; for a page its size, orientation,
 * paper source, duplex side, resolution and the fonts and macros it uses.
 */

import { pageSize, U } from './pcl/state.js';
import { HEADER_FORMATS, symbolSetName } from './fonts/soft-font.js';
import { typefaceInfo } from './fonts/typefaces.js';
import { enumValueName } from './pclxl/registry.js';
import { parseFontHeader } from './pclxl/fonts.js';
import { pjlSettingsAt } from './pjl/pjl.js';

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
 * The pages a font version is used on: the pages that print with it, as the index noted them,
 * else the pages that use its ID while it exists (data-model.md: resources are versioned by
 * offset, so a redefined ID does not share its pages).
 * @param {number[]} pages Pages using the ID (from pagesById).
 * @param {object[]} entries Page entries.
 * @param {{definedAt: number, removedAt: number}} version Resource version.
 * @returns {number[]} Page numbers.
 */
export function versionPages(pages, entries, version) {
  return pages.filter((n) => {
    const p = entries[n - 1];
    // the index notes the versions a page prints with
    if (p?.fontDefs) return p.fontDefs.includes(version.definedAt);
    return !p || (version.definedAt < p.end && version.removedAt > p.start);
  });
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
    definedAt: Math.floor(version.definedAt), // a macro defines it inside its call (resourceOffset())
    permanent: version.permanent,
    pages,
  };
}

/**
 * What the header of a font downloaded to PCL XL says.
 * @param {string} id Font name.
 * @param {object} version Resource version.
 * @returns {object} Name, format, kind, symbol set and resolution.
 */
function xlFontFacts(id, version) {
  const h = parseFontHeader(version.value.header);
  return {
    name: String(id).trim(), format: 'xl0', formatName: h.bitmap ? 'PCL XL bitmap' : 'PCL XL TrueType', bitmap: h.bitmap, scalable: !h.bitmap,
    symbolSet: symbolSetName(h.symbolSet), resolution: h.bitmap ? h.resolution : null,
  };
}

/**
 * The fonts a PCL XL job downloads (XL20 §5.7, §5.8), in the shape of fontFacts(): keyed by
 * name, format 'xl0', with the number of characters downloaded for each. A name defined again is
 * another font, with characters and pages of its own.
 * @param {object} ix Job index.
 * @returns {object[]} Font facts.
 */
export function xlSoftFonts(ix) {
  const pages = pagesById(ix.pages, 'fonts');
  return ix.store.list('xlfont').map(({ id, version }) => {
    const { header, chars = [] } = version.value;
    return {
      id, ...xlFontFacts(id, version), height: null, pitch: null, spacing: null, typeface: null, typefaceName: String(id).trim(),
      characters: chars.length, bytes: chars.reduce((n, c) => n + c.data.length, header.length),
      definedAt: Math.floor(version.definedAt), permanent: version.permanent, pages: versionPages(pages.get(id) ?? [], ix.pages, version),
    };
  });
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
    .map(({ id, version }) => fontFacts(id, version, versionPages(fontPages.get(id) ?? [], ix.pages, version)))
    .concat(xlSoftFonts(ix));
  const macros = ix.store.list('macro').map(({ id, version }) => ({
    id,
    bytes: version.value.bytes.length,
    definedAt: Math.floor(version.definedAt), // a PCL XL stream defines it at its ExecStream
    permanent: version.permanent,
    pages: (macroPages.get(id) ?? []).filter((n) => ix.pages[n - 1]?.macroDefs?.includes(version.definedAt) ?? true),
  }));
  const settings = { ...ix.pjl.settings };
  const pageCopies = [...new Set(ix.pages.map((p) => p.copies).filter((n) => n !== undefined))];
  return {
    name: job.name,
    size: job.source.size,
    state: job.state,
    language: job.language,
    // printer languages of the pages, and the PCL XL streams (feature 002, library-api.md)
    languages: [...new Set(ix.pages.map((p) => p.language ?? 'pcl5'))],
    xlStreams: (ix.xlStreams ?? []).map(({ binding, protocolClass, revision, start, end }) => ({ binding, protocolClass, revision, start, end })),
    pageCount: ix.pages.length,
    sheetCount: job.state === 'rejected' ? 0 : job.sheets().length,
    // the copies the pages print with (PJL COPIES is their default, `settings.copies`)
    copies: pageCopies.length === 1 ? pageCopies[0] : pageCopies.length ? pageCopies : settings.copies ?? 1,
    settings,
    pjlCount: ix.pjl.commands.length,
    commandCount: ix.commands.length,
    fontCount: fonts.length,
    macroCount: macros.length,
    printerFontCount: (ix.fontRequests?.size ?? 0) + (ix.xlFontRequests?.size ?? 0),
    fonts,
    macros,
    counts: ix.diagnostics.counts(),
  };
}

/**
 * Facts about a paper size.
 * @param {number} code Page size code.
 * @param {string} name Name.
 * @param {{width: number, length: number}} size Size in internal units.
 * @returns {{code: number, name: string, widthMm: number, heightMm: number, exactMm: number[]}}
 *   Name and size in whole millimetres (for display) and as it is.
 */
function paperFacts(code, name, size) {
  const exactMm = [size.width, size.length].map((v) => (v / U) * 25.4);
  return { code, name, widthMm: Math.round(exactMm[0]), heightMm: Math.round(exactMm[1]), exactMm };
}

/**
 * Facts about one page (FR-060).
 * @param {import('./job.js').Job} job Job.
 * @param {object} p Page entry.
 * @returns {object} Page details.
 */
export function pageFacts(job, p) {
  if (p.language === 'pclxl') return xlPageFacts(job, p);
  const ix = job.ix;
  const n = p.number;
  const size = p.size ?? pageSize(p.pageSize);
  const sheet = job.sheetOf(n);
  // the font versions the page printed with (the index notes them), else the one at its end
  const fonts = p.fonts.flatMap((id) => {
    const used = p.fontDefs ? ix.store.list('font').filter((x) => x.id === id && p.fontDefs.includes(x.version.definedAt)).map((x) => x.version) : [];
    const versions = used.length ? used : [ix.store.version('font', id, p.end - 1) ?? ix.store.list('font').filter((x) => x.id === id).pop()?.version];
    return versions.map((v) => (v?.value?.header ? fontFacts(id, v, [n]) : { id, name: null }));
  });
  const printerFonts = [...(ix.fontRequests?.values() ?? [])].filter((r) => r.pages.has(n)).map((r) => ({
    typeface: r.typeface, typefaceName: r.typefaceName, bold: r.bold, italic: r.italic,
    spacing: r.spacing === 0 ? 'fixed' : 'proportional', symbolSet: symbolSetName(r.symbolSet), sizes: [...r.sizes],
  }));
  const snap = p.snapshot;
  return {
    number: n,
    language: 'pcl5',
    size: size ? paperFacts(size.code, size.name, size) : null,
    orientation: ORIENTATIONS[p.orientation & 3],
    duplex: DUPLEX[p.duplex] ?? 'simplex',
    sheet: sheet?.number ?? null,
    side: sheet ? (sheet.back === n ? 'back' : 'front') : null,
    copies: p.copies,
    paperSource: p.paperSource ?? snap.paperSource,
    paperSourceName: SOURCES[p.paperSource ?? snap.paperSource] ?? `Tray ${p.paperSource ?? snap.paperSource}`,
    resolution: {
      pjl: pjlSettingsAt(ix.pjl, p.end - 1).resolution,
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

/** Names of the PCL XL Measure values (XL20 App. G). */
const MEASURES = ['inch', 'mm', '0.1 mm'];

/**
 * Facts about a PCL XL page (FR-005, contracts "pageDetails"): media from BeginPage, the stream's
 * protocol class and binding, and the session's units.
 * @param {import('./job.js').Job} job Job.
 * @param {object} p Page entry (language 'pclxl').
 * @returns {object} Page details (same fields as for PCL 5 pages plus `xl`).
 */
function xlPageFacts(job, p) {
  const ix = job.ix;
  const n = p.number;
  const x = p.xl;
  const sheet = job.sheetOf(n);
  const src = x.mediaSource ?? 0;
  const pclSource = p.pclPaperSource ?? null;
  const pjl = pjlSettingsAt(ix.pjl, p.end - 1);
  // the versions of the downloaded fonts the page selects; the other names are printer fonts
  const fonts = ix.store.list('xlfont').filter((x) => p.fontDefs.includes(x.version.definedAt))
    .map(({ id, version }) => ({ id: id.trim(), ...xlFontFacts(id, version) }));
  const printerFonts = [...(ix.xlFontRequests?.values() ?? [])].filter((r) => r.pages.has(n)).map((r) => ({
    typeface: r.name, typefaceName: null, bold: r.bold, italic: r.italic,
    spacing: r.cls === 'mono' ? 'fixed' : 'proportional', symbolSet: [...r.symbolSets].map((ss) => symbolSetName(ss)).join(', '), sizes: [],
  }));
  return {
    number: n,
    language: 'pclxl',
    size: paperFacts(p.pageSize, x.custom ? 'Custom' : x.mediaName, p.size),
    orientation: ORIENTATIONS[p.orientation & 3],
    duplex: DUPLEX[p.duplex] ?? 'simplex',
    sheet: sheet?.number ?? null,
    side: sheet ? (sheet.back === n ? 'back' : 'front') : null,
    copies: p.copies,
    // whole-job passthrough may select a PCL paper source (`Esc&l#H`, XL30 §2.2.1.2.1)
    ...(pclSource !== null
      ? { paperSource: pclSource, paperSourceName: SOURCES[pclSource] ?? `Tray ${pclSource}` }
      // eDefaultSource is the printer's default tray: the PJL MEDIASOURCE in effect for the
      // page's section of the job when it sets one
      : { paperSource: src, paperSourceName: (src === 0 && pjl.mediaSource) || (enumValueName('MediaSource', src) ?? `MediaSource ${src}`) }),
    resolution: { pjl: pjl.resolution, unitsPerInch: null, raster: null },
    xl: {
      protocol: `${x.protocolClass}.${x.revision}`,
      binding: x.binding,
      units: `${x.units[0]} × ${x.units[1]} / ${MEASURES[x.measure] ?? 'inch'}`,
      mediaType: x.mediaType,
      mediaDestination: x.mediaDestination === null || x.mediaDestination === undefined ? null
        : typeof x.mediaDestination === 'number' ? enumValueName('MediaDestination', x.mediaDestination) ?? `MediaDestination ${x.mediaDestination}` : x.mediaDestination,
      duplexBinding: x.duplexMode === null ? null : enumValueName('DuplexPageMode', x.duplexMode),
    },
    fonts,
    printerFonts,
    macros: [],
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
