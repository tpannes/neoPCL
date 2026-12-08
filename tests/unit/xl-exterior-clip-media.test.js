/**
 * PCL XL exterior clips (copied with SetPathToClip, and in the page index), media type and
 * custom size kept by BeginPage, custom sizes on duplex sheets, and the binding edge in
 * landscape (XL20 pp. 48-54, 114, 118; XL30 §2.2.1.2).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { xlSession } from '../helpers/pxl-builder.js';
import { esc } from '../helpers/pcl-builder.js';

/**
 * Opens a PCL XL job, runs a check and closes the job.
 * @param {(w: object) => void} draw Writes the session.
 * @param {(j: object) => Promise<void>|void} check Check.
 * @returns {Promise<void>} Done.
 */
async function xl(draw, check) {
  const j = await openJob(fromBytes(xlSession(draw)));
  try {
    await check(j);
  } finally {
    await j.close();
  }
}

/**
 * SetClipRectangle.
 * @param {object} w Writer.
 * @param {number[]} box Box.
 * @param {string} region eInterior or eExterior.
 * @returns {void}
 */
function clipRect(w, box, region) {
  w.attr('BoundingBox', 'uint16_box', box).attr('ClipRegion', 'ubyte', region).op('SetClipRectangle');
}

/**
 * Red value of one pixel at 600 dpi.
 * @param {object} j Job.
 * @param {number} x X and Y.
 * @returns {Promise<number>} Red.
 */
async function red(j, x) {
  return (await j.renderPage(1, { dpi: 600, region: { x, y: x, width: 1, height: 1 } })).pixels[0];
}

test('the complement of a copied exterior clip is the cut-out area, with either clip mode', async () => {
  for (const mode of ['eEvenOdd', 'eNonZeroWinding']) {
    for (const copy of [false, true]) {
      await xl((w) => {
        w.beginPage({ size: 'eLetterPaper' }).source('pen', null).source('brush', 0);
        w.attr('ClipMode', 'ubyte', mode).op('SetClipMode');
        clipRect(w, [500, 500, 600, 600], 'eExterior');
        if (copy) w.op('SetPathToClip').attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipReplace');
        w.rect([400, 400, 800, 800]).endPage();
      }, async (j) => {
        assert.deepEqual([await red(j, 550), await red(j, 700)], copy ? [0, 255] : [255, 0], `${mode}, copy ${copy}`);
      });
    }
  }
});

test('a figure hidden by an exterior clip rectangle does not stop whole-job passthrough', async () => {
  for (const [outer, size] of [[[400, 400, 700, 700], 26], [[400, 400, 550, 700], 2]]) {
    await xl((w) => {
      w.beginPage({ size: 'eLetterPaper' });
      clipRect(w, [500, 500, 600, 600], 'eInterior');
      w.attr('ClipMode', 'ubyte', 'eEvenOdd').op('SetClipMode');
      clipRect(w, outer, 'eExterior');
      w.rect([510, 510, 590, 590]);
      w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor');
      w.op('PassThrough').data(esc('&l26A') + esc('*c10a10b0P')).endPage();
    }, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), [size], `exterior ${outer}`));
  }
});

test('MediaType and a custom size stay in effect for the next BeginPage (XL20 p. 48)', async () => {
  await xl((w) => {
    w.attr('MediaType', 'ubyte_array', 'Letterhead').beginPage({ size: [5, 7] }).endPage();
    w.op('BeginPage').endPage();
    w.attr('MediaType', 'ubyte_array', '').op('BeginPage').endPage();
    w.op('BeginPage').endPage();
  }, (j) => {
    assert.deepEqual(j.pages().map((p) => [p.xl.mediaType, p.xl.custom]), [['Letterhead', true], ['Letterhead', true], ['', true], ['', true]]);
    assert.equal(j.pageDetails(2).size.name, 'Custom');
  });
});

test('different custom sizes do not share a duplex sheet (XL20 p. 54)', async () => {
  const vertical = { duplex: 'eDuplexVerticalBinding' };
  for (const [size, sheets] of [[[5, 7], 1], [[6, 8], 2]]) {
    await xl((w) => {
      w.beginPage({ ...vertical, size: [5, 7], side: 'eFrontMediaSide' }).endPage();
      w.beginPage({ ...vertical, size, side: 'eBackMediaSide' }).endPage();
    }, (j) => assert.equal(j.sheets().length, sheets, `back side ${size}`));
  }
});

test('vertical binding is the long edge in portrait and the short edge in landscape (XL20 p. 54)', async () => {
  const expected = { ePortraitOrientation: 'long', eLandscapeOrientation: 'short', eReversePortrait: 'long', eReverseLandscape: 'short' };
  for (const [orientation, edge] of Object.entries(expected)) {
    for (const [binding, flip] of [['eDuplexVerticalBinding', false], ['eDuplexHorizontalBinding', true]]) {
      await xl((w) => w.beginPage({ duplex: binding, orientation, side: 'eFrontMediaSide' }).endPage(), (j) => {
        const want = flip ? (edge === 'long' ? 'short' : 'long') : edge;
        assert.equal(j.pageDetails(1).duplex, `duplex ${want} edge`, `${binding}, ${orientation}`);
      });
    }
  }
});
