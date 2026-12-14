/**
 * Regressions found by the review of version 0.9.5: PCL XL paint and stroke ROPs, cursor and
 * graphics state errors, attribute data types, the inspector's data blocks, HP-GL/2 label
 * geometry and text, PCL 5 Color palettes and raster data, wrap, underline, raster sizes, margins,
 * duplex registration, PJL settings per section and the hit test on transparent raster pixels.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, job, withData, pjl, UEL, cmd, softFont, block } from '../helpers/pcl-builder.js';
import { XlWriter, xlJob, xlSession } from '../helpers/pxl-builder.js';

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<void>|void} check Check.
 * @param {object} [options] Open options.
 * @returns {Promise<void>} Done.
 */
async function inspect(data, check, options) {
  const j = await openJob(fromBytes(data), options);
  try {
    await check(j);
  } finally {
    await j.close();
  }
}

/**
 * Red value of one pixel of page 1.
 * @param {object} j Job.
 * @param {number} x Left.
 * @param {number} y Top.
 * @param {number} [dpi] Resolution.
 * @returns {Promise<number>} Red.
 */
async function red(j, x, y, dpi = 600) {
  return (await j.renderPage(1, { dpi, region: { x, y, width: 1, height: 1 } })).pixels[0];
}

/**
 * Diagnostic messages of a job.
 * @param {object} j Job.
 * @returns {string[]} Messages.
 */
function messages(j) {
  return j.diagnostics().map((d) => d.message);
}

// ---------------------------------------------------------------- PCL XL

/**
 * Downloads a 2 × 1 raster pattern (black, white) stretched to 160 × 80 units.
 * @param {object} w XL writer.
 * @returns {void}
 */
function stripes(w) {
  w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
    .attr('SourceWidth', 'uint16', 2).attr('SourceHeight', 'uint16', 1).attr('DestinationSize', 'uint16_xy', [160, 80])
    .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
    .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression')
    .op('ReadRastPattern').data([0, 255, 0, 0]).op('EndRastPattern');
}

test('XL: a pattern brush paints images through a paint ROP, and a null brush leaves the page as it was', async () => {
  for (const mode of ['path', 'raster', 'null brush']) {
    const data = xlSession((w) => {
      w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 160).rect([500, 500, 680, 600]);
      stripes(w);
      if (mode === 'null brush') w.source('brush', null);
      else w.attr('PatternOrigin', 'sint16_xy', [500, 500]).attr('PatternSelectID', 'sint16', 1).op('SetBrushSource');
      w.attr('TxMode', 'ubyte', 'eOpaque').op('SetPatternTxMode').attr('ROP3', 'ubyte', 240).op('SetROP');
      if (mode === 'path') w.rect([500, 500, 660, 580]);
      else w.attr('Point', 'sint16_xy', [500, 500]).op('SetCursor').image({ width: 4, height: 1, dest: [160, 80], rows: Uint8Array.of(0, 0, 0, 0) });
      w.endPage();
    });
    await inspect(data, async (j) => {
      const expected = mode === 'null brush' ? [160, 160] : [0, 255];
      assert.deepEqual([await red(j, 540, 540), await red(j, 620, 540)], expected, mode);
      // zoomed out, the pattern keeps its pixels instead of a blurred average
      if (mode !== 'null brush') assert.deepEqual([await red(j, 67, 67, 75), await red(j, 77, 67, 75)], [0, 255], mode);
      assert.deepEqual(messages(j), []);
    });
  }
});

test('XL: strokes allow only ROPs 0, 160, 170, 240, 250 and 255; others become 240 (XL20 p. 125)', async () => {
  for (const [rop, expected] of [[0, 0], [170, 255], [240, 128], [102, 128]]) {
    const data = xlSession((w) => {
      w.beginPage().source('brush', null).source('pen', 128);
      w.attr('PenWidth', 'uint16', 20).op('SetPenWidth').attr('ROP3', 'ubyte', rop).op('SetROP');
      w.rect([500, 500, 660, 660]).endPage();
    });
    await inspect(data, async (j) => assert.equal(await red(j, 500, 575), expected, `ROP ${rop}`));
  }
});

