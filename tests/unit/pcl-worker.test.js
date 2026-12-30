/**
 * The PCL worker run in Node with a stand-in for the worker scope: opening, closing while a job is
 * being indexed, files that cannot be read to the end, fonts added while indexing, and the
 * comparison requests.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { job, cmd, assetFont } from '../helpers/pcl-builder.js';

/** @type {object[]} Messages of the worker, in order. */
const sent = [];
/** @type {Set<() => void>} Called after every message. */
const waiting = new Set();
let receive = null;
let nextId = 1;
globalThis.self = {
  addEventListener: (_type, handler) => {
    receive = handler;
  },
  postMessage: (message) => {
    sent.push(message);
    for (const check of [...waiting]) check();
  },
};
await import('../../src/viewer/worker/pcl-worker.js');

/**
 * Waits for a message of the worker.
 * @param {(m: object) => boolean} test True for the message.
 * @returns {Promise<object>} The first such message, also one already sent.
 */
function message(test) {
  return new Promise((resolve) => {
    const check = () => {
      const m = sent.find(test);
      if (!m) return;
      waiting.delete(check);
      resolve(m);
    };
    waiting.add(check);
    check();
  });
}

/**
 * Sends a request.
 * @param {string} method Method.
 * @param {...any} args Arguments.
 * @returns {Promise<any>} The result; rejects with the error's message.
 */
async function call(method, ...args) {
  const id = nextId++;
  receive({ data: { id, method, args, priority: 'normal' } });
  const m = await message((x) => x.id === id);
  if (!m.ok) throw new Error(m.error.message);
  return m.result;
}

/**
 * Opens a job and waits until it is ready.
 * @param {...any} parts Parts of the job.
 * @returns {Promise<number>} Job id.
 */
async function open(...parts) {
  const { jobId } = await call('open', new Blob([job(...parts)]), 'a.pcl', {});
  await message((m) => m.event === 'ready' && m.jobId === jobId);
  return jobId;
}

/**
 * A file read in slices that can be held back or fail.
 * @param {Uint8Array} bytes Content.
 * @param {(from: number) => Promise<void>} before Called before a slice is read.
 * @returns {object} Blob stand-in.
 */
function slowFile(bytes, before) {
  return {
    size: bytes.length,
    slice: (from, to) => ({
      arrayBuffer: async () => {
        await before(from);
        return bytes.slice(from, to).buffer;
      },
    }),
  };
}

/** A job read in two slices: one page, then a raster row with more data than a slice holds. */
const LONG = job('First\f', ...Array.from({ length: 160 }, () => cmd('*b', 32767, 'W') + '\0'.repeat(32767)), 'Second\f');

test('a job closed while it is being indexed sends nothing more', async () => {
  let go = null;
  const held = new Promise((resolve) => {
    go = resolve;
  });
  let reads = 0;
  const file = slowFile(LONG, async (from) => {
    if (from === 0) return;
    reads++;
    await held;
  });
  const { jobId } = await call('open', file, 'long.pcl', {});
  while (!reads) await new Promise((resolve) => setTimeout(resolve, 1));
  await call('job.close', jobId);
  const before = sent.length;
  go();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(reads, 1);
  assert.deepEqual(sent.slice(before), []);
  await assert.rejects(call('job.pages', jobId), /not open/);
});

test('a file that cannot be read to the end is ready with the pages found and an error', async () => {
  const file = slowFile(LONG, async (from) => {
    if (from > 0) throw new Error('file changed');
  });
  const { jobId } = await call('open', file, 'long.pcl', {});
  const ready = await message((m) => m.event === 'ready' && m.jobId === jobId);
  assert.equal(ready.summary.state, 'ready');
  assert.equal((await call('job.pages', jobId)).length, 1);
  const errors = await call('job.diagnostics', jobId, { severity: ['error'] });
  assert.deepEqual(errors.map((d) => d.code), ['truncated']);
  assert.match(errors[0].message, /file changed/);
  // before the job is there, the request itself fails
  await assert.rejects(call('open', slowFile(LONG, async () => { throw new Error('no access'); }), 'b.pcl', {}), /no access/);
});

