/**
 * PCL tokenizer: splits a job's bytes into PJL lines, escape sequences, control codes, text runs,
 * HP-GL/2 blocks and sections in other languages (research R2, R3).
 *
 * Text follows the text parsing method (IG 5-17): with a method of more than one byte per
 * character, the bytes after a first byte belong to the character even if they look like Esc or a
 * control code; in strict 2-byte parsing escape sequences and control codes are sent after a null
 * byte. In display functions mode (IG 5-11, `Esc Y`) everything but CR and `Esc Z` is text. The
 * tokenizer asks the interpreter for both, as they change with the tokens it emits.
 *
 * Escape sequence syntax (IG chapter 4):
 * - two-character sequences: Esc followed by one character 0x30–0x7E (e.g. `Esc E`);
 * - parameterized sequences: Esc, a parameterized character 0x21–0x2F, an optional group
 *   character 0x60–0x7E, then one or more "value field + parameter character" parts. A
 *   lower-case parameter character (0x60–0x7E) continues a combined sequence, an upper-case one
 *   (0x40–0x5E) ends it (e.g. `Esc&l1o2A` = `Esc&l1O` + `Esc&l2A`);
 * - a value field holds an optional sign, digits and a decimal point; spaces before the number
 *   and between the sign and the number are skipped (`Esc*p 100X`, `Esc*p- 5X`), as the
 *   PCLParaphernalia analyser accepts them;
 * - some parts carry a data block whose length in bytes is the value (e.g. `Esc*b20W` + 20
 *   bytes); the registry's `dataKind` says which.
 * The syntax does not depend on the meaning of a command, so unknown commands are still
 * delimited correctly and never make the tokenizer lose its place.
 *
 * PCL XL parts (a job starting with a stream header, or `@PJL ENTER LANGUAGE=PCLXL`) are read
 * by the PCL XL scanner up to the UEL (research X3); its rows reach `onToken` as tokens of kind
 * `xlheader`, `xlop`, `xldata` and `xlunknown`.
 *
 * The tokenizer is resumable: feed() gets consecutive slices of the job and returns how many
 * bytes it used; the caller passes the rest again together with the next slice. Large data
 * blocks whose content is not needed (raster rows, binary configuration) may span slices: they
 * are reported once and skipped by count.
 */

import { lookupParam, lookupTwoChar, CONTROL_KEYS, BY_KEY } from './registry/index.js';
import { XlScanner } from '../pclxl/scanner.js';
import { PCL5_LANGUAGES, HPGL_LANGUAGES } from '../detect.js';
import { charSpan } from './text-parsing.js';

const ESC = 0x1b;
const CR = 0x0d;

/** Data kinds whose bytes the library reads; these blocks are kept whole in one buffer. */
const NEEDED_DATA = new Set(['fontHeader', 'charDescriptor', 'symbolSet', 'cid', 'crd', 'pattern', 'text', 'eet', 'alphaId', 'logicalPage']);
/** Largest needed data block that is collected across slices (bigger ones are skipped). */
const MAX_NEEDED = 1 << 20;
/** Control bytes that always act as control codes (never printed as text). */
const CONTROL = new Uint8Array(256);
for (const b of [0, 7, 8, 9, 10, 11, 12, 13, 14, 15]) CONTROL[b] = 1;

