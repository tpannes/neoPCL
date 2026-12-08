/**
 * Diagnostics: problems found while reading or drawing a job (Principle I: report, never guess).
 *
 * A diagnostic is plain data: `{ severity, code, message, params, offset, page, commandRow }`.
 * `message` is an English text for logs and tests; the viewer translates by `code` with
 * `params`. Equal problems (same code and same key parameters) are collapsed into one entry with
 * a count and the first offsets, so a job with a million unknown bytes does not produce a million
 * entries.
 */

/** Diagnostic codes and their default severity. */
export const CODES = Object.freeze({
  unknownSequence: 'warning', // escape sequence not in the registry
  malformed: 'warning', // bytes that are not a valid escape sequence
  truncated: 'error', // a data block or the job ends early
  invalidData: 'warning', // a data block whose content is not valid (e.g. bad font header)
  missingFont: 'warning', // text printed with no usable font
  missingFontId: 'warning', // font selected by an ID that was never downloaded
  missingGlyph: 'info', // a character the selected font does not have
  fontSubstituted: 'info', // a font the job selects is replaced by a substitute
  unsupportedFontFormat: 'warning', // e.g. Intellifont headers
  unsupportedSymbolSet: 'warning', // a symbol set without a Unicode table (characters mapped as Roman-8)
  hpglUnsupported: 'warning', // an HP-GL/2 instruction (or option) that is not drawn
  unsupportedLanguage: 'error', // PCL XL, PostScript, … : the section is not shown
  notPcl: 'error', // the file contains no PCL
  macroDepth: 'warning', // macro nesting deeper than the reference allows
  unknownMacro: 'warning', // a macro ID that is not defined
  unsupportedValue: 'info', // a value the viewer does not support (e.g. text parsing method 21)
  unsupportedCompression: 'warning', // raster compression method not defined
  pjlUnknown: 'info', // a PJL command the viewer does not know
  pclDialect: 'info', // a PCL dialect (PCL3GUI) read as PCL 5
  pjlVariable: 'warning', // a PJL variable not valid with its modifier (e.g. LPARM:PCL COPIES)
  // PCL XL (feature 002, data-model.md "Diagnostics"); App. K names go into the message
  unknownXlTag: 'warning', // unknown data type, attribute or operator tag; vendor-unique operator
  xlAttribute: 'error', // attribute not accepted or a required attribute missing
  xlSequence: 'error', // operator not legal in the current state
  malformedXlHeader: 'error', // stream header unreadable
  unsupportedBinding: 'error', // ASCII binding
  xlFeatureIgnored: 'info', // print-quality and status operators that are recorded only
  jpegDecode: 'error', // a JPEG block could not be decoded
  streamRecursion: 'error', // ExecStream nested deeper than 32 or recursive
});

/** Number of offsets kept per collapsed diagnostic. */
const MAX_OFFSETS = 20;

/**
 * Collects diagnostics for one job, collapsing repeats.
 */
export class DiagnosticList {
  constructor() {
    /** @type {object[]} */
    this.items = [];
    /** @type {Map<string, object>} */
    this.byKey = new Map();
  }

  /**
   * Adds a diagnostic.
   * @param {keyof typeof CODES} code Diagnostic code.
   * @param {string} message English description.
   * @param {{offset?: number, page?: number, commandRow?: number, params?: object,
   *   severity?: 'error'|'warning'|'info', key?: string}} [info] Where it happened; `key` decides
   *   which diagnostics are collapsed (default: code + message).
   * @returns {object} The (possibly collapsed) diagnostic entry.
   */
  add(code, message, info = {}) {
    const key = `${code}|${info.key ?? message}`;
    const existing = this.byKey.get(key);
    if (existing) {
      existing.count++;
      if (info.offset !== undefined && existing.offsets.length < MAX_OFFSETS) existing.offsets.push(info.offset);
      if (info.page !== undefined && !existing.pages.includes(info.page) && existing.pages.length < 1000) existing.pages.push(info.page);
      return existing;
    }
    const entry = {
      severity: info.severity ?? CODES[code] ?? 'warning',
      code,
      message,
      params: info.params ?? {},
      offset: info.offset ?? null,
      page: info.page ?? null,
      commandRow: info.commandRow ?? null,
      count: 1,
      offsets: info.offset !== undefined ? [info.offset] : [],
      pages: info.page !== undefined ? [info.page] : [],
    };
    this.items.push(entry);
    this.byKey.set(key, entry);
    return entry;
  }

  /**
   * Lists the diagnostics, optionally filtered.
   * @param {{severity?: string[], code?: string, page?: number}} [filter] Filter.
   * @returns {object[]} Matching entries (copies).
   */
  list(filter = {}) {
    return this.items
      .filter((d) => (!filter.severity || filter.severity.includes(d.severity))
        && (!filter.code || d.code === filter.code)
        && (filter.page === undefined || d.pages.includes(filter.page)))
      .map((d) => ({ ...d, params: { ...d.params }, offsets: [...d.offsets], pages: [...d.pages] }));
  }

  /**
   * Counts diagnostics by severity.
   * @returns {{error: number, warning: number, info: number}} Counts of entries (not repeats).
   */
  counts() {
    const out = { error: 0, warning: 0, info: 0 };
    for (const d of this.items) out[d.severity]++;
    return out;
  }
}
