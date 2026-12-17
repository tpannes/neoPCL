/**
 * Regressions found by the review of version 0.9.9: backspace, tab and floating underline state
 * in PCL 5 (TRM 6-9, 8-29), DF in HP-GL/2, and in PCL XL the clip rectangle of rasters and
 * glyphs, PCLSelectFont text with nothing to draw, ROP 170 text, scan line data and scope,
 * SetDefaultGS, streams before whole-job passthrough and user fonts for named fonts; then the
 * pages of redefined font IDs and the paper source of PJL sections.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, job, cmd, withData, fontHeader, block, charDescriptor, softFont, assetFont, pjl, UEL } from '../helpers/pcl-builder.js';
import { xlSession, XlWriter, xlHeader, fontHeader as xlFontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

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
 * Type, x and y of every mark on page 1.
 * @param {object} j Job.
 * @returns {Promise<Array<Array<any>>>} Marks.
 */
async function coords(j) {
  return (await j.displayList(1)).marks.map((m) => [m.t, m.x, m.y]);
}

/**
 * Glyph characters of every page.
 * @param {object} j Job.
 * @returns {Promise<string[]>} Characters per page.
 */
async function pageGlyphs(j) {
  const out = [];
  for (const p of j.pages()) out.push((await j.displayList(p.number)).marks.filter((m) => m.t === 'glyph').map((m) => String.fromCharCode(m.code)).join(''));
  return out;
}

const FIXED = bytes(esc('(0U'), esc('(s0p10h12v0s0b3T'));
const RECT = esc('*c10a10b0P');

/**
 * A proportional soft font with characters I, W and A (TRM 6-9 examples).
 * @returns {Uint8Array} Download.
 */
function proportional() {
  const g = (w, a) => ({ ...block(w, 16), deltaX: a * 4 });
  return softFont(5, { spacing: 1 }, { 73: g(6, 10), 87: g(20, 25), 65: g(9, 12) });
}

test('PCL 5: transparent print data after a proportional backspace wraps like ordinary text', async () => {
  const g = (w, a) => ({ ...block(w, 16), deltaX: a });
  const font = softFont(5, { spacing: 1 }, { 73: g(6, 40), 87: g(20, 100), ...Object.fromEntries([65, 66, 67, 68, 69, 70].map((c) => [c, g(9, 48)])) });
  const setup = bytes(esc('E'), font, cmd('(', 5, 'X'), esc('&k12H'), esc('&a0M'), esc('&s0C'), esc('&l1F'), 'I\b');
  const plain = await inspect(bytes(setup, 'WABCDEF\f'), pageGlyphs);
  assert.deepEqual(plain, ['IWA', 'BC', 'DE', 'F']);
  assert.deepEqual(await inspect(bytes(setup, withData('&p', 'X', bytes('WABCDEF')), '\f'), pageGlyphs), plain);
});

test('PCL 5: a backspace with a fixed-spaced font moves back by the current HMI (TRM 6-9)', async () => {
  const marks = await inspect(job(FIXED, esc('&a5C'), 'A', esc('&k20H'), '\b', RECT, '\f'), coords);
  assert.deepEqual(marks.at(-1), ['rect', 402, 375]);
});

test('PCL 5: a proportional overstrike does not reach a character on another line', async () => {
  for (const move of ['\n', esc('*p+100Y')]) {
    const glyphs = await inspect(bytes(esc('E'), proportional(), cmd('(', 5, 'X'), esc('*p300x300Y'), 'I\b', move, 'WA\f'),
      async (j) => (await j.displayList(1)).marks.map((m) => [m.code, m.x]));
    assert.deepEqual(glyphs, [[73, 742], [87, 742], [65, 792]], JSON.stringify(move));
  }
});

test('PCL 5: a tab left of the left margin goes to the margin (TRM 6-9)', async () => {
  assert.deepEqual(await inspect(job(FIXED, esc('&a20L'), esc('&a0C'), '\t', RECT, '\f'), coords), [['rect', 1342, 375]]);
});

