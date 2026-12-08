/**
 * PCL XL compound clip regions copied with SetPathToClip, figures inside clip holes in the page
 * index, media changes on duplex back sides, transparencies, the PJL duplex default, unknown
 * media sizes and the medium of a page whose passthrough data changed the paper
 * (XL20 pp. 48-54, 114-118; XL30 §2.2.1.2).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { xlSession, xlJob, XlWriter } from '../helpers/pxl-builder.js';
import { esc } from '../helpers/pcl-builder.js';

const LETTER = { size: 'eLetterPaper' };
const DUPLEX = { ...LETTER, duplex: 'eDuplexVerticalBinding' };
const PCL_A4 = esc('&l26A') + esc('*c10a10b0P');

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
 * Even-odd clip mode.
 * @param {object} w Writer.
 * @returns {void}
 */
function evenOdd(w) {
  w.attr('ClipMode', 'ubyte', 'eEvenOdd').op('SetClipMode');
}

/**
 * Exterior clip rectangle.
 * @param {object} w Writer.
 * @param {number[]} box Box.
 * @returns {void}
 */
function outside(w, box) {
  w.attr('BoundingBox', 'uint16_box', box).attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipRectangle');
}

/**
 * Interior rectangle path clip.
 * @param {object} w Writer.
 * @param {number[]} box Box.
 * @param {string} op SetClipReplace or SetClipIntersect.
 * @returns {void}
 */
function insidePath(w, box, op) {
  w.attr('BoundingBox', 'uint16_box', box).op('RectanglePath').attr('ClipRegion', 'ubyte', 'eInterior').op(op);
}

/**
 * Red values on the diagonal at 600 dpi.
 * @param {object} j Job.
 * @param {number[]} xs Points (x = y).
 * @returns {Promise<number[]>} Red values (0 black, 255 white).
 */
async function reds(j, xs) {
  const out = [];
  for (const x of xs) out.push((await j.renderPage(1, { dpi: 600, region: { x, y: x, width: 1, height: 1 } })).pixels[0]);
  return out;
}

test('the outside of a copied compound clip is the exact complement of the clip region', async () => {
  const cases = {
    holes: [[255, 255, 255, 0], [0, 0, 0, 255]],
    interiors: [[255, 0, 255, 255], [0, 255, 0, 0]],
  };
  for (const [shape, [original, complement]] of Object.entries(cases)) {
    for (const copy of [false, true]) {
      const data = xlSession((w) => {
        w.beginPage(LETTER).source('pen', null).source('brush', 0);
        evenOdd(w);
        if (shape === 'holes') {
          outside(w, [500, 500, 700, 700]);
          outside(w, [600, 600, 800, 800]);
        } else {
          insidePath(w, [500, 500, 700, 700], 'SetClipReplace');
          insidePath(w, [600, 600, 800, 800], 'SetClipIntersect');
        }
        if (copy) w.op('SetPathToClip').attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipReplace');
        w.rect([400, 400, 900, 900]).endPage();
      });
      await inspect(data, async (j) => {
        assert.deepEqual(await reds(j, [550, 650, 750, 850]), copy ? complement : original, `${shape}, copy ${copy}`);
      });
    }
  }
});

test('a figure inside a clip hole does not stop whole-job passthrough; a visible one does', async () => {
  for (const [box, size] of [[null, 26], [[540, 540, 650, 650], 26], [[720, 720, 780, 780], 2]]) {
    const data = xlSession((w) => {
      w.beginPage(LETTER).source('pen', null).source('brush', 0);
      evenOdd(w);
      outside(w, [500, 500, 700, 700]);
      if (box) w.rect(box);
      w.attr('Point', 'sint16_xy', [400, 400]).op('SetCursor').op('PassThrough').data(PCL_A4).endPage();
    });
    await inspect(data, (j) => assert.deepEqual(j.pages().map((p) => p.pageSize), [size], `figure ${box}`));
  }
});

test('a duplex back side with another source or media type starts a new sheet; transparencies are simplex', async () => {
  const expected = { same: [1, 1], source: [2, 1], type: [2, 1], transparency: [2, 0] };
  for (const [variant, [sheets, duplex]] of Object.entries(expected)) {
    const data = xlSession((w) => {
      w.attr('MediaType', 'ubyte_array', variant === 'transparency' ? 'Transparency' : 'Letterhead')
        .beginPage({ ...DUPLEX, side: 'eFrontMediaSide', source: 'eLowerCassette' }).endPage();
      if (variant === 'type') w.attr('MediaType', 'ubyte_array', '');
      w.beginPage({ ...DUPLEX, side: 'eBackMediaSide', source: variant === 'source' ? 'eUpperCassette' : 'eLowerCassette' }).endPage();
    });
    await inspect(data, (j) => {
      assert.equal(j.sheets().length, sheets, variant);
      assert.deepEqual(j.pages().map((p) => p.duplex), [duplex, duplex], variant);
    });
  }
});

test('the PJL duplex default applies until a BeginPage of the session sets simplex or duplex', async () => {
  for (const [binding, duplex] of [['SHORTEDGE', 2], ['LONGEDGE', 1]]) {
    const w = new XlWriter();
    for (let session = 0; session < 2; session++) {
      w.beginSession().openDataSource();
      w.attr('Orientation', 'ubyte', 'ePortraitOrientation').attr('MediaSize', 'ubyte', 'eLetterPaper').op('BeginPage').endPage();
      if (session === 0) w.beginPage(LETTER).endPage(); // explicit simplex
      w.op('CloseDataSource').op('EndSession');
    }
    await inspect(xlJob(w, { pjlLines: ['SET DUPLEX=ON', `SET BINDING=${binding}`] }), (j) => {
      assert.deepEqual(j.pages().map((p) => p.duplex), [duplex, 0, duplex], binding);
    });
  }
});

test('an unknown MediaSize selects the default size, an omitted one keeps the last (XL20 p. 52)', async () => {
  const w = new XlWriter();
  w.beginSession().openDataSource();
  for (const size of [250, 0, 250, null]) {
    w.attr('Orientation', 'ubyte', 'ePortraitOrientation');
    if (size !== null) w.attr('MediaSize', 'ubyte', size);
    w.op('BeginPage').endPage();
  }
  w.op('CloseDataSource').op('EndSession');
  await inspect(xlJob(w, { pjlLines: ['SET PAPER=A4'] }), (j) => {
    assert.deepEqual(j.pages().map((p) => p.pageSize), [26, 2, 26, 26]);
    assert.ok(j.diagnostics().some((d) => d.code === 'xlAttribute' && /MediaSize 250/.test(d.message)));
  });
});

test('paper selected by whole-job passthrough also names the medium of the page', async () => {
  for (const size of ['eLetterPaper', [5, 7]]) {
    const data = xlSession((w) => w.beginPage({ size }).op('PassThrough').data(PCL_A4).endPage());
    await inspect(data, (j) => {
      const d = j.pageDetails(1).size;
      assert.deepEqual([d.code, d.name, d.widthMm, d.heightMm], [26, 'A4', 210, 297], `${size}`);
      assert.equal(j.pages()[0].xl.custom, false);
    });
  }
});
