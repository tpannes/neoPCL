/**
 * PDF writer tests: structure of the file and image encoding.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writePdf, encodeImage } from '../../src/lib/export/pdf-writer.js';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { job, cmd } from '../helpers/pcl-builder.js';

const latin = (b) => String.fromCharCode(...b);

test('black-and-white page becomes a 1-bit image, gray a RGB image', () => {
  const px = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
  assert.equal(encodeImage({ width: 2, height: 1, pixels: px }).bits, 1);
  const gray = new Uint8ClampedArray([128, 128, 128, 255]);
  assert.equal(encodeImage({ width: 1, height: 1, pixels: gray }).bits, 8);
});

test('PDF structure and xref offsets', async () => {
  const page = { width: 2, height: 2, pixels: new Uint8ClampedArray(16).fill(255), widthPt: 595.276, heightPt: 841.89 };
  const pdf = await writePdf([page, page]);
  const text = latin(pdf);
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.match(text, /\/Count 2/);
  const startxref = Number(/startxref\n(\d+)/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), 'xref');
  // every xref entry points at "<id> 0 obj"
  const entries = text.slice(startxref).split('\n').slice(3).filter((l) => / n $/.test(l));
  entries.forEach((l, i) => {
    const off = Number(l.slice(0, 10));
    assert.ok(text.startsWith(`${i + 1} 0 obj`, off), `object ${i + 1}`);
  });
});

test('Job.exportPdf', async () => {
  const j = await openJob(fromBytes(job(cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 300, 'a', 300, 'b', 0, 'P'), '\f')));
  const pdf = await j.exportPdf([1], { dpi: 300 }); // at half the device resolution the rectangle edges stay sharp
  const text = latin(pdf);
  assert.match(text, /\/MediaBox \[0 0 595\.2 841\.68\]/);
  assert.match(text, /\/BitsPerComponent 1/);
});

test('Job.blankPages names the pages that print nothing (back sides of duplex sheets)', async () => {
  // page 2 is empty, page 3 has only a white fill, page 4 a single dot
  const data = job('A', '\f', '\f', cmd('*c', 300, 'a', 300, 'b', 1, 'P'), '\f', cmd('*c', 1, 'a', 1, 'b', 0, 'P'), '\f', 'B');
  const j = await openJob(fromBytes(data));
  try {
    const pages = j.pages().map((p) => p.number);
    assert.equal(pages.length, 5);
    assert.deepEqual(await j.blankPages(pages), [2, 3]);
    assert.deepEqual(await j.blankPages([5, 3]), [3]);
  } finally {
    await j.close();
  }
});
