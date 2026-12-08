/**
 * Regressions found by the review of version 0.9.6: end-of-line wrap at a page break, pages with
 * only an underline, fixed and floating underlines, the top margin at line spacing 0, raster
 * patterns in PCL XL bitmap text, flat pattern pixels, the inspector preview of an image without
 * effect, the HP-GL/2 window under scaling, SM symbols of PE, hit tests in glyph holes, tracing a
 * PCL XL stream run on several pages and the number of copies.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, job, cmd, withData, fontHeader, charDescriptor, block, softFont, pjl, UEL } from '../helpers/pcl-builder.js';
import { xlSession, XlWriter, fontHeader as xlFontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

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
 * Red value of one pixel of page 1 at 600 dpi or another resolution.
 * @param {object} j Job.
 * @param {number} x Left.
 * @param {number} y Top.
 * @param {number} [dpi] Resolution.
 * @returns {Promise<number>} Red.
 */
async function red(j, x, y, dpi = 600) {
  return (await j.renderPage(1, { dpi, region: { x, y, width: 1, height: 1 } })).pixels[0];
}

// ---------------------------------------------------------------- PCL 5

test('PCL 5: an end-of-line wrap that leaves the page starts the next page at the wrapped character', async () => {
  const prefix = bytes(esc('E'), esc('&l2A'), esc('(0U'), esc('(s0p10h12v0s0b3T'), esc('&a2M'), esc('&s0C'), esc('&l1F'));
  for (const [text, expected] of [['ABCDE', ['ABC', 'DE']], ['ABCDEFGHI', ['ABC', 'DEF', 'GHI']]]) {
    await inspect(bytes(prefix, text, '\f'), async (j) => {
      const pages = [];
      for (const p of j.pages()) pages.push((await j.pageText(p.number)).text);
      assert.deepEqual(pages, expected, text);
      assert.equal(j.pages()[1].start, prefix.length + 3, 'page 2 starts at the D');
    });
  }
});

test('PCL 5: a page with only an underline prints at a reset and at the end of the job', async () => {
  for (const tail of ['', '\f', esc('E')]) {
    await inspect(bytes(esc('E'), esc('*p300x300Y'), esc('&d0D'), esc('*p+100X'), esc('&d@'), tail), async (j) => {
      assert.equal(j.pages().length, 1, JSON.stringify(tail));
      assert.equal((await j.displayList(1)).marks.filter((m) => m.t === 'rect').length, 1);
    });
  }
});

test('PCL 5: a fixed underline lies 5 dots below the baseline, 3 dots thick; a floating one follows the font (TRM 8-29)', async () => {
  const lines = {};
  for (const [pos, thickness] of [[2, 1], [9, 6]]) {
    for (const mode of [0, 3]) {
      const header = fontHeader({ format: 0 });
      header[30] = (-pos) & 255;
      header[31] = thickness;
      const data = bytes(esc('E'), cmd('*c', 5, 'D'), withData(')s', 'W', header), cmd('*c', 66, 'E'),
        withData('(s', 'W', charDescriptor(block(10, 20))), cmd('(', 5, 'X'), esc('*p300x300Y'), esc(`&d${mode}D`), 'BB\f');
      await inspect(data, async (j) => {
        const r = (await j.displayList(1)).marks.find((m) => m.t === 'rect');
        lines[`${pos},${thickness},${mode}`] = [r.y - 900, r.h];
      });
    }
  }
  assert.deepEqual(lines['2,1,0'], [10, 6]);
  assert.deepEqual(lines['9,6,0'], [10, 6]);
  assert.deepEqual(lines['2,1,3'], [4, 2]);
  assert.deepEqual(lines['9,6,3'], [18, 12]);
  // only 0 and 3 select a mode
  await inspect(bytes(esc('E'), esc('&d1D'), 'A\f'), async (j) => {
    assert.deepEqual((await j.displayList(1)).marks.map((m) => m.t), ['glyph']);
  });
});

test('PCL 5: a top margin while the line spacing is 0 is ignored (IG 7-21)', async () => {
  for (const change of ['', esc('&l12E')]) {
    await inspect(job(esc('&l6E'), esc('&l0C'), change, esc('&l6D'), '\fA\f'), async (j) => {
      assert.equal((await j.displayList(2)).marks.find((m) => m.t === 'glyph').y, 675, JSON.stringify(change));
    });
  }
});