/**
 * @typedef {object} Token
 * @property {'pjl'|'uel'|'esc2'|'param'|'control'|'text'|'hpgl'|'hpgldata'|'foreign'|'unknown'|
 *   'xlheader'|'xlop'|'xldata'|'xlunknown'} kind Token kind (PCL XL kinds: see pclxl/scanner.js).
 * @property {number} offset Byte offset of the token in the job.
 * @property {number} length Length in bytes (including a data block).
 * @property {import('./registry/index.js').RegistryEntry|null} entry Registry entry.
 * @property {string} [param] Parameterized character.
 * @property {string} [group] Group character ("" if none).
 * @property {string} [term] Upper-case parameter character.
 * @property {number} [value] Numeric value (0 if empty).
 * @property {string} [raw] Value field as written.
 * @property {boolean} [signed] True if the value starts with + or − (relative moves).
 * @property {boolean} [combined] True if the part belongs to a combined sequence.
 * @property {number} [dataOffset] Offset of the data block.
 * @property {number} [dataLength] Declared length of the data block.
 * @property {Uint8Array|null} [data] The data block if it is a needed kind and complete.
 * @property {boolean} [truncated] True if the job ends inside the token.
 * @property {number} [byte] Control code byte.
 * @property {string} [char] Character of a two-character sequence.
 * @property {string} [text] PJL line text.
 * @property {string} [language] Language of a foreign section or of `ENTER LANGUAGE`.
 * @property {Uint8Array} [bytes] Buffer the token lies in.
 * @property {number} [start] Start of the token inside `bytes`.
 * @property {boolean} [last] True if the part ends its sequence.
 * @property {Reentry|null} [reentry] What a tokenizer that starts at `offset` has to know.
 */

/**
 * @typedef {object} Reentry How to read bytes that start inside a command.
 * @property {{param: string, group: string}} [cont] They go on in a combined sequence.
 * @property {boolean} [command] They start at an Esc whose null byte (strict 2-byte parsing,
 *   IG 5-17) lies before them.
 */

/**
 * Resumable tokenizer over consecutive slices of a job.
 */
export class Tokenizer {
  /**
   * @param {(token: Token) => void} onToken Called for each token. The token object is reused;
   *   copy what you keep.
   * @param {{startMode?: 'pcl'|'hpgl', glPersonality?: boolean, keepData?: boolean, holdData?: boolean, xlNeedData?: (opTag: number,
   *   length: number) => boolean, needData?: (entry: object|null) => boolean}} [options] Mode at the
   *   start (default PCL); `glPersonality` for a page inside the HP-GL/2 personality (Esc E stays in
   *   HP-GL/2); `keepData` keeps every data block whole (used when drawing a page, whose
   *   bytes are all in memory); `xlNeedData` decides which PCL XL data blocks are kept while
   *   indexing, `needData` which other PCL data blocks; `holdData` with
   *   `keepData` waits for the rest of a data block that does not end in the bytes fed so far.
   * @param {() => number} [options.textMethod] The text parsing method in force (default 0).
   * @param {() => boolean} [options.displayMode] Whether display functions mode is on.
   * @param {Reentry|null} [options.reentry] How the first bytes are read.
   */
  constructor(onToken, options = {}) {
    this.onToken = onToken;
    this.keepData = options.keepData === true;
    /** Keep data blocks whole across feeds too (PCL XL PassThrough blocks; see constructor). */
    this.holdData = options.holdData === true;
    /** @type {'pcl'|'pjl'|'hpgl'|'foreign'|'pclxl'} */
    this.mode = options.startMode ?? 'pcl';
    // the HP-GL/2 personality: Esc E goes on in HP-GL/2 (a page drawn within it gets it here)
    this.glPersonality = options.glPersonality === true;
    this.xlNeedData = options.xlNeedData;
    /** Asks whether the data block of a command is needed while indexing (adaptive raster rows). */
    this.needData = options.needData;
    this.textMethod = options.textMethod ?? (() => 0);
    this.displayMode = options.displayMode ?? (() => false);
    /** @type {XlScanner|null} Scanner of the current PCL XL part. */
    this.xl = null;
    /** Bytes still to skip of a data block that started in an earlier slice. */
    this.skip = 0;
    /** Start offset of the current HP-GL/2 or foreign section. */
    this.sectionStart = -1;
    this.foreignLanguage = '';
    /** True at the very start of the job (to detect PCL XL and PJL lines without a UEL). */
    this.atStart = true;
    this.token = /** @type {Token} */ ({});
    /** @type {{param: string, group: string}|null} Combined sequence to continue. */
    this.cont = options.reentry?.cont ?? null;
    /** True while the first byte is an Esc whose null byte was left out (Reentry). */
    this.atCommand = options.reentry?.command === true;
    /** True if a null byte comes before the Esc being read (strict 2-byte parsing). */
    this.lead = false;
  }

