/**
 * Text encoding per font (FR-071, FR-072, research R11). A font whose symbol set is known
 * decodes through that symbol set. For fonts with symbol sets the viewer does not know (the
 * private values ISIS Papyrus writes), the job's text in those fonts is sampled once and decoded
 * with every candidate code page; the code page under which it reads best wins. The score counts
 * letters, digits, spaces and common German/English letter pairs (adapted from neoAFP's NOP code
 * page detection). When no candidate is clearly ahead, EBCDIC 1141 applies. A code page the user
 * chose for a font name wins over both.
 */

import { codePageTable } from '../codepages/index.js';
import { symbolSetName } from '../fonts/soft-font.js';
import { isSymbolSet } from '../fonts/symbol-sets.js';

/** Candidate code pages, in order of preference. */
export const CANDIDATES = ['ebcdic-1141', 'ebcdic-500', 'windows-1252', 'ibm-850', 'iso-8859-15'];
/** Code page when detection is not sure. */
export const DEFAULT_CODE_PAGE = 'ebcdic-1141';
/** Code page families: when only candidates of one family tie, the first of it is chosen. */
const FAMILY = { 'ebcdic-1141': 'ebcdic', 'ebcdic-500': 'ebcdic', 'windows-1252': 'ascii', 'ibm-850': 'ascii', 'iso-8859-15': 'ascii' };
/** Scores within this share of the best count as a tie. */
const TIE = 0.005;
/** The best score must reach this share of the sample length to count as text. */
const MIN_SHARE = 0.4;
/** Common letter pairs of German and English text. */
const PAIRS = new Set(['en', 'er', 'ch', 'de', 'ei', 'ie', 'in', 'nd', 'te', 'es', 'un', 'ge', 'st', 're', 'an', 'th', 'he', 'on', 'at', 'ng', 'be', 'ic', 'ar', 'se', 'ne', 'it', 'or', 'ti', 'is', 'au', 'ue', 'sc', 'ra', 'le', 'li', 'ma']);
/** Letters scored as fully readable: Latin letters and the German special letters. */
const LETTER = /[A-Za-zÄÖÜäöüß]/;
/** Other letters (accented and foreign letters, which wrong code pages produce often). */
const OTHER_LETTER = /\p{L}/u;
/** Punctuation of ordinary text. */
const PUNCT = /[.,:;\-()/'"%&+€$§!?*=_@#]/;
/** Sample size used for detection. */
export const SAMPLE_BYTES = 8000;

/**
 * Scores how well bytes read as text in a code page.
 * @param {Uint8Array|number[]} codes Character codes.
 * @param {string} codePage Code page id.
 * @returns {number} Score (higher reads better).
 */
export function scoreText(codes, codePage) {
  const t = codePageTable(codePage);
  let score = 0;
  let prev = '';
  for (const c of codes) {
    const u = t[c] ?? 0xffff; // codes above 255 are in no code page
    const ch = u === 0xffff ? '' : String.fromCharCode(u);
    if (!ch || u < 0x20 || (u >= 0x7f && u < 0xa0)) score -= 1;
    else if (ch === ' ' || /\d/.test(ch)) score += 1;
    else if (LETTER.test(ch)) score += 1;
    else if (OTHER_LETTER.test(ch)) score += 0.25;
    else if (PUNCT.test(ch)) score += 0.5;
    const pair = (prev + ch).toLowerCase();
    if (PAIRS.has(pair)) score += 1;
    prev = ch;
  }
  return score;
}

/**
 * Chooses the code page under which sampled text reads best.
 * @param {Uint8Array|number[]} codes Sampled character codes of fonts with unknown symbol sets.
 * @returns {{codePage: string, reason: 'detected'|'default', scores: Record<string, number>}}
 *   Choice and the score of every candidate.
 */
export function detectCodePage(codes) {
  const scores = {};
  for (const id of CANDIDATES) scores[id] = Math.round(scoreText(codes, id) * 100) / 100;
  const best = Math.max(...CANDIDATES.map((id) => scores[id]));
  if (!codes.length || best < codes.length * MIN_SHARE) return { codePage: DEFAULT_CODE_PAGE, reason: 'default', scores };
  const top = CANDIDATES.filter((id) => scores[id] >= best - Math.abs(best) * TIE);
  const families = new Set(top.map((id) => FAMILY[id]));
  if (families.size > 1) return { codePage: DEFAULT_CODE_PAGE, reason: 'default', scores };
  return { codePage: top[0], reason: 'detected', scores };
}

/** Symbol set 18N (Unicode): character codes are Unicode code points. */
export const UNICODE_SET = 590;

/**
 * @typedef {object} EncodingChoice
 * @property {string} font Font name.
 * @property {string|null} codePage Code page id, or null when the font's symbol set is used.
 * @property {string|null} symbolSet Symbol set (e.g. "8U") when it decodes the text.
 * @property {'symbolSet'|'cmap'|'detected'|'default'|'user'|'glyphs'} reason How the encoding was
 *   chosen; 'cmap': through the character map in the font's data (PCL XL downloads);
 *   'glyphs': the font's codes are glyph IDs that map to no character (PCL XL downloads).
 * @property {boolean} symbolFont True for fonts whose text cannot be searched: Symbol and
 *   Wingdings fonts and fonts with glyph IDs only.
 * @property {Record<string, number>|null} scores Detection scores (detected / default).
 * @property {EncodingChoice|null} automatic With a user choice: what would apply without it.
 */

/**
 * The encoding of every font of a job.
 * @param {{name: string, symbolSet: number|null, unicode: Uint16Array|null, unmappable?: boolean, cmap?: boolean}[]}
 *   fonts Fonts; `unmappable`: codes are glyph IDs only; `cmap`: mapped by the font's own map.
 * @param {{codePage: string, reason: string, scores: object}|null} detected Detection result for
 *   fonts with unknown symbol sets (null when there are none).
 * @param {Map<string, string>} overrides Font name → code page chosen by the user.
 * @returns {EncodingChoice[]} Choices, in the order of `fonts`.
 */
export function chooseEncodings(fonts, detected, overrides) {
  return fonts.map((f) => {
    const user = overrides.get(f.name);
    const symbolSet = f.symbolSet !== null && f.symbolSet !== undefined ? symbolSetName(f.symbolSet) : null;
    const symbolFont = f.symbolSet !== null && isSymbolSet(f.symbolSet);
    let auto;
    if (f.unmappable) auto = { font: f.name, codePage: null, symbolSet: null, reason: 'glyphs', symbolFont: true, scores: null };
    else if (f.unicode) auto = { font: f.name, codePage: null, symbolSet, reason: f.cmap ? 'cmap' : 'symbolSet', symbolFont, scores: null };
    else {
      const d = detected ?? { codePage: DEFAULT_CODE_PAGE, reason: 'default', scores: null };
      auto = { font: f.name, codePage: d.codePage, symbolSet: null, reason: d.reason, symbolFont, scores: d.scores };
    }
    if (!user) return { ...auto, automatic: null };
    return { font: f.name, codePage: user, symbolSet: null, reason: 'user', symbolFont, scores: null, automatic: auto };
  });
}

/**
 * The code → character table of a font under its encoding choice.
 * @param {{unicode: Uint16Array|null}} font Font.
 * @param {EncodingChoice} choice Choice.
 * @returns {Uint16Array|number[]} 256 code points (0xFFFF = not mapped).
 */
export function decodeTable(font, choice) {
  if (choice.codePage) return codePageTable(choice.codePage);
  return font.unicode;
}