test('XL: a relative cursor or line after NewPath has no current cursor and is ignored; PopGS needs a pushed state', async () => {
  for (const [name, marks, pattern] of [
    ['absolute', 1, null],
    ['relative', 0, /CurrentCursorUndefined: SetCursorRel/],
    ['PopGS', 1, /PopGS: the graphics state stack is empty/],
    ['PopGS balanced', 1, null],
  ]) {
    const data = xlSession((w) => {
      w.beginPage().source('pen', 0).source('brush', null);
      if (name === 'PopGS balanced') w.op('PushGS');
      if (name.startsWith('PopGS')) w.op('PopGS');
      w.op('NewPath').attr('Point', 'sint16_xy', [500, 500]).op(name === 'relative' ? 'SetCursorRel' : 'SetCursor')
        .attr('EndPoint', 'sint16_xy', [700, 500]).op('LinePath').op('PaintPath').endPage();
    });
    await inspect(data, async (j) => {
      assert.equal((await j.displayList(1)).marks.length, marks, name);
      if (pattern) assert.ok(messages(j).some((m) => pattern.test(m)), name);
      else assert.deepEqual(messages(j), [], name);
    });
  }
});

test('XL: an attribute value of the wrong shape is reported as IllegalAttributeDataType', async () => {
  for (const type of ['sint16_xy', 'sint16_array']) {
    const data = xlSession((w) => w.beginPage().attr('Point', type, [500, 500]).op('SetCursor')
      .attr('EndPoint', 'sint16_xy', [700, 500]).op('LinePath').op('PaintPath').endPage());
    await inspect(data, (j) => {
      const bad = messages(j).some((m) => m.startsWith('IllegalAttributeDataType') && m.includes('Point of SetCursor'));
      assert.equal(bad, type === 'sint16_array');
    });
  }
});

test('XL: the text path of TextPath survives PushGS before PaintPath', async () => {
  const data = xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 0);
    w.attr('CharSize', 'real32', 180).attr('SymbolSet', 'uint16', 590).attr('FontName', 'ubyte_array', 'Arial           ').op('SetFont');
    w.attr('Point', 'sint16_xy', [500, 700]).op('SetCursor').attr('TextData', 'ubyte_array', 'HI')
      .attr('XSpacingData', 'sint16_array', [100, 100]).op('TextPath');
    w.op('PushGS').op('PaintPath').op('PopGS').endPage();
  });
  await inspect(data, async (j) => {
    assert.equal((await j.pageText(1)).text, 'HI');
    assert.equal((await j.search('HI')).hits.length, 1);
  });
});

test('XL: an exterior clip copied from a triangle does not cut the triangle out of the page', async () => {
  const data = xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper' }).source('pen', null).source('brush', 0);
    w.op('NewPath').attr('Point', 'sint16_xy', [600, 600]).op('SetCursor')
      .attr('EndPoint', 'sint16_xy', [800, 600]).op('LinePath').attr('EndPoint', 'sint16_xy', [600, 800]).op('LinePath').op('CloseSubPath');
    w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace');
    w.op('SetPathToClip').attr('ClipRegion', 'ubyte', 'eExterior').op('SetClipReplace');
    w.rect([700, 700, 750, 750]);
    w.attr('Point', 'sint16_xy', [2000, 2000]).op('SetCursor').op('PassThrough').data(esc('&l26A') + esc('*c10a10b0P')).endPage();
  });
  await inspect(data, async (j) => {
    assert.equal(await red(j, 725, 725), 0);
    // the index sees the mark too: a later page size change is ignored, the page stays Letter (2)
    assert.equal(j.pages()[0].pageSize, 2);
  });
});

