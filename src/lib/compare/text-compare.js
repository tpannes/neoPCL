/**
 * Text and property comparison of two jobs.
 *
 * Words: the page texts (Job.pageText) are split into words, each with the box it covers on the
 * page; the two word lists are compared in reading order (longest common subsequence), and every
 * stretch of words only on the left, only on the right or both is a change ("100.00" replaced by
 * "180.00"). A line moved down by some millimetres is no change, unlike in the pixel comparison.
 *
 * Properties: the facts of the jobs (page count, PJL settings, fonts, macros) and of a page pair
 * (paper, orientation, tray, duplex side, copies) side by side, the differing ones marked.
 */

/** Cells of the comparison table at most; longer pages compare their middle as one change. */
const MAX_CELLS = 16e6;

/**
 * The words of a page text with the boxes they cover.
 * @param {{text: string, runs: {start: number, text: string, boxes: number[][]}[]}} pt Page text.
 * @returns {{text: string, box: number[], line: number}[]} Words in reading order; box
 *   [x0, y0, x1, y1] in device dots, and the number of the text line.
 */
export function pageWords(pt) {
  const boxes = new Array(pt.text.length);
  for (const run of pt.runs) for (let i = 0; i < run.text.length; i++) boxes[run.start + i] = run.boxes[i];
  const words = [];
  let line = 0;
  let from = 0;
  for (const m of pt.text.matchAll(/\S+/gu)) {
    for (; from < m.index; from++) if (pt.text[from] === '\n') line++;
    let box = null;
    for (let i = m.index; i < m.index + m[0].length; i++) {
      const b = boxes[i];
      if (!b) continue;
      box = box ? [Math.min(box[0], b[0]), Math.min(box[1], b[1]), Math.max(box[2], b[2]), Math.max(box[3], b[3])] : [...b];
    }
    if (box) words.push({ text: m[0], box, line });
  }
  return words;
}

/**
 * Compares two word lists.
 * @param {{text: string, box: number[]}[]} a Words on the left.
 * @param {{text: string, box: number[]}[]} b Words on the right.
 * @returns {{removed: {text: string, box: number[]}[], added: {text: string, box: number[]}[]}[]}
 *   Changes in reading order: words only on the left (removed) and only on the right (added).
 */
export function diffWords(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start].text === b[start].text) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1].text === b[endB - 1].text) {
    endA--;
    endB--;
  }
  const n = endA - start;
  const m = endB - start;
  const changes = [];
  if (!n && !m) return changes;
  if (n * m > MAX_CELLS) return [{ removed: a.slice(start, endA), added: b.slice(start, endB) }];
  // lengths of the longest common subsequences of the tails, row by row
  const w = m + 1;
  const len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * w + j] = a[start + i].text === b[start + j].text ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    }
  }
  let cur = null;
  const flush = () => {
    if (cur) changes.push(cur);
    cur = null;
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i].text === b[start + j].text) {
      flush();
      i++;
      j++;
    } else if (j < m && (i >= n || len[i * w + j + 1] >= len[(i + 1) * w + j])) {
      (cur ??= { removed: [], added: [] }).added.push(b[start + j++]);
    } else {
      (cur ??= { removed: [], added: [] }).removed.push(a[start + i++]);
    }
  }
  flush();
  return changes;
}

/**
 * True if the middle of a box lies in one of the areas.
 * @param {number[]} box [x0, y0, x1, y1] in device dots.
 * @param {{x: number, y: number, w: number, h: number}[]} areas Areas as fractions of the frame.
 * @param {{w: number, h: number}} frame Frame size in device dots.
 * @returns {boolean} Result.
 */
export function insideAreas(box, areas, frame) {
  const cx = (box[0] + box[2]) / 2 / frame.w;
  const cy = (box[1] + box[3]) / 2 / frame.h;
  return areas.some((r) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h);
}

/**
 * Compares the texts of two pages.
 * @param {{text: string, runs: object[]}|null} a Left page text, or null for a missing page.
 * @param {{text: string, runs: object[]}|null} b Right page text, or null.
 * @param {{frame: {w: number, h: number}, ignore?: {x: number, y: number, w: number, h: number}[]}} o
 *   Frame of the page pair in device dots, and areas left out (fractions of the frame).
 * @returns {{text: string, box: {x: number, y: number, w: number, h: number}}[][] |
 *   {removed: string, added: string, left: object|null, right: object|null}[]} Changes: the
 *   removed and the added words as text, and the box around each side's words (fractions of the
 *   frame; null if that side has none).
 */
