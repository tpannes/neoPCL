/**
 * Search normalization and tokenization (FR-070; copied from neoAFP src/lib/search/normalize.js,
 * same author and license): text is compared after Unicode
 * NFKD decomposition with diacritics removed (the voicing marks of Kana are part of the letter and
 * stay; Hangul syllables are put together again), in lower case, with ß as "ss" and final sigma as
 * sigma. Words are runs of
 * letters and digits; CJK text (Han, Hiragana, Katakana, Hangul), which has no spaces between
 * words, is split into overlapping character bigrams. Every token keeps its position in the
 * original text for excerpts and highlighting.
 */

// combining marks belong to the word of their base letter (they are removed when normalizing)
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
// script extensions: also the marks that only follow these letters (ー, the halfwidth voicing marks)
const CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
// a character as it is compared: a Hangul syllable written in letters (jamo), or a character with
// its combining and voicing marks
const CLUSTER = /[\u1100-\u115f][\u1160-\u11a7]?[\u11a8-\u11ff]?|[^][\p{M}\uff9e\uff9f]*/gu;

/**
 * True if a word is CJK text, which is split into overlapping bigrams.
 * @param {string} word Word.
 * @returns {boolean} Result.
 */
export function isCjk(word) {
  return CJK.test(word);
}

/**
 * Normalizes a word for comparison.
 * @param {string} text Text.
 * @returns {string} Normalized text.
 */
export function normalizeWord(text) {
  // final sigma is sigma: a word and its letters one by one give the same text
  return text.normalize('NFKD').replace(/(?![\u3099\u309a])\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ').normalize('NFC');
}

/**
 * Splits text into normalized tokens.
 * @param {string} text Text.
 * @returns {{word: string, start: number, end: number}[]} Tokens with start and end offsets
 *   (UTF-16 code units) in the original text.
 */
export function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(WORD)) {
    const chars = m[0].match(CLUSTER);
    let offset = m.index;
    let i = 0;
    while (i < chars.length) {
      const cjk = CJK.test(chars[i]);
      let j = i;
      let length = 0;
      while (j < chars.length && CJK.test(chars[j]) === cjk) { length += chars[j].length; j++; }
      if (cjk) {
        const positions = [];
        let p = offset;
        for (let k = i; k < j; k++) { positions.push(p); p += chars[k].length; }
        positions.push(p);
        if (j - i === 1) out.push({ word: normalizeWord(chars[i]), start: positions[0], end: positions[1] });
        for (let k = i; k + 1 < j; k++) out.push({ word: normalizeWord(chars[k] + chars[k + 1]), start: positions[k - i], end: positions[k - i + 2] });
      } else {
        const word = normalizeWord(chars.slice(i, j).join(''));
        if (word) out.push({ word, start: offset, end: offset + length });
      }
      offset += length;
      i = j;
    }
  }
  return out;
}

/**
 * Finds a normalized part in a piece of original text (a word), for marking only the part of a
 * word that matched: "strasse" in "Straße", "kunstler" in "Künstlerin".
 * @param {string} text Original text.
 * @param {string} part Normalized part.
 * @returns {{start: number, end: number}|null} Offsets (UTF-16 code units) in `text`, or null.
 */
export function locatePart(text, part) {
  return locateParts(text, part)[0] ?? null;
}

/**
 * Finds every occurrence of a normalized part in a piece of original text (see locatePart), also
 * those that overlap the one before ("ana" twice in "banana").
 * @param {string} text Original text.
 * @param {string} part Normalized part.
 * @returns {{start: number, end: number}[]} Offsets (UTF-16 code units) in `text`, in order.
 */
export function locateParts(text, part) {
  if (!part) return [];
  let normalized = '';
  const starts = [];
  const ends = [];
  let offset = 0;
  for (const ch of text.match(CLUSTER) ?? []) {
    const n = normalizeWord(ch);
    for (let i = 0; i < n.length; i++) { starts.push(offset); ends.push(offset + ch.length); }
    normalized += n;
    offset += ch.length;
  }
  const out = [];
  for (let at = normalized.indexOf(part); at >= 0; at = normalized.indexOf(part, at + 1)) {
    // a letter that is two when compared ("ß" is "ss") starts one occurrence only
    if (out.length && out[out.length - 1].start === starts[at]) continue;
    out.push({ start: starts[at], end: ends[at + part.length - 1] });
  }
  return out;
}
