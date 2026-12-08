/**
 * Page sizes of `Esc&l#A` beyond the common ones (IG 7-4/7-5), custom sizes from Custom Paper
 * Width/Length (`Esc&f#I`, `Esc&f#J`), and symbol sets without a code page equivalent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { pageSize, createState } from '../../src/lib/pcl/state.js';
import { unicodeTable, symbolSetValue } from '../../src/lib/fonts/symbol-sets.js';
import { bytes, cmd, esc } from '../helpers/pcl-builder.js';

/** Dots per inch of the page dimensions in page info. */
const DPI = 600;

/**
 * Opens a one-page job.
 * @param {...(string|Uint8Array)} parts Commands and text.
 * @returns {Promise<object>} Job.
 */
const open = (...parts) => openJob(fromBytes(bytes(esc('E'), ...parts, '\f', esc('E')), 'p.pcl'));

/**
 * Diagnostic codes of a job, without font substitution notes.
 * @param {object} j Job.
 * @returns {string[]} Codes.
 */
const codes = (j) => j.diagnostics().filter((d) => d.code !== 'fontSubstituted').map((d) => d.code);

test('A6, ISO B5, Statement and the C6 envelope have their IG 7-4/7-5 dimensions', async () => {
  for (const [code, wIn, lIn] of [[24, 105 / 25.4, 148 / 25.4], [65, 176 / 25.4, 250 / 25.4], [15, 5.5, 8.5], [92, 114 / 25.4, 162 / 25.4]]) {
    const j = await open(cmd('&l', code, 'A'), 'x');
    const p = j.pages()[0];
    assert.deepEqual(codes(j), [], `page size ${code}`);
    assert.equal(p.pageSize, code);
    assert.ok(Math.abs(p.widthDots - wIn * DPI) <= 2, `width of ${code}: ${p.widthDots}`);
    assert.ok(Math.abs(p.heightDots - lIn * DPI) <= 2, `length of ${code}: ${p.heightDots}`);
    await j.close();
  }
});

test('the logical page of metric sizes is inset by 71 dots, of US sizes by 75 (IG 7-6)', () => {
  const k = 7200 / 300;
  assert.equal(pageSize(24).offset, 71 * k);
  assert.equal(pageSize(24).logicalWidth, (1240 - 142) * k);
  assert.equal(pageSize(15).offset, 75 * k);
  // the common sizes keep the values of the PCL 5 Comparison Guide
  assert.deepEqual([26, 2, 80, 90].map((c) => pageSize(c).logicalWidth / k), [2338, 2400, 1012, 1157]);
  const s = createState({ pageSize: 24, orientation: 1 });
  assert.equal(s.logX, 59 * k, 'landscape offset of a metric size');
});

test('a negative page size selects the same size (mounting position, IG 7-4)', async () => {
  const j = await open(cmd('&l', -81, 'A'), 'x');
  assert.deepEqual(codes(j), []);
  assert.equal(j.pages()[0].pageSize, 81);
  await j.close();
});

test('Custom (101) takes its size from Custom Paper Width and Length in decipoints', async () => {
  const j = await open(cmd('&f', 4 * 720, 'I'), cmd('&f', 7 * 720, 'J'), cmd('&l', 101, 'A'), 'x');
  assert.deepEqual(codes(j), []);
  const p = j.pages()[0];
  assert.equal(p.pageSize, 101);
  assert.equal(p.widthDots, 4 * DPI);
  assert.equal(p.heightDots, 7 * DPI);
  assert.equal(j.pageDetails(1).size.name, 'Custom');
  await j.close();
});

test('Custom without Custom Paper Width/Length keeps the current page', async () => {
  const j = await open(cmd('&l', 26, 'A'), cmd('&l', 101, 'A'), 'x');
  assert.deepEqual(codes(j), []);
  const p = j.pages()[0];
  assert.equal(p.widthDots, Math.round((2480 / 300) * DPI));
  await j.close();
});

test('an unknown page size is still reported and ignored', async () => {
  const j = await open(cmd('&l', 16, 'A'), 'x');
  assert.deepEqual(codes(j), ['unsupportedValue']);
  assert.equal(j.pages()[0].pageSize, 26);
  await j.close();
});

test('symbol sets without a code page come from PCLParaphernalia: Cyrillic, Legal, ISO German', () => {
  const t = (id) => unicodeTable(symbolSetValue(id));
  assert.equal(t('10N')[0xc0], 0x0420, 'ISO 8859-5: Р');
  assert.equal(t('9R')[0xc0], 0x0410, 'Windows 1251: А');
  assert.equal(t('1G')[0x5b], 0x00c4, 'ISO 21 German: Ä');
  assert.equal(t('7J')[0x27], 0x27, 'HP typographic quotes are kept as ASCII');
  for (const id of ['8M', '15U', '1U', '12N', '7H', '19L', '9T']) assert.ok(t(id), `${id} has a table`);
});

test('Windows 3.0 Latin 1 (9U) has only the single quotes at 0x80-0x9F; 19U has the euro', () => {
  const w30 = unicodeTable(symbolSetValue('9U'));
  const w31 = unicodeTable(symbolSetValue('19U'));
  assert.deepEqual([0x80, 0x91, 0x92, 0x93].map((c) => w30[c]), [0xffff, 0x2018, 0x2019, 0xffff]);
  assert.equal(w31[0x80], 0x20ac);
});

test('text in an ISO Cyrillic printer font is read through its symbol set', async () => {
  const j = await open(esc('(10N'), Uint8Array.of(0xbf, 0xe0, 0xd8, 0xd2, 0xd5, 0xe2));
  assert.deepEqual(codes(j), []);
  const text = (await j.pageText(1)).text;
  assert.match(text, /Привет/);
  await j.close();
});

test('a symbol set without a table is reported once and printed as Roman-8', async () => {
  const j = await open(esc('(3Q'), 'abc', esc('(3Q'), 'def');
  const d = j.diagnostics().filter((x) => x.code === 'unsupportedSymbolSet');
  assert.equal(d.length, 1);
  assert.equal(d[0].params.symbolSet, '3Q');
  assert.match((await j.pageText(1)).text, /abcdef/);
  await j.close();
});

test('Commercial-9 and Commercial-11 envelopes have the millimetre sizes of IG 7-5', async () => {
  for (const [code, w, l] of [[102, 98, 225], [103, 114, 264]]) {
    const j = await open(cmd('&l', code, 'A'), 'x');
    const p = j.pages()[0];
    assert.equal(p.widthDots, Math.floor((w / 25.4) * 300) * 2);
    assert.equal(p.heightDots, Math.floor((l / 25.4) * 300) * 2);
    assert.deepEqual([j.pageDetails(1).size.widthMm, j.pageDetails(1).size.heightMm], [w, l]);
    await j.close();
  }
});