test('XL inspector: stream and image data blocks point at their bytes; a hidden image keeps its preview', async () => {
  const inner = new XlWriter().rect([500, 500, 700, 700]).bytes();
  const stream = xlSession((w) => {
    w.attr('StreamName', 'ubyte_array', 'Block').op('BeginStream');
    w.attr('StreamDataLength', 'uint32', inner.length).op('ReadStream').data(inner);
    w.op('EndStream').beginPage().attr('StreamName', 'ubyte_array', 'Block').op('ExecStream').endPage();
  });
  await inspect(stream, async (j) => {
    const [row] = j.findCommands({ name: 'ReadStream' }).rows;
    const d = await j.commandDetail(row);
    assert.equal(d.dataBlock.length, inner.length);
    assert.deepEqual(Array.from(await j.readBytes(d.dataBlock.offset, d.dataBlock.length)), Array.from(inner));
  });
  for (const len of [4, 8]) {
    const body = new XlWriter();
    body.beginSession().openDataSource().beginPage().colorSpace('eGray');
    body.attr('Point', 'sint16_xy', [500, 500]).op('SetCursor').attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit')
      .attr('SourceWidth', 'uint16', 4).attr('SourceHeight', 'uint16', 2).attr('DestinationSize', 'uint16_xy', [40, 20]).op('BeginImage')
      .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 2).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadImage')
      .raw(0xfb, 8, new Uint8Array(len).fill(127));
    if (len === 8) body.op('EndImage').endPage().op('CloseDataSource').op('EndSession');
    const data = xlJob(body, { pjl: false });
    await inspect(data, async (j) => {
      const [row] = j.findCommands({ name: 'ReadImage' }).rows;
      const d = await j.commandDetail(row);
      assert.deepEqual([d.dataBlock.offset, d.dataBlock.length, d.dataBlock.declared], [data.indexOf(127), len, 8]);
    });
  }
  const hidden = xlSession((w) => {
    w.beginPage().colorSpace('eGray');
    w.attr('BoundingBox', 'uint16_box', [800, 800, 900, 900]).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
    w.attr('Point', 'sint16_xy', [500, 500]).op('SetCursor').image({ width: 4, height: 1, dest: [40, 20], rows: Uint8Array.of(0, 0, 0, 0) }).endPage();
  });
  await inspect(hidden, async (j) => {
    const [row] = j.findCommands({ name: 'ReadImage' }).rows;
    assert.equal((await j.displayList(1)).marks.length, 0);
    assert.equal((await j.commandDetail(row)).preview?.width, 4);
  });
});

test('XL: a JPEG pattern is decoded before its preview and its first render, also when both run at once', async () => {
  const jpg = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
  const data = xlSession((w) => {
    w.beginPage().source('pen', null).colorSpace('eGray');
    w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 4)
      .attr('SourceHeight', 'uint16', 4).attr('DestinationSize', 'uint16_xy', [40, 40])
      .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
      .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 4).attr('CompressMode', 'ubyte', 'eJPEGCompression')
      .op('ReadRastPattern').data(jpg).op('EndRastPattern')
      .attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([500, 500, 550, 550]).endPage();
  });
  let calls = 0;
  const decodeJpeg = async () => {
    calls++;
    const pixels = new Uint8ClampedArray(64).fill(64);
    for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
    return { width: 4, height: 4, pixels };
  };
  await inspect(data, async (j) => {
    const [row] = j.findCommands({ name: 'ReadRastPattern' }).rows;
    const [detail, a, b] = await Promise.all([j.commandDetail(row), red(j, 525, 525), red(j, 530, 530)]);
    assert.deepEqual([detail.preview.pixels[0], a, b, calls], [64, 64, 64, 1]);
  }, { decodeJpeg });
  await inspect(data, async (j) => {
    await red(j, 525, 525);
    assert.ok(j.diagnostics().some((d) => d.code === 'jpegDecode'));
  }, { decodeJpeg: async () => null });
});

// ---------------------------------------------------------------- HP-GL/2

/**
 * Runs HP-GL/2 instructions on a page and returns the bounds of its marks.
 * @param {string} gl Instructions.
 * @returns {Promise<{marks: object[], text: string}>} Marks and page text.
 */
