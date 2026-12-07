/**
 * Behavior the HP references define and that synthetic jobs check directly: language
 * detection of PJL headers, cursor and page ejects, macros, PJL environments, the long CID form,
 * font selection order, cross-hatch patterns, contract details of the library API, and PCL XL
 * pseudo-bold, clip mode errors and whole-job passthrough. Coordinates are device dots at
 * 600 dpi; `R` is a 10 × 10 black rectangle (`Esc*c10a10b0P`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { chooseFont } from '../../src/lib/fonts/selection.js';
import { bytes as cat } from '../helpers/pcl-builder.js';
import { xlSession } from '../helpers/pxl-builder.js';
import * as ebcdic from '../fixtures/synthetic/text-ebcdic1141.fixture.js';

const E = '\x1b';
const R = `${E}*c10a10b0P`;
const EE = `${E}E`;
const UEL = `${E}%-12345X`;
const pjl = (text) => `@PJL ${text}\r\n`;

/**
 * Defines a macro: `Esc&f#Y Esc&f0X` body `Esc&f1X`.
 * @param {number} id Macro ID.
 * @param {string} body Macro body.
 * @returns {string} Bytes as Latin-1 text.
 */
const def = (id, body) => `${E}&f${id}Y${E}&f0X${body}${E}&f1X`;

/**
 * Opens a job given as Latin-1 text or bytes.
 * @param {string|Uint8Array} s Job.
 * @param {object} [o] openJob options.
 * @returns {Promise<object>} Job.
 */
const open = (s, o) => openJob(fromBytes(typeof s === 'string' ? cat(s) : s), o);

/**
 * Positions of the marks on every page.
 * @param {object} j Job.
 * @returns {Promise<string[][]>} Per page "kind@x,y" for each mark.
 */
async function marks(j) {
  const out = [];
  for (const p of j.pages()) out.push((await j.displayList(p.number)).marks.map((m) => `${m.t}@${Math.round(m.x)},${Math.round(m.y)}`));
  return out;
}

// ------------------------------------------------------------------ language (PJL TRM ch. 4)

test('a PCL part after a PostScript part of the same job is shown', async () => {
  const j = await open(UEL + pjl('ENTER LANGUAGE=POSTSCRIPT') + '%!PS\nshowpage\n' + UEL + pjl('ENTER LANGUAGE=PCL') + R + '\f');
  assert.equal(j.state, 'ready');
  assert.deepEqual(await marks(j), [['rect@142,375']]);
});

test('ENTER LANGUAGE inside a PJL comment or in print data is not a language switch', async () => {
  const comment = await open(UEL + pjl('COMMENT @PJL ENTER LANGUAGE=POSTSCRIPT') + pjl('ENTER LANGUAGE=PCL') + R + '\f');
  assert.equal(comment.state, 'ready');
  assert.equal(comment.language, 'pcl5');
  const text = await open(`${EE}${E}&p25X@PJL ENTER LANGUAGE=PCLXL\f`);
  assert.equal(text.language, 'pcl5');
  assert.equal((await marks(text))[0][0].startsWith('glyph'), true);
});

test('a job only in another language is rejected with that language (FR-090)', async () => {
  const j = await open(UEL + pjl('ENTER LANGUAGE=ZPL') + '^XA^XZ');
  assert.equal(j.state, 'rejected');
  assert.equal(j.language, 'zpl');
  assert.ok(j.diagnostics().some((d) => d.code === 'unsupportedLanguage'));
});

// ------------------------------------------------------------------ cursor and page ejects (IG 5)

test('a form feed keeps the horizontal position (IG 5-5)', async () => {
  const j = await open(`${EE}${E}*p300X${R}\f${R}\f`);
  assert.deepEqual(await marks(j), [['rect@742,375'], ['rect@742,375']]);
});

test('a line feed past the text length ejects the page (perforation skip, IG 5-6)', async () => {
  const j = await open(`${EE}${E}&l1F${R}\n${R}\f`);
  assert.deepEqual(await marks(j), [['rect@142,375'], ['rect@142,375']]);
});

test('line termination 1 adds a line feed to CR, 2 does not (IG 5-7)', async () => {
  const one = await open(`${EE}${E}&k1G${R}\r${R}\f`);
  assert.deepEqual(await marks(one), [['rect@142,375', 'rect@142,475']]);
  const two = await open(`${EE}${E}&k2G${R}\r${R}\f`);
  assert.deepEqual(await marks(two), [['rect@142,375', 'rect@142,375']]);
});

