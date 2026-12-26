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

/** Outline letters (rectangles 9 dots thick, about 4 cm high), as test print logos draw them. */
const OUTLINE = {
  T: [[0, 0, 347, 9], [338, 0, 9, 77], [203, 68, 144, 9], [203, 68, 9, 414], [135, 473, 77, 9], [135, 68, 9, 414], [0, 68, 144, 9], [0, 0, 9, 77]],
  E: [[0, 0, 279, 9], [270, 0, 9, 77], [67, 67, 212, 9], [67, 67, 9, 144], [67, 202, 144, 9], [202, 202, 9, 77], [67, 270, 144, 9], [67, 270, 9, 144], [67, 405, 212, 9], [270, 405, 9, 77], [0, 472, 279, 9], [0, 0, 9, 482]],
  S: [[0, 0, 279, 9], [270, 0, 9, 77], [68, 67, 212, 9], [68, 67, 9, 144], [68, 202, 212, 9], [270, 202, 9, 279], [0, 472, 279, 9], [0, 405, 9, 77], [0, 405, 212, 9], [203, 270, 9, 144], [0, 270, 212, 9], [0, 0, 9, 279]],
};

/**
 * The word TEST as outline letters, in device dots, cut off left of `from` and right of `to`.
 * @param {number} from Left edge of what is drawn.
 * @param {number} to Right edge of what is drawn.
 * @returns {string} Commands (units of measure 600 per inch first).
 */
function outlineWord(from, to) {
  let out = cmd('&u', 600, 'D');
  for (const [c, dx] of [['T', 0], ['E', 405], ['S', 742], ['T', 1080]]) {
    for (const [x, y, w, h] of OUTLINE[c]) {
      const x0 = Math.max(from, 400 + dx + x);
      const x1 = Math.min(to, 400 + dx + x + w);
      if (x1 > x0) out += box(x0, 400 + y, x1 - x0, h);
    }
  }
  return out;
}

test('the word TEST in outline letters is found also when its first or last T is cut off', async () => {
  // whole; first T cut far (stem off center) and a little; last T cut; first T gone
  const data = job(outlineWord(0, 9999), '\f', outlineWord(509, 9999), '\f', outlineWord(470, 9999), '\f', outlineWord(0, 1720), '\f', outlineWord(800, 9999));
  const j = await openJob(fromBytes(data));
  try {
    const found = [];
    for (let n = 1; n <= 5; n++) found.push(findTestPrint((await j.displayList(n)).marks).size);
    assert.deepEqual(found, [40, 39, 39, 39, 0]);
  } finally {
    await j.close();
  }
});

/**
 * Finds the test print of each page of a job.
 * @param {...string} parts Parts of the job.
 * @returns {Promise<{marks: object[], found: Set<number>}[]>} Marks and what was found, per page.
 */
async function findOnPages(...parts) {
  const j = await openJob(fromBytes(job(...parts)));
  try {
    const out = [];
    for (const p of j.pages()) {
      const { marks } = await j.displayList(p.number);
      out.push({ marks, found: findTestPrint(marks) });
    }
    return out;
  } finally {
    await j.close();
  }
}

test('a line of the page that crosses or nearly touches the word does not hide it, and stays', async () => {
  const pages = await findOnPages(
    box(100, 370, 1500, 3), word('TEST', 300, 300), '\f', // crosses all letters
    box(300, 294, 72, 5), word('TEST', 300, 300), '\f', // close above the first T
    word('TEST', 300, 300), cmd('*c', 30, 'G') + cmd('*p', 100, 'x', 370, 'Y') + cmd('*c', 1500, 'a', 16, 'b', 2, 'P'), // same width, gray
  );
  assert.deepEqual(pages.map((p) => p.found.size), [13, 13, 13]);
  // the line itself: the first mark, on the last page the last one
  assert.deepEqual([0, 0, 13].map((i, n) => pages[n].found.has(i)), [false, false, false]);
});

test('a word from a macro is found although the page draws lines of the same kind across it', async () => {
  const macro = cmd('&f', 1, 'y', 0, 'X') + word('TEST', 300, 300) + cmd('&f', 1, 'X');
  const [{ marks, found }] = await findOnPages(macro, box(100, 360, 1500, 16), cmd('&f', 1, 'y', 3, 'X'));
  assert.equal(marks.length, 14);
  assert.equal(found.size, 13);
  assert.equal(found.has(0), false);
});

test('a word drawn with strokes of different widths is found whole', async () => {
  // the stem of the last T and the middle bar of the E are thinner
  const thin = box(300, 300, 72, 16) + box(328, 300, 16, 100) + box(392, 300, 16, 100) + box(392, 300, 72, 16) + box(392, 344, 72, 10) + box(392, 384, 72, 16)
    + letter('S', 484, 300) + box(576, 300, 72, 16) + box(606, 300, 11, 100);
  const [{ found }] = await findOnPages(thin);
  assert.equal(found.size, 13);
});

test('a short piece of another width within a letter belongs to the word', async () => {
  const [{ found }] = await findOnPages(word('TEST', 300, 300), box(330, 380, 5, 9), box(330, 450, 5, 9));
  assert.equal(found.size, 14);
  assert.equal(found.has(14), false);
});

test('longer words that hold TEST are left alone, two words apart are both found', async () => {
  const pages = await findOnPages(word('TESTE', 300, 300), '\f', word('ETEST', 300, 300), '\f', word('TEST', 300, 300), word('TEST', 1200, 300));
  assert.deepEqual(pages.map((p) => p.found.size), [0, 0, 26]);
});

