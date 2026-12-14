/**
 * PCL XL clip copies (SetPathToClip), media source and duplex inherited by BeginPage, the data
 * block of CRD commands in the inspector, and the usage guidelines of adaptive compression.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { xlSession } from '../helpers/pxl-builder.js';
import { bytes, cmd, esc, withData } from '../helpers/pcl-builder.js';

/**
 * Color of one device pixel at 600 dpi.
 * @param {object} j Job.
 * @param {number} x X.
 * @param {number} y Y.
 * @returns {Promise<number[]>} RGBA.
 */
async function pixel(j, x, y) {
  return [...(await j.renderPage(1, { dpi: 600, region: { x, y, width: 1, height: 1 } })).pixels];
}

const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];

test('SetPathToClip followed by SetClipReplace keeps the clip area (XL20 pp. 114, 118)', async () => {
  for (const copy of [false, true]) {
    const data = xlSession((w) => {
      w.beginPage({ size: 'eLetterPaper' });
      w.source('brush', 0).source('pen', null);
      w.attr('BoundingBox', 'uint16_box', [500, 500, 600, 600]).op('RectanglePath');
      w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace');
      if (copy) w.op('SetPathToClip').attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace');
      w.rect([1000, 1000, 1100, 1100]);
      w.rect([520, 520, 580, 580]);
      w.endPage();
    });
    const j = await openJob(fromBytes(data));
    assert.deepEqual(await pixel(j, 1050, 1050), WHITE, `outside the clip, copy ${copy}`);
    assert.deepEqual(await pixel(j, 550, 550), BLACK, `inside the clip, copy ${copy}`);
    await j.close();
  }
});

test('the copied clip path also keeps its area with SetClipIntersect and after PushGS', async () => {
  for (const variant of ['intersect', 'push']) {
    const data = xlSession((w) => {
      w.beginPage({ size: 'eLetterPaper' });
      w.source('brush', 0).source('pen', null);
      w.attr('BoundingBox', 'uint16_box', [500, 500, 600, 600]).op('RectanglePath');
      w.attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipReplace');
      w.op('SetPathToClip');
      if (variant === 'push') w.op('PushGS');
      w.attr('ClipRegion', 'ubyte', 'eInterior').op(variant === 'push' ? 'SetClipReplace' : 'SetClipIntersect');
      w.rect([1000, 1000, 1100, 1100]);
      w.rect([520, 520, 580, 580]);
      w.endPage();
    });
    const j = await openJob(fromBytes(data));
    assert.deepEqual(await pixel(j, 1050, 1050), WHITE, variant);
    assert.deepEqual(await pixel(j, 550, 550), BLACK, variant);
    await j.close();
  }
});

test('a BeginPage without MediaSource and duplex attributes keeps those of the last page (XL20 pp. 48-49)', async () => {
  const data = xlSession((w) => {
    w.beginPage({ size: 'eLetterPaper', source: 'eLowerCassette', duplex: 'eDuplexVerticalBinding' });
    w.endPage();
    w.op('BeginPage');
    w.endPage();
    w.beginPage({ size: 'eLetterPaper' });
    w.endPage();
  });
  const j = await openJob(fromBytes(data));
  const [p1, p2, p3] = [1, 2, 3].map((n) => j.pageDetails(n));
  assert.equal(p1.paperSourceName, 'eLowerCassette');
  assert.equal(p2.paperSourceName, 'eLowerCassette');
  assert.equal(p2.size.name, p1.size.name);
  assert.equal(p1.duplex, p2.duplex);
  assert.notEqual(p2.duplex, 'simplex');
  assert.equal(p3.duplex, 'simplex', 'SimplexPageMode ends duplex');
  assert.equal(p3.paperSourceName, 'eLowerCassette', 'the source stays until a page sets another');
  await j.close();
});

test('the inspector shows the CRD data block for signed and cut-off lengths (IG 15-2)', async () => {
  const crd = Uint8Array.of(2, 1, 1, 0x2c, 1, 0x2c, 0, 2);
  for (const [v, cut, offset] of [[8, false, 18], [-8, false, 19], [9, true, 18]]) {
    const b = bytes(esc('E'), cmd('*c', 10, 'a', 10, 'b', 0, 'P'), cmd('*g', v, 'W'), crd, cut ? '' : ['\f', esc('E')]);
    const j = await openJob(fromBytes(b, 'crd.pcl'));
    const list = await j.commands(0, 50);
    const row = (list.rows ?? list).find((r) => r.key === '*gW');
    const d = await j.commandDetail(row.row);
    assert.deepEqual(d.dataBlock, { offset, length: 8 }, `Esc*g${v}W`);
    const fields = Object.fromEntries(d.fields.map((f) => [f.name, f.value]));
    assert.equal(fields.Format, '2');
    assert.equal(fields['Declared length'], cut ? '9' : undefined);
    await j.close();
  }
});

/** Adaptive rows: one black row, and the seed row repeated once. */
const BLACK_ROW = [0, 0, 1, 0xff];
const REPEAT_ROW = [5, 0, 1];

/**
 * Adaptive raster job: an image of some blocks, then a rectangle at the cursor.
 * @param {number[][]} blocks Data of the blocks.
 * @returns {Promise<{rows: number[], y: number}>} Row bytes of the image and the rectangle's Y.
 */
async function adaptive(...blocks) {
  const b = bytes(
    esc('E'), cmd('*t', 300, 'R'), cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*b', 5, 'M'), cmd('*r', 1, 'A'),
    ...blocks.map((b) => withData('*b', 'W', Uint8Array.from(b))), esc('*rC'), cmd('*c', 30, 'a', 30, 'b', 0, 'P'), '\f', esc('E'),
  );
  const j = await openJob(fromBytes(b, 'm5.pcl'));
  const marks = (await j.displayList(1)).marks;
  const r = marks.find((m) => m.t === 'raster');
  const out = { rows: Array.from({ length: r.height }, (_, i) => r.data[i * r.stride]), y: marks.find((m) => m.t === 'rect').y };
  await j.close();
  return out;
}

test('an adaptive block shorter than three bytes still moves the cursor by one row (IG 13-18)', async () => {
  const control = await adaptive(BLACK_ROW, BLACK_ROW);
  for (const mid of [[], [0, 0]]) {
    const r = await adaptive(BLACK_ROW, mid, BLACK_ROW);
    assert.equal(r.y, control.y + 2, `block of ${mid.length} bytes: one 300 dpi row = 2 dots`);
    assert.deepEqual(r.rows, [0xff, 0, 0xff]);
  }
});

test('a repeat count of 0 and an unknown row command zero the seed row (IG 13-18)', async () => {
  const control = await adaptive([...BLACK_ROW, ...REPEAT_ROW]);
  assert.deepEqual(control.rows, [0xff, 0xff]);
  for (const mid of [[5, 0, 0], [4, 0, 0]]) {
    const r = await adaptive([...BLACK_ROW, ...mid, ...REPEAT_ROW]);
    assert.deepEqual(r.rows, [0xff, 0], `row ${mid}`);
    assert.equal(r.y, control.y, 'the cursor does not move');
  }
  // the rest of the block is skipped
  const r = await adaptive([...BLACK_ROW, 6, 0, 0, ...REPEAT_ROW], REPEAT_ROW);
  assert.deepEqual(r.rows, [0xff, 0]);
  assert.equal(r.y, control.y);
});
