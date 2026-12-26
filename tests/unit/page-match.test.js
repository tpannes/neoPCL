/**
 * Page matching: added, removed and changed pages, pages that look the same, pages without text
 * and long jobs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes, matchPages, pageSignature } from '../../src/lib/index.js';
import { job, cmd } from '../helpers/pcl-builder.js';

/**
 * Signature of a page with words.
 * @param {string} s Words separated by spaces.
 * @returns {{words: string[]}} Signature.
 */
const page = (s) => ({ words: s.split(' ').sort() });

/**
 * The matched pages in short form.
 * @param {string[]} a Left pages.
 * @param {string[]} b Right pages.
 * @returns {string} Pairs, e.g. "1-1 0-2".
 */
const match = (a, b) => matchPages(a.map(page), b.map(page)).map((p) => `${p.left}-${p.right}`).join(' ');

test('added and removed pages do not shift the pages after them', () => {
  assert.equal(match(['a b c', 'd e f', 'g h i'], ['a b c', 'x y z', 'd e f', 'g h i']), '1-1 0-2 2-3 3-4');
  assert.equal(match(['a b c', 'd e f', 'g h i'], ['d e f', 'g h i']), '1-0 2-1 3-2');
  // one removed at the start and one added at the end: as many pages, but shifted
  assert.equal(match(['a b c', 'd e f', 'g h i'], ['d e f', 'g h i', 'x y z']), '1-0 2-1 3-2 0-3');
});

test('a changed page stays paired, also when all its words changed', () => {
  assert.equal(match(['a b c', 'd e f', 'g h i'], ['a b c', 'd e x', 'g h i']), '1-1 2-2 3-3');
  assert.equal(match(['a b c', 'd e f', 'g h i'], ['a b c', 'x y z', 'g h i']), '1-1 2-2 3-3');
});

test('pages that look the same are paired in order, the surplus one is last', () => {
  assert.equal(match(['a b', 'a b', 'a b'], ['a b', 'a b']), '1-1 2-2 3-0');
  assert.equal(match([], ['a', 'b']), '0-1 0-2');
  assert.equal(match([], []), '');
});

test('long jobs are matched, very long ones in order', () => {
  const pages = Array.from({ length: 1500 }, (_, i) => page(`letter ${i} name${i} street${i}`));
  const pairs = matchPages(pages, [...pages.slice(0, 700), page('new sheet'), ...pages.slice(700)]);
  assert.deepEqual(pairs[700], { left: 0, right: 701 });
  assert.deepEqual(pairs.at(-1), { left: 1500, right: 1501 });
  const many = new Array(20000).fill(page('x'));
  assert.deepEqual(matchPages(many, many).at(-1), { left: 20000, right: 20000 });
});

test('pages without text are matched by their ink', async () => {
  const box = (x, y) => cmd('*p', x, 'x', y, 'Y') + cmd('*c', 600, 'a', 600, 'b', 0, 'P');
  const signatures = async (...parts) => {
    const j = await openJob(fromBytes(job(...parts)));
    return Promise.all(j.pages().map((p) => pageSignature(j, p.number)));
  };
  const a = await signatures(box(300, 300), '\f', box(1200, 1200), '\f', box(300, 2000));
  const b = await signatures(box(300, 300), '\f', box(1200, 300), '\f', box(1200, 1200), '\f', box(300, 2000));
  assert.ok(a[0].ink);
  assert.deepEqual(matchPages(a, b).map((p) => [p.left, p.right]), [[1, 1], [0, 2], [2, 3], [3, 4]]);
});

test('swapped jobs give the same pairs the other way round', () => {
  const lists = [['a b c', 'x y z', 'd e f', 'g h i'], ['a b c', 'd e f'], ['d e f', 'k l m', 'g h i', 'n o p', 'a b c']];
  for (const a of lists) {
    for (const b of lists) {
      const there = matchPages(a.map(page), b.map(page));
      const back = matchPages(b.map(page), a.map(page)).map((p) => ({ left: p.right, right: p.left }));
      assert.deepEqual([...there].sort((p, q) => p.left - q.left || p.right - q.right), [...back].sort((p, q) => p.left - q.left || p.right - q.right));
    }
  }
});