test('PCL 5: a negative number of copies counts as its absolute value; the summary shows the copies the pages print', async () => {
  await inspect(job(esc('&l-5X'), 'A\f'), (j) => {
    assert.equal(j.pageDetails(1).copies, 5);
    assert.equal(j.summary().copies, 5);
  });
  const data = bytes(UEL, pjl('JOB'), pjl('SET COPIES=2'), pjl('ENTER LANGUAGE=PCL'), esc('E'), esc('&l5X'), 'A\f',
    esc('&l3X'), 'B\f', UEL, pjl('EOJ'), UEL);
  await inspect(data, (j) => {
    assert.deepEqual(j.summary().copies, [5, 3]);
    assert.equal(j.summary().settings.copies, 2);
  });
});

test('hit test: the hole of a transparent bitmap glyph finds the mark below it, or nothing', async () => {
  const hollow = {
    width: 12, height: 12,
    rows: Array.from({ length: 12 }, (_, y) => Array.from({ length: 12 }, (_, x) => (x < 2 || x >= 10 || y < 2 || y >= 10 ? 1 : 0))),
  };
  for (const underlay of [false, true]) {
    const data = job(softFont(5, { format: 0 }, { 79: hollow }), cmd('(', 5, 'X'),
      ...(underlay ? [esc('*p300x288Y'), esc('*c12a12b0P')] : []), esc('*p300x300Y'), 'O\f');
    await inspect(data, async (j) => {
      const marks = (await j.displayList(1)).marks;
      const g = marks.find((m) => m.t === 'glyph');
      const rect = marks.find((m) => m.t === 'rect');
      assert.equal((await j.hitTest(1, g.x + 1, g.y - 23)).commandRow, g.row, 'outline');
      assert.equal((await j.hitTest(1, g.x + 12, g.y - 12))?.commandRow ?? null, underlay ? rect.row : null, 'hole');
    });
  }
});

// ---------------------------------------------------------------- PCL XL

/**
 * Downloads a 2 × 1 raster pattern (black, white) of the given destination size and selects it
 * as an opaque brush with ROP 240.
 * @param {object} w XL writer.
 * @param {number[]} size DestinationSize.
 * @returns {void}
 */
function stripeBrush(w, size) {
  w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
    .attr('SourceWidth', 'uint16', 2).attr('SourceHeight', 'uint16', 1).attr('DestinationSize', 'uint16_xy', size)
    .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
    .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression')
    .op('ReadRastPattern').data([0, 255, 0, 0]).op('EndRastPattern');
  w.attr('PatternOrigin', 'sint16_xy', [500, 500]).attr('PatternSelectID', 'sint16', 1).op('SetBrushSource');
  w.attr('TxMode', 'ubyte', 'eOpaque').op('SetPatternTxMode').attr('ROP3', 'ubyte', 240).op('SetROP');
}

test('XL: bitmap text with a raster pattern brush shows the pattern under its black pixels (XL20 p. 123)', async () => {
  const data = xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 160).rect([500, 500, 540, 545]);
    w.font('Monochrome', xlFontHeader({ scaling: 'bitmap', symbolSet: 590, chars: 1, segments: [brSegment(600)] }));
    w.chars('Monochrome', [{ code: 72, data: bitmapChar({ left: 0, top: 20, width: 40, height: 20, rows: Array.from({ length: 20 }, () => Array(40).fill(1)) }) }]);
    stripeBrush(w, [40, 20]);
    w.attr('Point', 'sint16_xy', [500, 540]).op('SetCursor').attr('FontName', 'ubyte_array', 'Monochrome')
      .attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 590).op('SetFont');
    w.attr('TextData', 'ubyte_array', 'H').op('Text').endPage();
  });
  await inspect(data, async (j) => {
    assert.deepEqual([await red(j, 505, 530), await red(j, 525, 530)], [0, 255]);
  });
});

test('XL: pattern pixels long along one axis stay visible when zoomed out', async () => {
  for (const size of [[160, 1], [160, 80]]) {
    const data = xlSession((w) => {
      w.beginPage().colorSpace('eGray').source('pen', null);
      stripeBrush(w, size);
      w.rect([500, 500, 660, 580]).endPage();
    });
    await inspect(data, async (j) => {
      assert.deepEqual([await red(j, 54, 54, 60), await red(j, 62, 54, 60)], [0, 255], String(size));
    });
  }
});

