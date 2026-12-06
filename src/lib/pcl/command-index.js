/**
 * Command index: one row per token of the job (escape sequence part, control code, text run,
 * PJL line, data-only HP-GL/2 or foreign section, unknown bytes; for PCL XL the stream header,
 * each operator with its attribute list and each embedded data block), stored in columns of typed
 * arrays so that jobs with millions of commands stay small in memory (research R4).
 *
 * Every byte of the job belongs to exactly one row (SC-008); rows are in file order.
 */

/** Row kinds (column `kind`). */
export const KIND = Object.freeze({
  escape2: 0, param: 1, control: 2, text: 3, pjl: 4, uel: 5, hpgl: 6, foreign: 7, unknown: 8,
  // PCL XL (data-model.md "Command row"): registryId = operator tag, value = class × 10 +
  // revision (xlheader), operator tag (xlop) or data length (xldata)
  xlheader: 9, xlop: 10, xldata: 11,
});
/** Kind names by number. */
export const KIND_NAMES = Object.freeze(Object.keys(KIND));

/** Flag bits (column `flags`). */
/** `inStream`: PCL XL row inside a user-defined stream definition (ReadStream data). */
export const FLAG = Object.freeze({ inMacro: 1, truncated: 2, malformed: 4, combined: 8, signed: 16, inStream: 32 });

/**
 * Growable columnar table of commands.
 */
export class CommandIndex {
  /**
   * @param {number} [capacity] Initial number of rows.
   */
  constructor(capacity = 4096) {
    this.length = 0;
    this.#alloc(capacity);
  }

  /**
   * Allocates (or grows) the columns.
   * @param {number} capacity New capacity in rows.
   * @returns {void}
   */
  #alloc(capacity) {
    const grow = (Type, old) => {
      const a = new Type(capacity);
      if (old) a.set(old.subarray(0, this.length));
      return a;
    };
    this.offset = grow(Float64Array, this.offset); // Float64: offsets beyond 4 GB stay exact
    this.size = grow(Float64Array, this.size);
    this.kind = grow(Uint8Array, this.kind);
    this.registryId = grow(Uint16Array, this.registryId);
    this.value = grow(Float64Array, this.value);
    this.page = grow(Uint32Array, this.page);
    this.flags = grow(Uint8Array, this.flags);
    this.capacity = capacity;
  }

  /**
   * Appends a row.
   * @param {number} kind Row kind (KIND).
   * @param {number} offset Byte offset.
   * @param {number} size Length in bytes.
   * @param {number} registryId Registry entry id (0xFFFF if none).
   * @param {number} value Numeric value (NaN if none).
   * @param {number} page Page number (1-based) the row belongs to; 0 = before the first page.
   * @param {number} flags Flag bits (FLAG).
   * @returns {number} Row number.
   */
  append(kind, offset, size, registryId, value, page, flags) {
    if (this.length === this.capacity) this.#alloc(this.capacity * 2);
    const r = this.length++;
    this.kind[r] = kind;
    this.offset[r] = offset;
    this.size[r] = size;
    this.registryId[r] = registryId;
    this.value[r] = value;
    this.page[r] = page;
    this.flags[r] = flags;
    return r;
  }

  /**
   * Reads one row as an object.
   * @param {number} r Row number.
   * @returns {{row: number, kind: string, offset: number, length: number, registryId: number,
   *   value: number|null, page: number, flags: number}} Row.
   */
  row(r) {
    return {
      row: r,
      kind: KIND_NAMES[this.kind[r]],
      offset: this.offset[r],
      length: this.size[r],
      registryId: this.registryId[r],
      value: Number.isNaN(this.value[r]) ? null : this.value[r],
      page: this.page[r],
      flags: this.flags[r],
    };
  }

  /**
   * Finds the row containing a byte offset (binary search).
   * @param {number} offset Byte offset.
   * @returns {number} Row number, or −1 if the offset is before the first row or past the end.
   */
  rowAt(offset) {
    let lo = 0;
    let hi = this.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (this.offset[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    if (hi < 0) return -1;
    return offset < this.offset[hi] + this.size[hi] ? hi : -1;
  }

  /**
   * Lists the rows matching a filter.
   * @param {(r: number) => boolean} test Predicate on a row number.
   * @param {number} [from] First row to test.
   * @param {number} [limit] Maximum number of rows returned.
   * @returns {number[]} Matching row numbers.
   */
  filter(test, from = 0, limit = Infinity) {
    const out = [];
    for (let r = from; r < this.length && out.length < limit; r++) if (test(r)) out.push(r);
    return out;
  }

  /**
   * Releases unused capacity once the index is complete.
   * @returns {void}
   */
  trim() {
    if (this.capacity > this.length + 1024) this.#alloc(Math.max(16, this.length));
  }
}
