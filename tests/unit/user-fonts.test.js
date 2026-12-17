/**
 * User fonts (FR-042): assigning a font file to a requested printer font redraws its pages with it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { job, cmd, assetFont } from '../helpers/pcl-builder.js';

const data = job(cmd('(s', 1, 'p', 24, 'v', 4101, 'T'), cmd('*p', 0, 'x', 0, 'Y'), 'Times\f', 'Courier\f');

test('setUserFonts replaces the substitute and names the pages to redraw', async () => {
  const j = await openJob(fromBytes(data));
  const before = j.fonts().requested.find((r) => r.typeface === 4101);
  assert.equal(before.substitute.source, 'substitute');
  const marks1 = (await j.displayList(1)).marks.length;
  const res = await j.setUserFonts([{ typeface: 4101, bytes: assetFont('LiberationSans-Bold.ttf'), fileName: 'MyTimes.ttf' }]);
  // page 2 starts where the wider text of page 1 left the cursor
  assert.deepEqual(res.pagesInvalidated, [1, 2]);
  assert.equal(res.pagesChanged, false);
  assert.deepEqual(res.errors, []);
  const after = j.fonts().requested.find((r) => r.typeface === 4101);
  assert.deepEqual(after.substitute, { source: 'user', name: 'Liberation Sans Bold', fileName: 'MyTimes.ttf', target: { typeface: 4101, bold: false, italic: false } });
  assert.equal((await j.displayList(1)).marks.length, marks1);
  // removing it again redraws the same pages
  assert.deepEqual((await j.setUserFonts([])).pagesInvalidated, [1, 2]);
});

test('broken font files are reported', async () => {
  const j = await openJob(fromBytes(data));
  const res = await j.setUserFonts([{ typeface: 4101, bytes: new Uint8Array(10), fileName: 'broken.ttf' }]);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0].fileName, 'broken.ttf');
  assert.deepEqual(res.pagesInvalidated, []);
});

test('user fonts given to openJob are used from the start', async () => {
  const j = await openJob(fromBytes(data), { userFonts: [{ typeface: 4101, bytes: assetFont('LiberationSans-Regular.ttf'), fileName: 'x.ttf' }] });
  assert.equal(j.fonts().requested.find((r) => r.typeface === 4101).substitute.source, 'user');
});