// ------------------------------------------------------------------ macros (IG 18.7)

test('a form feed inside a macro ejects a page (rule 1)', async () => {
  const j = await open(`${EE}${def(1, `${R}\f${R}`)}${E}&f2X\f`);
  assert.deepEqual(await marks(j), [['rect@142,375'], ['rect@142,375']]);
  assert.ok(!j.diagnostics().some((d) => d.code === 'unsupportedValue'));
});

test('two levels of nesting run three macros (rule 2)', async () => {
  const j = await open(`${EE}${def(3, R)}${def(2, `${E}&f3Y${E}&f2X`)}${def(1, `${E}&f2Y${E}&f2X`)}${E}&f1Y${E}&f2X\f`);
  assert.deepEqual(await marks(j), [['rect@142,375']]);
  assert.ok(!j.diagnostics().some((d) => d.code === 'macroDepth'));
});

test('a called macro keeps the cursor position it reached (IG 18-4)', async () => {
  const j = await open(`${EE}${def(1, `${E}*p300X`)}${E}&f3X${R}\f`);
  assert.deepEqual(await marks(j), [['rect@742,375']]);
});

test('a page size change disables the overlay (rule 5)', async () => {
  const j = await open(`${EE}${def(1, R)}${E}&f4X${R}\f${E}&l2A${R}\f`);
  const m = await marks(j);
  assert.equal(m[0].length, 2);
  assert.equal(m[1].length, 1);
});

test('each version of a redefined macro lists only its own pages', async () => {
  const j = await open(`${EE}${def(1, R)}${E}&f1Y${E}&f2X\f${def(1, R)}${E}&f1Y${E}&f2X\f`);
  assert.deepEqual(j.summary().macros.map((m) => m.pages), [[1], [2]]);
});

// ------------------------------------------------------------------ PJL (PJL TRM pp. 6-9 to 6-11)

test('PJL RESET loads the user defaults set with DEFAULT', async () => {
  const j = await open(UEL + pjl('DEFAULT COPIES=2') + pjl('SET COPIES=5') + pjl('RESET') + pjl('ENTER LANGUAGE=PCL') + R + '\f');
  assert.equal(j.pages()[0].copies, 2);
  assert.equal(j.summary().settings.copies, 2);
});

test('an unknown PJL command is reported and keeps its length', async () => {
  const j = await open(UEL + pjl('ZZZ') + pjl('ENTER LANGUAGE=PCL') + R + '\f');
  assert.ok(j.diagnostics().some((d) => d.code === 'pjlUnknown'));
  assert.equal(j.pjl()[0].length, 10);
});

// ------------------------------------------------------------------ color, fonts, patterns

test('the long CID form reads three white and then three black references (Color TRM 2-17)', async () => {
  const cid = String.fromCharCode(0, 1, 3, 8, 8, 8, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0, 0);
  const j = await open(`${EE}${E}*v18W${cid}${E}*v255a0b0c1I${E}*v1S${R}\f`);
  const r = await j.renderPage(1, { scale: 1 });
  const i = (380 * r.width + 147) * 4;
  assert.deepEqual([...r.pixels.slice(i, i + 3)], [255, 0, 0]);
});

test('font selection prefers the greater pitch and, from weight 0 up, the thicker weight (IG 9-5)', () => {
  const sel = { symbolSet: 277, spacing: 0, pitch: 10, height: 12, style: 0, weight: 0, typeface: 3 };
  const c = (o) => ({ symbolSet: null, spacing: 0, height: 12, style: 0, typeface: 3, kind: 'soft', scalable: false, weight: 0, pitch: 10, ...o });
  assert.equal(chooseFont(sel, [c({ id: 1, pitch: 9.9 }), c({ id: 2, pitch: 12 })]).id, 2);
  assert.equal(chooseFont(sel, [c({ id: 1, weight: -1 }), c({ id: 2, weight: 3 })]).id, 2);
  assert.equal(chooseFont({ ...sel, weight: -2 }, [c({ id: 1, weight: -1 }), c({ id: 2, weight: -4 })]).id, 2);
});

