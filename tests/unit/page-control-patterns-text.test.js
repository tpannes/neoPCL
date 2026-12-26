/**
 * PCL 5 line spacing 0, page length with VMI 0, invalid duplex values and registration offsets
 * (IG 6-4 to 6-6, 7-3, 7-15). PCL XL: image and raster pattern coverage, copied clips with several
 * contours, hit tests on figures, the effective source of duplex sheets, pattern scopes, JPEG
 * patterns, hidden figures after copied and combined clips, text spacing, bold text paths, scaled
 * bitmap characters and text that is not painted (XL20 pp. 118, 177-199). Search of combining
 * marks, final sigma and overlapping CJK words; HP-GL/2 label terminator and label text.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { searchPage, queryWords } from '../../src/lib/text/search.js';
import { bytes, esc, pjl, UEL } from '../helpers/pcl-builder.js';
import { xlSession, xlJob, XlWriter, fontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

const LETTER = { size: 'eLetterPaper' };
const DUPLEX = { ...LETTER, duplex: 'eDuplexVerticalBinding' };
const RECT = esc('*c10a10b0P');

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<void>|void} check Check.
 * @param {object} [o] openJob options.
 * @returns {Promise<void>} Done.
 */
async function inspect(data, check, o) {
  const j = await openJob(fromBytes(data), o);
  try {
    await check(j);
  } finally {
    await j.close();
  }
}

/**
 * Red value of one pixel at 600 dpi.
 * @param {object} j Job.
 * @param {number} x X.
 * @param {number} y Y.
 * @param {number} [page] Page.
 * @returns {Promise<number>} Red (0 black, 255 white).
 */
async function red(j, x, y, page = 1) {
  return (await j.renderPage(page, { dpi: 600, region: { x, y, width: 1, height: 1 } })).pixels[0];
}

/**
 * Dark pixels of a region at 600 dpi.
 * @param {object} j Job.
 * @param {{x: number, y: number, width: number, height: number}} region Region.
 * @returns {Promise<number>} Count.
 */
async function ink(j, region) {
  const px = (await j.renderPage(1, { dpi: 600, region })).pixels;
  let n = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i] < 255) n++;
  return n;
}

/**
 * Selects the resident Arial at 180 units in the Unicode symbol set.
 * @param {object} w Writer.
 * @returns {object} Writer.
 */
function arial(w) {
  return w.attr('FontName', 'ubyte_array', 'Arial').attr('CharSize', 'uint16', 180).attr('SymbolSet', 'uint16', 590).op('SetFont');
}

/**
 * Sets the cursor.
 * @param {object} w Writer.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {object} Writer.
 */
function at(w, x, y) {
  return w.attr('Point', 'sint16_xy', [x, y]).op('SetCursor');
}

test('line spacing 0 is the default of 6 lines per inch (IG 7-15)', async () => {
  for (const [lpi, ys] of [[0, [375, 475]], [6, [375, 475]], [8, [356.25, 431.25]]]) {
    await inspect(bytes(esc('E'), esc(`&l${lpi}D`), 'A\r\nB\f'), async (j) => {
      assert.deepEqual((await j.displayList(1)).marks.map((m) => m.y), ys, `${lpi} lpi`);
    });
  }
});

test('page length is ignored while the VMI is 0 (IG 7-3)', async () => {
  for (const [vmi, sizes] of [[0, [2]], [8, [2, 26]]]) {
    const data = bytes(UEL, pjl('JOB'), pjl('SET PAPER=A4'), pjl('ENTER LANGUAGE=PCL'), esc('E'), esc('&l2A'), esc(`&l${vmi}C`), RECT, esc('&l0P'), RECT, '\f', UEL);
    await inspect(data, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), sizes, `VMI ${vmi}`));
  }
});

test('invalid duplex and side values neither eject the page nor change it (IG 6-4, 6-5)', async () => {
  for (const setting of ['&l99S', '&a99G', '&l-1S']) {
    await inspect(bytes(esc('E'), esc('&l1S'), RECT, esc(setting), RECT, '\f'), (j) => {
      assert.deepEqual(j.pages().map((p) => [p.duplex, p.side]), [[1, 0]], setting);
    });
  }
});

