/**
 * Smaller views of a page are the average of its device dots: also where one object covers
 * another, where two objects meet between two output pixels, and for images at any angle.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes, comparePages } from '../../src/lib/index.js';
import { renderMarks } from '../../src/lib/render/rasterizer.js';
import { job, cmd } from '../helpers/pcl-builder.js';
import { xlSession } from '../helpers/pxl-builder.js';

const at = (x, y) => cmd('*p', x, 'x', y, 'Y');
const fill = (w, h, p) => cmd('*c', w, 'a', h, 'b', p, 'P');
/** Unit of measure 600 per inch; white fills cover what is below. */
const START = cmd('&u', 600, 'D') + cmd('*v', 1, 'n', 1, 'O');
/** Lowest and highest red value of a picture. */
const range = ({ pixels }) => {
  let [lo, hi] = [255, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    lo = Math.min(lo, pixels[i]);
    hi = Math.max(hi, pixels[i]);
  }
  return [lo, hi];
};

/**
 * Opens jobs, runs a check and closes them.
 * @param {(string|Uint8Array)[]} jobs Job data.
 * @param {(...jobs: import('../../src/lib/job.js').Job[]) => Promise<void>} check Check.
 * @returns {Promise<void>}
 */
async function withJobs(jobs, check) {
  const open = await Promise.all(jobs.map((b) => openJob(fromBytes(b))));
  try {
    await check(...open);
  } finally {
    await Promise.all(open.map((j) => j.close()));
  }
}

test('every view is the average of the device dots, whatever lies over what', () => {
  let seed = 7;
  const int = (a, b) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return a + Math.floor((seed / 0x80000000) * (b - a + 1));
  };
  const pick = (list) => list[int(0, list.length - 1)];
  const page = { width: 120, height: 96 };
  const mark = () => {
    const paint = { rop: pick([252, 252, 204, 90, 136, 160]), color: pick([[0, 0, 0], [255, 255, 255], [200, 30, 90]]), density: pick([1, 1, 0, 0.3]), st: int(0, 1) === 1, pt: int(0, 1) === 1 };
    const base = { x: int(-9, 110), y: int(-9, 90), q: int(0, 3), paint };
    if (int(0, 2)) return { ...base, t: 'rect', w: int(1, 60), h: int(1, 50) };
    const width = int(1, 30);
    const height = int(1, 20);
    return {
      ...base, t: 'raster', kind: 'index', data: Uint8Array.from({ length: width * height }, () => int(0, 2)), stride: width, width, height, fx: int(1, 3), fy: int(1, 3),
      palette: [[255, 255, 255], [0, 0, 0], [40, 180, 220]],
    };
  };
  for (let run = 0; run < 60; run++) {
    const marks = Array.from({ length: int(2, 7) }, mark);
    const dots = renderMarks(marks, page, { scale: 1 }).pixels;
    for (const k of [2, 6]) {
      const small = renderMarks(marks, page, { scale: 1 / k });
      for (let i = 0; i < small.pixels.length; i++) {
        const x = ((i >> 2) % small.width) * k;
        const y = Math.floor((i >> 2) / small.width) * k;
        let sum = 0;
        for (let n = 0; n < k * k; n++) sum += dots[((y + Math.floor(n / k)) * page.width + x + (n % k)) * 4 + (i & 3)];
        assert.ok(Math.abs(small.pixels[i] - sum / (k * k)) < 1, `run ${run}, 1/${k}, value ${i}`);
      }
    }
  }
});

test('a white area over a black one of the same size leaves no gray edge', async () => {
  for (const [x, y, w, h] of [[601, 601, 300, 300], [600, 600, 301, 300], [601, 601, 1, 1]]) {
    await withJobs([job(START, at(x, y), fill(w, h, 0), at(x, y), fill(w, h, 1), '\f')], async (j) => {
      for (const dpi of [72, 100, 150, 300]) assert.deepEqual(range(await j.renderPage(1, { dpi })), [255, 255], `${dpi} dpi`);
      assert.deepEqual(await j.blankPages([1]), [1]);
    });
  }
});