test('a font added before the part of the job that uses it is read moves the page breaks', async () => {
  // the text is in the second slice; in the narrow letters of the font it takes fewer lines
  const text = cmd('&s', 0, 'C') + cmd('(s', 1, 'p', 12, 'v', 4101, 'T') + 'W'.repeat(4000);
  const bytes = job('First\f', ...Array.from({ length: 160 }, () => cmd('*b', 32767, 'W') + '\0'.repeat(32767)), cmd('*r', '', 'C'), cmd('*p', 0, 'x', 0, 'Y'), text);
  const fonts = [{ typeface: 4101, bytes: assetFont('LiberationMono-Regular.ttf'), fileName: 'narrow.ttf' }];
  const pages = async (options, meanwhile) => {
    let go = null;
    const held = new Promise((resolve) => {
      go = resolve;
    });
    const { jobId } = await call('open', slowFile(bytes, (from) => (from ? held : Promise.resolve())), 'a.pcl', options);
    await meanwhile?.(jobId);
    go();
    await message((m) => m.event === 'ready' && m.jobId === jobId);
    return (await call('job.pages', jobId)).length;
  };
  const without = await pages({});
  const from = await pages({ userFonts: fonts });
  assert.ok(from < without, `${from} and ${without}`);
  assert.equal(await pages({}, (id) => call('job.setUserFonts', id, fonts)), from);
  assert.equal(await pages({ userFonts: fonts }, (id) => call('job.setUserFonts', id, [])), without);
});

test('requests made while a job is opened see it before or after its last step, never between', async () => {
  const id = nextId++;
  receive({ data: { id, method: 'open', args: [new Blob([job('One\f', 'Two\f')]), 'a.pcl', {}] } });
  const { jobId } = (await message((m) => m.id === id)).result;
  const states = await Promise.all(Array.from({ length: 20 }, () => call('job.summary', jobId).then((s) => [s.state, s.pageCount])));
  await message((m) => m.event === 'ready' && m.jobId === jobId);
  const ready = sent.findIndex((m) => m.event === 'ready' && m.jobId === jobId);
  for (const [state] of states) assert.ok(state === 'indexing' || state === 'ready');
  for (const m of sent.filter((x, i) => i > ready && x.result?.state)) assert.equal(m.result.state, 'ready');
  assert.deepEqual((await call('job.summary', jobId)).pageCount, 2);
});

test('matching the pages leaves areas out', async () => {
  const sheet = (text, n) => cmd('*p300x300Y') + `Day Month Year Time ${n}` + cmd('*p300x2400Y') + text + '\f';
  const a = await open(sheet('Alpha', 1), sheet('Beta', 2));
  const b = await open(sheet('Alpha', 1), sheet('Extra', 2), sheet('Beta', 3));
  const ignore = [{ x: 0, y: 0, w: 1, h: 0.25 }];
  await call('compare.readPage', a, 1, { ignore });
  assert.deepEqual(await call('compare.match', a, b, { ignore }), [{ left: 1, right: 1 }, { left: 0, right: 2 }, { left: 2, right: 3 }]);
  assert.deepEqual(await call('compare.match', a, b), [{ left: 1, right: 1 }, { left: 2, right: 2 }, { left: 0, right: 3 }]);
  const drawn = await call('compare.pages', a, 1, b, 1, { dpi: 50, images: 'sides' });
  assert.ok(drawn.left.pixels.length && drawn.right.pixels.length && !drawn.overlay);
  const overlay = await call('compare.pages', a, 1, b, 1, { dpi: 50, images: 'overlay' });
  assert.ok(overlay.overlay.pixels.length && !overlay.left);
});

test('an export under way ends when it is cancelled, and the worker goes on', async () => {
  const jobId = await open('Page\f'.repeat(200));
  for (const [method, ...args] of [['job.exportPdf', { dpi: 50 }], ['job.blankPages']]) {
    const id = nextId++;
    receive({ data: { id, method, args: [jobId, Array.from({ length: 200 }, (_, i) => i + 1), ...args], priority: 'normal' } });
    const next = call('job.summary', jobId);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(sent.some((m) => m.id === id), false, 'still running');
    assert.equal(await call('cancel', id), true);
    const answer = await message((m) => m.id === id);
    assert.deepEqual([answer.ok, answer.error?.name], [false, 'AbortError']);
    assert.equal((await next).pageCount, 200);
    assert.equal(await call('cancel', id), false);
  }
  assert.deepEqual(await call('job.blankPages', jobId, [1, 2]), []);
});
