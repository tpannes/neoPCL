/**
 * Text comparison of two jobs: changed words with their boxes, areas left out, the text basis
 * (a moved line is no change), the page settings and the facts of the jobs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes, comparePages, compareTexts, diffImages, diffWords, compareJobs } from '../../src/lib/index.js';
import { job, cmd } from '../helpers/pcl-builder.js';
import { xlSession } from '../helpers/pxl-builder.js';

/**
 * Words for diffWords without boxes that matter.
 * @param {string} s Words separated by spaces.
 * @returns {{text: string, box: number[]}[]} Words.
 */
const words = (s) => s.split(' ').filter(Boolean).map((text, i) => ({ text, box: [i, 0, i + 1, 1] }));

test('diffWords finds replaced, removed and added words in reading order', () => {
  const changes = diffWords(words('Total 100.00 EUR due now'), words('Total 180.00 EUR due'));
  assert.deepEqual(changes.map((c) => [c.removed.map((w) => w.text), c.added.map((w) => w.text)]), [[['100.00'], ['180.00']], [['now'], []]]);
  assert.deepEqual(diffWords(words('a b c'), words('a b c')), []);
  assert.deepEqual(diffWords(words(''), words('x y')).map((c) => c.added.length), [2]);
});

test('comparePages lists the changed words and leaves areas out', async () => {
  const a = await openJob(fromBytes(job('Total 100.00 EUR')));
  const b = await openJob(fromBytes(job('Total 180.00 EUR')));
  const r = await comparePages({ job: a, page: 1 }, { job: b, page: 1 }, { details: true });
  assert.ok(r.changed > 0);
  assert.deepEqual(r.text.map((c) => [c.removed, c.added]), [['100.00', '180.00']]);
  assert.deepEqual(r.facts, []);
  const box = r.text[0].left;
  assert.ok(box.x > 0 && box.w > 0 && box.y > 0 && box.h > 0);
  // the area around the number is left out: no pixel and no word differs any more
  const ignore = [{ x: box.x - 0.01, y: box.y - 0.01, w: box.w + 0.02, h: box.h + 0.02 }];
  const q = await comparePages({ job: a, page: 1 }, { job: b, page: 1 }, { details: true, ignore });
  assert.equal(q.changed, 0);
  assert.deepEqual(q.text, []);
});

test('the text basis does not count a line moved down', async () => {
  const a = await openJob(fromBytes(job('Same words here')));
  const b = await openJob(fromBytes(job(cmd('&a+120V'), 'Same words here')));
  const pixels = await comparePages({ job: a, page: 1 }, { job: b, page: 1 });
  assert.ok(pixels.changed > 0);
  const text = await comparePages({ job: a, page: 1 }, { job: b, page: 1 }, { basis: 'text' });
  assert.equal(text.changed, 0);
  assert.deepEqual(text.text, []);
});

test('diffImages leaves out the pixels of an area', () => {
  const white = { width: 10, height: 10, pixels: new Uint8ClampedArray(400).fill(255) };
  const dot = { width: 10, height: 10, pixels: new Uint8ClampedArray(400).fill(255) };
  dot.pixels.fill(0, (5 * 10 + 5) * 4, (5 * 10 + 5) * 4 + 3);
  assert.equal(diffImages(white, dot).changed, 1);
  assert.equal(diffImages(white, dot, { ignore: [{ x: 0.4, y: 0.4, w: 0.2, h: 0.2 }] }).changed, 0);
});

test('page settings and job facts are compared', async () => {
  const a = await openJob(fromBytes(job('One', '\f', 'Two')));
  const b = await openJob(fromBytes(job(cmd('&l1O'), 'One', '\f', 'Two', '\f', 'Three')));
  const r = await comparePages({ job: a, page: 1 }, { job: b, page: 1 }, { basis: 'text' });
  assert.deepEqual(r.facts.map((f) => [f.key, f.left, f.right]), [['orientation', 'portrait', 'landscape']]);
  assert.equal(r.changed, 1);
  const facts = Object.fromEntries(compareJobs(a, b).map((f) => [f.key, f]));
  assert.equal(facts.pages.same, false);
  assert.deepEqual([facts.pages.left, facts.pages.right], [2, 3]);
  assert.equal(facts.macros.same, true);
});

