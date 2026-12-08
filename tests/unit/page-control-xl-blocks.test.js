/**
 * PCL 5 page control at its limits (IG 7-3 to 7-22): unsupported page sizes, text length 0 and
 * beyond the page, page length 0, perforation skip off, paper source 0. PCL XL: hidden images and
 * whole-job passthrough, incomplete image blocks (XL20 ReadImage, FR-061), copied intersection
 * clips, exterior path clips in the index, hit tests in clip holes, sheets across sessions and
 * output bins, the PJL default source, and passthrough across pages (XL30 §2.2.1.2).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, pjl, UEL } from '../helpers/pcl-builder.js';
import { xlSession, xlJob, XlWriter } from '../helpers/pxl-builder.js';

const LETTER = { size: 'eLetterPaper' };
const RECT = esc('*c10a10b0P');

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<void>|void} check Check.
 * @returns {Promise<void>} Done.
 */
async function inspect(data, check) {
  const j = await openJob(fromBytes(data));
  try {
    await check(j);
  } finally {
    await j.close();
  }
}

/**
 * Number of marks on each page.
 * @param {object} j Job.
 * @returns {Promise<number[]>} Counts.
 */
async function markCounts(j) {
  return Promise.all(j.pages().map(async (p) => (await j.displayList(p.number)).marks.length));
}

/**
 * Sets the PCL XL cursor.
 * @param {object} w Writer.
 * @param {number} x X and y.
 * @returns {object} Writer.
 */
function cursor(w, x) {
  return w.attr('Point', 'sint16_xy', [x, x]).op('SetCursor');
}

/**
 * Rectangle path used as a clip.
 * @param {object} w Writer.
 * @param {number[]} box Box.
 * @param {string} op SetClipReplace or SetClipIntersect.
 * @param {string} [region] eInterior or eExterior.
 * @returns {void}
 */
function clipPath(w, box, op, region = 'eInterior') {
  w.attr('BoundingBox', 'uint16_box', box).op('RectanglePath').attr('ClipRegion', 'ubyte', region).op(op);
}

test('an unsupported page size neither ejects the page nor changes it (IG 7-4)', async () => {
  for (const size of [null, 999]) {
    const set = size === null ? '' : esc(`&l${size}A`);
    await inspect(bytes(esc('E'), esc('&l2A'), RECT, set, RECT, '\f'), async (j) => {
      assert.deepEqual(await markCounts(j), [2], `size ${size}`);
    });
  }
});

test('text length 0 restores the default and a length beyond the page is ignored (IG 7-21)', async () => {
  const run = (extra) => bytes(esc('E'), esc('&l2A'), esc('&l6D'), esc('&l0E'), esc('&l1L'), esc('&l2F'), extra, 'A\nB\nC\f');
  for (const [extra, pages] of [['', 2], [esc('&l0F'), 1], [esc('&l500F'), 2]]) {
    await inspect(run(extra), (j) => assert.equal(j.pages().length, pages, JSON.stringify(extra)));
  }
});

test('page length 0 selects the default paper of the job (IG 7-3)', async () => {
  for (const [length, size] of [[0, 26], [70, 26]]) {
    const data = bytes(UEL, pjl('JOB'), pjl('SET PAPER=A4'), pjl('ENTER LANGUAGE=PCL'),
      esc('E'), esc('&l2A'), esc('&l6D'), esc(`&l${length}P`), RECT, '\f', UEL);
    await inspect(data, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), [size], `length ${length}`));
  }
});

test('with perforation skip off a line feed past the page ignores the top margin (IG 7-22)', async () => {
  const ys = [];
  for (const margin of [0, 6, 12]) {
    const data = bytes(esc('E'), esc('&l2A'), esc('&l6D'), esc(`&l${margin}E`), esc('&l0L'), esc('&u600D'),
      esc(`*p${6550 - 100 * margin}Y`), 'A\nB\f');
    await inspect(data, async (j) => {
      assert.equal(j.pages().length, 2);
      ys.push((await j.displayList(2)).marks[0].y);
    });
  }
  assert.deepEqual(new Set(ys).size, 1, `next page positions ${ys}`);
});

test('paper source 0 prints the page without changing the source (IG 7-8)', async () => {
  for (const print of ['', esc('&l0H')]) {
    await inspect(bytes(esc('E'), esc('&l4H'), print, RECT, '\f', RECT, '\f'), (j) => {
      assert.deepEqual(j.pages().map((p) => j.pageDetails(p.number).paperSource), [4, 4]);
    });
  }
});

test('an image outside the clip does not stop whole-job passthrough; a visible one does', async () => {
  for (const [image, size] of [['none', 26], ['hidden', 26], ['visible', 2]]) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).colorSpace('eGray');
      w.attr('BoundingBox', 'uint16_box', [450, 450, 500, 500]).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
      if (image !== 'none') cursor(w, image === 'hidden' ? 600 : 460).image({ width: 4, height: 1, dest: [20, 20], rows: Uint8Array.of(0, 0, 0, 0) });
      cursor(w, 460).op('PassThrough').data(esc('&l26A') + RECT).endPage();
    });
    await inspect(data, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), [size], image));
  }
});