  /**
   * Emits a token built from fields (reusing one object).
   * @param {object} fields Token fields.
   * @returns {void}
   */
  #emit(fields) {
    const t = this.token;
    for (const k in t) delete t[k];
    Object.assign(t, fields);
    this.onToken(t);
  }

  /**
   * Tokenizes a slice.
   * @param {Uint8Array} buf Bytes of the slice (may start with bytes returned unused last time).
   * @param {number} base Job offset of buf[0].
   * @param {boolean} final True if buf reaches the end of the job.
   * @returns {number} Number of bytes used; the caller passes buf.subarray(used) again with
   *   the next slice.
   */
  feed(buf, base, final) {
    let i = 0;
    const n = buf.length;
    if (this.skip > 0) {
      const k = Math.min(this.skip, n);
      this.skip -= k;
      i = k;
      if (this.skip > 0) return n;
    }
    if (this.atStart && n > 0) {
      if (n < 16 && !final) return 0;
      this.atStart = false;
      // the bytes of a page or a macro further on in the job are read as they are
      const head = base === 0 ? latin1(buf, 0, Math.min(n, 64)) : '';
      if (/^[()'] HP-PCL XL/.test(head)) this.#enterXl();
      else if (/^[\r\n\t ]*@PJL/i.test(head)) this.mode = 'pjl'; // PJL lines without a UEL before them
      else if (head.startsWith('%!PS') || head.startsWith('%PDF-')) {
        this.mode = 'foreign';
        this.foreignLanguage = head.startsWith('%!') ? 'POSTSCRIPT' : 'PDF';
        this.sectionStart = base;
      }
    }
    if (this.cont && i < n) {
      // continue a combined sequence whose earlier parts were emitted in the last slice
      const { param, group } = this.cont;
      this.cont = null;
      const r = this.#parts(buf, base, i, final, param, group);
      if (r < 0) {
        this.cont = { param, group };
        return i;
      }
      i = r;
    }
    while (i < n) {
      const b = buf[i];
      if (this.mode === 'pclxl') {
        const r = this.xl.scan(buf, base, i, final);
        if (r.pos === -1) return i;
        if (r.skip) {
          this.skip = r.skip;
          return n;
        }
        if (r.exit === 'uel') this.mode = 'pcl';
        else if (r.exit === 'foreign') {
          // ASCII binding or unreadable header: the rest up to the UEL is not shown
          this.mode = 'foreign';
          this.foreignLanguage = 'PCLXL';
          this.sectionStart = base + r.pos;
        }
        if (r.pos === i && !r.exit) return i;
        i = r.pos;
        continue;
      }
      if (this.mode === 'foreign' || this.mode === 'hpgl') {
        const r = this.#section(buf, base, i, final);
        if (r < 0) return i; // need more
        i = r;
        continue;
      }
      if (this.mode === 'pjl') {
        const r = this.#pjl(buf, base, i, final);
        if (r < 0) return i;
        i = r;
        continue;
      }
      if (this.atCommand) {
        this.atCommand = false;
        if (b === ESC) {
          this.lead = true;
          const r = this.#escape(buf, base, i, final);
          if (r < 0) {
            // the rest of the command comes with the next slice
            this.atCommand = true;
            return i;
          }
          i = r;
          continue;
        }
      }
      if (this.displayMode()) {
        const r = this.#displayText(buf, base, i, final);
        if (r < 0) return i;
        i = r;
        continue;
      }
      const m = this.textMethod();
      // position of an escape sequence or control code here: in strict 2-byte parsing after a
      // null byte (IG 5-17), which belongs to no command
      let k = i;
      if (m === 2) {
        if (b === 0 && i + 1 >= n && !final) return i;
        k = b === 0 && i + 1 < n && (buf[i + 1] === ESC || CONTROL[buf[i + 1]]) ? i + 1 : -1;
      }
      if (k >= 0 && buf[k] === ESC) {
        this.lead = k > i;
        const r = this.#escape(buf, base, k, final);
        if (r < 0) return i;
        i = r;
        continue;
      }
      if (k >= 0 && CONTROL[buf[k]]) {
        this.#emit({ kind: 'control', offset: base + k, length: 1, byte: buf[k], entry: BY_KEY.get(CONTROL_KEYS[buf[k]]) });
        i = k + 1;
        continue;
      }
      if (m > 1) {
        const r = this.#multiByteText(buf, base, i, final, m);
        if (r < 0) return i;
        i = r;
        continue;
      }
      let j = i + 1;
      while (j < n && buf[j] !== ESC && !CONTROL[buf[j]]) j++;
      // a run reaching the slice end may continue in the next slice: keep it whole
      if (j >= n && !final && j - i < 65536) return i;
      this.#emit({ kind: 'text', offset: base + i, length: j - i, entry: BY_KEY.get('TEXT'), bytes: buf, start: i });
      i = j;
    }
    return n;
  }

  /**
   * Emits a text run read with a text parsing method of more than one byte per character: it
   * ends before an escape sequence or control code that starts a character (in strict 2-byte
   * parsing, before a null byte followed by Esc or a control code).
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} i First byte of the run.
   * @param {boolean} final End of job reached.
   * @param {number} m Text parsing method.
   * @returns {number} New position, or −1 if more bytes are needed.
   */
  #multiByteText(buf, base, i, final, m) {
    const n = buf.length;
    let j = i;
    while (j < n) {
      const b = buf[j];
      if (m === 2 ? b === 0 && j + 1 < n && (buf[j + 1] === ESC || CONTROL[buf[j + 1]]) : j > i && (b === ESC || CONTROL[b])) break;
      const len = charSpan(buf, j, n, m);
      if (j + len > n) {
        // a character cut by the slice end: the run goes on in the next slice; at the end of
        // the job its bytes are dropped with it (IG 5-18)
        if (final) j = n;
        break;
      }
      j += len;
    }
    // a run reaching the slice end may continue in the next slice: keep it whole
    if ((j >= n && !final && j - i < 65536) || j === i) return -1;
    this.#emit({ kind: 'text', offset: base + i, length: j - i, entry: BY_KEY.get('TEXT'), bytes: buf, start: i });
    return j;
  }

  /**
   * Emits text in display functions mode (IG 5-11): every character up to a CR or `Esc Z` is
   * printed; those two are emitted as a control code and a two-character sequence. They are
   * found only where a character starts under the text parsing method (IG 5-17): in strict
   * 2-byte parsing as 0x00 0x0D and 0x00 0x1B 0x5A, the null byte belonging to no command.
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} i Position.
   * @param {boolean} final End of job reached.
   * @returns {number} New position, or −1 if more bytes are needed.
   */
  #displayText(buf, base, i, final) {
    const n = buf.length;
    const m = this.textMethod();
    const stop = this.#displayStop(buf, i, final, m);
    if (stop === -2) return -1;
    if (stop >= 0) {
      if (buf[stop] === CR) {
        this.#emit({ kind: 'control', offset: base + stop, length: 1, byte: CR, entry: BY_KEY.get(CONTROL_KEYS[CR]) });
        return stop + 1;
      }
      this.lead = stop > i;
      return this.#escape(buf, base, stop, final);
    }
    let j = i;
    while (j < n) {
      const len = m > 1 ? charSpan(buf, j, n, m) : 1;
      if (j + len > n) {
        if (final) j = n;
        break;
      }
      j += len;
      if (j < n && this.#displayStop(buf, j, final, m) !== -1) break;
    }
    if ((j >= n && !final && j - i < 65536) || j === i) return -1;
    this.#emit({ kind: 'text', offset: base + i, length: j - i, entry: BY_KEY.get('TEXT'), bytes: buf, start: i });
    return j;
  }

  /**
   * Whether a character position in display functions mode holds a CR or the `Esc Z` (or UEL)
   * that ends the mode.
   * @param {Uint8Array} buf Slice.
   * @param {number} i Character position.
   * @param {boolean} final End of job reached.
   * @param {number} m Text parsing method.
   * @returns {number} Position of the CR or Esc, −1 if none, −2 if more bytes are needed.
   */
  #displayStop(buf, i, final, m) {
    const n = buf.length;
    let k = i;
    if (m === 2) {
      if (buf[i] !== 0) return -1;
      if (i + 1 >= n) return final ? -1 : -2;
      k = i + 1;
    }
    if (buf[k] === CR) return k;
    if (buf[k] !== ESC) return -1;
    if (k + 1 >= n || (buf[k + 1] === 0x25 && k + 9 > n)) return final ? -1 : -2;
    return buf[k + 1] === 0x5a || isUel(buf, k) ? k : -1;
  }

  /**
   * Starts a PCL XL part: the next bytes are its stream header.
   * @returns {void}
   */
  #enterXl() {
    this.mode = 'pclxl';
    this.xl = new XlScanner((e) => this.onToken(e), { keepData: this.keepData, needData: this.xlNeedData });
  }

  /**
   * Finishes the job: closes an open HP-GL/2 or foreign section.
   * @param {number} end Job size.
   * @returns {void}
   */
  finish(end) {
    if ((this.mode === 'hpgl' || this.mode === 'foreign') && this.sectionStart >= 0 && end > this.sectionStart) {
      this.#emitSection(end);
    }
  }

  /**
   * Emits the HP-GL/2 or foreign section that ends at `end`.
   * @param {number} end Job offset where the section ends.
   * @returns {void}
   */
  #emitSection(end) {
    if (this.mode === 'hpgl') {
      this.#emit({ kind: 'hpgl', offset: this.sectionStart, length: end - this.sectionStart, entry: BY_KEY.get('HPGL') });
    } else {
      this.#emit({ kind: 'foreign', offset: this.sectionStart, length: end - this.sectionStart, entry: BY_KEY.get('UNKNOWN'), language: this.foreignLanguage });
    }
    this.sectionStart = -1;
  }

  /**
   * Emits a piece of the data of an HP-GL/2 block (`hpgldata`; not a command of its own: the
   * block is one `hpgl` command that follows its data).
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} from First byte.
   * @param {number} to End.
   * @returns {void}
   */
  #sectionData(buf, base, from, to) {
    if (this.mode !== 'hpgl' || to <= from) return;
    this.#emit({ kind: 'hpgldata', offset: base + from, length: to - from, bytes: buf, start: from });
  }

  /**
   * Scans an HP-GL/2 block or a section in another language up to the escape sequence that
   * ends it (HP-GL/2: Esc%#A, Esc E or UEL; other languages: UEL).
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} i Position to continue from.
   * @param {boolean} final End of job reached.
   * @returns {number} New position, or −1 if more bytes are needed.
   */
  #section(buf, base, i, final) {
    const n = buf.length;
    if (this.sectionStart < 0) this.sectionStart = base + i;
    let j = i;
    while (j < n) {
      if (buf[j] === ESC) {
        if (j + 9 > n && !final) {
          // possible exit sequence cut by the slice end: wait for more bytes
          this.#sectionData(buf, base, i, j);
          return j > i ? j : -1;
        }
        const exit = isUel(buf, j) || (this.mode === 'hpgl' && (buf[j + 1] === 0x45 || isPclEntry(buf, j)));
        if (exit) {
          this.#sectionData(buf, base, i, j);
          this.#emitSection(base + j);
          this.mode = 'pcl';
          return j;
        }
      }
      j++;
    }
    this.#sectionData(buf, base, i, n);
    return n;
  }

  /**
   * Reads PJL lines after a UEL until a line that is not PJL.
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} i Position.
   * @param {boolean} final End of job reached.
   * @returns {number} New position, or −1 if more bytes are needed.
   */
  #pjl(buf, base, i, final) {
    const n = buf.length;
    // blank bytes before a PJL line belong to that line; before anything else they are PCL
    let s = i;
    while (s < n && (buf[s] === 0x0d || buf[s] === 0x0a || buf[s] === 0x20 || buf[s] === 0x09)) s++;
    if (s >= n) {
      if (!final) return -1;
      this.mode = 'pcl';
      return i;
    }
    if (n - s < 4 && !final) return -1;
    if (latin1(buf, s, 4).toUpperCase() !== '@PJL') {
      this.mode = 'pcl';
      return i;
    }
    let e = s;
    while (e < n && buf[e] !== 0x0a && buf[e] !== ESC) e++;
    if (e >= n && !final) return -1;
    const text = latin1(buf, s, e - s).replace(/\r$/, '');
    const end = e < n && buf[e] === 0x0a ? e + 1 : e;
    const m = /^@PJL\s+ENTER\s+LANGUAGE\s*=\s*"?\s*([A-Z0-9]+)/i.exec(text);
    this.#emit({ kind: 'pjl', offset: base + i, length: end - i, text, entry: null, language: m ? m[1].toUpperCase() : undefined });
    if (m) {
      const lang = m[1].toUpperCase();
      this.glPersonality = HPGL_LANGUAGES.has(lang);
      if (PCL5_LANGUAGES.has(lang)) {
        this.mode = 'pcl';
      } else if (this.glPersonality) {
        this.mode = 'hpgl';
        this.sectionStart = base + end;
      } else if (lang === 'PCLXL') {
        this.#enterXl();
      } else {
        this.mode = 'foreign';
        this.foreignLanguage = lang;
        this.sectionStart = base + end;
      }
    }
    return end;
  }

  /**
   * Parses one escape sequence starting at buf[i] (which is Esc).
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} i Position of Esc.
   * @param {boolean} final End of job reached.
   * @returns {number} Position after the sequence, or −1 if more bytes are needed.
   */
  #escape(buf, base, i, final) {
    const reentry = this.lead ? { command: true } : null;
    const n = buf.length;
    if (i + 1 >= n) {
      if (!final) return -1;
      this.#emit({ kind: 'unknown', offset: base + i, length: 1, entry: BY_KEY.get('UNKNOWN'), truncated: true });
      return n;
    }
    const c = buf[i + 1];
    if (isUel(buf, i)) {
      this.#emit({ kind: 'uel', offset: base + i, length: 9, entry: BY_KEY.get('%X'), param: '%', group: '', term: 'X', value: -12345, raw: '-12345', reentry });
      this.mode = 'pjl';
      this.glPersonality = false;
      return i + 9;
    }
    if (c >= 0x30 && c <= 0x7e) {
      const char = String.fromCharCode(c);
      this.#emit({ kind: 'esc2', offset: base + i, length: 2, char, entry: lookupTwoChar(char) ?? null, reentry });
      // the HP-GL/2 personality stays in HP-GL/2 after a reset
      if (char === 'E' && this.glPersonality) {
        this.mode = 'hpgl';
        this.sectionStart = base + i + 2;
      }
      return i + 2;
    }
    if (c < 0x21 || c > 0x2f) {
      this.#emit({ kind: 'unknown', offset: base + i, length: 1, entry: BY_KEY.get('UNKNOWN') });
      return i + 1;
    }
    // parameterized sequence
    const param = String.fromCharCode(c);
    let j = i + 2;
    if (j >= n) return final ? this.#bad(base, i, n) : -1;
    let group = '';
    if (buf[j] >= 0x60 && buf[j] <= 0x7e) {
      group = String.fromCharCode(buf[j]);
      j++;
    }
    return this.#parts(buf, base, j, final, param, group, i);
  }

  /**
   * Parses the "value field + parameter character" parts of a parameterized sequence and emits
   * one token per part. If the slice ends inside a later part, the parts emitted so far stay
   * emitted and `this.cont` makes the next feed() continue the sequence.
   * @param {Uint8Array} buf Slice.
   * @param {number} base Offset of buf[0].
   * @param {number} j Position of the first value field.
   * @param {boolean} final End of job reached.
   * @param {string} param Parameterized character.
   * @param {string} group Group character.
   * @param {number} [seqStart] Position of Esc (undefined when continuing a sequence).
   * @returns {number} Position after the sequence, or −1 if more bytes are needed before any
   *   part could be emitted.
   */
  #parts(buf, base, j, final, param, group, seqStart) {
    const n = buf.length;
    const first = seqStart ?? j;
    let partStart = first;
    let combined = seqStart === undefined;
    const needMore = () => {
      if (final) {
        this.#emit({ kind: 'unknown', offset: base + partStart, length: n - partStart, entry: BY_KEY.get('UNKNOWN'), truncated: true });
        return n;
      }
      if (partStart === first) return -1;
      this.cont = { param, group };
      return partStart;
    };
    for (;;) {
      // value field: spaces are allowed before the number (also after a sign). Once started it is
      // closed by any character from SPACE to -, /, : to ? or a second decimal point; what
      // follows up to the parameter character is not used (IG 4-3, 4-4)
      const vStart = j;
      let vEnd = -1;
      let number = false;
      let point = false;
      while (j < n) {
        const b = buf[j];
        if (b < 0x20 || b > 0x3f) break;
        if (vEnd < 0) {
          const digit = (b >= 0x30 && b <= 0x39) || (b === 0x2e && !point);
          if (digit) {
            number = true;
            point ||= b === 0x2e;
          } else if (number) vEnd = j;
          else if (b !== 0x20 && b !== 0x2b && b !== 0x2d) break;
        }
        j++;
      }
      if (j >= n) return needMore();
      const raw = latin1(buf, vStart, (vEnd < 0 ? j : vEnd) - vStart).replaceAll(' ', '');
      const pc = buf[j];
      // 0x5F is neither a parameter (0x60-0x7E) nor a terminating character (0x40-0x5E)
      if (!(pc >= 0x40 && pc <= 0x7e && pc !== 0x5f)) {
        // not a parameter character: malformed sequence, resynchronize after it
        this.#emit({ kind: 'unknown', offset: base + partStart, length: Math.max(1, j - partStart), entry: BY_KEY.get('UNKNOWN') });
        return Math.max(j, partStart + 1);
      }
      j++;
      const last = pc <= 0x5e;
      const term = String.fromCharCode(last ? pc : pc - 0x20);
      if (!last) combined = true;
      const value = parseValue(raw);
      const entry = lookupParam(param, group, term) ?? null;
      // a page may start at this part (an eject before it, a macro call it makes)
      const inside = seqStart === undefined || partStart !== first;
      const fields = {
        last, reentry: inside ? { cont: { param, group } } : this.lead ? { command: true } : null,
        kind: 'param', offset: base + partStart, length: j - partStart, entry, param, group, term, value, raw,
        signed: raw.startsWith('+') || raw.startsWith('-'), combined, data: null,
      };
      // the data of an unknown command ending in W is skipped with it (IG 4-5)
      if (entry?.dataKind || (!entry && term === 'W') || (param === '&' && group === 'p' && term === 'X')) {
        // some commands ignore the sign of the value field (IG 5-14, 14-15, 15-2)
        const count = Math.max(0, Math.trunc(entry?.absLength || !entry ? Math.abs(value) : value));
        fields.dataOffset = base + j;
        fields.dataLength = count;
        const needed = this.keepData || ((NEEDED_DATA.has(entry ? entry.dataKind ?? 'text' : 'unknown') || this.needData?.(entry)) && count <= MAX_NEEDED);
        if (j + count > n) {
          if (!final && needed && (!this.keepData || this.holdData)) {
            // collect the whole block first
            if (partStart === first) return -1;
            this.cont = { param, group };
            return partStart;
          }
          if (final) {
            fields.length = n - partStart;
            fields.truncated = true;
            fields.data = needed ? buf.subarray(j, n) : null;
            this.#emit(fields);
            return n;
          }
          // skip a large or unneeded block across slices
          fields.length = j - partStart + count;
          this.#emit(fields);
          this.skip = j + count - n;
          if (!last) this.cont = { param, group };
          return n;
        }
        fields.length = j - partStart + count;
        fields.data = needed ? buf.subarray(j, j + count) : null;
        fields.bytes = buf;
        fields.start = j;
        this.#emit(fields);
        j += count;
      } else {
        this.#emit(fields);
      }
      if (entry && entry.key === '%B') {
        this.mode = 'hpgl';
        this.sectionStart = base + j;
        return j;
      }
      if (last) return j;
      partStart = j;
    }
  }

  /**
   * Reports a sequence cut off by the end of the job.
   * @param {number} base Offset of buf[0].
   * @param {number} i Position of Esc.
   * @param {number} n Slice length.
   * @returns {number} n.
   */
  #bad(base, i, n) {
    this.#emit({ kind: 'unknown', offset: base + i, length: n - i, entry: BY_KEY.get('UNKNOWN'), truncated: true });
    return n;
  }
}