test('registration offsets move the page image in decipoints (IG 6-6)', async () => {
  for (const [offset, pos] of [[0, [750, 900]], [72, [810, 960]], [-72, [690, 840]]]) {
    await inspect(bytes(esc('E'), esc('&l2A'), esc(`&l${offset}U`), esc(`&l${offset}Z`), esc('*p300x300Y'), RECT, '\f'), async (j) => {
      const m = (await j.displayList(1)).marks[0];
      assert.deepEqual([m.x, m.y], pos, `offset ${offset}`);
    });
  }
});

test('missing and surplus image lines and short raster patterns are reported', async () => {
  const cases = {
    complete: [2, [0, 0, 0, 0, 0, 0, 0, 0], []],
    'short image': [1, [0, 0, 0, 0], ['image has 1 of 2']],
    oversize: [3, [0, 0, 0, 0, 0, 0, 0, 0], ['BlockHeight 3 goes past']],
    'short pattern': [1, [0, 0, 0], ['raster pattern block has 0 complete', 'raster pattern has 1 of 2']],
  };
  for (const [mode, [height, data, messages]] of Object.entries(cases)) {
    const pattern = mode === 'short pattern';
    const job = xlSession((w) => {
      w.beginPage(LETTER).colorSpace('eGray');
      at(w, 600, 600).attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
        .attr('SourceWidth', 'uint16', 4).attr('SourceHeight', 'uint16', 2).attr('DestinationSize', 'uint16_xy', [40, 20]);
      if (pattern) w.attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern');
      w.op(pattern ? 'BeginRastPattern' : 'BeginImage');
      w.attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', height).attr('CompressMode', 'ubyte', 'eNoCompression')
        .op(pattern ? 'ReadRastPattern' : 'ReadImage').data(data);
      if (pattern) w.op('EndRastPattern').attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([400, 400, 700, 700]);
      else w.op('EndImage');
      w.endPage();
    });
    await inspect(job, async (j) => {
      await j.displayList(1);
      const got = j.diagnostics().map((d) => d.message);
      assert.equal(got.length, messages.length, `${mode}: ${got}`);
      messages.forEach((m, i) => assert.ok(got[i].includes(m), `${mode}: ${got[i]}`));
      assert.ok(j.diagnostics().every((d) => d.offset > 0));
    });
  }
});

test('a copied clip with several contours keeps its area when filled even-odd (XL20 p. 118)', async () => {
  for (const copy of [false, true]) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).source('pen', null).source('brush', 0);
      w.attr('BoundingBox', 'uint16_box', [500, 500, 700, 700]).op('RectanglePath');
      w.attr('BoundingBox', 'uint16_box', [800, 500, 1000, 700]).op('RectanglePath');
      w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace');
      w.attr('BoundingBox', 'uint16_box', [600, 600, 900, 800]).op('RectanglePath').attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipIntersect');
      w.attr('FillMode', 'ubyte', 'eEvenOdd').op('SetFillMode');
      if (copy) w.op('SetPathToClip').op('PaintPath');
      else w.rect([400, 400, 1100, 900]);
      w.endPage();
    });
    await inspect(data, async (j) => {
      assert.deepEqual([await red(j, 650, 650), await red(j, 850, 650), await red(j, 750, 650), await red(j, 550, 550)], [0, 0, 255, 255], `copy ${copy}`);
    });
  }
});

test('a hit test finds the figure under the point, not the one whose box covers it', async () => {
  const data = xlSession((w) => {
    w.beginPage(LETTER).source('pen', null).source('brush', 128).rect([400, 400, 900, 900]);
    w.source('brush', 0).attr('BoundingBox', 'uint16_box', [500, 500, 800, 800]).op('Ellipse').endPage();
  });
  await inspect(data, async (j) => {
    const [gray, ellipse] = (await j.displayList(1)).marks.map((m) => m.row);
    assert.equal((await j.hitTest(1, 510, 510)).commandRow, gray);
    assert.equal((await j.hitTest(1, 650, 650)).commandRow, ellipse);
  });
});

