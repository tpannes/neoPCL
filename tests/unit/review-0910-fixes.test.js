/**
 * Regressions found by the review of version 0.9.10: in PCL 5 a code missing from a proportional
 * font in transparent data, an overstrike across a form feed, the font versions of a page and an
 * unknown paper source; hatching in HP-GL/2; in PCL XL the state streams leave behind, ROP 170
 * and clip rectangles in tracing, scan line counts, user fonts in the log, BeginPage sizes and
 * the stroking of dashes, scaled pens and patterns; and the keys of the viewer's font store.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, job, cmd, withData, block, softFont, assetFont } from '../helpers/pcl-builder.js';
import { xlSession, XlWriter } from '../helpers/pxl-builder.js';
import { fontKey, listUserFonts, putUserFont, findUserFont, removeUserFontOf } from '../../src/viewer/font-store.js';

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<any>|any} check Check.
 * @param {object} [options] openJob options.
 * @returns {Promise<any>} The result of the check.
 */
async function inspect(data, check, options = {}) {
  const j = await openJob(fromBytes(data), options);
  try {
    return await check(j);
  } finally {
    await j.close();
  }
}

/**
 * Gray value of one device dot of page 1 at 600 dpi.
 * @param {object} j Job.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {Promise<number>} Gray value.
 */
async function ink(j, x, y) {
  return (await j.renderPage(1, { dpi: 600, region: { x, y, width: 1, height: 1 } })).pixels[0];
}

/**
 * Diagnostic messages of a job.
 * @param {object} j Job.
 * @returns {string[]} Messages.
 */
const messages = (j) => j.diagnostics().map((d) => d.message);

/**
 * Sets the cursor.
 * @param {XlWriter} w Writer.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {XlWriter} Writer.
 */
const at = (w, x, y) => w.attr('Point', 'sint16_xy', [x, y]).op('SetCursor');

/**
 * Strokes one line.
 * @param {XlWriter} w Writer.
 * @param {number} x X.
 * @param {number} y Y.
 * @param {number} x1 End x.
 * @param {number} y1 End y.
 * @returns {XlWriter} Writer.
 */
const line = (w, x, y, x1, y1) => at(w, x, y).attr('EndPoint', 'sint16_xy', [x1, y1]).op('LinePath').op('PaintPath');

/**
 * Sets the page scale.
 * @param {XlWriter} w Writer.
 * @param {number} x X factor.
 * @param {number} y Y factor.
 * @returns {XlWriter} Writer.
 */
const scale = (w, x, y) => w.attr('PageScale', 'real32_xy', [x, y]).op('SetPageScale');

/**
 * Defines the stream "QA".
 * @param {XlWriter} w Writer.
 * @param {(b: XlWriter) => void} write Writes the stream's operators.
 * @returns {void}
 */
function defineStream(w, write) {
  const body = new XlWriter();
  write(body);
  const data = body.bytes();
  w.attr('StreamName', 'ubyte_array', 'QA').op('BeginStream')
    .attr('StreamDataLength', 'uint32', data.length).op('ReadStream').data(data).op('EndStream');
}

/**
 * Runs the stream "QA".
 * @param {XlWriter} w Writer.
 * @returns {XlWriter} Writer.
 */
const execStream = (w) => w.attr('StreamName', 'ubyte_array', 'QA').op('ExecStream');

const RECT = esc('*c10a10b0P');

test('PCL 5: a code missing from the font in transparent data advances like a space (TRM 8-28)', async () => {
  const font = softFont(5, { spacing: 1 }, { 32: { ...block(0, 0), deltaX: 32 }, 65: { ...block(8, 16), deltaX: 48 } });
  const xOfA = (code) => inspect(bytes(esc('E'), font, cmd('(', 5, 'X'), esc('*p300x300Y'), withData('&p', 'X', Uint8Array.of(code, 65)), '\f'),
    async (j) => (await j.displayList(1)).marks.find((m) => m.code === 65).x);
  assert.equal(await xOfA(12), await xOfA(32));
});

