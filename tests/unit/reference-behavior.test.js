/**
 * Behavior the HP references define and that synthetic jobs check directly: language
 * detection of PJL headers, cursor and page ejects, macros, PJL environments, the long CID form,
 * font selection order and height, cross-hatch patterns, contract details of the library API,
 * and PCL XL pseudo-bold, clip mode errors and passthrough (blocks, paper, pages it draws on).
 * Coordinates are device dots at 600 dpi; `R` is a 10 × 10 black rectangle (`Esc*c10a10b0P`).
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

test('a page that starts inside a macro starts from the state before the macro (IG 18.7)', async () => {
  // the eject comes from a nested macro (A) or from a line feed past the text length (B): the
  // relative move before it is made once, and the form feed keeps the horizontal position
  const a = await open(`${EE}${def(2, `${E}*p+100X${R}\f${R}`)}${def(1, `${E}&f2Y${E}&f2X`)}${E}&f1Y${E}&f2X\f`);
  assert.deepEqual(await marks(a), [['rect@342,375'], ['rect@342,375']]);
  const b = await open(`${EE}${E}&l1F${def(1, `${E}*p+100X${R}\n${R}`)}${E}&f2X\f`);
  assert.deepEqual(await marks(b), [['rect@342,375'], ['rect@342,375']]);
});

test('a macro that draws on two pages lists both, and its call row maps back to each', async () => {
  const j = await open(`${EE}${def(1, `${R}\f${R}`)}${E}&f1Y${E}&f2X\f`);
  assert.deepEqual(j.summary().macros.map((m) => m.pages), [[1, 2]]);
  const hit = await j.hitTest(2, 147, 380);
  const res = await j.marksOf(hit.macroCallRow, 2);
  assert.equal(res.page, 2);
  assert.deepEqual(res.pages, [1, 2]);
  assert.ok(j.findCommands({ page: 2 }).rows.includes(hit.macroCallRow));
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

test('a general PJL variable qualified with LPARM is ignored and reported (PJL TRM 6-14)', async () => {
  const j = await open(UEL + pjl('SET LPARM:POSTSCRIPT COPIES=3') + pjl('ENTER LANGUAGE=PCL') + R + '\f');
  assert.equal(j.pages()[0].copies, 1);
  assert.notEqual(j.summary().settings.copies, 3);
  assert.ok(j.diagnostics().some((d) => d.code === 'pjlVariable'));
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

test('font selection keeps every height within 0.25 point of the closest (IG 9-5, item 5)', () => {
  const sel = { symbolSet: 277, spacing: 1, pitch: 10, height: 10, style: 1, weight: 0, typeface: 3 };
  const c = (o) => ({ symbolSet: null, spacing: 1, pitch: 10, typeface: 3, kind: 'soft', scalable: false, weight: 0, ...o });
  // 2.00 and 1.81 points off: both stay, and the style decides
  assert.equal(chooseFont(sel, [c({ id: 1, height: 8, style: 1 }), c({ id: 2, height: 11.81, style: 0 })]).id, 1);
  assert.equal(chooseFont(sel, [c({ id: 1, height: 8, style: 1 }), c({ id: 2, height: 11, style: 0 })]).id, 2);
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

test('a cross-hatch pattern turns with the orientation (IG 16-21)', async () => {
  const j = await open(`${EE}${E}&l1O${E}*p300x400Y${E}*c900A${E}*c1500B${E}*c1G${E}*c3P\f`);
  const r = await j.renderPage(1, { scale: 1 });
  // in landscape the horizontal lines of pattern 3 run down the physical page
  const cols = new Set();
  for (let x = 1600; x < 1664; x++) {
    let col = '';
    for (let y = 5000; y < 5064; y++) col += r.pixels[(y * r.width + x) * 4] < 128 ? '#' : '.';
    cols.add(col);
  }
  assert.deepEqual([...cols].sort(), ['#'.repeat(64), '.'.repeat(64)]);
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

test('consecutive PassThrough blocks are one PCL stream (XL30 §2.2)', async () => {
  for (const before of [false, true]) {
    const j = await open(xlSession((w) => {
      w.beginPage({ size: 'eLetterPaper' });
      if (before) w.source('brush', 0).source('pen', null).rect([50, 50, 100, 100]);
      w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
      w.op('PassThrough').data(`${E}*c10a10b0`);
      w.op('PassThrough').data('P');
      w.endPage();
    }));
    const m = (await marks(j))[0];
    assert.ok(m.includes('rect@400,400'), `${before}: ${m}`);
    assert.ok(!m.some((k) => k.startsWith('glyph')), `${before}: ${m}`);
  }
});

test('whole-job passthrough changes the paper without a form feed (XL30 §2.2.1.2.1)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(`${E}&l26A${R}`);
    w.endPage();
  }));
  assert.deepEqual(j.pages().map((p) => p.pageSize), [26]);
  assert.deepEqual(await marks(j), [['rect@142,375']]);
});

test('a PassThrough row drawing on two pages maps back to the page asked for', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(`${R}\f${R}`);
    w.endPage();
  }));
  const hit = await j.hitTest(2, 155, 180);
  assert.ok(hit);
  const res = await j.marksOf(hit.commandRow, 2);
  assert.equal(res.page, 2);
  assert.deepEqual(res.pages, [1, 2]);
  assert.equal(res.bounds.length, 1);
  assert.ok(j.findCommands({ page: 2 }).rows.includes(hit.commandRow));
});

test('a data block split over PassThrough blocks keeps its bytes (XL30 §2.2, TRM 8-28)', async () => {
  for (const before of [false, true]) {
    const j = await open(xlSession((w) => {
      w.beginPage({ size: 'eLetterPaper' });
      if (before) w.source('brush', 0).source('pen', null).rect([50, 50, 100, 100]);
      w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
      w.op('PassThrough').data(`${E}&p3Xa`);
      w.op('PassThrough').data('bc');
      w.endPage();
    }));
    const glyphs = (await j.displayList(1)).marks.filter((m) => m.t === 'glyph');
    assert.equal(glyphs.length, 3, String(before));
  }
});

test('passthrough after the first PCL XL mark is a snippet: no paper change, no eject (XL30 §2.2.1.2.2)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(R);
    w.source('brush', 0).source('pen', null).rect([50, 50, 100, 100]);
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data(`${E}&l26A${R}\f${R}`);
    w.endPage();
  }));
  assert.deepEqual(j.pages().map((p) => p.pageSize), [2]);
  assert.equal((await marks(j))[0].length, 4);
});

test('PCL settings of passthrough stay from page to page of a session (XL30 §2.2.2)', async () => {
  const j = await open(xlSession((w) => {
    for (const data of [`${E}&u300D${R}`, R]) {
      w.beginPage({ size: 'eLetterPaper' });
      w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
      w.op('PassThrough').data(data);
      w.endPage();
    }
  }));
  const sizes = [];
  for (const p of j.pages()) sizes.push((await j.displayList(p.number)).marks.map((m) => [m.w, m.h]));
  assert.deepEqual(sizes, [[[20, 20]], [[20, 20]]]);
});

test('whole-job passthrough sets duplex and copies of its pages (XL30 §2.2.1.2.1)', async () => {
  const run = (cmd) => open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(`${cmd}${R}\f${R}`);
    w.endPage();
  }));
  const duplex = await run(`${E}&l1S`);
  assert.deepEqual(duplex.pages().map((p) => p.duplex), [1, 1]);
  assert.equal(duplex.sheets().length, 1);
  assert.deepEqual((await run(`${E}&l3X`)).pages().map((p) => p.copies), [3, 3]);
});

test('marksOf goes to a page where the command left marks', async () => {
  const xl = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(`\f${R}`);
    w.endPage();
  }));
  const hit = await xl.hitTest(2, 155, 180);
  const res = await xl.marksOf(hit.commandRow);
  assert.equal(res.page, 2);
  assert.deepEqual(res.pages, [2]);
  assert.equal(res.bounds.length, 1);
  assert.equal((await xl.commandDetail(hit.commandRow)).drawsOn, 2);
  // a redefined macro: the rows of the first definition draw on page 1 only
  const pcl = await open(`${EE}${def(1, R)}${E}&f1Y${E}&f2X\f${def(1, `${E}*p300X${R}`)}${E}&f1Y${E}&f2X\f`);
  const first = await pcl.hitTest(1, 147, 380);
  const m = await pcl.marksOf(first.commandRow, 2);
  assert.deepEqual([m.page, m.pages, m.bounds.length], [1, [1], 1]);
});

test('a macro defined in passthrough data runs and may eject a page (IG 18-2, XL30 §2.2.1)', async () => {
  const run = (body) => open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data(`${def(1, body)}${E}&f2X`);
    w.endPage();
  }));
  const one = await run(R);
  assert.deepEqual(await marks(one), [['rect@400,400']]);
  assert.equal(one.diagnostics().length, 0);
  const two = await run(`${R}\f${R}`);
  assert.equal(two.pages().length, 2);
  assert.ok((await marks(two)).every((m) => m.length === 1));
});

test('an operator without effect on the view also ends a run of PassThrough blocks', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data(`${R}${E}*p+100X`);
    w.attr('ColorTreatment', 'ubyte', 'eNoTreatment').op('SetColorTreatment');
    w.op('PassThrough').data(R);
    w.endPage();
  }));
  assert.deepEqual(await marks(j), [['rect@400,400', 'rect@400,400']]);
});

test('drawing with a null pen and brush leaves whole-job passthrough possible (XL30 §2.2.1.2.1)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.source('brush', null).source('pen', null).rect([500, 500, 700, 700]);
    w.op('PassThrough').data(`${E}&l26A${R}`);
    w.endPage();
  }));
  assert.deepEqual(j.pages().map((p) => p.pageSize), [26]);
});

test('errors in passthrough data are reported (FR-061)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(`${E}*r8S${E}*r1T${E}*r1A${E}*b4W\x80`);
    w.endPage();
  }));
  assert.ok(j.diagnostics().some((d) => d.code === 'truncated'));
});

test('whole-job passthrough sets the paper source of its page', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data(`${E}&l4H${R}`);
    w.endPage();
  }));
  assert.equal((await j.pageDetails(1)).paperSource, 4);
});

test('after SetDefaultGS the pen and brush draw again, so later passthrough is a snippet (XL20 §5.4)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.source('brush', null).source('pen', null).op('SetDefaultGS');
    w.rect([500, 500, 700, 700]);
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data(`${E}&l26A${R}\f${R}`);
    w.endPage();
  }));
  assert.deepEqual(j.pages().map((p) => p.pageSize), [2]);
});

test('passthrough diagnostics point at the job offset and the page of the error', async () => {
  const data = `${E}*r8S${E}*r1T${E}*r1A${E}*b4W\x80`;
  const job = (blocks) => xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    for (const b of blocks) w.op('PassThrough').data(b);
    w.endPage();
  });
  for (const blocks of [[data], [data.slice(0, 1), data.slice(1)]]) {
    const bytes = job(blocks);
    const j = await open(bytes);
    const at = j.diagnostics().find((d) => d.code === 'truncated').offset;
    assert.deepEqual([...bytes.subarray(at, at + 3)], [0x1b, 0x2a, 0x62], `${blocks.length} blocks`);
  }
  const paged = await open(job([`${R}\f${data}`]));
  assert.equal(paged.diagnostics().find((d) => d.code === 'truncated').page, 2);
});

test('cut-off transparent print data is printed and reported (TRM 8-28)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data(`${E}&p3Xa`);
    w.endPage();
  }));
  assert.equal((await j.pageText(1)).text.trim(), 'a');
  assert.ok(j.diagnostics().some((d) => d.code === 'truncated'));
});

test('a PCL paper source is shown even if PCL XL uses the same number', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper', source: 4 });
    w.op('PassThrough').data(`${E}&l4H${R}`);
    w.endPage();
  }));
  const d = await j.pageDetails(1);
  assert.equal(d.paperSource, 4);
  assert.equal(d.paperSourceName, 'Alternate tray');
});

test('marksOf finds marks beyond the first 64 pages a command may draw on', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('PassThrough').data('\f'.repeat(64) + R);
    w.endPage();
  }));
  const hit = await j.hitTest(65, 155, 180);
  const res = await j.marksOf(hit.commandRow);
  assert.deepEqual([res.page, res.pages, res.complete], [65, [65], true]);
  assert.equal((await j.commandDetail(hit.commandRow)).drawsOn, 65);
});

test('PCL data split anywhere over PassThrough blocks gives the same page (XL30 §2.2)', async () => {
  const motifs = [
    `${E}&p3Xabc`, `${R}${E}*p+100X${R}`, def(1, R), def(1, `${E}&p2Xhi`), def(1, `${R}\f${R}`),
    `${E}*r8S${E}*r1T${E}*r1A${E}*b1W\xff`,
  ];
  const view = async (parts, before) => {
    const j = await open(xlSession((w) => {
      w.beginPage({ size: 'eLetterPaper' });
      if (before) w.source('brush', 0).source('pen', null).rect([50, 50, 100, 100]);
      w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
      for (const p of parts) w.op('PassThrough').data(p);
      w.endPage();
    }));
    const out = [j.pages().map((p) => p.pageSize), j.diagnostics().map((d) => d.code)];
    for (const p of j.pages()) out.push(await marks(j).then((m) => m[p.number - 1]), (await j.pageText(p.number)).text);
    return JSON.stringify(out);
  };
  for (const m of motifs) {
    for (const before of [false, true]) {
      const whole = await view([m], before);
      for (let cut = 1; cut < m.length; cut++) assert.equal(await view([m.slice(0, cut), m.slice(cut)], before), whole, `${JSON.stringify(m)} cut ${cut}`);
      assert.equal(await view([...m], before), whole, `${JSON.stringify(m)} byte by byte`);
    }
  }
});

test('SetDefaultGS leaves no current path (XL30 "Default Graphics State")', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('NewPath').attr('BoundingBox', 'uint16_box', [500, 500, 700, 700]).op('RectanglePath');
    w.op('SetDefaultGS').op('PaintPath');
    w.endPage();
  }));
  assert.deepEqual(await marks(j), [[]]);
});

test('PaintPath on an empty path does not end whole-job passthrough (XL20 §7.2)', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.op('NewPath').op('PaintPath');
    w.op('PassThrough').data(`${E}&l26A${R}`);
    w.endPage();
  }));
  assert.deepEqual(j.pages().map((p) => p.pageSize), [26]);
});

test('a PCL XL rectangle wholly outside the clip region does not end whole-job passthrough (XL30 §2.2.1.2.1)', async () => {
  const page = (box, pre = () => {}) => xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    pre(w);
    w.attr('ClipRegion', 'ubyte', 0).attr('BoundingBox', 'uint16_box', [500, 500, 600, 600]).op('SetClipRectangle');
    w.rect(box);
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data(`${E}&l26A${R}`);
    w.endPage();
  });
  const outside = await open(page([1000, 1000, 1100, 1100]));
  assert.deepEqual(outside.pages().map((p) => p.pageSize), [26], 'clipped out: the passthrough changes the paper');
  assert.equal((await marks(outside))[0].length, 1, 'only the PCL rectangle');
  // inside the clip region: a mark
  const inside = await open(page([520, 520, 580, 580]));
  assert.deepEqual(inside.pages().map((p) => p.pageSize), [2]);
  // page transformations are followed (an identity scale changes nothing; at half scale the
  // clip [250, 250, 300, 300] and the rectangle [500, 500, 550, 550] do not meet); a scale from
  // UnitsPerMeasure is not followed, so the rectangle counts as a mark
  const scaled = (s, box) => open(page(box, (w) => w.attr('PageScale', 'real32_xy', s).op('SetPageScale')));
  assert.deepEqual((await scaled([1, 1], [1000, 1000, 1100, 1100])).pages().map((p) => p.pageSize), [26]);
  assert.deepEqual((await scaled([0.5, 0.5], [1000, 1000, 1100, 1100])).pages().map((p) => p.pageSize), [26]);
  assert.deepEqual((await scaled([0.5, 0.5], [520, 520, 580, 580])).pages().map((p) => p.pageSize), [2]);
  const units = await open(page([1000, 1000, 1100, 1100], (w) => w.attr('UnitsPerMeasure', 'real32_xy', [600, 600]).attr('Measure', 'ubyte', 0).op('SetPageScale')));
  assert.deepEqual(units.pages().map((p) => p.pageSize), [2]);
  // an empty clip region (replaced by an empty path) lets nothing through
  const empty = await open(page([520, 520, 580, 580], (w) => w.op('NewPath').attr('ClipRegion', 'ubyte', 0).op('SetClipReplace')));
  assert.deepEqual(empty.pages().map((p) => p.pageSize), [26]);
  // paths made from boxes and from lines from the cursor are compared too
  const path = (make) => open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.attr('ClipRegion', 'ubyte', 0).attr('BoundingBox', 'uint16_box', [500, 500, 600, 600]).op('SetClipRectangle');
    w.op('NewPath');
    make(w);
    w.op('PaintPath');
    w.op('PassThrough').data(`${E}&l26A${R}`);
    w.endPage();
  }));
  const ellipse = await path((w) => w.attr('BoundingBox', 'uint16_box', [1000, 1000, 1100, 1100]).op('EllipsePath'));
  assert.deepEqual(ellipse.pages().map((p) => p.pageSize), [26]);
  const line = (from, to) => path((w) => w.attr('Point', 'sint16_xy', from).op('SetCursor').attr('EndPoint', 'sint16_xy', to).op('LinePath'));
  assert.deepEqual((await line([1000, 1000], [1100, 1100])).pages().map((p) => p.pageSize), [26]);
  assert.deepEqual((await line([520, 520], [580, 580])).pages().map((p) => p.pageSize), [2]);
  assert.deepEqual((await line([1000, 1000], [550, 550])).pages().map((p) => p.pageSize), [2], 'a line into the clip region');
});

test('details of a PCL XL state operator do not search the pages for marks', async () => {
  const j = await open(xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
    w.op('PassThrough').data('\f'.repeat(300) + R);
    w.endPage();
  }));
  const row = j.findCommands({ name: 'SetCursor' }).rows[0];
  const t = performance.now();
  assert.equal((await j.commandDetail(row)).drawsOn, 0);
  assert.ok(performance.now() - t < 50, `${Math.round(performance.now() - t)} ms`);
});

test('summary and pages describe the PCL XL parts', async () => {
  const j = await open(boldJob(0));
  const s = j.summary();
  assert.deepEqual(s.languages, ['pclxl']);
  assert.equal(s.xlStreams.length, 1);
  assert.equal(s.xlStreams[0].binding, 'binary-low');
  assert.equal(j.pages()[0].xl.mediaName !== undefined, true);
});
