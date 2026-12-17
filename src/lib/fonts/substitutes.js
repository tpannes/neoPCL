/**
 * Substitute fonts (research R9; FR-040, FR-041): Liberation Sans, Serif and Mono (SIL OFL) stand
 * in for printer-resident typefaces a job selects but does not download. Liberation is
 * metric-compatible with Arial/Helvetica, Times New Roman/CG Times and Courier New, the most
 * common printer fonts.
 *
 * Font files are loaded only when a page needs them. The library has no DOM: in a browser or
 * worker the files are fetched next to the library (assets/fonts/), in Node they are read from
 * disk; setFontLoader() replaces the loader (tests, other layouts).
 */

import { TrueTypeFont } from './truetype.js';

/** Liberation family per substitute class. */
const FAMILY = { sans: 'LiberationSans', serif: 'LiberationSerif', mono: 'LiberationMono' };
/** Display name per substitute class. */
const LABEL = { sans: 'Liberation Sans', serif: 'Liberation Serif', mono: 'Liberation Mono' };

/** @type {(file: string) => Promise<Uint8Array>} */
let loader = defaultLoader;
/** @type {Map<string, TrueTypeFont|Error>} */
const loaded = new Map();
/** @type {Map<string, Promise<void>>} */
const loading = new Map();

/**
 * True if a style value (IG 9-15: posture + 4 × width + 32 × structure) is italic.
 * @param {number} style Style.
 * @returns {boolean} Italic.
 */
export const isItalic = (style) => (style & 3) !== 0;

/**
 * True if a stroke weight (IG 9-16, −7 … 7) is bold.
 * @param {number} weight Stroke weight.
 * @returns {boolean} Bold.
 */
export const isBold = (weight) => weight >= 2;

/**
 * File name of the substitute for a class, weight and posture.
 * @param {'sans'|'serif'|'mono'} cls Class.
 * @param {boolean} bold Bold.
 * @param {boolean} italic Italic.
 * @returns {string} File name, e.g. "LiberationSans-BoldItalic.ttf".
 */
export function substituteFile(cls, bold, italic) {
  const suffix = bold && italic ? 'BoldItalic' : bold ? 'Bold' : italic ? 'Italic' : 'Regular';
  return `${FAMILY[cls] ?? FAMILY.sans}-${suffix}.ttf`;
}

/**
 * File names of all substitutes: every class in every weight and posture.
 * @returns {string[]} File names.
 */
export function allSubstituteFiles() {
  return Object.keys(FAMILY).flatMap((c) => [false, true].flatMap((b) => [false, true].map((i) => substituteFile(c, b, i))));
}

/**
 * Readable name of a substitute file.
 * @param {string} file File name.
 * @returns {string} E.g. "Liberation Sans Bold Italic".
 */
export function substituteLabel(file) {
  const m = /^Liberation(Sans|Serif|Mono)-(\w+)\.ttf$/.exec(file);
  if (!m) return file;
  const style = m[2] === 'Regular' ? '' : ` ${m[2].replace('BoldItalic', 'Bold Italic')}`;
  return `${LABEL[m[1].toLowerCase()]}${style}`;
}

/**
 * Replaces the function that reads font files.
 * @param {(file: string) => Promise<Uint8Array>} fn Loader.
 * @returns {void}
 */
export function setFontLoader(fn) {
  loader = fn;
  loaded.clear();
  loading.clear();
}

/**
 * Loads substitute files (each once).
 * @param {Iterable<string>} files File names.
 * @returns {Promise<void>} Done (files that fail to load are remembered as errors).
 */
export async function loadSubstitutes(files) {
  const jobs = [];
  for (const f of files) {
    if (loaded.has(f)) continue;
    if (!loading.has(f)) {
      loading.set(f, loader(f).then(
        (bytes) => { loaded.set(f, TrueTypeFont.fromFile(bytes, substituteLabel(f))); },
        (e) => { loaded.set(f, e instanceof Error ? e : new Error(String(e))); },
      ));
    }
    jobs.push(loading.get(f));
  }
  await Promise.all(jobs);
}

/**
 * A substitute that is already loaded.
 * @param {string} file File name.
 * @returns {TrueTypeFont|null} Font, or null if not (successfully) loaded.
 */
export function substituteFont(file) {
  const f = loaded.get(file);
  return f instanceof TrueTypeFont ? f : null;
}

/**
 * Reads a file from assets/fonts/ next to the library.
 * @param {string} file File name.
 * @returns {Promise<Uint8Array>} Bytes.
 */
async function defaultLoader(file) {
  const url = new URL(`../../../assets/fonts/${file}`, import.meta.url);
  if (url.protocol === 'file:') {
    const fs = await import('node:fs/promises');
    return new Uint8Array(await fs.readFile(url));
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}
