/**
 * Language detection: decides from the first bytes whether a file is a PCL job, a job in another
 * printer language (PCL XL, PostScript, PDF) or something else (research R3).
 *
 * The tokenizer finds language switches inside a job (PJL `ENTER LANGUAGE`, HP-GL/2 blocks);
 * this module only looks at the start of the file to reject what neoPCL cannot show.
 */

const ESC = 0x1b;

/**
 * Looks at the start of a file.
 * @param {Uint8Array} head The first bytes (4 KB are enough).
 * @returns {{language: 'pcl5'|'pclxl'|'postscript'|'pdf'|'unknown', reason: string}} Result.
 */
export function detectLanguage(head) {
  const text = latin1(head, 0, Math.min(head.length, 4096));
  if (text.startsWith('%PDF-')) return { language: 'pdf', reason: 'PDF header' };
  if (text.startsWith('%!PS')) return { language: 'postscript', reason: 'PostScript header' };
  // binding character: ( high byte first, ) low byte first, ' ASCII (XL20 §2.2)
  if (/^[()'] HP-PCL XL/.test(text)) return { language: 'pclxl', reason: 'PCL XL stream header' };
  // PJL: look at the first ENTER LANGUAGE
  const enter = /@PJL\s+ENTER\s+LANGUAGE\s*=\s*([A-Za-z0-9]+)/i.exec(text);
  if (enter) {
    const lang = enter[1].toUpperCase();
    if (lang === 'PCLXL') return { language: 'pclxl', reason: '@PJL ENTER LANGUAGE=PCLXL' };
    if (lang === 'POSTSCRIPT') return { language: 'postscript', reason: '@PJL ENTER LANGUAGE=POSTSCRIPT' };
    if (lang === 'PDF') return { language: 'pdf', reason: '@PJL ENTER LANGUAGE=PDF' };
    return { language: 'pcl5', reason: `@PJL ENTER LANGUAGE=${lang}` };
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
