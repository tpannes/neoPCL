/**
 * Tests of the inspector for PCL XL (FR-050–FR-053; contracts "commandDetail", "hitTest",
 * "rasterImage"): links between related operators, previews of glyphs, images and raster
 * patterns, and tracing between the page and the operators, also for marks drawn by an executed
 * stream.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { FLAG } from '../../src/lib/pcl/command-index.js';
import * as fonts from '../fixtures/synthetic/pclxl-fonts.fixture.js';
import * as streams from '../fixtures/synthetic/pclxl-streams.fixture.js';
import * as images from '../fixtures/synthetic/pclxl-images.fixture.js';

/**
 * Rows of a job by operator name.
 * @param {object} job Job.
 * @param {string} name Operator name.
 * @returns {Promise<number[]>} Rows.
 */
async function rowsOf(job, name) {
  const out = [];
  for (let r = 0; r < job.ix.commands.length; r++) if ((await job.commandDetail(r)).view.name === name) out.push(r);
  return out;
}

/**
 * The row a link with a label points to.
 * @param {object} d Command detail.
 * @param {string} label Link label.
 * @returns {number|undefined} Row.
 */
const linkTo = (d, label) => d.links.find((l) => l.label === label)?.row;

test('font links: SetFont → font header, header → characters, BeginChar → header', async () => {
  const job = await openJob(fromBytes(fonts.bytes, 'fonts.pxl'));
  const headers = await rowsOf(job, 'BeginFontHeader');
  const setFont = await rowsOf(job, 'SetFont');
  const readChar = await rowsOf(job, 'ReadChar');
  const beginChar = await rowsOf(job, 'BeginChar');
  assert.equal(linkTo(await job.commandDetail(setFont[0]), 'Font header'), headers[0]);
  assert.equal(linkTo(await job.commandDetail(setFont[1]), 'Font header'), headers[1]);
  assert.equal(linkTo(await job.commandDetail(headers[0]), 'Characters'), readChar[0]);
  assert.equal(linkTo(await job.commandDetail(headers[1]), 'Characters'), readChar[2]);
  assert.equal(linkTo(await job.commandDetail(beginChar[1]), 'Font header'), headers[1]);
  const preview = (await job.commandDetail(readChar[2])).preview;
  assert.equal(preview?.kind, 'glyph');
  await job.close();
});

test('stream links and tracing of marks drawn by an executed stream', async () => {
  const job = await openJob(fromBytes(streams.bytes, 'streams.pxl'));
  const begins = await rowsOf(job, 'BeginStream');
  const exec = await rowsOf(job, 'ExecStream');
  const c = job.ix.commands;
  // the first top-level ExecStream (outside stream definitions) runs Nest, the second Split
  const top = exec.filter((r) => !(c.flags[r] & FLAG.inStream));
  assert.equal(linkTo(await job.commandDetail(top[0]), 'Stream definition'), begins[1]);
  assert.equal(linkTo(await job.commandDetail(top[1]), 'Stream definition'), begins[2]);
  // a click on the rectangle of Box (run by Nest) finds the Rectangle in Box and the call
  const hit = await job.hitTest(1, 200, 200);
  assert.ok(c.flags[hit.commandRow] & FLAG.inStream);
  assert.equal((await job.commandDetail(hit.commandRow)).view.name, 'Rectangle');
  assert.equal(hit.macroCallRow, top[0]);
  // the Rectangle inside the stream definition is shown on the page the stream runs on
  const res = await job.marksOf(hit.commandRow);
  assert.equal(res.page, 1);
  assert.equal(res.bounds.length, 1);
  const detail = await job.commandDetail(hit.commandRow);
  assert.equal(detail.drawsOn, 1);
  await job.close();
});

test('image rows: links, preview of the whole image, marksOf from every row', async () => {
  const job = await openJob(fromBytes(images.bytes, 'images.pxl'));
  const begin = await rowsOf(job, 'BeginImage');
  const read = await rowsOf(job, 'ReadImage');
  const end = await rowsOf(job, 'EndImage');
  assert.equal(linkTo(await job.commandDetail(read[0]), 'BeginImage'), begin[0]);
  assert.equal(linkTo(await job.commandDetail(begin[0]), 'ReadImage'), read[0]);
  for (const r of [begin[0], read[0], end[0], read[0] + 1]) {
    const img = await job.rasterImage(r);
    assert.ok(img && img.width > 0, `image of row ${r}`);
    const m = await job.marksOf(r);
    assert.equal(m.page, 1, `page of row ${r}`);
    assert.equal(m.bounds.length, 1, `marks of row ${r}`);
  }
  const d = await job.commandDetail(read[0]);
  assert.equal(d.preview?.kind, 'raster');
  await job.close();
});

test('raster pattern rows have a pattern preview', async () => {
  const job = await openJob(fromBytes(images.bytes, 'images.pxl'));
  const begin = await rowsOf(job, 'BeginRastPattern');
  const read = await rowsOf(job, 'ReadRastPattern');
  const d = await job.commandDetail(read[0]);
  assert.equal(d.preview?.kind, 'pattern');
  assert.equal(d.preview.width, 8);
  assert.equal((await job.commandDetail(begin[0])).preview?.kind, 'pattern');
  // SetBrushSource with PatternSelectID links to the pattern
  const brush = await rowsOf(job, 'SetBrushSource');
  let linked = false;
  for (const r of brush) if (linkTo(await job.commandDetail(r), 'Raster pattern') === begin[0]) linked = true;
  assert.ok(linked);
  await job.close();
});

test('a rotated image is hit inside its quad only', async () => {
  const job = await openJob(fromBytes(images.bytes, 'images.pxl'));
  const { marks } = await job.displayList(1);
  const m = marks.find((x) => x.t === 'image');
  assert.ok(m, 'the 30° image is an image mark');
  const [x0, y0, x1, y1] = m.bounds;
  const inside = await job.hitTest(1, (x0 + x1) / 2, (y0 + y1) / 2);
  assert.equal(inside?.commandRow, m.row);
  // a corner of the bounding box lies outside the turned square
  const corner = await job.hitTest(1, x0 + 3, y0 + 3);
  assert.notEqual(corner?.commandRow, m.row);
  await job.close();
});