async function hpgl(gl) {
  let out;
  await inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;${gl}`, esc('%0A'), '\f'), async (j) => {
    out = { marks: (await j.displayList(1)).marks, text: (await j.pageText(1)).text };
  });
  return out;
}

test('HP-GL/2 SB1: a bisected angle rounds down to the lower right angle (TRM 23-31)', async () => {
  const flat = await hpgl('PA3000,3000;SB1;DI1,0;LBHH\x03;');
  const half = await hpgl('PA3000,3000;SB1;DI1,1;LBHH\x03;');
  assert.deepEqual(half.marks[0].bounds, flat.marks[0].bounds);
});

test('HP-GL/2: negative SI sizes mirror labels (TRM 23-73), bitmap fonts do not', async () => {
  const plain = (await hpgl('PA3000,3000;SB0;SI0.5,0.5;LBF\x03;')).marks[0];
  const mirrored = (await hpgl('PA3000,3000;SB0;SI-0.5,0.5;LBF\x03;')).marks[0];
  const flipped = (await hpgl('PA3000,3000;SB0;SI0.5,-0.5;LBF\x03;')).marks[0];
  assert.ok(mirrored.bounds[2] < plain.bounds[0], 'drawn left of the pen');
  assert.ok(mirrored.polys[0][0] > mirrored.polys[0][4], 'the stroke of the F points left');
  assert.ok(flipped.bounds[1] >= plain.bounds[3] - 1, 'drawn below the baseline');
});

test('HP-GL/2: CP follows the text path, and CR inside a label returns at once', async () => {
  for (const dv of [0, 1]) {
    const lines = (await hpgl(`PA3000,3000;DV${dv};LBH\r\nH\x03;`)).marks.map((m) => m.bounds);
    const cp = (await hpgl(`PA3000,3000;DV${dv};LBH\x03;CP;LBH\x03;`)).marks.map((m) => m.bounds);
    const union = [Math.min(...cp.map((b) => b[0])), Math.min(...cp.map((b) => b[1])), Math.max(...cp.map((b) => b[2])), Math.max(...cp.map((b) => b[3]))];
    assert.equal(lines.length, 1);
    assert.deepEqual(union.map(Math.round), lines[0].map(Math.round), `DV${dv}`);
  }
  const one = (await hpgl('PA3000,3000;LBH\x03;')).marks[0].bounds;
  const back = (await hpgl('PA3000,3000;LBH\rH\x03;')).marks[0].bounds;
  assert.deepEqual(back, one);
});

test('HP-GL/2: a rotated label is one word of the page text; a label outside the window is no text', async () => {
  assert.equal((await hpgl('SI0.5,0.7;PA3000,3000;DI0,1;LBHELLO\x03;')).text, 'HELLO');
  assert.equal((await hpgl('SI0.5,0.7;PA3000,3000;DI1,1;LBHELLO\x03;')).text, 'HELLO');
  assert.equal((await hpgl('IW0,0,1000,1000;PA5000,5000;LBHIDDEN\x03;IW;PA3000,3000;LBSEEN\x03;')).text, 'SEEN');
});

// ---------------------------------------------------------------- PCL 5

const RECT = esc('*c10a10b0P');

/**
 * Byte string of a Configure Image Data command.
 * @param {...number} a Bytes.
 * @returns {Uint8Array} Command.
 */
function cid(...a) {
  return withData('*v', 'W', Uint8Array.of(...a));
}

test('PCL 5 Color: Select Palette ignores unknown IDs; Palette Control deletes, clears and copies (Color TRM 3-7)', async () => {
  const black = esc('*r1U');
  for (const [label, ops, expected] of [
    ['unknown', [esc('&p44S')], [255, 0, 0]],
    ['copy', [esc('&p44i6C'), black, esc('&p44S')], [255, 0, 0]],
    ['delete all', [esc('&p0C')], [0, 0, 0]],
    ['delete active', [esc('&p0i2C')], [0, 0, 0]],
    ['clear stack', [esc('*p0P'), black, esc('&p1C'), esc('*p1P')], [0, 0, 0]],
  ]) {
    await inspect(job(cid(0, 0, 3, 8, 8, 8), ...ops, esc('*v1S'), RECT, '\f'), async (j) => {
      const [m] = (await j.displayList(1)).marks;
      const px = (await j.renderPage(1, { dpi: 600, region: { x: m.x + 1, y: m.y + 1, width: 1, height: 1 } })).pixels;
      assert.deepEqual([...px].slice(0, 3), expected, label);
    });
  }
});

test('PCL 5 Color: direct-by-pixel CIE Lab raster data is scaled to L 0..100 and a, b -100..100', async () => {
  for (const [space, data, expected] of [[0, [128, 128, 128], [128, 128, 128]], [3, [128, 128, 128], [120, 119, 119]]]) {
    await inspect(job(cid(space, 3, 0, 8, 8, 8), esc('*t600R'), esc('*p300x300Y'), esc('*r1S'), esc('*r1A'),
      withData('*b', 'W', Uint8Array.from(data)), esc('*rC'), '\f'), async (j) => {
      const [m] = (await j.displayList(1)).marks;
      assert.deepEqual([...m.data], expected, `space ${space}`);
    });
  }
});

// without the wrap such a character is clipped
test('PCL 5: end-of-line wrap moves a character that would pass the right margin to the next line (TRM 24-12)', async () => {
  for (const mode of [0, 1]) {
    await inspect(job(esc('&l2A'), esc('(0U'), esc('(s0p10h12v0s0b3T'), esc('&a2M'), esc(`&s${mode}C`), 'ABCDE\f'), async (j) => {
      assert.equal((await j.pageText(1)).text, mode === 0 ? 'ABC\nDE' : 'ABC');
    });
  }
});

test('PCL 5: underlining covers positive horizontal moves (TRM 8-29)', async () => {
  for (const mode of ['off', '&d0D', '&d3D']) {
    await inspect(job(esc('*p300x300Y'), mode === 'off' ? '' : esc(mode), esc('*p+100X'), esc('&d@'), 'A\f'), async (j) => {
      const rules = (await j.displayList(1)).marks.filter((m) => m.t === 'rect');
      assert.equal(rules.length, mode === 'off' ? 0 : 1, mode);
      if (rules.length) assert.equal(rules[0].w, 200);
    });
  }
});

test('PCL 5: an explicit raster width or height of 0 leaves out the raster data (IG 13-8)', async () => {
  for (const [width, height, drawn] of [[8, 1, true], [0, 1, false], [8, 0, false], [null, 1, true]]) {
    await inspect(job(esc('*t600R'), esc('*p300x300Y'), width === null ? '' : esc(`*r${width}S`), esc(`*r${height}T`), esc('*r1A'),
      withData('*b', 'W', Uint8Array.of(255)), esc('*rC'), RECT, '\f'), async (j) => {
      const raster = (await j.displayList(1)).marks.some((m) => m.t === 'raster');
      assert.equal(raster, drawn, `${width} × ${height}`);
    });
  }
});

test('PCL 5: a top margin beyond the logical page is ignored (IG 7-21)', async () => {
  const baseline = async (margin) => {
    let y;
    await inspect(job(esc('&l2A'), esc('&l6D'), esc('&l6E'), 'A', margin === null ? '' : esc(`&l${margin}E`), '\fB\f'), async (j) => {
      y = (await j.displayList(2)).marks[0].y;
    });
    return y;
  };
  const kept = await baseline(null);
  assert.notEqual(await baseline(12), kept);
  assert.equal(await baseline(500), kept);
});

test('PJL: every ENTER LANGUAGE section prints with the resolution set before it', async () => {
  const data = bytes(UEL, pjl('JOB'), pjl('SET RESOLUTION=300'), pjl('ENTER LANGUAGE=PCL'), esc('E'), RECT, '\f',
    UEL, pjl('SET RESOLUTION=600'), pjl('ENTER LANGUAGE=PCL'), esc('E'), RECT, '\f', UEL, pjl('EOJ'), UEL);
  await inspect(data, (j) => {
    assert.deepEqual(j.pages().map((p) => j.pageDetails(p.number).resolution.pjl), [300, 600]);
  });
});

test('PCL 5: the default version of a soft font character is its latest one', async () => {
  const data = bytes(esc('E'), softFont(5, { format: 0 }, { 66: { ...block(10, 20), deltaX: 48 } }), cmd('(', 5, 'X'), 'BB', '\f');
  await inspect(data, (j) => {
    assert.equal(j.glyphImage(5, 66)?.width, 10);
  });
});

test('hit test: a white pixel of a transparent raster finds the mark below it', async () => {
  const row = new Uint8Array(38);
  row.fill(0xff, 0, 19);
  const rows = [];
  for (let i = 0; i < 300; i++) rows.push(esc('*b38W'), row);
  const data = bytes(esc('E'), esc('*p600x600Y'), esc('*c300a300b50g2P'), esc('*t300R'), esc('*r1A'), ...rows, esc('*rB'), '\f');
  await inspect(data, async (j) => {
    const [rect, raster] = (await j.displayList(1)).marks;
    assert.equal((await j.hitTest(1, rect.x + 100, rect.y + 200)).commandRow, raster.row, 'black pixel');
    assert.equal((await j.hitTest(1, rect.x + 400, rect.y + 200)).commandRow, rect.row, 'white pixel');
  });
});

test('PCL 5: registration is reversed on the back of a duplex sheet (TRM 4-7, 4-8)', async () => {
  const R = esc('*p300x300Y') + esc('*c10a10b0P');
  for (const [duplex, reg, front, back] of [[1, '&l720U', [1342, 900], [142, 900]], [2, '&l720Z', [742, 1500], [742, 300]]]) {
    await inspect(job(esc(`&l${duplex}S`), esc(reg), R, '\f', R, '\f'), async (j) => {
      const at = async (n) => {
        const m = (await j.displayList(n)).marks[0];
        return [Math.round(m.x), Math.round(m.y)];
      };
      assert.deepEqual([await at(1), await at(2)], [front, back], reg);
    });
  }
});