/**
 * A bitmap soft font with one 10 × 20 character whose underline lies `position` font dots below
 * the baseline, `thick` dots thick.
 * @param {number} id Font ID.
 * @param {number} position Underline distance.
 * @param {number} thick Underline thickness.
 * @param {number} code Character code.
 * @returns {Uint8Array} Download.
 */
function underlinedFont(id, position, thick, code) {
  const header = fontHeader({ format: 0 });
  header[30] = (-position) & 255;
  header[31] = thick;
  return bytes(cmd('*c', id, 'D'), withData(')s', 'W', header), cmd('*c', code, 'E'), withData('(s', 'W', charDescriptor(block(10, 20))));
}

test('PCL 5: text wrapped onto a line counts for the floating underline of that line', async () => {
  const data = bytes(esc('E'), underlinedFont(5, 2, 1, 65), underlinedFont(6, 9, 6, 66), cmd('(', 6, 'X'), esc('&k12H'), esc('&a0M'),
    esc('&s0C'), 'BBB', cmd('(', 5, 'X'), esc('&d3D'), 'A\f');
  const rules = await inspect(data, async (j) => (await j.displayList(1)).marks.filter((m) => m.t === 'rect').map((m) => [m.y, m.h]));
  assert.deepEqual(rules, [[493, 12]]);
});

