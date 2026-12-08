/**
 * Regressions found by the review of version 0.9.8: control bytes in transparent print data
 * that wraps across pages, horizontal margins and motion (TRM 6-9, IG 7-20), floating underlines,
 * equal HP-GL/2 scaling points (TRM 19-24), and in PCL XL the current cursor, the ROPs of a null
 * brush, bitmap character transforms, stray scan lines and text with a PCLSelectFont font.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, job, cmd, withData, fontHeader, block, charDescriptor, softFont } from '../helpers/pcl-builder.js';
import { xlSession, fontHeader as xlFontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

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
 * Kind and position of every mark on page 1.
 * @param {object} j Job.
 * @returns {Promise<Array<Array<any>>>} [type, x, y] of each mark.
 */
async function coords(j) {
  return (await j.displayList(1)).marks.map((m) => [m.t, m.x, m.y]);
}

/**
 * Glyph codes of every page.
 * @param {object} j Job.
 * @returns {Promise<number[][]>} Codes per page.
 */
async function codes(j) {
  const out = [];
  for (const p of j.pages()) out.push((await j.displayList(p.number)).marks.filter((m) => m.t === 'glyph').map((m) => m.code));
  return out;
}

const CELL = { ...block(20, 20), deltaX: 120 };
const FIXED = bytes(esc('(0U'), esc('(s0p10h12v0s0b3T'));
const RECT = esc('*c10a10b0P');

test('PCL 5: control bytes in transparent print data stay printable characters across a wrap that ends the page', async () => {
  const set = [0, 8, 9, 10, 12, 13, 14, 15, 27, 65, 66, 67, 68, 69];
  const font = softFont(5, { spacing: 0, pitch: 120 }, Object.fromEntries(set.map((c) => [c, CELL])));
  const prefix = bytes(esc('E'), font, cmd('(', 5, 'X'), esc('&a2M'), esc('&s0C'), esc('&l1F'));
  for (const at of [1, 4]) {
    for (const code of set.slice(0, 9)) {
      const payload = [65, 66, 67, 68, 69];
      payload.splice(at, 0, code);
      const actual = await inspect(bytes(prefix, withData('&p', 'X', Uint8Array.from(payload)), '\f'), codes);
      assert.deepEqual(actual, [payload.slice(0, 3), payload.slice(3)], `code ${code} at ${at}`);
    }
  }
});

test('PCL 5: a left margin beyond the right margin and a right margin before the left margin are ignored (IG 7-20)', async () => {
  assert.deepEqual(await inspect(job(FIXED, esc('&a2M'), esc('&a4L'), 'A\f'), coords), await inspect(job(FIXED, esc('&a2M'), 'A\f'), coords));
  assert.deepEqual(await inspect(job(FIXED, esc('&a2L'), esc('&a0M'), esc('&s0C'), 'ABC\f'), coords),
    await inspect(job(FIXED, esc('&a2L'), esc('&s0C'), 'ABC\f'), coords));
});

test('PCL 5: a right margin left of the cursor moves the cursor to it', async () => {
  assert.deepEqual(await inspect(job(FIXED, esc('&a8C'), esc('&a2M'), RECT, '\f'), coords), [['rect', 322, 375]]);
});

test('PCL 5: a horizontal tab stops at the right margin (TRM 6-9)', async () => {
  for (const [margin, x] of [['', 622], [esc('&a2M'), 322]]) {
    const marks = await inspect(job(FIXED, margin, '\t', RECT, '\f'), coords);
    assert.equal(marks[0][1], x, JSON.stringify(margin));
  }
});

test('PCL 5: a tab underlines the space it skips like a direct move', async () => {
  const font = softFont(5, { spacing: 0, pitch: 120 }, { 65: CELL });
  const run = (move) => inspect(bytes(esc('E'), font, cmd('(', 5, 'X'), esc('*p300Y'), esc('&d0D'), move, esc('&d@'), 'A\f'),
    async (j) => (await j.displayList(1)).marks.map((m) => [m.t, m.x, m.y, m.w, m.h]));
  const tab = await run('\t');
  assert.deepEqual(tab, await run(esc('&a8C')));
  assert.equal(tab[0][0], 'rect');
  assert.equal(tab[0][3], 480);
});

