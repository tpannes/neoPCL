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