test('changed words are marked line by line on landscape pages too', async () => {
  const open = (...parts) => openJob(fromBytes(job(cmd('&l1O'), ...parts)));
  const compare = async (a, b) => (await comparePages({ job: a, page: 1 }, { job: b, page: 1 }, { basis: 'text' })).text;
  // two words of one line
  const one = await compare(await open('Alpha Beta'), await open('One Two'));
  assert.deepEqual(one.map((c) => [c.removed, c.leftLines.length, c.rightLines.length]), [['Alpha Beta', 1, 1]]);
  // two lines that start at the same place
  const two = await compare(await open('Alpha\r\nBeta'), await open('One\r\nTwo'));
  assert.deepEqual(two.map((c) => [c.removed, c.leftLines.length, c.rightLines.length]), [['Alpha Beta', 2, 2]]);
});

test('a change of very many words is compared', () => {
  const text = 'a '.repeat(150000);
  const boxes = Array(text.length).fill([0, 0, 1, 1]);
  const diffs = compareTexts({ text, runs: [{ text, start: 0, boxes }] }, null, { frame: { w: 100, h: 100 } });
  assert.equal(diffs[0].removed.length, text.length - 1);
});

test('PCL XL pages differ by paper size below a millimetre, media type and output bin', async () => {
  const open = (width, type, bin) => openJob(fromBytes(xlSession((w) => {
    w.attr('Orientation', 'ubyte', 'ePortraitOrientation')
      .attr('CustomMediaSize', 'real32_xy', [width, 120])
      .attr('CustomMediaSizeUnits', 'ubyte', 'eMillimeter')
      .attr('MediaType', 'ubyte_array', type);
    if (bin) w.attr('MediaDestination', 'ubyte', bin);
    w.op('BeginPage').source('pen', null).source('brush', 0).rect([500, 500, 550, 550]).endPage();
  })));
  const facts = async (...other) => {
    const r = await comparePages({ job: await open(100, 'Letterhead'), page: 1 }, { job: await open(...other), page: 1 }, { basis: 'text' });
    return r.facts.map((f) => `${f.key}: ${f.left} > ${f.right}`);
  };
  assert.deepEqual(await facts(100, 'Letterhead'), []);
  assert.deepEqual(await facts(100, 'Letterhead', 'eDefaultDestination'), []);
  assert.deepEqual(await facts(100.4, 'Letterhead'), ['paper: Custom (100.0 × 120.0 mm) > Custom (100.4 × 120.0 mm)']);
  assert.deepEqual(await facts(101, 'Letterhead'), ['paper: Custom (100 × 120 mm) > Custom (101 × 120 mm)']);
  assert.deepEqual(await facts(100, 'Transparency'), ['mediaType: Letterhead > Transparency']);
  assert.deepEqual(await facts(100, 'Letterhead', 'eFaceUpBin'), ['mediaDestination: null > eFaceUpBin']);
});

test('comparing all pages does not list all pages and sheets for each', async () => {
  const j = await openJob(fromBytes(job(cmd('&l1S'), 'A\f'.repeat(40))));
  let lists = 0;
  for (const name of ['pages', 'sheets']) {
    const list = j[name].bind(j);
    j[name] = () => {
      lists++;
      return list();
    };
  }
  for (let page = 1; page <= 40; page++) assert.equal((await comparePages({ job: j, page }, { job: j, page }, { basis: 'text' })).changed, 0);
  assert.ok(lists <= 1, `${lists} lists`);
  assert.deepEqual([j.pageDetails(3).sheet, j.pageDetails(3).side, j.pageDetails(4).sheet, j.pageDetails(4).side], [2, 'front', 2, 'back']);
});