test('two areas side by side look like one', async () => {
  const whole = job(START, at(602, 600), fill(300, 300, 0), '\f');
  for (const n of [150, 151, 152, 153]) {
    await withJobs([whole, job(START, at(602, 600), fill(n, 300, 0), at(602 + n, 600), fill(300 - n, 300, 0), '\f')], async (a, b) => {
      for (const dpi of [300, 150, 100, 72]) {
        assert.deepEqual((await b.renderPage(1, { dpi })).pixels, (await a.renderPage(1, { dpi })).pixels, `${n}, ${dpi} dpi`);
      }
      assert.equal((await comparePages({ job: a, page: 1 }, { job: b, page: 1 })).changed, 0);
    });
  }
});

/**
 * A page with a gray image of 300 × 120 pixels turned by 45 degrees whose every third column is
 * black.
 * @param {number|null} phase First black column (0–2), or null for a white image.
 * @returns {Uint8Array} Job.
 */
const stripes = (phase) => xlSession((w) => {
  w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
  w.attr('PageOrigin', 'sint16_xy', [1200, 1200]).op('SetPageOrigin').attr('PageAngle', 'sint16', 45).op('SetPageRotation')
    .attr('PageScale', 'real32_xy', [Math.SQRT2, Math.SQRT2]).op('SetPageScale').attr('Point', 'sint16_xy', [0, 0]).op('SetCursor');
  w.image({ width: 300, height: 120, dest: [300, 120], rows: Uint8Array.from({ length: 36000 }, (_, i) => (phase !== null && i % 3 === phase ? 0 : 255)) }).endPage();
});

test('a turned image shows its content in every view', async () => {
  for (const phase of [0, 1, 2]) {
    await withJobs([stripes(phase), stripes(null)], async (j, white) => {
      const dark = (img) => img.pixels.filter((v, i) => i % 4 === 0 && v < 252).length / (img.width * img.height);
      const region = (dpi) => ({ dpi, region: { x: 2.2 * dpi, y: 1.8 * dpi, width: dpi / 5, height: dpi / 5 } });
      assert.ok(dark(await j.renderPage(1, region(600))) > 0.2);
      for (const dpi of [300, 150, 100]) assert.ok(dark(await j.renderPage(1, region(dpi))) > 0.2, `phase ${phase}, ${dpi} dpi`);
      assert.deepEqual(await j.blankPages([1]), []);
      assert.deepEqual(await white.blankPages([1]), [1]);
      assert.ok((await comparePages({ job: j, page: 1 }, { job: white, page: 1 })).changed > 1000);
    });
  }
});

test('a few pale dots are print, a page painted white is not', async () => {
  // one dot of light gray changes a pixel of 100 dpi by less than two levels
  const gray = xlSession((w) => w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 205).rect([1201, 1201, 1202, 1202]).endPage());
  const white = xlSession((w) => w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 255).rect([0, 0, 4000, 6000]).endPage());
  await withJobs([gray, white], async (a, b) => {
    assert.deepEqual(await a.blankPages([1]), []);
    assert.deepEqual(await b.blankPages([1]), [1]);
  });
});

test('thumbnails are drawn in one pass', () => {
  const paint = { rop: 252, color: [0, 0, 0], density: 1, st: true, pt: true };
  const marks = [{ t: 'rect', x: 0, y: 0, w: 9, h: 12, q: 0, paint }, { t: 'rect', x: 9, y: 0, w: 3, h: 12, q: 0, paint }];
  const page = { width: 12, height: 12 };
  assert.deepEqual(range(renderMarks(marks, page, { scale: 1 / 6 })), [0, 0]);
  assert.equal(range(renderMarks(marks, page, { scale: 1 / 6, quick: true }))[1], 64);
});