/**
 * Parses a value field.
 * @param {string} raw Value as written (may be empty, "+", "-", ".5").
 * @returns {number} Value (0 if empty or not a number).
 */
export function parseValue(raw) {
  if (raw === '' || raw === '+' || raw === '-' || raw === '.') return 0;
  const v = Number.parseFloat(raw);
  return Number.isFinite(v) ? v : 0;
}

/**
 * Decodes bytes as Latin-1 text.
 * @param {Uint8Array} buf Bytes.
 * @param {number} start Start.
 * @param {number} length Length.
 * @returns {string} Text.
 */
export function latin1(buf, start, length) {
  let s = '';
  const end = Math.min(buf.length, start + length);
  for (let k = start; k < end; k++) s += String.fromCharCode(buf[k]);
  return s;
}

/**
 * True if buf[i] starts the Universal Exit Language `Esc%-12345X`.
 * @param {Uint8Array} buf Bytes.
 * @param {number} i Position of Esc.
 * @returns {boolean} Result.
 */
function isUel(buf, i) {
  return buf[i] === ESC && buf[i + 1] === 0x25 && buf[i + 2] === 0x2d && buf[i + 3] === 0x31 && buf[i + 4] === 0x32
    && buf[i + 5] === 0x33 && buf[i + 6] === 0x34 && buf[i + 7] === 0x35 && buf[i + 8] === 0x58;
}

/**
 * True if buf[i] starts `Esc%#A` (enter PCL mode from HP-GL/2).
 * @param {Uint8Array} buf Bytes.
 * @param {number} i Position of Esc.
 * @returns {boolean} Result.
 */
function isPclEntry(buf, i) {
  if (buf[i + 1] !== 0x25) return false;
  let j = i + 2;
  if (buf[j] === 0x2b || buf[j] === 0x2d) j++;
  while (j < buf.length && buf[j] >= 0x30 && buf[j] <= 0x39) j++;
  return buf[j] === 0x41;
}
