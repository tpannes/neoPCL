/**
 * Regressions found by comparing version 2.0.0-beta.9 with the PCL XL manuals: text that leaves
 * no mark and PCL 5 resources in streams (XL30 §2.2, §2.3, XL20 §5.11), the clip regions and
 * paths the index follows to find the first mark (XL20 §5.7, p. 154), the boxes of bitmap
 * characters, clip rectangles on turned pages and dashed lines without length.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, macro } from '../helpers/pcl-builder.js';
import { xlSession, XlWriter, fontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
/** PCL 5 data that selects Letter paper, which only whole-job passthrough can (XL30 §2.2.1.2). */
const PAPER = `${esc('&l2A')}${RECT}`;

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<any>|any} check Check.
 * @returns {Promise<any>} The result of the check.
 */
async function inspect(data, check) {
  const j = await openJob(fromBytes(data));
  try {
    return await check(j);
  } finally {
    await j.close();
  }
}

/**
 * A page on A4 with a black brush and no pen.
 * @param {(w: XlWriter) => void} draw Draws the page.
 * @param {object} [o] BeginPage options.
 * @returns {Uint8Array} Job.
 */
const page = (draw, o = {}) => xlSession((w) => {
  w.beginPage(o).colorSpace('eGray').source('pen', null).source('brush', 0);
  draw(w);
  w.endPage();
});

/**
 * PassThrough with PCL 5 data.
 * @param {XlWriter} w Writer.
 * @param {...(string|Uint8Array|Array)} parts PCL 5 data.
 * @returns {XlWriter} Writer.
 */
const pcl = (w, ...parts) => w.op('PassThrough').data(bytes(...parts));

/**
 * Defines a stream.
 * @param {XlWriter} w Writer.
 * @param {string} name Stream name.
 * @param {(s: XlWriter) => void} draw Writes the stream.
 * @returns {XlWriter} Writer.
 */
function stream(w, name, draw) {
  const s = new XlWriter();
  draw(s);
  const body = s.bytes();
  w.attr('StreamName', 'ubyte_array', name).op('BeginStream');
  w.attr('StreamDataLength', 'uint16', body.length).op('ReadStream').data(body);
  return w.op('EndStream');
}

const exec = (w, name) => w.attr('StreamName', 'ubyte_array', name).op('ExecStream');
const cursor = (w, x, y) => w.attr('Point', 'sint16_xy', [x, y]).op('SetCursor');
const text = (w, s) => w.attr('TextData', 'ubyte_array', s).attr('XSpacingData', 'uint16_array', Array(s.length).fill(60)).op('Text');
const pclFont = (w) => w.attr('PCLSelectFont', 'ubyte_array', `${esc('(0U')}${esc('(s0p10h12v0s0b3T')}`).op('SetFont');
const clipRect = (w, box, exterior = false) => w.attr('ClipRegion', 'ubyte', exterior ? 'eExterior' : 'eInterior').attr('BoundingBox', 'sint16_box', box).op('SetClipRectangle');
const clipPath = (w, op, exterior) => w.attr('ClipRegion', 'ubyte', exterior ? 'eExterior' : 'eInterior').op(op);
const rotate = (w, angle) => w.attr('PageAngle', 'sint16', angle).op('SetPageRotation');

/** Paper of page 1: Letter if PAPER came before the first mark of the page, else that of BeginPage. */
const paper = (j) => j.pageDetails(1).size.name;

/** Number of pages and marks by page. */
const counts = (data) => inspect(data, async (j) => Promise.all(j.pages().map(async (p) => (await j.displayList(p.number)).marks.length)));

// ------------------------------------------------------------------ PCL 5 data and text

