/**
 * Tests of PCL XL user-defined streams (XL20 §5.11; research X12): the operators of a stream
 * definition get rows flagged `inStream`, marks drawn by ExecStream point to the operator inside
 * the stream and to the call, and recursion and undefined streams are reported when drawing.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { FLAG } from '../../src/lib/pcl/command-index.js';
import { bytes } from '../fixtures/synthetic/pclxl-streams.fixture.js';

test('stream contents have rows of their own, in offset order', async () => {
  const job = await openJob(fromBytes(bytes, 'streams.pxl'));
  const c = job.ix.commands;
  const inner = [];
  for (let r = 0; r < c.length; r++) {
    if (r > 0) assert.ok(c.offset[r] >= c.offset[r - 1] + c.size[r - 1], `row ${r} overlaps row ${r - 1}`);
    if (c.flags[r] & FLAG.inStream) inner.push((await job.commandDetail(r)).view.name);
  }
  assert.ok(inner.includes('Rectangle'));
  assert.ok(inner.includes('ExecStream'));
  assert.ok(!inner.includes('EndStream'));
  await job.close();
});

test('marks of a stream point to the operator inside it and to the ExecStream', async () => {
  const job = await openJob(fromBytes(bytes, 'streams.pxl'));
  const c = job.ix.commands;
  const { marks } = await job.displayList(1);
  assert.equal(marks.length, 3);
  for (const m of marks) {
    assert.ok(c.flags[m.row] & FLAG.inStream, `row ${m.row} is inside a stream`);
    assert.equal((await job.commandDetail(m.row)).view.name, 'Rectangle');
    assert.equal((await job.commandDetail(m.callRow)).view.name, 'ExecStream');
  }
  // the nested Box is traced to the outer call (Nest)
  assert.equal(marks[0].callRow, marks[1].callRow);
  await job.close();
});

test('recursion and removed streams are reported when the page is drawn', async () => {
  const job = await openJob(fromBytes(bytes, 'streams.pxl'));
  await job.displayList(2);
  await job.displayList(2);
  const rec = job.diagnostics({ code: 'streamRecursion' });
  assert.equal(rec.length, 1);
  assert.equal(rec[0].count, 1, 'reported once even if the page is drawn again');
  assert.equal(rec[0].page, 2);
  assert.ok(job.diagnostics({ code: 'xlAttribute' }).some((d) => /StreamUndefined: Box/.test(d.message)));
  await job.close();
});

test('each stream definition is a block of its own in the outline', async () => {
  const job = await openJob(fromBytes(bytes, 'streams.pxl'));
  const defs = job.outline().filter((s) => s.type === 'xlstreamdef');
  assert.equal(defs.length, 4);
  assert.deepEqual(defs.map((s) => s.count), [1, 1, 2, 1], 'ReadStream blocks per definition');
  assert.ok(!job.outline().some((s) => s.type === 'page' && s.first < defs[3].last), 'no page inside the session setup');
  await job.close();
});
