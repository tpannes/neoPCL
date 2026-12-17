/**
 * Test print: the word "TEST" drawn from rectangles or HP-GL/2 lines is found and can be hidden
 * from drawing, hit tests and blank page checks.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { findTestPrint } from '../../src/lib/render/test-print.js';
import { job, cmd } from '../helpers/pcl-builder.js';

/**
 * PCL commands that fill one rectangle (PCL units).
 * @param {number} x Left.
 * @param {number} y Top.
 * @param {number} w Width.
 * @param {number} h Height.
 * @returns {string} Commands.
 */
const box = (x, y, w, h) => cmd('*p', x, 'x', y, 'Y') + cmd('*c', w, 'a', h, 'b', 0, 'P');

/**
 * The rectangles of one letter T, E or S, 72 wide and 100 high with strokes 16 thick.
 * @param {string} c Letter.
 * @param {number} x Left.
 * @param {number} y Top.
 * @returns {string} Commands.
 */
function letter(c, x, y) {
  if (c === 'T') return box(x, y, 72, 16) + box(x + 28, y, 16, 100);
  if (c === 'E') return box(x, y, 16, 100) + box(x, y, 72, 16) + box(x, y + 42, 72, 16) + box(x, y + 84, 72, 16);
  return box(x, y, 72, 16) + box(x, y, 16, 50) + box(x, y + 42, 72, 16) + box(x + 56, y + 50, 16, 50) + box(x, y + 84, 72, 16);
}

/**
 * A word drawn from rectangles.
 * @param {string} word Letters (T, E, S).
 * @param {number} x Left.
 * @param {number} y Top.
 * @returns {string} Commands.
 */
const word = (word, x, y) => [...word].map((c, i) => letter(c, x + i * 92, y)).join('');

test('the word TEST drawn from rectangles is found, other words and single letters are not', async () => {
  const data = job(word('TEST', 300, 300), 'Text', box(300, 900, 600, 4), '\f', word('SET', 300, 300), word('TESS', 300, 600), '\f', letter('T', 300, 300));
  const j = await openJob(fromBytes(data));
  try {
    const { marks } = await j.displayList(1);
    const found = findTestPrint(marks);
    assert.equal(found.size, 13);
    assert.ok([...found].every((i) => marks[i].t === 'rect'));
    assert.equal(await j.hasTestPrint(1), true);
    assert.equal(await j.hasTestPrint(2), false);
    assert.equal(await j.hasTestPrint(3), false);
  } finally {
    await j.close();
  }
});

test('the word TEST drawn with HP-GL/2 lines is found', async () => {
  // letters 400 plotter units high, drawn as strokes 0.5 mm wide
  const T = (x) => `PU${x},2000;PD${x + 300},2000;PU${x + 150},2000;PD${x + 150},1600;`;
  const E = (x) => `PU${x + 300},2000;PD${x},2000,${x},1600,${x + 300},1600;PU${x},1800;PD${x + 300},1800;`;
  const S = (x) => `PU${x + 300},2000;PD${x},2000,${x},1800,${x + 300},1800,${x + 300},1600,${x},1600;`;
  const gl = `IN;SP1;PW0.5;${T(1000)}${E(1400)}${S(1800)}${T(2200)}`;
  const j = await openJob(fromBytes(job(cmd('%', 0, 'B'), gl, cmd('%', 0, 'A'))));
  try {
    assert.equal(await j.hasTestPrint(1), true);
  } finally {
    await j.close();
  }
});

test('a hidden test print is not drawn, not hit and leaves a page blank', async () => {
  const data = job(word('TEST', 300, 300), '\f', word('TEST', 300, 300), box(300, 900, 600, 4));
  const j = await openJob(fromBytes(data));
  try {
    const dark = (img) => img.pixels.some((v, i) => i % 4 < 3 && v < 128);
    // middle of the stem of the first T
    const stem = (await j.displayList(1)).marks[1];
    const [x, y] = [stem.x + stem.w / 2, stem.y + stem.h / 2];
    assert.ok(dark(await j.renderPage(1, { dpi: 50 })));
    assert.ok(await j.hitTest(1, x, y));
    assert.deepEqual(await j.blankPages([1, 2]), []);
    assert.deepEqual(j.setHideTestPrint(true).pagesInvalidated, [1, 2]);
    assert.ok(!dark(await j.renderPage(1, { dpi: 50 })));
    assert.equal(await j.hitTest(1, x, y), null);
    assert.deepEqual(await j.blankPages([1, 2]), [1]);
    assert.ok(dark(await j.renderPage(2, { dpi: 50 })));
    assert.deepEqual(j.setHideTestPrint(false).pagesInvalidated, [1, 2]);
    assert.ok(dark(await j.renderPage(1, { dpi: 50 })));
  } finally {
    await j.close();
  }
});