test('PCL 5: a pending proportional overstrike ends with the page (TRM 6-9)', async () => {
  const font = softFont(5, { spacing: 1 }, { 73: { ...block(6, 16), deltaX: 40 }, 87: { ...block(20, 16), deltaX: 100 } });
  const pages = await inspect(bytes(esc('E'), font, cmd('(', 5, 'X'), esc('*p300X'), 'I\b\fW\f'),
    (j) => Promise.all(j.pages().map(async (p) => (await j.displayList(p.number)).marks.map((m) => m.x))));
  assert.equal(pages[1][0], pages[0][0]);
});

test('PCL 5: the page details list the font versions the page printed with', async () => {
  const run = (between, last) => inspect(bytes(esc('E'), softFont(5, { name: 'FIRST' }, { 65: block(10, 20) }), cmd('(', 5, 'X'), 'A', between,
    softFont(5, { name: 'SECOND' }, { 65: block(15, 20) }), cmd('(', 5, 'X'), last, '\f'),
  (j) => j.pages().map((p) => j.pageDetails(p.number).fonts.map((f) => f.name)));
  assert.deepEqual(await run('', 'A'), [['FIRST', 'SECOND']]);
  assert.deepEqual(await run('', ''), [['FIRST']]);
  assert.deepEqual(await run('\f', 'A'), [['FIRST'], ['SECOND']]);
});

test('PCL 5: a paper source outside -2 to 7 selects the default source and is reported (IG 7-8)', async () => {
  const r = await inspect(job(esc('&l1H'), RECT, esc('&l999H'), RECT, '\f'),
    (j) => ({ trays: j.pages().map((p) => j.pageDetails(p.number).paperSource), diag: messages(j) }));
  assert.deepEqual(r.trays, [1, 1]);
  assert.ok(r.diag.some((m) => m.includes('Paper source 999')));
});

