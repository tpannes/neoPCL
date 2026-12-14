/**
 * Language detection: decides from the first bytes whether a file is a PCL job, a job in another
 * printer language (PCL XL, PostScript, PDF) or something else (research R3).
 *
 * The tokenizer finds language switches inside a job (PJL `ENTER LANGUAGE`, HP-GL/2 blocks);
 * this module only looks at the start of the file to reject what neoPCL cannot show.
 */

const ESC = 0x1b;

/**
 * `ENTER LANGUAGE` names read by the PCL 5 interpreter. PCL3GUI (the PCL 3 dialect of HP inkjet
 * drivers, e.g. CUPS rastertopclx) is a PCL 5 subset with raster extensions; it is read as PCL 5
 * and reported with `pclDialect`.
 */
export const PCL5_LANGUAGES = new Set(['PCL', 'PCL5', 'PCL5C', 'PCL5E', 'PCL3GUI']);

/**
 * `ENTER LANGUAGE` names of the HP-GL/2 personality: the job starts in HP-GL/2, `Esc%#A` goes on
 * in PCL 5 and `Esc E` resets the printer without leaving HP-GL/2 (as CUPS rastertopclx writes
 * for HP-GL/2 printers).
 */
export const HPGL_LANGUAGES = new Set(['HPGL2', 'HPGL']);

/**
 * Looks at the start of a file.
 * @param {Uint8Array} head The first bytes (4 KB are enough).
 * @returns {{language: string, reason: string, viaPjl?: boolean}} Result: 'pcl5', 'pclxl',
 *   'postscript', 'pdf', 'unknown', or the lower-case name of another language a PJL header
 *   enters (e.g. 'zpl'); `viaPjl` marks a foreign language entered by PJL, whose job is indexed
 *   anyway because a later part may be PCL.
 */
export function detectLanguage(head) {
  const text = latin1(head, 0, Math.min(head.length, 4096));
  if (text.startsWith('%PDF-')) return { language: 'pdf', reason: 'PDF header' };
  if (text.startsWith('%!PS')) return { language: 'postscript', reason: 'PostScript header' };
  // binding character: ( high byte first, ) low byte first, ' ASCII (XL20 §2.2)
  if (/^[()'] HP-PCL XL/.test(text)) return { language: 'pclxl', reason: 'PCL XL stream header' };
  // PJL: the first ENTER LANGUAGE of the PJL header (PJL Technical Reference, chapter 4)
  const enter = pjlEnterLanguage(text);
  if (enter) {
    if (PCL5_LANGUAGES.has(enter) || HPGL_LANGUAGES.has(enter)) {
      return { language: 'pcl5', reason: `@PJL ENTER LANGUAGE=${enter}` };
    }
    if (enter === 'PCLXL') return { language: 'pclxl', reason: '@PJL ENTER LANGUAGE=PCLXL' };
    // another language: the job may switch to PCL later, so it is indexed before it is rejected
    return { language: enter.toLowerCase(), reason: `@PJL ENTER LANGUAGE=${enter}`, viaPjl: true };
  }
  // PCL: an escape sequence near the start
  let esc = 0;
  let binary = 0;
  const n = Math.min(head.length, 4096);
  for (let i = 0; i < n; i++) {
    const b = head[i];
    if (b === ESC && i + 1 < n && head[i + 1] >= 0x21 && head[i + 1] <= 0x7e) esc++;
    else if (b < 0x20 && b !== 9 && b !== 10 && b !== 12 && b !== 13 && b !== 14 && b !== 15 && b !== 8) binary++;
  }
  if (esc > 0 && (head[0] === ESC || /@PJL/i.test(text.slice(0, 64)) || esc >= 2)) {
    return { language: 'pcl5', reason: 'PCL escape sequences' };
  }
  return { language: 'unknown', reason: esc === 0 ? 'no escape sequences' : 'too few escape sequences' };
}

/**
 * Finds the language of the first `@PJL ENTER LANGUAGE` in the PJL header at the start of a
 * job: the header begins at the start or after a UEL and is a series of lines starting with
 * `@PJL`; `@PJL COMMENT` and `@PJL ECHO` lines are skipped, and the header ends at the first
 * line that is not PJL. Text further on (print data, comments) never counts.
 * @param {string} text Start of the job as Latin-1 text.
 * @returns {string|null} Language name in upper case, or null if the header enters none.
 */
function pjlEnterLanguage(text) {
  let i = 0;
  const uel = '\x1b%-12345X';
  if (text.startsWith(uel)) i = uel.length;
  else if (!/^[\r\n\t ]*@PJL/i.test(text)) return null;
  while (i < text.length) {
    while (i < text.length && ' \t\r\n'.includes(text[i])) i++;
    if (text.startsWith(uel, i)) { i += uel.length; continue; }
    if (text.slice(i, i + 4).toUpperCase() !== '@PJL') return null;
    let e = text.indexOf('\n', i);
    if (e < 0) e = text.length;
    const line = text.slice(i, e).replace(/\r$/, '');
    const m = /^@PJL\s+ENTER\s+LANGUAGE\s*=\s*"?\s*([A-Za-z0-9]+)/i.exec(line);
    if (m) return m[1].toUpperCase();
    i = e + 1;
  }
  return null;
}

/**
 * Decodes bytes as Latin-1 text (one character per byte).
 * @param {Uint8Array} buf Bytes.
 * @param {number} start First byte.
 * @param {number} length Number of bytes.
 * @returns {string} Text.
 */
function latin1(buf, start, length) {
  let s = '';
  for (let i = start; i < start + length; i += 8192) {
    s += String.fromCharCode.apply(null, buf.subarray(i, Math.min(start + length, i + 8192)));
  }
  return s;
}