test('duplex sheets compare the source each side is printed from', async () => {
  const variants = { 'same PCL': 1, 'other PCL': 2, 'default both': 1, 'omitted and default': 1, 'tray and default': 2 };
  for (const [variant, sheets] of Object.entries(variants)) {
    const w = new XlWriter();
    w.beginSession().openDataSource();
    if (variant.endsWith('PCL')) {
      w.beginPage({ ...DUPLEX, side: 'eFrontMediaSide' }).op('PassThrough').data(esc('&l1H') + RECT).endPage();
      w.beginPage({ ...DUPLEX, side: 'eBackMediaSide' }).op('PassThrough').data(esc(variant === 'same PCL' ? '&l1H' : '&l4H') + RECT).endPage();
    } else {
      const front = { 'default both': 'eDefaultSource', 'omitted and default': undefined, 'tray and default': 'eUpperCassette' }[variant];
      w.beginPage({ ...DUPLEX, side: 'eFrontMediaSide', source: front }).endPage();
      w.beginPage({ ...DUPLEX, side: 'eBackMediaSide', source: 'eDefaultSource' }).endPage();
    }
    w.op('CloseDataSource').op('EndSession');
    await inspect(xlJob(w, { pjlLines: ['SET MEDIASOURCE=TRAY2'] }), (j) => assert.equal(j.sheets().length, sheets, variant));
  }
});

/**
 * Defines a constant gray 4 × 1 raster pattern.
 * @param {object} w Writer.
 * @param {string} life Persistence.
 * @param {number} gray Gray level.
 * @returns {void}
 */
function grayPattern(w, life, gray) {
  w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 4).attr('SourceHeight', 'uint16', 1)
    .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', life).op('BeginRastPattern')
    .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadRastPattern')
    .data([gray, gray, gray, gray]).op('EndRastPattern');
}

/**
 * Fills a square with pattern 1.
 * @param {object} w Writer.
 * @param {number} x Left edge.
 * @returns {void}
 */
function patternMark(w, x) {
  w.attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([x, 500, x + 80, 580]);
}

test('raster patterns with one ID in several scopes: temporary before page before session (XL20 pp. 184-185)', async () => {
  const variants = {
    'page after session': [[1, 550], [2, 550], [32, 192]],
    'session after page': [[1, 550], [2, 550], [32, 192]],
    'temporary in PushGS': [[1, 550], [1, 700], [2, 550], [32, 192, 192]],
  };
  for (const [variant, spec] of Object.entries(variants)) {
    const expected = spec.pop();
    const data = xlSession((w) => {
      w.beginPage().colorSpace('eGray').source('pen', null);
      if (variant === 'session after page') {
        grayPattern(w, 'ePagePattern', 32);
        grayPattern(w, 'eSessionPattern', 192);
      } else {
        grayPattern(w, 'eSessionPattern', 192);
        if (variant === 'page after session') grayPattern(w, 'ePagePattern', 32);
      }
      if (variant === 'temporary in PushGS') {
        w.op('PushGS');
        grayPattern(w, 'eTempPattern', 32);
        patternMark(w, 500);
        w.op('PopGS');
        patternMark(w, 650);
      } else patternMark(w, 500);
      w.endPage().beginPage().colorSpace('eGray').source('pen', null);
      patternMark(w, 500);
      w.endPage();
    });
    await inspect(data, async (j) => {
      const reds = [];
      for (const [page, x] of spec) reds.push(await red(j, x, 550, page));
      assert.deepEqual(reds, expected, variant);
      assert.deepEqual(j.diagnostics(), [], variant);
    });
  }
});

test('a JPEG raster pattern is decoded like a JPEG image (XL20 pp. 187-188)', async () => {
  let calls = 0;
  /**
   * Test decoder: a constant 4 × 4 gray of 64.
   * @returns {Promise<object>} Pixels.
   */
  const decodeJpeg = async () => {
    calls++;
    const pixels = new Uint8ClampedArray(64).fill(64);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    return { width: 4, height: 4, pixels };
  };
  const data = xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
    at(w, 500, 500).attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 4)
      .attr('SourceHeight', 'uint16', 4).attr('DestinationSize', 'uint16_xy', [40, 40])
      .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
      .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 4).attr('CompressMode', 'ubyte', 'eJPEGCompression').op('ReadRastPattern')
      .data([0xff, 0xd8, 0xff, 0xd9]).op('EndRastPattern');
    w.attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([500, 500, 540, 540]).endPage();
  });
  await inspect(data, async (j) => {
    assert.equal(await red(j, 520, 520), 64);
    assert.equal(calls, 1);
  }, { decodeJpeg });
});