export function compareTexts(a, b, o) {
  const keep = (words) => (o.ignore?.length ? words.filter((x) => !insideAreas(x.box, o.ignore, o.frame)) : words);
  const wa = a ? keep(pageWords(a)) : [];
  const wb = b ? keep(pageWords(b)) : [];
  const box = (words) => {
    if (!words.length) return null;
    let [x0, y0, x1, y1] = words[0].box;
    for (const x of words) {
      x0 = Math.min(x0, x.box[0]);
      y0 = Math.min(y0, x.box[1]);
      x1 = Math.max(x1, x.box[2]);
      y1 = Math.max(y1, x.box[3]);
    }
    return { x: x0 / o.frame.w, y: y0 / o.frame.h, w: (x1 - x0) / o.frame.w, h: (y1 - y0) / o.frame.h };
  };
  // a change that spans lines is marked per line, so the box does not cover the lines between
  // (lines of the text: on a landscape page they run along the sheet)
  const lines = (words) => {
    const out = [];
    for (const x of words) {
      const last = out.at(-1);
      if (last && last[0].line === x.line) last.push(x);
      else out.push([x]);
    }
    return out.map(box);
  };
  return diffWords(wa, wb).map((c) => ({
    removed: c.removed.map((x) => x.text).join(' '),
    added: c.added.map((x) => x.text).join(' '),
    left: box(c.removed),
    right: box(c.added),
    leftLines: lines(c.removed),
    rightLines: lines(c.added),
  }));
}

/**
 * True if two values are equal for the comparison tables (lists by their items).
 * @param {any} a Value on the left.
 * @param {any} b Value on the right.
 * @returns {boolean} Result.
 */
function same(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Compares the facts of two jobs.
 * @param {import('../job.js').Job} a Left job.
 * @param {import('../job.js').Job} b Right job.
 * @returns {{key: string, left: any, right: any, same: boolean}[]} Facts as the job reports them
 *   (the viewer names and formats them): page and sheet count, copies, languages, PJL settings,
 *   names of the downloaded fonts, printer fonts asked for, number of macros.
 */
export function compareJobs(a, b) {
  const facts = (job) => {
    const s = job.summary();
    const f = job.fonts();
    return {
      pages: s.pageCount,
      sheets: s.sheetCount,
      copies: s.copies,
      language: s.languages?.length ? s.languages : [s.language],
      duplex: s.settings.duplex,
      resolution: s.settings.resolution,
      paper: s.settings.paper,
      mediaSource: s.settings.mediaSource,
      orientation: s.settings.orientation,
      jobName: s.settings.jobName,
      softFonts: [...new Set(s.fonts.map((x) => x.name || x.typefaceName || `#${x.id}`))].sort(),
      printerFonts: [...new Set(f.requested.map((x) => x.typefaceName ?? String(x.typeface)))].sort(),
      macros: s.macroCount,
    };
  };
  const fa = facts(a);
  const fb = facts(b);
  return Object.keys(fa).map((key) => ({ key, left: fa[key] ?? null, right: fb[key] ?? null, same: same(fa[key], fb[key]) }));
}

/** Smallest difference of two paper sizes in millimetres (half a device dot). */
const PAPER_STEP = 0.02;

/**
 * The papers of two pages as text; sizes less than a millimetre apart show as many decimals as
 * it takes to see how far. Sizes closer than PAPER_STEP count as equal and look the same.
 * @param {{name: string, exactMm: number[]}|null} a Left paper size, or null.
 * @param {{name: string, exactMm: number[]}|null} b Right paper size, or null.
 * @returns {(string|null)[]} Left and right text; equal only if the papers are.
 */
function papers(a, b) {
  const text = (name, mm, digits) => `${name} (${mm.map((v) => v.toFixed(digits)).join(' × ')} mm)`;
  if (!a || !b) return [a, b].map((s) => (s ? text(s.name, s.exactMm, 0) : null));
  const apart = Math.max(...a.exactMm.map((v, i) => Math.abs(v - b.exactMm[i])));
  if (apart < PAPER_STEP - 1e-9) return [text(a.name, a.exactMm, 0), text(b.name, a.exactMm, 0)];
  // with steps no larger than the difference the rounded sizes always differ
  const digits = Math.max(0, Math.ceil(-Math.log10(apart) - 1e-9));
  return [a, b].map((s) => text(s.name, s.exactMm, digits));
}

/**
 * Compares the settings of two pages: paper, orientation, duplex, sheet side, tray, media type and
 * output bin (PCL XL), copies, language.
 * @param {object|null} a Left page details (Job.pageDetails), or null for a missing page.
 * @param {object|null} b Right page details, or null.
 * @returns {{key: string, left: any, right: any}[]} The settings that differ (none when a page is
 *   missing: the page list says so).
 */
export function comparePageFacts(a, b) {
  if (!a || !b) return [];
  const [paperA, paperB] = papers(a.size, b.size);
  const facts = (p, paper) => ({
    paper,
    orientation: p.orientation,
    duplex: p.duplex,
    side: p.side ?? null,
    mediaSource: p.paperSourceName ? `${p.paperSourceName} (${p.paperSource})` : p.paperSource ?? null,
    mediaType: p.xl?.mediaType || null,
    mediaDestination: (p.xl?.mediaDestination !== 'eDefaultDestination' && p.xl?.mediaDestination) || null,
    copies: p.copies,
    language: p.xl ? 'pclxl' : p.language ?? 'pcl5',
  });
  const fa = facts(a, paperA);
  const fb = facts(b, paperB);
  return Object.keys(fa).filter((key) => !same(fa[key], fb[key])).map((key) => ({ key, left: fa[key], right: fb[key] }));
}
