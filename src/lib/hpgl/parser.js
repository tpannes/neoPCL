/**
 * HP-GL/2 instruction parser (TRM chapter 17, "HP-GL/2 Commands and Syntax"): splits the data
 * of an HP-GL/2 block into instructions. An instruction is a two-letter mnemonic followed by
 * parameters and an optional `;`. Parameters are numbers separated by commas or spaces; a few
 * instructions carry other data:
 *   - LB: label text up to the label terminator (default ETX, set by DT);
 *   - DT: the terminator character itself, then an optional mode;
 *   - PE: encoded polyline data up to `;` (TRM 20-34);
 *   - SM: one symbol character (TRM 22-35);
 *   - CO, BP: quoted strings, which are skipped.
 *
 * The parser is resumable: data may arrive in pieces (the job is read in slices), and an
 * instruction cut at the end of a piece is completed by the next one. At the end of a block
 * (`end()`), an unfinished instruction is taken as it is.
 */

/** Bytes that separate parameters (TRM 17-10: comma, space; other white space is ignored). */
const SEP = new Set([0x2c, 0x20, 0x09, 0x0a, 0x0d]);

/**
 * @typedef {object} Instruction
 * @property {string} op Mnemonic in upper case (e.g. "PD").
 * @property {number[]} args Numeric parameters.
 * @property {number[]|null} text Label text or symbol (LB, SM, DT), as byte codes.
 * @property {number[]|null} data Encoded bytes (PE).
 * @property {number} offset Byte offset of the mnemonic in the job.
 */

/**
 * Parser of one HP-GL/2 context; the label terminator survives from block to block like the
 * rest of the HP-GL/2 state, so the caller keeps it in the state and passes it on each call.
 */
export class HpglParser {
  /**
   * @param {(ins: Instruction) => void} onInstruction Called for each instruction.
   */
  constructor(onInstruction) {
    this.on = onInstruction;
    /** @type {number[]} Unconsumed bytes. */
    this.pending = [];
    /** Job offset of pending[0]. */
    this.base = 0;
    /** Label terminator and whether it is printed (DT mode 0). */
    this.term = 3;
  }

  /**
   * Adds bytes of the block.
   * @param {Uint8Array} bytes Buffer.
   * @param {number} start First byte.
   * @param {number} length Number of bytes.
   * @param {number} offset Job offset of bytes[start].
   * @returns {void}
   */
  feed(bytes, start, length, offset) {
    if (this.pending.length === 0) this.base = offset;
    const p = this.pending;
    for (let i = 0; i < length; i++) p.push(bytes[start + i]);
    const used = this.#run(false);
    this.#drop(used);
  }

  /**
   * Ends the block: an unfinished instruction is executed with what it has.
   * @returns {void}
   */
  end() {
    const used = this.#run(true);
    this.#drop(used);
    this.pending = [];
  }

  /**
   * Removes consumed bytes.
   * @param {number} n Number of bytes.
   * @returns {void}
   */
  #drop(n) {
    if (n <= 0) return;
    this.pending = this.pending.slice(n);
    this.base += n;
  }

  /**
   * Parses complete instructions from the pending bytes.
   * @param {boolean} final No more bytes follow.
   * @returns {number} Bytes consumed.
   */
  #run(final) {
    const b = this.pending;
    const n = b.length;
    let i = 0;
    while (i < n) {
      const c = b[i];
      if (!isLetter(c)) {
        i++; // separators, terminators and stray bytes between instructions
        continue;
      }
      if (i + 1 >= n) return final ? n : i;
      if (!isLetter(b[i + 1])) {
        i++;
        continue;
      }
      const op = String.fromCharCode(c & 0xdf, b[i + 1] & 0xdf);
      const r = this.#instruction(op, i, final);
      if (r < 0) return i;
      i = r;
    }
    return n;
  }

  /**
   * Parses one instruction starting at its mnemonic.
   * @param {string} op Mnemonic.
   * @param {number} at Index of the mnemonic in the pending bytes.
   * @param {boolean} final No more bytes follow.
   * @returns {number} Index after the instruction, or −1 if more bytes are needed.
   */
  #instruction(op, at, final) {
    const b = this.pending;
    const n = b.length;
    const offset = this.base + at;
    let i = at + 2;
    if (op === 'LB') {
      let j = i;
      while (j < n && b[j] !== this.term) j++;
      if (j >= n && !final) return -1;
      const text = b.slice(i, j);
      if (j < n && this.printTerminator) text.push(this.term);
      this.on({ op, args: [], text, data: null, offset });
      return j < n ? j + 1 : n;
    }
    if (op === 'DT') {
      // DT t[,mode]: the terminator is the byte right after DT; "DT;" restores ETX
      // the default is reported too: the HP-GL/2 state keeps it for the next block (TRM 23-44)
      if (i >= n) {
        if (!final) return -1;
        this.#setTerminator(3, 1);
        this.on({ op, args: [3, 1], text: [], data: null, offset });
        return n;
      }
      const t = b[i];
      if (t === 0x3b) {
        this.#setTerminator(3, 1);
        this.on({ op, args: [3, 1], text: [], data: null, offset });
        return i + 1;
      }
      let j = i + 1;
      let mode = 1;
      if (j >= n && !final) return -1; // the mode may follow
      if (b[j] === 0x2c) {
        j++;
        while (b[j] === 0x20) j++;
        if (j >= n && !final) return -1;
        if (b[j] === 0x30 || b[j] === 0x31) mode = b[j++] - 0x30;
      }
      if (b[j] === 0x3b) j++;
      this.#setTerminator(t, mode);
      this.on({ op, args: [t, mode], text: [t], data: null, offset });
      return j;
    }
    if (op === 'SM') {
      // SM c: one symbol; SM; turns symbol mode off
      if (i >= n) {
        if (!final) return -1;
        this.on({ op, args: [], text: null, data: null, offset });
        return n;
      }
      const c = b[i];
      if (c === 0x3b) {
        this.on({ op, args: [], text: null, data: null, offset });
        return i + 1;
      }
      let j = i + 1;
      if (b[j] === 0x3b) j++;
      this.on({ op, args: [], text: c > 0x20 ? [c] : null, data: null, offset });
      return j;
    }
    if (op === 'PE') {
      let j = i;
      while (j < n && b[j] !== 0x3b) j++;
      if (j >= n && !final) return -1;
      this.on({ op, args: [], text: null, data: b.slice(i, j), offset });
      return j < n ? j + 1 : n;
    }
    // numeric parameters (quoted strings, as in CO and BP, are skipped)
    const args = [];
    let num = '';
    let j = i;
    const push = () => {
      if (num !== '' && num !== '+' && num !== '-' && num !== '.') {
        const v = Number.parseFloat(num);
        if (Number.isFinite(v)) args.push(v);
      }
      num = '';
    };
    while (j < n) {
      const c = b[j];
      if (c === 0x22) { // quoted string
        push();
        let k = j + 1;
        while (k < n && b[k] !== 0x22) k++;
        if (k >= n) {
          if (!final) return -1;
          j = n;
          break;
        }
        j = k + 1;
        continue;
      }
      if ((c >= 0x30 && c <= 0x39) || c === 0x2e) {
        num += String.fromCharCode(c);
        j++;
        continue;
      }
      if (c === 0x2b || c === 0x2d) {
        push();
        num = String.fromCharCode(c);
        j++;
        continue;
      }
      if (SEP.has(c)) {
        push();
        j++;
        continue;
      }
      if (c === 0x3b) {
        push();
        this.on({ op, args, text: null, data: null, offset });
        return j + 1;
      }
      // a letter starts the next instruction; any other byte ends this one
      push();
      this.on({ op, args, text: null, data: null, offset });
      return j;
    }
    if (!final) return -1;
    push();
    this.on({ op, args, text: null, data: null, offset });
    return n;
  }

  /**
   * Sets the label terminator (TRM 23-44, DT).
   * @param {number} t Terminator byte.
   * @param {number} mode 0 = the terminator is printed, 1 = it is not.
   * @returns {void}
   */
  #setTerminator(t, mode) {
    this.term = t;
    this.printTerminator = mode === 0;
  }
}