test('figures hidden by copied clips or by holes that cover them together allow whole-job passthrough', async () => {
  /**
   * Exterior clip rectangle.
   * @param {object} w Writer.
   * @param {number[]} b Box.
   * @returns {void}
   */
  const hole = (w, b) => w.attr('BoundingBox', 'uint16_box', b).attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipRectangle');
  /**
   * Interior clip rectangle.
   * @param {object} w Writer.
   * @param {number[]} b Box.
   * @returns {void}
   */
  const inside = (w, b) => w.attr('BoundingBox', 'uint16_box', b).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
  /**
   * Sets the copied clip path as an exterior clip.
   * @param {object} w Writer.
   * @param {string} op SetClipReplace or SetClipIntersect.
   * @returns {void}
   */
  const outsideCopy = (w, op) => w.op('SetPathToClip').attr('ClipRegion', 'ubyte', 'eExterior').op(op);
  const cases = {
    'outside of a copied exterior clip': [26, (w) => { hole(w, [300, 300, 700, 700]); outsideCopy(w, 'SetClipReplace'); w.rect([1000, 1000, 1100, 1100]); }],
    'two holes covering together': [26, (w) => { hole(w, [300, 300, 500, 700]); hole(w, [500, 300, 700, 700]); w.rect([400, 400, 600, 600]); }],
    'a region less its own copy': [26, (w) => { inside(w, [300, 300, 700, 700]); outsideCopy(w, 'SetClipIntersect'); w.rect([400, 400, 600, 600]); }],
    'visible inside the copied hole': [2, (w) => { hole(w, [300, 300, 700, 700]); outsideCopy(w, 'SetClipReplace'); w.rect([400, 400, 600, 600]); }],
    'visible in the gap between holes': [2, (w) => { hole(w, [300, 300, 490, 700]); hole(w, [510, 300, 700, 700]); w.rect([400, 400, 600, 600]); }],
  };
  for (const [name, [size, draw]] of Object.entries(cases)) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).source('pen', null).source('brush', 0);
      draw(w);
      at(w, 2000, 2000).op('PassThrough').data(esc('&l26A') + RECT).endPage();
    });
    await inspect(data, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), [size], name));
  }
});

test('Text moves the cursor only by XSpacingData and YSpacingData, each one value per character (XL20 p. 197)', async () => {
  for (const [spacing, xs, arraySize] of [[undefined, [500, 500], false], [[0, 0], [500, 500], false], [[100, 100], [500, 600], false], [[100], [500, 600], true]]) {
    const data = xlSession((w) => {
      at(arial(w.beginPage()), 500, 700).attr('TextData', 'ubyte_array', 'HI');
      if (spacing) w.attr('XSpacingData', 'sint16_array', spacing);
      w.op('Text').endPage();
    });
    await inspect(data, async (j) => {
      const t = await j.pageText(1);
      assert.deepEqual(t.runs.flatMap((r) => r.boxes.map((b) => Math.round(b[0]))), xs, `${spacing}`);
      assert.equal(j.diagnostics().some((d) => d.message.startsWith('IllegalArraySize')), arraySize, `${spacing}`);
    });
  }
});

test('CharBoldValue widens Text but not the outlines TextPath adds to the path (XL20 p. 199)', async () => {
  const area = {};
  for (const bold of [0, 0.25]) {
    for (const op of ['Text', 'TextPath']) {
      const data = xlSession((w) => {
        w.beginPage().source('pen', null).source('brush', 0);
        at(arial(w), 500, 700).attr('CharBoldValue', 'real32', bold).op('SetCharBoldValue');
        w.attr('TextData', 'ubyte_array', 'H').attr('XSpacingData', 'sint16_array', [0]).op(op);
        if (op === 'TextPath') w.op('PaintPath');
        w.endPage();
      });
      await inspect(data, async (j) => { area[`${op} ${bold}`] = await ink(j, { x: 400, y: 450, width: 400, height: 300 }); });
    }
  }
  assert.equal(area['TextPath 0.25'], area['TextPath 0']);
  assert.equal(area['Text 0'], area['TextPath 0']);
  assert.ok(area['Text 0.25'] > area['Text 0'] * 2);
});