test('PCL 5: a proportional backspace centres the next character on the previous one (TRM 6-9)', async () => {
  const g = (w, a) => ({ ...block(w, 16), deltaX: a * 4 });
  const font = softFont(5, { spacing: 1 }, { 73: g(6, 10), 87: g(20, 25), 65: g(9, 12) });
  const glyphs = (text) => inspect(bytes(esc('E'), font, cmd('(', 5, 'X'), esc('*p300x300Y'), text, '\f'),
    async (j) => (await j.displayList(1)).marks.filter((m) => m.t === 'glyph').map((m) => [m.code, m.x]));
  assert.deepEqual(await glyphs('I\bWA'), [[73, 742], [87, 727], [65, 762]]);
  assert.deepEqual(await glyphs('IA'), [[73, 742], [65, 762]]);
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

test('PCL 5: a floating underline started later on the line still takes the lowest position of the line', async () => {
  for (const [on, ys] of [['both', [918, 918]], ['second', [918]], ['first', [918]]]) {
    const data = bytes(esc('E'), underlinedFont(5, 2, 1, 65), underlinedFont(6, 9, 6, 66), esc('*p300x300Y'),
      on !== 'second' ? esc('&d3D') : '', cmd('(', 6, 'X'), 'B', on === 'first' ? esc('&d@') : '', on === 'second' ? esc('&d3D') : '',
      cmd('(', 5, 'X'), 'A', '\f');
    const rules = await inspect(data, async (j) => (await j.displayList(1)).marks.filter((m) => m.t === 'rect').map((m) => m.y));
    assert.deepEqual(rules, ys, on);
  }
});

test('HP-GL/2: an IP P2 coordinate equal to P1 is moved by one plotter unit (TRM 19-24)', async () => {
  const bounds = (ip) => inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;${ip}SC0,1,0,100;PU0,50;PD100,50;PU;`, esc('%0A'), '\f'),
    async (j) => (await j.displayList(1)).marks.map((m) => m.bounds));
  const equal = await bounds('IP1000,1000,1000,5000;');
  assert.equal(equal.length, 1);
  assert.deepEqual(equal, await bounds('IP1000,1000,1001,5000;'));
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
 * Selects Arial at 120 units.
 * @param {object} w Writer.
 * @returns {object} Writer.
 */
const arial = (w) => w.attr('FontName', 'ubyte_array', 'Arial').attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 629).op('SetFont');

/**
 * Selects a PCL 5 font with PCLSelectFont.
 * @param {object} w Writer.
 * @returns {object} Writer.
 */
const pclFont = (w) => w.attr('PCLSelectFont', 'ubyte_array', '\x1b(0U\x1b(s0p10h12v0s0b3T').op('SetFont');

/**
 * Downloads and selects a bitmap font with a solid 40 × 20 character H.
 * @param {object} w Writer.
 * @returns {object} Writer.
 */
function bitmapFont(w) {
  w.font('Monochrome', xlFontHeader({ scaling: 'bitmap', symbolSet: 590, chars: 1, segments: [brSegment(600)] }));
  w.chars('Monochrome', [{ code: 72, data: bitmapChar({ left: 0, top: 20, width: 40, height: 20, rows: Array.from({ length: 20 }, () => Array(40).fill(1)) }) }]);
  return w.attr('FontName', 'ubyte_array', 'Monochrome').attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', 590).op('SetFont');
}

/**
 * Marks, text and diagnostics of page 1.
 * @param {object} j Job.
 * @returns {Promise<{marks: Array, text: string, diagnostics: string[]}>} Report.
 */
async function report(j) {
  return {
    marks: (await j.displayList(1)).marks.map((m) => [m.t, m.bounds ?? [m.x, m.y]]),
    text: (await j.pageText(1)).text,
    diagnostics: j.diagnostics().map((d) => d.message),
  };
}

/**
 * Value of the page pixel at (x, y) in 600 dpi.
 * @param {object} j Job.
 * @param {number} page Page number.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {Promise<number>} Red channel.
 */
async function ink(j, page, x, y) {
  return (await j.renderPage(page, { dpi: 600, region: { x, y, width: 1, height: 1 } })).pixels[0];
}

test('XL: Text, TextPath and BeginImage without a current cursor are ignored with CurrentCursorUndefined', async () => {
  for (const command of ['Text', 'TextPath', 'BeginImage']) {
    for (const restart of [false, true]) {
      const r = await inspect(xlSession((w) => {
        w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
        arial(w).op('NewPath');
        if (restart) at(w);
        if (command === 'BeginImage') w.image({ width: 4, height: 1, dest: [40, 30], rows: Uint8Array.of(0, 0, 0, 0) });
        else w.attr('TextData', 'ubyte_array', 'H').op(command);
        if (command === 'TextPath') w.op('PaintPath');
        w.endPage();
      }), report);
      const label = `${command} ${restart}`;
      assert.equal(r.marks.length > 0, restart, label);
      assert.equal(r.diagnostics.some((m) => m.startsWith('CurrentCursorUndefined')), !restart, label);
    }
  }
});

test('XL: with a null brush only ROPs that do not use the paint draw the black source', async () => {
  for (const type of ['rectangle', 'scan', 'bitmap']) {
    const rops = Array.from({ length: 16 }, (_, n) => 17 * n);
    const data = xlSession((w) => {
      for (const rop of rops) {
        w.beginPage().colorSpace('eGray').source('pen', null).source('brush', null).attr('ROP3', 'ubyte', rop).op('SetROP');
        if (type === 'rectangle') w.rect([500, 500, 540, 520]);
        if (type === 'scan') w.op('BeginScan').op('ScanLineRel').data([3, 244, 1, 244, 1, 1, 0, 0, 0, 40]).op('EndScan');
        if (type === 'bitmap') bitmapFont(at(w, 500, 520)).attr('TextData', 'ubyte_array', 'H').op('Text');
        w.endPage();
      }
    });
    await inspect(data, async (j) => {
      for (const [i, rop] of rops.entries()) assert.equal(await ink(j, i + 1, 520, 500), rop & 2 ? 255 : 0, `${type} ${rop}`);
    });
  }
});

test('XL: bitmap characters ignore CharAngle and CharShear', async () => {
  const run = (variant) => inspect(xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
    at(bitmapFont(w));
    if (variant === 'angle') w.attr('CharAngle', 'sint16', 90).op('SetCharAngle');
    if (variant === 'shear') w.attr('CharShear', 'real32_xy', [0.5, 0]).op('SetCharShear');
    w.attr('TextData', 'ubyte_array', 'H').op('Text').endPage();
  }), async (j) => (await j.displayList(1)).marks.map((m) => [m.t, m.x, m.y, m.fx, m.fy, m.q]));
  const upright = await run('zero');
  assert.deepEqual(await run('angle'), upright);
  assert.deepEqual(await run('shear'), upright);
});

test('XL: ScanLineRel outside BeginScan … EndScan draws nothing and is reported', async () => {
  for (const scan of [true, false]) {
    await inspect(xlSession((w) => {
      w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
      if (scan) w.op('BeginScan');
      w.op('ScanLineRel').data([3, 244, 1, 244, 1, 1, 0, 0, 0, 40]);
      if (scan) w.op('EndScan');
      w.endPage();
    }), async (j) => {
      assert.equal(await ink(j, 1, 520, 500), scan ? 0 : 255);
      assert.equal(j.diagnostics().some((d) => d.message.startsWith('IllegalOperatorSequence')), !scan);
    });
  }
});

test('XL: text with a PCLSelectFont font is clipped and painted like XL text', async () => {
  const clipped = await inspect(xlSession((w) => {
    w.beginPage().source('pen', null).source('brush', 0)
      .attr('BoundingBox', 'uint16_box', [1800, 1800, 2000, 2000]).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle');
    pclFont(at(w)).attr('TextData', 'ubyte_array', 'ABC').op('Text').endPage();
  }), report);
  assert.deepEqual([clipped.marks, clipped.text], [[], '']);
  for (const rop of [240, 204]) {
    const paint = await inspect(xlSession((w) => {
      w.beginPage().colorSpace('eRGB').source('pen', null).source('brush', [255, 0, 0]).attr('ROP3', 'ubyte', rop).op('SetROP');
      pclFont(at(w)).attr('TextData', 'ubyte_array', 'A').op('Text').endPage();
    }), async (j) => (await j.displayList(1)).marks.map((m) => [m.t, m.paint.color, m.paint.rop]));
    assert.deepEqual(paint, [['glyph', [255, 0, 0], rop]]);
  }
});

test('XL: omitted spacing data of PCLSelectFont text means no advance, as with XL fonts', async () => {
  for (const spaced of [false, true]) {
    const xs = await inspect(xlSession((w) => {
      w.beginPage().source('pen', null).source('brush', 0);
      pclFont(at(w)).attr('TextData', 'ubyte_array', 'HH');
      if (spaced) w.attr('XSpacingData', 'sint16_array', [0, 0]);
      w.op('Text').attr('Point', 'sint16_xy', [0, 0]).op('SetCursorRel').attr('TextData', 'ubyte_array', 'A').op('Text').endPage();
    }), async (j) => (await j.displayList(1)).marks.map((m) => m.x));
    assert.deepEqual(xs, [500, 500, 500], String(spaced));
  }
});