test('HP-GL/2: DF sets absolute plotting (TRM 19-21)', async () => {
  const bounds = (mode) => inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;PU2000,3000;PR;${mode}PD1000,3000;PU;`, esc('%0A'), '\f'),
    async (j) => (await j.displayList(1)).marks.map((m) => m.bounds));
  assert.deepEqual(await bounds('DF;'), await bounds('PA;'));
});

// ---------------------------------------------------------------- PCL XL

/**
 * Sets the cursor.
 * @param {object} w Writer.
 * @param {number} [x] X.
 * @param {number} [y] Y.
 * @returns {object} Writer.
 */
const at = (w, x = 500, y = 700) => w.attr('Point', 'sint16_xy', [x, y]).op('SetCursor');

/**
 * Selects a PCL 5 font with PCLSelectFont.
 * @param {object} w Writer.
 * @returns {object} Writer.
 */
const pclFont = (w) => w.attr('PCLSelectFont', 'ubyte_array', '\x1b(0U\x1b(s0p10h12v0s0b3T').op('SetFont');

/**
 * Selects the printer font Courier.
 * @param {object} w Writer.
 * @returns {object} Writer.
 */
const courier = (w) => w.attr('FontName', 'ubyte_array', 'Courier').attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 629).op('SetFont');

/**
 * Value of the page pixel at (x, y) in 600 dpi and whether a mark is hit there.
 * @param {object} j Job.
 * @param {number} x X.
 * @param {number} y Y.
 * @param {number} [page] Page.
 * @returns {Promise<[number, boolean]>} Red channel and hit.
 */
async function probe(j, x, y, page = 1) {
  return [(await j.renderPage(page, { dpi: 600, region: { x, y, width: 1, height: 1 } })).pixels[0], !!await j.hitTest(page, x, y)];
}

test('XL: the clip rectangle cuts images and bitmap characters, in pixels and hit-testing', async () => {
  for (const type of ['image', 'bitmap', 'pcl font']) {
    await inspect(xlSession((w) => {
      w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0)
        .attr('BoundingBox', 'uint16_box', type === 'pcl font' ? [500, 600, 530, 700] : [500, 600, 520, 700])
        .attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
      if (type === 'image') at(w, 500, 680).image({ width: 4, height: 1, dest: [40, 20], rows: Uint8Array.of(0, 0, 0, 0) });
      else {
        if (type === 'bitmap') {
          w.font('Monochrome', xlFontHeader({ scaling: 'bitmap', symbolSet: 590, chars: 1, segments: [brSegment(600)] }));
          w.chars('Monochrome', [{ code: 72, data: bitmapChar({ left: 0, top: 20, width: 40, height: 20, rows: Array.from({ length: 20 }, () => Array(40).fill(1)) }) }]);
          w.attr('FontName', 'ubyte_array', 'Monochrome').attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 590).op('SetFont');
        } else pclFont(w);
        at(w).attr('TextData', 'ubyte_array', 'H').op('Text');
      }
      w.endPage();
    }), async (j) => {
      const [inside, outside] = type === 'pcl font' ? [511, 536] : [515, 530];
      assert.deepEqual(await probe(j, inside, 685), [0, true], type);
      assert.deepEqual(await probe(j, outside, 685), [255, false], type);
    });
  }
});

test('XL: PCLSelectFont text with nothing to draw still moves the cursor by its spacing', async () => {
  const xs = await inspect(xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', null).attr('ROP3', 'ubyte', 240).op('SetROP');
    pclFont(w);
    at(w).attr('TextData', 'ubyte_array', 'H').attr('XSpacingData', 'sint16_array', [140]).op('Text');
    w.source('brush', 0).attr('TextData', 'ubyte_array', 'A').op('Text').endPage();
  }), async (j) => ({ x: (await j.displayList(1)).marks.map((m) => m.x), text: (await j.pageText(1)).text }));
  assert.deepEqual(xs, { x: [640], text: 'A' });
});

test('XL: text with ROP 170 leaves the page as it is and is not in the page text', async () => {
  for (const [rop, text] of [[170, ''], [204, 'HELLO']]) {
    const r = await inspect(xlSession((w) => {
      w.beginPage().source('pen', null).source('brush', 0).attr('ROP3', 'ubyte', rop).op('SetROP');
      at(courier(w)).attr('TextData', 'ubyte_array', 'HELLO').attr('XSpacingData', 'sint16_array', [90, 90, 90, 90, 90]).op('Text').endPage();
    }), async (j) => ({ text: (await j.pageText(1)).text, hits: (await j.search('HELLO')).hits.length }));
    assert.deepEqual(r, { text, hits: text ? 1 : 0 }, String(rop));
  }
});

test('XL: malformed or cut-off ScanLineRel data draws nothing and is reported', async () => {
  for (const [state, error] of [['valid', null], ['point type', 'IllegalDataValue'], ['pair type', 'IllegalDataValue'], ['short', 'MissingData']]) {
    await inspect(xlSession((w) => {
      w.beginPage().source('pen', null).source('brush', 0).op('BeginScan');
      const line = [state === 'point type' ? 0 : 3, 244, 1, 244, 1, 1, 0, state === 'pair type' ? 3 : 0, 0, 40];
      w.op('ScanLineRel').data(state === 'short' ? line.slice(0, -1) : line).op('EndScan').endPage();
    }), async (j) => {
      assert.equal((await probe(j, 520, 500))[0], error ? 255 : 0, state);
      const found = j.diagnostics().filter((d) => d.message.includes('ScanLineRel')).map((d) => d.message.split(':')[0]);
      assert.deepEqual(found, error ? [error] : [], state);
    });
  }
});

test('XL: a scan block ends with its page and is reported there', async () => {
  await inspect(xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 0).op('BeginScan').endPage().beginPage().source('pen', null).source('brush', 0);
    w.op('ScanLineRel').data([3, 244, 1, 244, 1, 1, 0, 0, 0, 40]).op('EndScan').endPage();
  }), async (j) => {
    assert.equal((await probe(j, 520, 500, 2))[0], 255);
    const messages = j.diagnostics().map((d) => d.message);
    assert.ok(messages.some((m) => m.startsWith('IllegalOperatorSequence: BeginScan without EndScan')));
    assert.ok(messages.some((m) => m.startsWith('IllegalOperatorSequence: ScanLineRel outside')));
  });
});

test('XL: SetDefaultGS restores the page CTM of BeginPage (XL21 pp. 21, 24-25)', async () => {
  const x = (reset) => inspect(xlSession((w) => {
    w.beginPage().attr('PageOrigin', 'sint16_xy', [1000, 0]).op('SetPageOrigin');
    if (reset) w.op('SetDefaultGS');
    w.source('pen', null).source('brush', 0).rect([500, 500, 550, 550]).endPage();
  }), async (j) => (await j.displayList(1)).marks[0].bounds[0]);
  assert.equal(await x(true), 500);
  assert.equal(await x(false), 1500);
});

test('XL: operators that leave the page unchanged keep whole-job passthrough before them', async () => {
  const passthrough = esc('*c10a10b0P') + '\f' + esc('*c10a10b0P');
  for (const [lead, pages] of [['comment stream', 2], ['paint stream', 1], ['destination ROP', 2]]) {
    const n = await inspect(xlSession((w) => {
      if (lead.endsWith('stream')) {
        const inner = new XlWriter();
        if (lead === 'comment stream') inner.attr('CommentData', 'ubyte_array', 'QA').op('Comment');
        else inner.source('pen', null).source('brush', 0).rect([500, 500, 550, 550]);
        const body = inner.bytes();
        w.attr('StreamName', 'ubyte_array', 'B').op('BeginStream').attr('StreamDataLength', 'uint32', body.length).op('ReadStream').data(body).op('EndStream');
      }
      w.beginPage();
      if (lead.endsWith('stream')) w.attr('StreamName', 'ubyte_array', 'B').op('ExecStream');
      else w.source('pen', null).source('brush', 0).attr('ROP3', 'ubyte', 170).op('SetROP').rect([500, 500, 550, 550]);
      w.op('PassThrough').data(passthrough).endPage();
    }), (j) => j.pages().length);
    assert.equal(n, pages, lead);
  }
});

test('XL: a user font given for a font name draws it, on open and after setUserFonts (FR-032)', async () => {
  const data = xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 0);
    at(courier(w)).attr('TextData', 'ubyte_array', 'M').op('Text').endPage();
  });
  const user = { typeface: 'Courier', fileName: 'MyCourier.ttf', bytes: assetFont('LiberationSans-Bold.ttf') };
  const shape = async (j) => (await j.displayList(1)).marks.map((m) => m.bounds);
  const opened = await inspect(data, shape, { userFonts: [user] });
  await inspect(data, async (j) => {
    const before = await shape(j);
    assert.notDeepEqual(before, opened);
    assert.deepEqual((await j.setUserFonts([user])).pagesInvalidated, [1]);
    assert.deepEqual(await shape(j), opened);
    assert.deepEqual(j.fonts().requested[0].substitute, { source: 'user', name: 'Liberation Sans Bold', fileName: 'MyCourier.ttf', target: { typeface: 'Courier', bold: false, italic: false } });
  });
});

// ---------------------------------------------------------------- metadata

test('PCL 5: a redefined font ID gives each font version only the pages it prints on', async () => {
  const data = bytes(esc('E'), softFont(5, { name: 'FIRST' }, { 65: block(10, 20) }), cmd('(', 5, 'X'), 'A\f',
    softFont(5, { name: 'SECOND' }, { 65: block(15, 20) }), cmd('(', 5, 'X'), '\rA\f');
  await inspect(data, (j) => {
    const pages = (list) => list.map((f) => [f.name, f.pages]);
    assert.deepEqual(pages(j.fonts().soft), [['FIRST', [1]], ['SECOND', [2]]]);
    assert.deepEqual(pages(j.summary().fonts), [['FIRST', [1]], ['SECOND', [2]]]);
  });
});

test('XL: the default paper source of a page is the PJL MEDIASOURCE of its section', async () => {
  /**
   * One PJL section with a PCL XL page.
   * @param {string} tray MEDIASOURCE.
   * @param {number} dpi RESOLUTION.
   * @returns {Uint8Array} Section.
   */
  const section = (tray, dpi) => {
    const w = new XlWriter();
    w.beginSession().openDataSource().beginPage({}).source('pen', null).source('brush', 0).rect([500, 500, 550, 550]).endPage()
      .op('CloseDataSource').op('EndSession');
    return bytes(UEL, pjl(`SET MEDIASOURCE=${tray}`), pjl(`SET RESOLUTION=${dpi}`), pjl('ENTER LANGUAGE=PCLXL'), xlHeader(), w.bytes());
  };
  await inspect(bytes(section('TRAY2', 300), section('TRAY3', 600), UEL), (j) => {
    assert.deepEqual(j.pages().map((p) => [j.pageDetails(p.number).paperSourceName, j.pageDetails(p.number).resolution.pjl]),
      [['TRAY2', 300], ['TRAY3', 600]]);
  });
});