/**
 * True for an ASCII letter.
 * @param {number} c Byte.
 * @returns {boolean} Letter.
 */
function isLetter(c) {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
}

/**
 * Decodes the data of a Polyline Encoded instruction (TRM 20-34): flags and base-64 (or 7-bit
 * base-32) numbers. Numbers are coordinate pairs, relative unless `=` precedes them; `<` makes
 * the next pair a pen-up move, `:` selects a pen, `>` sets the number of fractional bits and
 * `7` switches to 7-bit mode.
 * @param {number[]} d Encoded bytes.
 * @returns {{pen?: number, up: boolean, abs: boolean, x: number, y: number}[]} Steps in order
 *   (a step with `pen` selects that pen instead of moving).
 */
export function decodePE(d) {
  const out = [];
  let i = 0;
  let base32 = false;
  let frac = 0;
  let up = false;
  let abs = false;
  /**
   * Reads one encoded number.
   * @returns {number|null} Value, or null at the end of the data.
   */
  const number = () => {
    let v = 0;
    let mul = 1;
    while (i < d.length) {
      // the eighth bit has no meaning in seven-bit mode (TRM 20-35)
      const c = base32 ? d[i++] & 0x7f : d[i++];
      if (base32) {
        if (c >= 63 && c <= 94) {
          v += (c - 63) * mul;
          mul *= 32;
        } else if (c >= 95 && c <= 126) {
          v += (c - 95) * mul;
          return v & 1 ? -(v - 1) / 2 : v / 2;
        }
      } else if (c >= 63 && c <= 126) {
        v += (c - 63) * mul;
        mul *= 64;
      } else if (c >= 191 && c <= 254) {
        v += (c - 191) * mul;
        return v & 1 ? -(v - 1) / 2 : v / 2;
      }
    }
    return null;
  };
  while (i < d.length) {
    // the eighth bit of the flags is ignored (TRM 20-35); with it they are no data values
    const c = base32 || (d[i] & 0x7f) < 63 ? d[i] & 0x7f : d[i];
    if (c === 0x3a) { // ':' select pen
      i++;
      const pen = number();
      if (pen === null) break;
      out.push({ pen, up: false, abs: false, x: 0, y: 0 });
    } else if (c === 0x3c) { // '<' pen up
      i++;
      up = true;
    } else if (c === 0x3e) { // '>' fractional bits
      i++;
      const f = number();
      if (f === null) break;
      frac = Math.max(-26, Math.min(26, f)); // negative: the numbers are multiplied (TRM 20-35)
    } else if (c === 0x3d) { // '=' absolute
      i++;
      abs = true;
    } else if (c === 0x37) { // '7' seven-bit mode
      i++;
      base32 = true;
    } else if ((c >= 63 && c <= 126) || (c >= 191 && c <= 254)) {
      const x = number();
      const y = number();
      if (x === null || y === null) break;
      const k = 2 ** frac;
      out.push({ up, abs, x: x / k, y: y / k });
      up = false;
      abs = false;
    } else i++;
  }
  return out;
}