test('incomplete image blocks are reported with their offset and keep the complete rows', async () => {
  const cases = [
    ['complete', 0, 2, 'eNoCompression', [0, 0, 0, 0, 0, 0, 0, 0], null, [0, 0, 0, 0, 0, 0, 0, 0]],
    ['short row', 0, 2, 'eNoCompression', [0, 0, 0, 0, 0, 0, 0], 'truncated', [0, 0, 0, 0, 255, 255, 255, 255]],
    ['skip row', 1, 1, 'eNoCompression', [0, 0, 0, 0], 'xlAttribute', [255, 255, 255, 255, 0, 0, 0, 0]],
    ['short delta', 0, 2, 'eDeltaRowCompression', [2, 0, 0, 100, 2, 0, 0], 'truncated', null],
  ];
  for (const [label, start, count, compression, payload, code, pixels] of cases) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).colorSpace('eGray');
      cursor(w, 600).attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
        .attr('SourceWidth', 'uint16', 4).attr('SourceHeight', 'uint16', 2).attr('DestinationSize', 'uint16_xy', [40, 20]).op('BeginImage');
      w.attr('StartLine', 'uint16', start).attr('BlockHeight', 'uint16', count).attr('CompressMode', 'ubyte', compression)
        .op('ReadImage').data(Uint8Array.from(payload)).op('EndImage').endPage();
    });
    await inspect(data, async (j) => {
      // the image is decoded when the page is drawn
      const { marks } = await j.displayList(1);
      const d = j.diagnostics();
      assert.deepEqual(d.map((x) => x.code), code ? [code] : [], label);
      if (code) assert.ok(d[0].offset > 0, `${label} has an offset`);
      if (pixels) assert.deepEqual([...marks[0].data], pixels, label);
    });
  }
});

test('a copied intersection of clips has the area of the overlap with either fill rule', async () => {
  for (const mode of ['eEvenOdd', 'eNonZeroWinding']) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).source('pen', null).source('brush', 0).attr('FillMode', 'ubyte', mode).op('SetFillMode');
      clipPath(w, [500, 500, 700, 700], 'SetClipReplace');
      clipPath(w, [600, 600, 800, 800], 'SetClipIntersect');
      w.op('SetPathToClip').op('PaintPath').endPage();
    });
    await inspect(data, async (j) => {
      const reds = [];
      for (const x of [550, 650, 750]) reds.push((await j.renderPage(1, { dpi: 600, region: { x, y: x, width: 1, height: 1 } })).pixels[0]);
      assert.deepEqual(reds, [255, 0, 255], mode);
    });
  }
});

test('a figure inside an exterior rectangle path clip does not stop whole-job passthrough', async () => {
  for (const [box, size] of [[[400, 400, 600, 600], 26], [[750, 750, 850, 850], 2]]) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).source('pen', null).source('brush', 0);
      clipPath(w, [100, 100, 900, 900], 'SetClipReplace');
      clipPath(w, [300, 300, 700, 700], 'SetClipIntersect', 'eExterior');
      w.rect(box);
      cursor(w, 2000).op('PassThrough').data(esc('&l26A') + RECT).endPage();
    });
    await inspect(data, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), [size], `${box}`));
  }
});

test('a hit test inside a clip hole finds the visible mark, not the clipped one', async () => {
  const data = xlSession((w) => {
    w.beginPage(LETTER).source('pen', null).source('brush', 128).rect([400, 400, 900, 900]);
    w.attr('BoundingBox', 'uint16_box', [500, 500, 700, 700]).attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipRectangle');
    w.source('brush', 0).rect([400, 400, 900, 900]).endPage();
  });
  await inspect(data, async (j) => {
    const [gray, black] = (await j.displayList(1)).marks.map((m) => m.row);
    assert.equal((await j.hitTest(1, 600, 600)).commandRow, gray);
    assert.equal((await j.hitTest(1, 450, 450)).commandRow, black);
  });
});

test('duplex sheets end with the session and with another output bin (XL20 p. 48)', async () => {
  const w = new XlWriter();
  for (const side of ['eFrontMediaSide', 'eBackMediaSide']) {
    w.beginSession().openDataSource();
    w.beginPage({ ...LETTER, duplex: 'eDuplexVerticalBinding', side }).endPage();
    w.op('CloseDataSource').op('EndSession');
  }
  await inspect(xlJob(w), (j) => assert.equal(j.sheets().length, 2, 'two sessions'));
  for (const [front, back, sheets] of [['eFaceDownBin', 'eFaceDownBin', 1], ['eFaceDownBin', 'eFaceUpBin', 2]]) {
    const data = xlSession((x) => {
      x.attr('MediaDestination', 'ubyte', front).beginPage({ ...LETTER, duplex: 'eDuplexVerticalBinding', side: 'eFrontMediaSide' }).endPage();
      x.attr('MediaDestination', 'ubyte', back).beginPage({ ...LETTER, duplex: 'eDuplexVerticalBinding', side: 'eBackMediaSide' }).endPage();
    });
    await inspect(data, (j) => {
      assert.equal(j.sheets().length, sheets, `${front} ${back}`);
      assert.equal(j.pageDetails(2).xl.mediaDestination, back);
    });
  }
});

test('the default source of a PCL XL page is named by the PJL MEDIASOURCE of the job', async () => {
  for (const source of [undefined, 'eDefaultSource']) {
    const w = new XlWriter();
    w.beginSession().openDataSource().beginPage({ ...LETTER, source }).endPage().op('CloseDataSource').op('EndSession');
    await inspect(xlJob(w, { pjlLines: ['SET MEDIASOURCE=TRAY2'] }), (j) => {
      assert.equal(j.pageDetails(1).paperSourceName, 'TRAY2', `${source}`);
    });
  }
});

test('PCL marks of an earlier PCL XL page do not eject a page for a later page size command', async () => {
  for (const [second, sizes, counts] of [[esc('&l26A') + RECT, [2, 26], [1, 1]], [RECT + esc('&l26A') + RECT, [2, 2, 26], [1, 1, 1]]]) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).op('PassThrough').data(RECT).endPage();
      w.beginPage(LETTER).op('PassThrough').data(second).endPage();
    });
    await inspect(data, async (j) => {
      assert.deepEqual(j.pages().map((p) => p.pageSize), sizes);
      assert.deepEqual(await markCounts(j), counts);
    });
  }
});
