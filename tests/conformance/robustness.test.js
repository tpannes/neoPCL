/**
 * Robustness (SC-005, SC-008): damaged jobs never make the library throw, and every byte stays
 * covered by exactly one command row.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { loadFixtures } from './fixtures.js';
import { cases as xlDefects } from '../fixtures/defects/pclxl-errors.fixture.js';

/**
 * Small deterministic random generator (mulberry32).
 * @param {number} seed Seed.
 * @returns {() => number} Numbers in [0, 1).
 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Opens a damaged job, draws every page and checks that the command rows cover all bytes.
 * @param {Uint8Array} data Bytes.
 * @param {string} label Label for messages.
 * @param {boolean} [deep] Also read page text, hit-test a point and open the inspector.
 * @returns {Promise<void>} Done.
 */
async function check(data, label, deep = false) {
  const job = await openJob(fromBytes(data));
  if (job.summary().state === 'rejected') return;
  const c = job.ix.commands;
  let pos = 0;
  for (let r = 0; r < c.length; r++) {
    assert.equal(c.offset[r], pos, `${label}: row ${r} starts at ${c.offset[r]}, expected ${pos}`);
    pos += c.size[r];
  }
  assert.equal(pos, data.length, `${label}: rows end at ${pos} of ${data.length}`);
  for (let n = 1; n <= job.pages().length; n++) {
    await job.renderPage(n, { scale: 1 / 16 });
    if (deep) {
      await job.pageText(n);
      await job.hitTest(n, 100, 100);
    }
  }
  // the inspector reads every row (sampled for long jobs)
  if (deep) for (let r = 0; r < c.length; r += Math.max(1, Math.floor(c.length / 200))) await job.commandDetail(r);
  await job.close();
}

const fixtures = await loadFixtures();

test('truncated jobs', async () => {
  const rand = rng(1);
  for (const fx of fixtures) {
    for (let k = 0; k < 20; k++) {
      const cut = Math.floor(rand() * fx.bytes.length);
      await check(fx.bytes.slice(0, cut), `${fx.name} cut at ${cut}`);
    }
  }
});

test('jobs with flipped bytes', async () => {
  const rand = rng(2);
  for (const fx of fixtures) {
    for (let k = 0; k < 20; k++) {
      const d = fx.bytes.slice();
      for (let f = 0; f < 4; f++) d[Math.floor(rand() * d.length)] = Math.floor(rand() * 256);
      await check(d, `${fx.name} flipped #${k}`);
    }
  }
});

test('PCL XL jobs: truncation and byte flips, with the inspector and page text', async () => {
  const rand = rng(3);
  const jobs = [...fixtures.filter((f) => f.name.includes('pclxl')), ...xlDefects];
  for (const fx of jobs) {
    for (let k = 0; k < 40; k++) {
      const cut = 1 + Math.floor(rand() * (fx.bytes.length - 1));
      await check(fx.bytes.slice(0, cut), `${fx.name} cut at ${cut}`, true).catch((err) => assert.fail(`${fx.name} cut at ${cut}: ${err.stack}`));
      const d = fx.bytes.slice();
      for (let f = 0; f < 3; f++) d[Math.floor(rand() * d.length)] = Math.floor(rand() * 256);
      await check(d, `${fx.name} flipped #${k}`, true).catch((err) => assert.fail(`${fx.name} flipped #${k}: ${err.stack}`));
    }
  }
});
