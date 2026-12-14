/**
 * Page text (FR-070, data model "TextRun"): the characters a page prints, in drawing order,
 * grouped into runs of one font on one line. Many producers (ISIS Papyrus among them) position
 * every word or even every character on its own and print no spaces, so word and line breaks come
 * from the layout: a gap on the same baseline becomes a space, a change of baseline a line break.
 */

import { codePoint } from '../fonts/symbol-sets.js';
import { decodeTable } from './encoding.js';

/**
 * @typedef {object} TextRun
 * @property {string} font Font name.
 * @property {string} text Decoded text.
 * @property {number[]} codes Character code for every UTF-16 code unit of the text.
 * @property {number[][]} boxes Bounding box in device dots, [x0, y0, x1, y1], of the character of
 *   every UTF-16 code unit of the text (a character beyond U+FFFF has two).
 * @property {number} start Offset of the run in the page text.
 */

/**
 * Builds the page text.
 * @param {{f: number, code: number, lx: number, ly: number, adv: number, h: number,
 *   box: number[]}[]} chars Printed characters (interpreter, text-only mode).
 * @param {object[]} fonts Fonts by index (`textInfo`).
 * @param {(font: object) => import('./encoding.js').EncodingChoice} choiceOf Encoding of a font.
 * @returns {{text: string, runs: TextRun[]}} Page text and its runs.
 */
export function buildPageText(chars, fonts, choiceOf) {
  const tables = fonts.map((f) => decodeTable(f, choiceOf(f)));
  const runs = [];
  let text = '';
  let run = null;
  let prev = null;
  for (const c of chars) {
    // characters without a font of the page's font list are not text (PCL XL pages until their
    // text is mapped)
    if (!fonts[c.f]) continue;
    let sep = '';
    if (prev) {
      const h = Math.max(prev.h, c.h, 1);
      const end = prev.lx + prev.adv;
      if (Math.abs(c.ly - prev.ly) > h * 0.3) sep = '\n';
      else if (c.lx - end > h * 0.25 || c.lx < end - h * 0.2) sep = ' ';
    }
    if (!run || sep || c.f !== prev.f) {
      text += sep;
      run = { font: fonts[c.f].name, text: '', codes: [], boxes: [], start: text.length };
      runs.push(run);
    }
    const u = tables[c.f] ? codePoint(tables[c.f], c.code) : 0xffff;
    const ch = u === 0xffff || u < 0x20 ? '�' : String.fromCodePoint(u);
    run.text += ch;
    for (let i = 0; i < ch.length; i++) {
      run.codes.push(c.code);
      run.boxes.push(c.box);
    }
    text += ch;
    prev = c;
  }
  return { text, runs };
}
