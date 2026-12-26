/**
 * Resource store: soft fonts, macros, user patterns and symbol sets a job defines, each kept
 * with the byte offsets between which it exists (research R5).
 *
 * A page is drawn later and in any order, so it must see the resources as they were when the
 * page was printed: lookups take a byte offset and return the version defined before that
 * offset and not yet removed.
 */

/**
 * @typedef {object} Version
 * @property {number} definedAt Offset of the defining command.
 * @property {number} removedAt Offset of the command that removed or replaced it (Infinity).
 * @property {boolean} permanent True if a reset (Esc E, UEL) keeps it.
 * @property {*} value The resource.
 */

/** Resource kinds. */
// PCL XL session resources (data-model.md of feature 002): xlfont and xlstream keyed by name,
// xlchar by font name + character code, xlpattern by pattern ID
export const RESOURCE_KINDS = Object.freeze(['font', 'fontRef', 'macro', 'pattern', 'symbolSet', 'xlfont', 'xlchar', 'xlpattern', 'xlstream']);

/**
 * Offset-versioned resources by kind and ID.
 */
export class ResourceStore {
  constructor() {
    /** @type {Record<string, Map<number, Version[]>>} */
    this.kinds = {};
    for (const k of RESOURCE_KINDS) this.kinds[k] = new Map();
    /** @type {Map<number, string>} String macro IDs (`Esc&n#W`) in effect at macro commands, by offset. */
    this.macroNames = new Map();
    /** @type {Map<number, number>} Compression methods set by Configure Raster Data, by offset. */
    this.crdMethods = new Map();
    /**
     * Raster images as the interpreter took them while indexing: the offsets of their start and
     * end, and the transfers at which the compression method or the row count is not the one
     * the transfers before give (a macro's state restored, a Y offset). `n` transfers of a mark
     * take `step` rows each.
     * @type {{start: number, end: number, endCommand: boolean, marks: {at: number, method: number, row: number, n: number, step: number}[]}[]}
     */
    this.rasterBlocks = [];
  }

  /**
   * Defines a resource; an existing version with the same ID ends at this offset.
   * @param {string} kind Resource kind.
   * @param {number|string} id Resource ID (names for PCL XL fonts and streams).
   * @param {*} value Resource.
   * @param {number} at Offset of the defining command.
   * @returns {Version} The new version.
   */
  define(kind, id, value, at) {
    const map = this.kinds[kind];
    let list = map.get(id);
    if (!list) map.set(id, (list = []));
    const last = list[list.length - 1];
    if (last && last.removedAt === Infinity) last.removedAt = at;
    const v = { definedAt: at, removedAt: Infinity, permanent: false, value };
    list.push(v);
    return v;
  }

  /**
   * Finds the version of a resource that exists at an offset.
   * @param {string} kind Resource kind.
   * @param {number|string} id Resource ID (names for PCL XL fonts and streams).
   * @param {number} at Byte offset.
   * @returns {Version|null} The version, or null.
   */
  version(kind, id, at) {
    const list = this.kinds[kind].get(id);
    if (!list) return null;
    // binary search for the last version with definedAt <= at
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].definedAt <= at) lo = mid + 1;
      else hi = mid - 1;
    }
    const v = list[hi];
    // a resource never removed is there at any offset, the end of the job (Infinity) included
    return v && (at < v.removedAt || v.removedAt === Infinity) ? v : null;
  }

  /**
   * The value of a resource at an offset.
   * @param {string} kind Resource kind.
   * @param {number|string} id Resource ID (names for PCL XL fonts and streams).
   * @param {number} at Byte offset.
   * @returns {*} The value, or null.
   */
  get(kind, id, at) {
    return this.version(kind, id, at)?.value ?? null;
  }

  /**
   * Removes one resource.
   * @param {string} kind Resource kind.
   * @param {number|string} id Resource ID (names for PCL XL fonts and streams).
   * @param {number} at Offset of the removing command.
   * @returns {boolean} True if something was removed.
   */
  remove(kind, id, at) {
    const v = this.version(kind, id, at);
    if (!v) return false;
    v.removedAt = at;
    return true;
  }

  /**
   * Removes all resources of a kind (or only the temporary ones).
   * @param {string} kind Resource kind.
   * @param {number} at Offset of the command.
   * @param {boolean} temporaryOnly Keep permanent resources.
   * @returns {void}
   */
  removeAll(kind, at, temporaryOnly) {
    for (const list of this.kinds[kind].values()) {
      const v = list[list.length - 1];
      if (v.removedAt === Infinity && v.definedAt <= at && !(temporaryOnly && v.permanent)) v.removedAt = at;
    }
  }

  /**
   * Lists every version of a kind in definition order.
   * @param {string} kind Resource kind.
   * @returns {{id: number, version: Version}[]} Versions.
   */
  list(kind) {
    const out = [];
    for (const [id, list] of this.kinds[kind]) for (const version of list) out.push({ id, version });
    return out.sort((a, b) => a.version.definedAt - b.version.definedAt);
  }

  /**
   * IDs of a kind that exist at an offset.
   * @param {string} kind Resource kind.
   * @param {number} at Byte offset.
   * @returns {number[]} IDs.
   */
  idsAt(kind, at) {
    const out = [];
    for (const id of this.kinds[kind].keys()) if (this.version(kind, id, at)) out.push(id);
    return out;
  }
}