test('the table for matching stays small, whatever the page counts', () => {
  const Table = globalThis.Int32Array;
  let cells = 0;
  globalThis.Int32Array = class extends Table {
    /** @param {number} n Cells. */
    constructor(n) {
      super(n);
      cells = Math.max(cells, n);
    }
  };
  try {
    for (const [n, m] of [[1, 20000], [20000, 1], [20000, 0], [0, 20000], [4000, 4200], [1000, 20000]]) {
      const pairs = matchPages(Array(n).fill(page('x')), Array(m).fill(page('x')));
      assert.equal(pairs.filter((p) => p.left).length, n);
      assert.equal(pairs.filter((p) => p.right).length, m);
      assert.ok(cells <= 2e6, `${n} and ${m} pages: ${cells} cells`);
    }
  } finally {
    globalThis.Int32Array = Table;
  }
});

test('a single page is found in a long job', () => {
  const pages = Array.from({ length: 3000 }, (_, i) => page(`letter ${i} name${i}`));
  const one = matchPages([pages[1800]], pages);
  assert.deepEqual(one[1800], { left: 1, right: 1801 });
  assert.deepEqual(matchPages(pages, [pages[1800]])[1800], { left: 1801, right: 1 });
});

test('pages without any word are the same', () => {
  const empty = { words: [] };
  assert.deepEqual(matchPages([empty], [page('a'), empty]), [{ left: 0, right: 1 }, { left: 1, right: 2 }]);
});

test('areas left out do not decide which pages belong together', async () => {
  // a header alike on all pages but for a running number, and one line that differs
  const sheet = (text, n) => cmd('*p300x300Y') + `Day Month Year Time ${n}` + cmd('*p300x2400Y') + text + '\f';
  const a = await openJob(fromBytes(job(sheet('Alpha', 1), sheet('Beta', 2))));
  const b = await openJob(fromBytes(job(sheet('Alpha', 1), sheet('Extra', 2), sheet('Beta', 3))));
  const pairs = async (ignore) => {
    const sides = [];
    for (const j of [a, b]) sides.push(await Promise.all(j.pages().map((p) => pageSignature(j, p.number, { ignore }))));
    return matchPages(...sides).map((p) => [p.left, p.right]);
  };
  const header = [{ x: 0, y: 0, w: 1, h: 0.25 }];
  assert.deepEqual(await pairs([]), [[1, 1], [2, 2], [0, 3]]);
  assert.deepEqual(await pairs(header), [[1, 1], [0, 2], [2, 3]]);
  // the signatures kept do not hide the change of the areas
  assert.deepEqual(await pairs([]), [[1, 1], [2, 2], [0, 3]]);
});

test('ink in areas left out does not count', async () => {
  const box = (x, y) => cmd('*p', x, 'x', y, 'Y') + cmd('*c', 600, 'a', 600, 'b', 0, 'P');
  const j = await openJob(fromBytes(job(box(300, 300), box(1200, 3000), '\f', box(1200, 3000))));
  const ignore = [{ x: 0, y: 0, w: 1, h: 0.4 }];
  const [one, two] = [await pageSignature(j, 1), await pageSignature(j, 2)];
  assert.notDeepEqual(one, two);
  assert.deepEqual(await pageSignature(j, 1, { ignore }), await pageSignature(j, 2, { ignore }));
});

test('hiding the test print renews the signature of a page without text', async () => {
  const box = (x, y, w, h) => cmd('*p', x, 'x', y, 'Y') + cmd('*c', w, 'a', h, 'b', 0, 'P');
  const T = (x) => box(x, 300, 72, 16) + box(x + 28, 300, 16, 100);
  const E = (x) => box(x, 300, 16, 100) + box(x, 300, 72, 16) + box(x, 342, 72, 16) + box(x, 384, 72, 16);
  const S = (x) => box(x, 300, 72, 16) + box(x, 300, 16, 50) + box(x, 342, 72, 16) + box(x + 56, 350, 16, 50) + box(x, 384, 72, 16);
  const a = await openJob(fromBytes(job(T(300) + E(392) + S(484) + T(576), '\f\f')));
  const b = await openJob(fromBytes(job('\f')));
  const pairs = async () => matchPages([await pageSignature(a, 1), await pageSignature(a, 2)], [await pageSignature(b, 1)]).map((p) => [p.left, p.right]);
  assert.deepEqual(await pairs(), [[1, 0], [2, 1]]);
  a.setHideTestPrint(true);
  assert.deepEqual(await pairs(), [[1, 1], [2, 0]]);
});