test('HP-GL/2: hatching draws parallel lines, not an even gray (TRM 22-9)', async () => {
  for (const angle of [0, 90]) {
    const shades = await inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;PW0.35;FT3,200,${angle};PU1000,3000;RA3000,5000;`, esc('%0A'), '\f'), async (j) => {
      const { pixels } = await j.renderPage(1, { dpi: 600, region: { x: 850, y: 3900, width: 500, height: 500 } });
      const set = new Set();
      for (let i = 0; i < pixels.length; i += 4) set.add(pixels[i]);
      return set;
    });
    assert.ok(shades.has(255) && shades.has(0), `angle ${angle}`);
  }
});

test('XL: a stream marks the page only by what it draws under the state at its call', async () => {
  const pages = (stream, after) => inspect(xlSession((w) => {
    defineStream(w, stream);
    w.beginPage().source('pen', null).source('brush', 0);
    if (after === 'nullBrush') w.source('brush', null);
    execStream(w);
    if (after === 'rect') w.rect([500, 500, 550, 550]);
    w.op('PassThrough').data(RECT + '\f' + RECT).endPage();
  }), (j) => j.pages().length);
  assert.equal(await pages((b) => b.rect([500, 500, 550, 550]), 'nullBrush'), 2);
  assert.equal(await pages((b) => b.attr('ROP3', 'ubyte', 170).op('SetROP'), 'rect'), 2);
  assert.equal(await pages((b) => b.rect([500, 500, 550, 550]), ''), 1);
});

test('XL: a cursor set inside a stream counts for the operators after it', async () => {
  const diag = await inspect(xlSession((w) => {
    defineStream(w, (b) => at(b, 500, 700));
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
    at(w, 100, 100).op('NewPath');
    execStream(w).attr('Point', 'sint16_xy', [100, 0]).op('SetCursorRel');
    w.image({ width: 4, height: 1, dest: [40, 30], rows: Uint8Array.of(0, 0, 0, 0) }).endPage();
  }), async (j) => {
    await j.displayList(1);
    return messages(j);
  });
  assert.deepEqual(diag, []);
});

test('XL: hit-testing passes over a mark with ROP 170 to the mark that shows', async () => {
  const hit = await inspect(xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 125).rect([500, 500, 580, 580]).source('brush', 0);
    w.attr('ROP3', 'ubyte', 170).op('SetROP').rect([510, 510, 550, 550]).endPage();
  }), async (j) => ({ pixel: await ink(j, 525, 525), rows: (await j.displayList(1)).marks.map((m) => m.row), hit: (await j.hitTest(1, 525, 525))?.commandRow }));
  assert.equal(hit.pixel, 125);
  assert.equal(hit.hit, hit.rows[0]);
});

test('XL: the traced bounds of a clipped raster end at the clip rectangle', async () => {
  const r = await inspect(xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
    w.attr('BoundingBox', 'uint16_box', [500, 500, 520, 520]).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
    at(w, 500, 500).image({ width: 4, height: 1, dest: [40, 20], rows: Uint8Array.of(0, 0, 0, 0) }).endPage();
  }), async (j) => {
    const hit = await j.hitTest(1, 515, 515);
    return { hit: hit.bounds, trace: (await j.marksOf(hit.commandRow)).bounds };
  });
  assert.deepEqual(r.hit, [500, 500, 520, 520]);
  assert.deepEqual(r.trace, [[500, 500, 520, 520]]);
});

test('XL: ScanLineRel with no scan lines or no x pairs is reported (XL20 pp. 190-194)', async () => {
  const diag = (count, pairs) => inspect(xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 0).op('BeginScan');
    const d = [3, 244, 1, 244, 1, pairs, 0, 0];
    if (pairs) d.push(0, 40);
    w.attr('NumberOfScanLines', 'uint16', count).op('ScanLineRel').data(d).op('EndScan').endPage();
  }), messages);
  assert.deepEqual(await diag(1, 1), []);
  assert.ok((await diag(0, 1)).some((m) => m.includes('NumberOfScanLines 0')));
  assert.ok((await diag(1, 0)).some((m) => m.includes('no x pairs')));
});

test('XL: the log names the user font that replaces a printer font (FR-032)', async () => {
  const user = [{ typeface: 'Courier', fileName: 'qa.ttf', bytes: assetFont('LiberationSans-Bold.ttf') }];
  const data = xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 0);
    at(w, 500, 700).attr('FontName', 'ubyte_array', 'Courier').attr('CharSize', 'uint16', 120)
      .attr('SymbolSet', 'uint16', 629).op('SetFont').attr('TextData', 'ubyte_array', 'H').op('Text').endPage();
  });
  const diag = await inspect(data, messages, { userFonts: user });
  assert.ok(diag.some((m) => m.includes('Courier') && m.includes('the user font')));
  assert.ok(!diag.some((m) => m.includes('Liberation Mono')));
  assert.ok((await inspect(data, messages)).some((m) => m.includes('Liberation Mono')));
});

test('XL: BeginPage reports both page sizes and a custom size without units (XL20 p. 48)', async () => {
  const run = (both) => inspect(xlSession((w) => {
    w.attr('Orientation', 'ubyte', 'ePortraitOrientation');
    if (both) w.attr('MediaSize', 'ubyte', 'eLetterPaper');
    w.attr('CustomMediaSize', 'real32_xy', [100, 120]);
    if (both) w.attr('CustomMediaSizeUnits', 'ubyte', 'eMillimeter');
    w.op('BeginPage').source('pen', null).source('brush', 0).rect([500, 500, 550, 550]).endPage();
  }), (j) => ({ size: j.pageDetails(1).size, diag: messages(j) }));
  const both = await run(true);
  assert.ok(both.diag.some((m) => m.startsWith('IllegalAttributeCombination')));
  const noUnits = await run(false);
  assert.ok(noUnits.diag.some((m) => m.startsWith('MissingAttribute')));
  assert.notEqual(noUnits.size.widthMm, 2540);
});

test('XL: dash lengths keep the scale of SetLineDash, odd lists alternate (XL20 p. 110)', async () => {
  const samples = (before, after, dash) => inspect(xlSession((w) => {
    w.beginPage().source('pen', 0).source('brush', null).attr('PenWidth', 'uint16', 20).op('SetPenWidth');
    if (before) scale(w, 2, 2);
    w.attr('LineDashStyle', 'uint16_array', dash).op('SetLineDash');
    if (after) scale(w, 2, 2);
    const p = before || after ? 250 : 500;
    line(w, p, p, p + 400, p).endPage();
  }), (j) => Promise.all([530, 575, 610, 645, 695, 730].map((x) => ink(j, x, 500))));
  const unit = await samples(false, false, [60, 40]);
  assert.deepEqual(await samples(false, true, [60, 40]), unit);
  assert.notDeepEqual(await samples(true, false, [60, 40]), unit);
  assert.deepEqual(await samples(false, false, [60, 40, 20]), await samples(false, false, [60, 40, 20, 60, 40, 20]));
});

test('XL: a pen under unequal scaling is as wide as the scaled circle across each line (XL20 p. 112)', async () => {
  const bounds = await inspect(xlSession((w) => {
    w.beginPage().source('pen', 0).source('brush', null);
    scale(w, 2, 1);
    w.attr('PenWidth', 'uint16', 20).op('SetPenWidth');
    line(w, 200, 500, 500, 500).op('NewPath');
    line(w, 600, 400, 600, 700).endPage();
  }), async (j) => (await j.displayList(1)).marks.map((m) => m.bounds.map((v) => Math.round(v))));
  assert.deepEqual(bounds, [[400, 490, 1000, 510], [1180, 400, 1220, 700]]);
});

test('XL: a stroke draws the white texels of a pattern pen also in transparent mode (XL20 pp. 124-125)', async () => {
  const shades = await inspect(xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 160).rect([500, 480, 660, 530]);
    w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
      .attr('SourceWidth', 'uint16', 2).attr('SourceHeight', 'uint16', 1).attr('DestinationSize', 'uint16_xy', [160, 40])
      .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
      .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression')
      .op('ReadRastPattern').data([0, 255, 0, 0]).op('EndRastPattern');
    w.op('NewPath').source('brush', null);
    w.attr('PatternOrigin', 'sint16_xy', [500, 500]).attr('PatternSelectID', 'sint16', 1).op('SetPenSource');
    w.attr('PenWidth', 'uint16', 20).op('SetPenWidth')
      .attr('TxMode', 'ubyte', 'eTransparent').op('SetPatternTxMode').attr('ROP3', 'ubyte', 240).op('SetROP');
    line(w, 500, 500, 660, 500).endPage();
  }), async (j) => [await ink(j, 540, 500), await ink(j, 620, 500)]);
  assert.deepEqual(shades, [0, 255]);
});

test('Viewer: a PCL 5 typeface number and a PCL XL name of the same digits are stored apart', async () => {
  const sample = { bold: false, italic: false, bytes: new ArrayBuffer(4), source: 'file' };
  assert.notEqual(fontKey(4099, false, false), fontKey('4099', false, false));
  await putUserFont({ ...sample, typeface: 4099, fileName: 'pcl.ttf' });
  await putUserFont({ ...sample, typeface: '4099', fileName: 'xl.ttf' });
  const rows = (await listUserFonts()).filter((r) => String(r.typeface) === '4099').map((r) => [typeof r.typeface, r.fileName]);
  assert.deepEqual(rows.sort(), [['number', 'pcl.ttf'], ['string', 'xl.ttf']]);
  assert.equal((await findUserFont('4099', false, false)).fileName, 'xl.ttf');
  await removeUserFontOf('4099', false, false);
  await removeUserFontOf(4099, false, false);
  assert.equal(await findUserFont(4099, false, false), undefined);
});
