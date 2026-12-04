/**
 * Search over page texts (FR-070): word part matching, case and accents ignored, occurrences in
 * page order with the first one from a given page, and fonts that cannot be searched.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { codePageTable } from '../../src/lib/codepages/index.js';
import { unicodeTable } from '../../src/lib/fonts/symbol-sets.js';
import { job, papyrusText } from '../helpers/pcl-builder.js';
import { queryWords, searchPage } from '../../src/lib/text/search.js';

const e1141 = codePageTable('ebcdic-1141');
const twoPages = job(
  papyrusText(1, 1024, ['Künstlerin und Künstler', 'Straße'], e1141, { name: 'BODY' }), '\f',
  papyrusText(2, 1024, ['Der KÜNSTLER malt', 'Die Strasse'], e1141, { name: 'BODY2' }), '\f',
);

test('a query matches every word containing it, ignoring case and accents', async () => {
  const j = await openJob(fromBytes(twoPages, 't.pcl'));
  const r = await j.search('kunstler');
  assert.deepEqual(r.hits.map((h) => h.page), [1, 1, 2]);
  const t1 = (await j.pageText(1)).text;
  assert.deepEqual(r.hits.filter((h) => h.page === 1).map((h) => t1.slice(h.start, h.end)), ['Künstler', 'Künstler']);
  assert.equal((await j.search('STRASSE')).hits.length, 2, 'ß matches ss');
  assert.equal((await j.search('ünst')).hits.length, 3, 'word parts with accents');
  assert.equal((await j.search('')).hits.length, 0);
  assert.equal((await j.search('xyz')).first, -1);
  await j.close();
});

test('hits carry the boxes of their characters', async () => {
  const j = await openJob(fromBytes(twoPages, 't.pcl'));
  const { hits } = await j.search('und');
  assert.equal(hits.length, 1);
  const [x, y, w, h] = hits[0].bounds;
  // three characters of 12 dots at 300 dpi = 72 device dots wide; after "Künstlerin" (10 × 24)
  // and a 40 dot gap, from x = 600 + logical page offset
  assert.equal(Math.round(w), 72);
  assert.ok(h > 0 && y > 0 && x > 600);
  await j.close();
});

test('stepping starts at the first occurrence on or after a page', async () => {
  const j = await openJob(fromBytes(twoPages, 't.pcl'));
  assert.equal((await j.search('künstler', { from: 2 })).first, 2);
  assert.equal((await j.search('künstler', { from: 1 })).first, 0);
  assert.equal((await j.search('straße', { from: 3 })).first, 0, 'wraps to the first hit');
  await j.close();
});

test('symbol fonts are named as not searchable', async () => {
  const bytes = job(
    papyrusText(1, 277, ['Text'], unicodeTable(277), { name: 'BODY' }),
    papyrusText(2, 18540, ['abc'], unicodeTable(277), { name: 'DINGS', y: 600 }), '\f',
  );
  const j = await openJob(fromBytes(bytes, 's.pcl'));
  const r = await j.search('text');
  assert.equal(r.hits.length, 1);
  assert.deepEqual(r.unsearchableFonts, ['DINGS']);
  await j.close();
});

test('a user override changes the decoded text', async () => {
  const j = await openJob(fromBytes(twoPages, 't.pcl'));
  assert.equal((await j.search('künstler')).hits.length, 3);
  j.setEncoding('BODY', 'windows-1252');
  assert.equal((await j.search('künstler')).hits.length, 1, 'only page 2 still reads as EBCDIC');
  const enc = await j.encodings();
  assert.equal(enc.find((c) => c.font === 'BODY').reason, 'user');
  j.setEncoding('BODY', null);
  assert.equal((await j.search('künstler')).hits.length, 3);
  await j.close();
});

test('searchPage merges overlapping occurrences of several query words', () => {
  const pt = { text: 'abcabc', runs: [{ font: 'F', text: 'abcabc', codes: [], boxes: Array.from({ length: 6 }, (_, i) => [i * 10, 0, i * 10 + 10, 10]), start: 0 }] };
  const hits = searchPage(1, pt, queryWords('abc bc'));
  assert.deepEqual(hits.map((h) => [h.start, h.end]), [[0, 3], [3, 6]]);
  assert.deepEqual(hits[0].bounds, [0, 0, 30, 10]);
});