test('the word is found on landscape and reversed pages, in the reading direction only', async () => {
  for (const orientation of [0, 1, 2, 3]) {
    const j = await openJob(fromBytes(job(cmd('&l', orientation, 'O'), word('TEST', 300, 300), '\f', word('TESTE', 300, 300))));
    try {
      assert.equal(await j.hasTestPrint(1), true, `orientation ${orientation}`);
      assert.equal(await j.hasTestPrint(2), false, `orientation ${orientation}`);
      const { marks } = await j.displayList(1);
      assert.equal(findTestPrint(marks, orientation).size, 13);
      assert.equal(findTestPrint(marks, (orientation + 1) & 3).size, 0);
      assert.deepEqual(await j.blankPages([1]), []);
      j.setHideTestPrint(true);
      assert.deepEqual(await j.blankPages([1]), [1]);
    } finally {
      await j.close();
    }
  }
});

test('large letters drawn with a thin pen are found', async () => {
  const glWord = (H, pen) => {
    const W = H * 0.75;
    const top = 2000 + H;
    const T = (x) => `PU${x},${top};PD${x + W},${top};PU${x + W / 2},${top};PD${x + W / 2},2000;`;
    const E = (x) => `PU${x + W},${top};PD${x},${top},${x},2000,${x + W},2000;PU${x},${2000 + H / 2};PD${x + W},${2000 + H / 2};`;
    const S = (x) => `PU${x + W},${top};PD${x},${top},${x},${2000 + H / 2},${x + W},${2000 + H / 2},${x + W},2000,${x},2000;`;
    return `IN;SP1;PW${pen};${T(300)}${E(300 + W * 1.3)}${S(300 + W * 2.6)}${T(300 + W * 3.9)}`;
  };
  for (const [height, pen] of [[400, 0.5], [1600, 0.5], [1200, 0.35]]) {
    const j = await openJob(fromBytes(job(cmd('%', 0, 'B'), glWord(height, pen), cmd('%', 0, 'A'))));
    try {
      assert.equal(await j.hasTestPrint(1), true, `${height / 40} mm high, pen ${pen} mm`);
    } finally {
      await j.close();
    }
  }
});

test('a thin line elsewhere on the page does not take the word apart', () => {
  // the bars stand off the thinner stem of the E by 2 dots, which only their width bridges
  const rect = (x, y, w, h) => ({ t: 'rect', x, y, w, h, paint: { color: 0 }, callRow: null });
  const T = (x) => [rect(x, 300, 144, 20), rect(x + 62, 300, 20, 200)];
  const E = (x) => [rect(x, 300, 10, 200), rect(x + 12, 300, 132, 20), rect(x + 12, 390, 132, 20), rect(x + 12, 480, 132, 20)];
  const S = (x) => [rect(x, 300, 144, 20), rect(x, 300, 20, 100), rect(x, 390, 144, 20), rect(x + 124, 400, 20, 100), rect(x, 480, 144, 20)];
  const marks = [...T(300), ...E(490), ...S(680), ...T(870)];
  assert.equal(findTestPrint(marks).size, 13);
  assert.equal(findTestPrint([...marks, rect(501, 2000, 4, 90)]).size, 13);
});

/** The letter E with thinner strokes than the others. */
const thinE = (x, y) => box(x, y, 12, 100) + box(x, y, 72, 12) + box(x, y + 44, 72, 12) + box(x, y + 88, 72, 12);
/** Runs commands from a macro. */
const fromMacro = (s) => cmd('&f', 1, 'y', 0, 'X') + s + cmd('&f', 1, 'X') + cmd('&f', 1, 'y', 3, 'X');

test('longer words are left alone also when their other letters are drawn in another way', async () => {
  const TEST = word('TEST', 300, 300);
  const cases = {
    'thinner E after it': TEST + thinE(668, 300),
    'thinner E before it': thinE(208, 300) + TEST,
    'E outside of the macro': fromMacro(TEST) + letter('E', 668, 300),
    'E before the macro': letter('E', 208, 300) + fromMacro(TEST),
    'E crossed by a line': TEST + thinE(668, 300) + box(100, 370, 1500, 3),
    'I after it': TEST + box(668, 300, 16, 100),
    'I before it': box(264, 300, 16, 100) + TEST,
    'L after it': TEST + box(668, 300, 16, 100) + box(668, 384, 72, 16),
  };
  const pages = await findOnPages(Object.values(cases).join('\f'));
  Object.keys(cases).forEach((name, i) => assert.equal(pages[i].found.size, 0, name));
});

test('a frame of thin and thick lines around the word is no letter', async () => {
  const frame = box(284, 284, 380, 3) + box(284, 413, 380, 3) + box(284, 284, 6, 132) + box(658, 284, 6, 132);
  const [{ found }] = await findOnPages(word('TEST', 300, 300) + frame);
  assert.equal(found.size, 13);
});

test('a second word drawn with other strokes is found too, also beside a longer word', async () => {
  const mixed = letter('T', 300, 700) + thinE(392, 700) + letter('S', 484, 700) + letter('T', 576, 700);
  const pages = await findOnPages(
    word('TEST', 300, 300) + mixed, '\f',
    word('TEST', 300, 300) + thinE(668, 300) + word('TEST', 300, 700), '\f',
    // the line that crosses the first word stays
    word('TEST', 300, 300) + mixed + box(100, 370, 1500, 3),
  );
  assert.deepEqual(pages.map((p) => p.found.size), [26, 13, 26]);
  assert.ok(![13, 14, 15, 16].some((i) => pages[1].found.has(i)), 'the E stays');
});
