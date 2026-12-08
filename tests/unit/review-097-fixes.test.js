/**
 * Regressions found by the review of version 0.9.7: end-of-line wraps that end a page inside
 * transparent print data or a macro, the fonts and the trace of text that wraps onto later pages,
 * floating underlines across fonts, the pens of PE symbols and PCL XL text with a null brush.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc, cmd, withData, fontHeader, block, charDescriptor, macro, softFont } from '../helpers/pcl-builder.js';
import { xlSession, fontHeader as xlFontHeader, bitmapChar, brSegment } from '../helpers/pxl-builder.js';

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
 * Page text and glyph codes of every page.
 * @param {object} j Job.
 * @returns {Promise<{text: string, glyphs: string}[]>} Pages.
 */
async function pages(j) {
  const out = [];
  for (const p of j.pages()) {
    const glyphs = (await j.displayList(p.number)).marks.filter((m) => m.t === 'glyph').map((m) => String.fromCharCode(m.code)).join('');
    out.push({ text: (await j.pageText(p.number)).text, glyphs });
  }
  return out;
}

// three characters a line, one line a page, wrap on
const SETUP = bytes(esc('E'), esc('&l2A'), esc('(0U'), esc('(s0p10h12v0s0b3T'), esc('&a2M'), esc('&s0C'), esc('&l1F'));

test('PCL 5: a wrap that ends the page splits transparent print data and macro text at the wrapped character', async () => {
  for (const text of ['ABCDE', 'ABCDEFGHI']) {
    const expected = text === 'ABCDE' ? ['ABC', 'DE'] : ['ABC', 'DEF', 'GHI'];
    for (const [label, body] of [
      ['plain', bytes(SETUP, text, '\f')],
      ['transparent', bytes(SETUP, withData('&p', 'X', bytes(text)), '\f')],
      ['macro', bytes(SETUP, macro(5, bytes(text)), esc('&f5Y'), esc('&f2X'), '\f')],
    ]) {
      await inspect(body, async (j) => {
        const p = await pages(j);
        assert.deepEqual(p.map((x) => x.glyphs), expected, `${label} ${text}`);
        assert.deepEqual(p.map((x) => x.text), expected, `${label} ${text}`);
      });
    }
  }
});

test('PCL 5: a soft font used by text that wraps onto later pages is a font of those pages', async () => {
  const glyphs = Object.fromEntries(Array.from('ABCDEFGHI', (c) => [c.charCodeAt(0), { ...block(20, 20), deltaX: 120 }]));
  const data = bytes(esc('E'), softFont(5, { spacing: 0, pitch: 120 }, glyphs), cmd('(', 5, 'X'), esc('&a2M'), esc('&s0C'), esc('&l1F'), 'ABCDEFGHI\f');
  await inspect(data, (j) => {
    assert.deepEqual(j.pages().map((p) => j.pageDetails(p.number).fonts.map((f) => f.id)), [[5], [5], [5]]);
    assert.deepEqual(j.summary().fonts.find((f) => f.id === 5).pages, [1, 2, 3]);
  });
});

test('PCL 5: the trace of text that wraps onto later pages lists all of them', async () => {
  await inspect(bytes(SETUP, 'ABCDEFGHI', '\f'), async (j) => {
    const row = (await j.displayList(3)).marks[0].row;
    const marks = await j.marksOf(row, 3);
    assert.deepEqual(marks.pages, [1, 2, 3]);
    assert.equal(marks.page, 3);
  });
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

test('PCL 5: a floating underline takes the lowest position of the fonts on its line (TRM 8-29)', async () => {
  for (const [a, b, depth] of [[5, 6, 18], [6, 5, 18], [5, 5, 4]]) {
    const data = bytes(esc('E'), underlinedFont(5, 2, 1, 65), underlinedFont(6, 9, 6, 66), esc('*p300x300Y'), esc('&d3D'),
      cmd('(', a, 'X'), a === 5 ? 'A' : 'B', cmd('(', b, 'X'), b === 5 ? 'A' : 'B', '\f');
    await inspect(data, async (j) => {
      const rules = (await j.displayList(1)).marks.filter((m) => m.t === 'rect');
      assert.deepEqual(rules.map((r) => r.y - 900), [depth, depth], `${a}, ${b}`);
    });
  }
});

// ---------------------------------------------------------------- HP-GL/2

/**
 * HP-GL/2 encoded polyline number (base 32, TRM 20-34).
 * @param {number} value Non-negative integer.
 * @returns {string} Encoded characters.
 */
function encodePE(value) {
  let n = value * 2;
  let out = '';
  while (n >= 32) {
    out += String.fromCharCode(63 + (n % 32));
    n = Math.floor(n / 32);
  }
  return out + String.fromCharCode(95 + n);
}

test('HP-GL/2: SM symbols of PE take the pen of their point', async () => {
  const pair = (x, y) => encodePE(x) + encodePE(y);
  for (const end of ['', `:${encodePE(0)}`]) {
    const gl = `PE7:${encodePE(1)}<=${pair(3000, 3000)}:${encodePE(2)}<=${pair(4000, 3000)}${end};`;
    await inspect(bytes(esc('E'), esc('%0B'), 'IN;PC1,255,0,0;PC2,0,0,255;SM*;', gl, esc('%0A'), '\f'), async (j) => {
      assert.deepEqual((await j.displayList(1)).marks.map((m) => m.paint.color), [[255, 0, 0], [0, 0, 255]], JSON.stringify(end));
    });
  }
});

// ---------------------------------------------------------------- PCL XL

test('XL: text with a null brush prints with a ROP of the source alone, not with one using the paint', async () => {
  for (const kind of ['outline', 'bitmap']) {
    for (const [brush, rop, shown] of [[0, 204, true], [null, 204, true], [null, 240, false]]) {
      const data = xlSession((w) => {
        w.beginPage().colorSpace('eGray').source('pen', null).source('brush', brush);
        let name = 'Arial';
        let symbolSet = 629;
        if (kind === 'bitmap') {
          name = 'Monochrome';
          symbolSet = 590;
          w.font(name, xlFontHeader({ scaling: 'bitmap', symbolSet, chars: 1, segments: [brSegment(600)] }));
          w.chars(name, [{ code: 72, data: bitmapChar({ left: 0, top: 20, width: 40, height: 20, rows: Array.from({ length: 20 }, () => Array(40).fill(1)) }) }]);
        }
        w.attr('Point', 'sint16_xy', [500, 700]).op('SetCursor').attr('FontName', 'ubyte_array', name)
          .attr('CharSize', 'uint16', 120).attr('SymbolSet', 'uint16', symbolSet).op('SetFont');
        w.attr('ROP3', 'ubyte', rop).op('SetROP').attr('TextData', 'ubyte_array', 'H').op('Text').endPage();
      });
      await inspect(data, async (j) => {
        const label = `${kind} ${brush} ${rop}`;
        assert.equal((await j.displayList(1)).marks.length > 0, shown, label);
        assert.equal((await j.pageText(1)).text, shown ? 'H' : '', label);
      });
    }
  }
});