test('XL inspector: an image without effect (null brush, ROP 240) keeps its preview', async () => {
  for (const [brush, rop, drawsOn] of [[0, 240, 1], [null, 240, 0], [null, 204, 1]]) {
    const data = xlSession((w) => {
      w.beginPage().colorSpace('eGray').source('brush', brush).attr('ROP3', 'ubyte', rop).op('SetROP');
      w.attr('Point', 'sint16_xy', [500, 500]).op('SetCursor').image({ width: 4, height: 1, dest: [40, 10], rows: Uint8Array.of(0, 40, 120, 255) });
      w.endPage();
    });
    await inspect(data, async (j) => {
      const [row] = j.findCommands({ name: 'ReadImage' }).rows;
      const d = await j.commandDetail(row);
      assert.deepEqual([d.preview?.width ?? null, d.drawsOn], [4, drawsOn], `${brush} / ${rop}`);
    });
  }
});

test('XL: a stream run on two pages is traced on both; a redefined stream only on its own pages', async () => {
  const stream = (w, top) => {
    const body = new XlWriter().source('pen', null).source('brush', 0).rect([500, top, 540, top + 40]).bytes();
    w.attr('StreamName', 'ubyte_array', 'Block').op('BeginStream').attr('StreamDataLength', 'uint32', body.length)
      .op('ReadStream').data(body).op('EndStream');
  };
  for (const replace of [false, true]) {
    const data = xlSession((w) => {
      stream(w, 500);
      w.beginPage().attr('StreamName', 'ubyte_array', 'Block').op('ExecStream').endPage();
      if (replace) {
        w.attr('StreamName', 'ubyte_array', 'Block').op('RemoveStream');
        stream(w, 800);
      }
      w.beginPage().attr('PageOrigin', 'sint16_xy', [100, 0]).op('SetPageOrigin');
      w.attr('StreamName', 'ubyte_array', 'Block').op('ExecStream').endPage();
    });
    await inspect(data, async (j) => {
      const first = (await j.hitTest(1, 520, 520)).commandRow;
      const marks = await j.marksOf(first, 2);
      if (replace) assert.deepEqual(marks.pages, [1]);
      else {
        assert.deepEqual(marks.pages, [1, 2]);
        assert.deepEqual(marks.bounds, [[600, 500, 640, 540]]);
      }
    });
  }
});

// ---------------------------------------------------------------- HP-GL/2

/**
 * Darkest red value in columns of a horizontal HP-GL/2 line at x plotter units.
 * @param {string} gl Instructions.
 * @param {number[]} xs Plotter x positions.
 * @returns {Promise<number[]>} Darkest value per position.
 */
async function lineAt(gl, xs) {
  let out;
  await inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;${gl}`, esc('%0A'), '\f'), async (j) => {
    const img = await j.renderPage(1, { dpi: 600, region: { x: 1200, y: 4800, width: 1750, height: 350 } });
    out = xs.map((plu) => {
      const x = Math.floor(142 + (plu * 600) / 1016) - 1200;
      let darkest = 255;
      for (let y = 0; y < img.height; y++) darkest = Math.min(darkest, img.pixels[(y * img.width + x) * 4]);
      return darkest;
    });
  });
  return out;
}

test('HP-GL/2: with scaling on the window follows P1 and P2 until an SC binds it (TRM 19-29)', async () => {
  const scale = 'IP1000,1000,5000,5000;SC0,100,0,100;';
  const draw = 'PU0,50;PD100,50;PU;';
  const xs = [2200, 2700, 4200, 4700];
  assert.deepEqual(await lineAt(`${scale}IW25,25,75,75;IP2000,1000,6000,5000;${draw}`, xs), [255, 255, 0, 0]);
  assert.deepEqual(await lineAt(`${scale}IP2000,1000,6000,5000;IW25,25,75,75;${draw}`, xs), [255, 255, 0, 0]);
  assert.deepEqual(await lineAt(`${scale}IW25,25,75,75;SC0,100,0,100;IP2000,1000,6000,5000;${draw}`, xs), [0, 0, 255, 255]);
});

test('HP-GL/2: SM marks the points of PE like those of PU (TRM 22-35)', async () => {
  const marks = {};
  for (const end of ['PU3000,3000;', 'PE7<=OZdOZd;']) {
    await inspect(bytes(esc('E'), esc('%0B'), 'IN;SP1;SM*;', end, esc('%0A'), '\f'), async (j) => {
      marks[end] = (await j.displayList(1)).marks.map((m) => m.bounds);
    });
  }
  assert.equal(marks['PE7<=OZdOZd;'].length, 1);
  assert.deepEqual(marks['PE7<=OZdOZd;'], marks['PU3000,3000;']);
});