test('a bitmap character with a CharScale other than 1 is reported and drawn unscaled (XL20 p. 196)', async () => {
  for (const [scale, bad] of [[1, false], [2, true]]) {
    const data = xlSession((w) => {
      w.beginPage();
      w.font('Monochrome', fontHeader({ scaling: 'bitmap', symbolSet: 590, chars: 1, orientation: 0, segments: [brSegment(600)] }));
      w.chars('Monochrome', [{ code: 72, data: bitmapChar({ left: 0, top: 4, width: 4, height: 4, rows: Array.from({ length: 4 }, () => [1, 1, 1, 1]) }) }]);
      at(w, 700, 700).attr('FontName', 'ubyte_array', 'Monochrome').attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 590).op('SetFont');
      w.attr('CharScale', 'real32_xy', [scale, 1]).op('SetCharScale');
      w.attr('TextData', 'ubyte_array', 'H').attr('XSpacingData', 'sint16_array', [0]).op('Text').endPage();
    });
    await inspect(data, async (j) => {
      assert.equal(await ink(j, { x: 690, y: 690, width: 30, height: 30 }), 16, `scale ${scale}`);
      assert.equal(j.diagnostics().some((d) => d.message.startsWith('BadFontData')), bad);
    });
  }
});

test('only text that is painted and inside the clip is page text (FR-070)', async () => {
  const variants = { visible: 1, 'null brush': 0, clipped: 0, 'unused path': 0, 'painted path': 1 };
  for (const [variant, hits] of Object.entries(variants)) {
    const data = xlSession((w) => {
      w.beginPage().source('pen', null).source('brush', variant === 'null brush' ? null : 0);
      at(arial(w), 500, 700);
      if (variant === 'clipped') w.attr('BoundingBox', 'uint16_box', [1200, 1200, 1600, 1600]).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
      w.attr('TextData', 'ubyte_array', 'HHH').attr('XSpacingData', 'sint16_array', [130, 130, 130]).op(variant.endsWith('path') ? 'TextPath' : 'Text');
      if (variant === 'painted path') w.op('PaintPath');
      w.endPage();
    });
    await inspect(data, async (j) => assert.equal((await j.search('HHH')).hits.length, hits, variant));
  }
});

test('search: combining marks, final sigma and overlapping CJK words', () => {
  const text = 'Côte coat te ΟΣ';
  const pt = { text, runs: [{ start: 0, text, boxes: Array.from(text, (_, i) => [i * 10, 0, i * 10 + 10, 10]) }] };
  /**
   * Hit ranges of a query.
   * @param {object} p Page text.
   * @param {string} q Query.
   * @returns {number[][]} Ranges.
   */
  const ranges = (p, q) => searchPage(1, p, queryWords(q)).map((h) => [h.start, h.end]);
  for (const q of ['côte', 'côte', 'cote']) assert.deepEqual(ranges(pt, q), [[0, 4]], q);
  for (const q of ['ΟΣ', 'ος', 'οσ']) assert.deepEqual(ranges(pt, q), [[13, 15]], q);
  const cjk = { text: '日日日', runs: [{ start: 0, text: '日日日', boxes: [[0, 0, 1, 1], [1, 0, 2, 1], [2, 0, 3, 1]] }] };
  assert.deepEqual(ranges(cjk, '日日'), [[0, 2], [1, 3]]);
});

test('HP-GL/2: DT; restores ETX for the next HP-GL/2 block (TRM 23-44)', async () => {
  for (const reentry of ['', esc('%0A') + esc('%0B')]) {
    const data = bytes(esc('E'), esc('%0B'), 'IN;SP1;PA1000,1000;DT@;LBH@DT;', reentry, 'PA1000,2000;LBH\x03;PU1000,2500;PD2000,2500;', esc('%0A'), '\f');
    await inspect(data, async (j) => {
      const marks = (await j.displayList(1)).marks;
      assert.equal(marks.length, 3, `re-entry ${!!reentry}`);
      assert.ok(marks.every((m) => m.polys.length === 1), `re-entry ${!!reentry}`);
    });
  }
});

test('HP-GL/2 labels are page text and can be searched (FR-070, FR-090)', async () => {
  await inspect(bytes(esc('E'), esc('%0B'), 'IN;SP1;PA1000,1000;LBPlotter\x03;', esc('%0A'), '\f'), async (j) => {
    assert.equal((await j.pageText(1)).text, 'Plotter');
    assert.equal((await j.search('Plotter')).hits.length, 1);
  });
});