test('text in a PCL font that marks nothing leaves nothing on a page of PCL 5 data (XL30 §2.2.1.2.1)', async () => {
  const hidden = [(w) => w.source('brush', null), (w) => w.attr('ROP3', 'ubyte', 170).op('SetROP')];
  for (const hide of hidden) {
    const job = page((w) => {
      pcl(w, 'Page');
      hide(w);
      text(cursor(pclFont(w), 1000, 1000), 'GHOST');
    });
    await inspect(job, async (j) => {
      assert.equal((await j.displayList(1)).marks.length, 4);
      assert.equal((await j.pageText(1)).text.trim(), 'Page');
    });
  }
});

test('PCL 5 data goes on ejecting pages behind text that marks nothing (XL30 §2.2.1.2.1)', async () => {
  const job = page((w) => {
    pcl(w, RECT, '\f', RECT, RECT);
    text(cursor(pclFont(w.source('brush', null)), 1000, 1000), 'GHOST');
    pcl(w, RECT, RECT, RECT, '\f', 'End');
  });
  assert.deepEqual(await counts(job), [1, 5, 3]);
});

test('a macro defined in the PCL 5 data of a stream is there right after ExecStream', async () => {
  const job = page((w) => {
    stream(w, 'S', (s) => pcl(s, esc('*p100x100Y'), macro(1, RECT, RECT)));
    exec(w, 'S');
    pcl(w, esc('&f1y2X'));
  });
  await inspect(job, async (j) => {
    assert.deepEqual(j.diagnostics().map((d) => d.code), []);
    assert.equal((await j.displayList(1)).marks.length, 2);
    const [m] = j.summary().macros;
    assert.deepEqual([m.bytes, Number.isInteger(m.definedAt)], [2 * RECT.length, true]);
  });
});

test('the PCL 5 data of a stream finds resources as they are at each of its commands', async () => {
  const job = page((w) => {
    pcl(w, macro(1, RECT, RECT, RECT));
    stream(w, 'S', (s) => pcl(s, esc('&f1y2X'), macro(1, RECT), esc('&f1y2X'), esc('&f8X'), macro(1, RECT, RECT)));
    exec(w, 'S');
    pcl(w, esc('&f1y2X'), macro(1, RECT, RECT, RECT, RECT));
    pcl(w, esc('&f1y2X'));
  });
  assert.deepEqual(await counts(job), [3 + 1 + 2 + 4]);
});

test('the marks of PCL 5 data in a stream lead to its ExecStream (whole-job data too)', async () => {
  const job = (mark) => page((w) => {
    if (mark) w.rect([1000, 1000, 1100, 1100]);
    stream(w, 'S', (s) => pcl(s, RECT));
    exec(w, 'S');
    w.op('NewPath');
  });
  for (const mark of [false, true]) {
    await inspect(job(mark), async (j) => {
      const m = (await j.displayList(1)).marks.at(-1);
      assert.equal((await j.commandDetail(m.callRow)).view.name, 'ExecStream');
    });
  }
});

// ------------------------------------------------------------------ clip regions and paths of the index

test('a figure cut out by a clip rectangle on a turned page marks nothing (XL20 §5.7)', async () => {
  for (const angle of [90, 180, -90]) {
    const job = page((w) => {
      clipRect(rotate(w, angle), [0, 0, 500, 500], true);
      w.rect([100, 100, 400, 400]);
      pcl(w, PAPER);
    });
    await inspect(job, (j) => assert.equal(paper(j), 'Letter', `angle ${angle}`));
  }
});

test('a clip region the index cannot follow hides nothing', async () => {
  const visible = (w) => {
    w.op('SetPathToClip');
    clipPath(w, 'SetClipReplace', true);
    // the outside of the clip region that was: its lower right corner is cut away there
    w.rect([700, 700, 900, 900]);
    pcl(w, PAPER);
  };
  const turned = page((w) => {
    clipRect(w, [0, 0, 1000, 1000]);
    clipRect(rotate(w, 45), [-2000, 990, 2000, 4000], true);
    w.op('SetPathToClip').op('SetPageDefaultCTM');
    clipPath(w, 'SetClipReplace', true);
    w.rect([700, 700, 900, 900]);
    pcl(w, PAPER);
  });
  const unknown = page((w) => {
    clipRect(w, [0, 0, 1000, 1000]);
    // a path with an unknown box: only what is inside it stays
    pclFont(w);
    cursor(w.op('NewPath'), 100, 100);
    w.attr('NumberOfPoints', 'uint16', 2).attr('PointType', 'ubyte', 'eSint16').op('LinePath').data([100, 0, 244, 1, 244, 1, 244, 1]);
    clipPath(w, 'SetClipIntersect', false);
    visible(w);
  });
  for (const [name, job] of Object.entries({ turned, unknown })) {
    await inspect(job, async (j) => {
      assert.equal(j.pages().length, 1, name);
      assert.equal(paper(j), 'A4', name);
    });
  }
});