test('a cross-hatch fill shows its lines at device resolution (IG 16-13)', async () => {
  const j = await open(`${EE}${E}*p300x400Y${E}*c900A${E}*c1500B${E}*c1G${E}*c3P\f`);
  const r = await j.renderPage(1, { scale: 1 });
  const rows = new Set();
  for (let y = 1200; y < 1264; y++) {
    let row = '';
    for (let x = 800; x < 864; x++) row += r.pixels[(y * r.width + x) * 4] < 128 ? '#' : '.';
    rows.add(row);
  }
  assert.deepEqual([...rows].sort(), ['#'.repeat(64), '.'.repeat(64)]);
});

// ------------------------------------------------------------------ library API (contracts)

test('openJob applies encodingOverrides', async () => {
  const j = await open(ebcdic.bytes, { encodingOverrides: { TEBCDIC1141: 'windows-1252' } });
  const [c] = await j.encodings();
  assert.equal(c.codePage, 'windows-1252');
  assert.equal(c.reason, 'user');
});

test('command filters accept `sequence` and `groups`', async () => {
  const j = await open(`${EE}${E}&l26A${R}\f`);
  const bySeq = j.findCommands({ sequence: 'Esc&l#A' }).rows;
  assert.equal(bySeq.length, 1);
  const all = j.findCommands({}).rows.length;
  const page = j.findCommands({ groups: ['page'] }).rows.length;
  assert.ok(page > 0 && page < all);
  assert.equal(j.findCommands({ group: 'page' }).rows.length, page);
});

// ------------------------------------------------------------------ PCL XL

/**
 * A PCL XL page with "H" in Arial at CharSize 120 and the given bold value.
 * @param {number} bold CharBoldValue.
 * @returns {Uint8Array} Job.
 */
const boldJob = (bold) => xlSession((w) => {
  w.beginPage({ size: 'eLetterPaper' });
  w.source('brush', 0).source('pen', null);
  w.attr('FontName', 'ubyte_array', 'Arial           ').attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 629).op('SetFont');
  w.attr('CharBoldValue', 'real32', bold).op('SetCharBoldValue');
  w.attr('Point', 'sint16_xy', [250, 250]).op('SetCursor');
  w.attr('TextData', 'ubyte_array', 'H').op('Text');
  w.endPage();
});

/**
 * Number of non-white pixels around the "H" of boldJob().
 * @param {Uint8Array} bytes Job.
 * @returns {Promise<number>} Count.
 */
async function ink(bytes) {
  const r = await (await open(bytes)).renderPage(1, { scale: 1 });
  let n = 0;
  for (let y = 100; y < 300; y++) for (let x = 200; x < 400; x++) if (r.pixels[(y * r.width + x) * 4] < 255) n++;
  return n;
}

test('SetCharBoldValue makes the characters bolder (XL20 p. 97)', async () => {
  assert.ok(await ink(boldJob(0.25)) > await ink(boldJob(0)));
});

test('an exterior clip with the non-zero clip mode is a ClipModeMismatch (XL20 App. H)', async () => {
  const clip = (mode) => xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.source('brush', 0).source('pen', null);
    w.attr('ClipMode', 'ubyte', mode).op('SetClipMode');
    w.op('NewPath').attr('BoundingBox', 'uint16_box', [100, 100, 300, 300]).op('RectanglePath');
    w.attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipReplace');
    w.rect([50, 50, 400, 400]);
    w.endPage();
  });
  for (const [mode, expected] of [['eNonZeroWinding', true], ['eEvenOdd', false]]) {
    const j = await open(clip(mode));
    await j.renderPage(1);
    assert.equal(j.diagnostics().some((d) => /ClipModeMismatch/.test(d.message)), expected, mode);
  }
});

test('whole-job passthrough may change the paper and eject pages (XL30 §2.2.1.2.1)', async () => {
  const pcl = `${E}&l26A${E}*c400a200b0P\f${E}*c400a200b0P`;
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(pcl);
    w.endPage();
  }));
  const pages = j.pages();
  assert.deepEqual(pages.map((p) => p.pageSize), [26, 26]);
  assert.deepEqual(await marks(j), [['rect@142,375'], ['rect@142,375']]);
});

test('summary and pages describe the PCL XL parts', async () => {
  const j = await open(boldJob(0));
  const s = j.summary();
  assert.deepEqual(s.languages, ['pclxl']);
  assert.equal(s.xlStreams.length, 1);
  assert.equal(s.xlStreams[0].binding, 'binary-low');
  assert.equal(j.pages()[0].xl.mediaName !== undefined, true);
});
