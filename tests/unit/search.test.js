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
  // no hit on or after page 3: −1 (library-api.md); the viewer starts again at the first hit
  assert.equal((await j.search('straße', { from: 3 })).first, -1);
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

test('overlapping occurrences of the same word are each a hit', () => {
  const starts = (text, query) => {
    const boxes = Array.from({ length: text.length }, (_, i) => [i, 0, i + 1, 1]);
    return searchPage(1, { text, runs: [{ text, start: 0, boxes }] }, queryWords(query)).map((h) => [h.start, h.end]);
  };
  assert.deepEqual(starts('BANANA', 'ana'), [[1, 4], [3, 6]]);
  assert.deepEqual(starts('111', '11'), [[0, 2], [1, 3]]);
  assert.deepEqual(starts('日日日日', '日日日'), [[0, 3], [1, 4]]);
  // "ß" is compared as "ss", but is one letter
  assert.deepEqual(starts('Straße', 's'), [[0, 1], [4, 5]]);
  assert.deepEqual(starts('Straße', 'strasse'), [[0, 6]]);
});

test('PCL XL text: symbol set and cmap fonts are searched, glyph-ID fonts are named', async () => {
  const { xlSession, fontHeader, gtSegment, trueTypeChar } = await import('../helpers/pxl-builder.js');
  const { assetFont } = await import('../helpers/pcl-builder.js');
  const { TrueTypeFont } = await import('../../src/lib/fonts/truetype.js');
  const ttf = assetFont('LiberationSans-Regular.ttf');
  const lib = TrueTypeFont.fromFile(ttf);
  const gid = (ch) => lib.glyphIndex(ch.charCodeAt(0));
  // 19U (629, Windows Latin 1): codes are characters; the GT segment has no cmap
  const LATIN = 'XL Latin        ';
  // unbound (56) with a cmap: codes 1…4 are the glyphs of "Word", found back through the cmap
  const CMAP = 'XL Cmap         ';
  // unbound without cmap: codes 1…3 are glyph IDs only
  const GLYPHS = 'XL Glyphs       ';
  const latinChars = [...'Helo'].map((ch) => ({ code: ch.charCodeAt(0), data: trueTypeChar(ttf, gid(ch)) }));
  const cmapChars = [...'Word'].map((ch, i) => ({ code: i + 1, data: trueTypeChar(ttf, gid(ch)) }));
  const glyphChars = [...'Xyz'].map((ch, i) => ({ code: i + 1, data: trueTypeChar(ttf, gid(ch)) }));
  const page = (w) => {
    w.beginPage({ size: 'eLetterPaper' });
    w.source('brush', 0).source('pen', null);
    for (const [font, y, text, chars] of [[LATIN, 600, 'Hello', 'Hello'], [CMAP, 1200, [1, 2, 3, 4], 'Word'], [GLYPHS, 1800, [1, 2, 3], 'Xyz']]) {
      w.attr('FontName', 'ubyte_array', font).attr('CharSize', 'uint16', 200).attr('SymbolSet', 'uint16', font === LATIN ? 629 : 56).op('SetFont');
      w.attr('Point', 'sint16_xy', [300, y]).op('SetCursor');
      // the cursor moves only by XSpacingData (XL20 p. 197): the advances at CharSize 200
      const xs = [...chars].map((ch) => Math.round((lib.advance(gid(ch)) * 200) / lib.unitsPerEm));
      w.attr('TextData', 'ubyte_array', text).attr('XSpacingData', 'sint16_array', xs).op('Text');
    }
    w.endPage();
  };
  const bytes = xlSession((w) => {
    w.font(LATIN, fontHeader({ scaling: 'truetype', symbolSet: 629, chars: 4, segments: [gtSegment(ttf)] }));
    w.chars(LATIN, latinChars);
    w.font(CMAP, fontHeader({ scaling: 'truetype', symbolSet: 56, chars: 4, segments: [gtSegment(ttf, ['cmap'])] }));
    w.chars(CMAP, cmapChars);
    w.font(GLYPHS, fontHeader({ scaling: 'truetype', symbolSet: 56, chars: 3, segments: [gtSegment(ttf)] }));
    w.chars(GLYPHS, glyphChars);
    page(w);
    page(w);
  });
  const j = await openJob(fromBytes(bytes, 'xl-text.pxl'));
  const text = (await j.pageText(1)).text;
  assert.ok(text.includes('Hello'), `page text ${JSON.stringify(text)}`);
  assert.ok(text.includes('Word'), `page text ${JSON.stringify(text)}`);
  const hello = await j.search('hello');
  assert.deepEqual(hello.hits.map((h) => h.page), [1, 2]);
  assert.deepEqual((await j.search('word')).hits.map((h) => h.page), [1, 2]);
  // the hit box covers the drawn word: five characters at CharSize 200 from x = 300
  const [x, , w] = hello.hits[0].bounds;
  assert.ok(Math.abs(x - 300) < 30 && w > 300 && w < 600, `bounds ${hello.hits[0].bounds}`);
  assert.deepEqual(hello.unsearchableFonts, ['XL Glyphs']);
  await j.close();
});