test('the line from the cursor to an arc is part of the path (XL20 p. 154)', async () => {
  const job = (start) => page((w) => {
    clipRect(w, [0, 0, 500, 500]);
    w.source('pen', 0).source('brush', null);
    if (start) cursor(w, 100, 100);
    else w.op('NewPath');
    w.attr('BoundingBox', 'uint16_box', [1000, 1000, 1200, 1200]).attr('StartPoint', 'uint16_xy', [1200, 1100]).attr('EndPoint', 'uint16_xy', [1100, 1000]).op('ArcPath');
    w.op('PaintPath');
    pcl(w, PAPER);
  });
  await inspect(job(true), (j) => assert.equal(paper(j), 'A4'));
  await inspect(job(false), (j) => assert.equal(paper(j), 'Letter'));
});

// ------------------------------------------------------------------ drawing

test('the box of a bitmap character is where its dots are', async () => {
  const job = page((w) => {
    w.font('Bitmap', fontHeader({ scaling: 'bitmap', chars: 1, segments: [brSegment(600)] }));
    w.chars('Bitmap', [{ code: 66, data: bitmapChar({ left: 10, top: 30, width: 20, height: 20, rows: Array.from({ length: 20 }, () => Array(20).fill(1)) }) }]);
    w.attr('FontName', 'ubyte_array', 'Bitmap').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 590).op('SetFont');
    // only what is above the baseline can be seen
    clipRect(w, [0, 0, 1000, 395]);
    text(cursor(w, 200, 400), 'B');
  });
  await inspect(job, async (j) => {
    const { runs: [run] } = await j.pageText(1);
    assert.deepEqual(run.boxes[0].map(Math.round), [210, 370, 230, 390]);
  });
});

test('a clip rectangle on a landscape page cuts like one on a portrait page', async () => {
  const clipped = (orientation) => inspect(page((w) => {
    clipRect(w, [50, 50, 600, 650]);
    w.attr('BoundingBox', 'sint16_box', [100, 100, 900, 900]).op('Rectangle');
  }, { orientation }), async (j) => (await j.displayList(1)).marks[0].clip.map(Math.round));
  const size = ([x0, y0, x1, y1]) => [x1 - x0, y1 - y0];
  assert.deepEqual(size(await clipped('ePortraitOrientation')), [550, 600]);
  assert.deepEqual(size(await clipped('eLandscapeOrientation')), [600, 550]);
});

test('a point without a line is drawn only with round and square ends, dashed too', async () => {
  const dot = (cap, dash) => page((w) => {
    w.source('pen', 0).source('brush', null).attr('PenWidth', 'uint16', 20).op('SetPenWidth').attr('LineCapStyle', 'ubyte', cap).op('SetLineCap');
    if (dash) w.attr('LineDashStyle', 'uint16_array', [10, 10]).op('SetLineDash');
    cursor(w.op('NewPath'), 500, 500);
    w.op('CloseSubPath').op('PaintPath');
  });
  for (const dash of [false, true]) {
    for (const [cap, n] of [['eButtCap', 0], ['eRoundCap', 1], ['eSquareCap', 1]]) {
      assert.deepEqual(await counts(dot(cap, dash)), [n], `${cap} ${dash}`);
    }
  }
});
