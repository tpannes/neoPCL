/**
 * Runs every synthetic fixture through the library and checks its expectations: page count,
 * sheets, fonts, macros, diagnostics, job and page details, rejection of other languages,
 * pixel colors of the rendered pages, text encodings, page text and search hits.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { loadFixtures } from './fixtures.js';

const fixtures = await loadFixtures();

/**
 * Checks that every value given in `expected` is in `actual` (objects and arrays element-wise;
 * arrays must have the same length).
 * @param {*} actual Actual value.
 * @param {*} expected Expected part.
 * @param {string} path Where in the result (for messages).
 * @returns {void}
 */
function assertSubset(actual, expected, path) {
  if (expected === null || typeof expected !== 'object') {
    assert.deepEqual(actual, expected, path);
    return;
  }
  assert.ok(actual !== null && typeof actual === 'object', `${path}: ${JSON.stringify(actual)} is not an object`);
  if (Array.isArray(expected)) assert.equal(actual.length, expected.length, `${path}.length`);
  for (const [k, v] of Object.entries(expected)) assertSubset(actual[k], v, `${path}.${k}`);
}

for (const fx of fixtures) {
  test(`${fx.name}: ${fx.description}`, async () => {
    const job = await openJob(fromBytes(fx.bytes, `${fx.name}.pcl`));
    const e = fx.expect;
    const s = job.summary();
    if (e.state !== undefined) assert.equal(s.state, e.state, 'state');
    if (e.language !== undefined) assert.equal(s.language, e.language, 'language');
    if (e.summary) assertSubset(s, e.summary, 'summary');
    for (const d of e.pageDetails ?? []) assertSubset(job.pageDetails(d.number), d, `page ${d.number}`);
    if (e.pages !== undefined) assert.equal(s.pageCount, e.pages, 'pages');
    if (e.sheets !== undefined) assert.equal(s.sheetCount, e.sheets, 'sheets');
    if (e.fonts !== undefined) assert.equal(s.fontCount, e.fonts, 'fonts');
    if (e.macros !== undefined) assert.equal(s.macroCount, e.macros, 'macros');
    if (e.errors !== undefined) assert.equal(s.counts.error, e.errors, `errors: ${JSON.stringify(job.diagnostics({ severity: ['error'] }))}`);
    if (e.pageSizes) assert.deepEqual(job.pages().map((p) => p.pageSize), e.pageSizes, 'page sizes');
    for (const code of e.diagnostics ?? []) {
      assert.ok(job.diagnostics({ code }).length > 0, `diagnostic ${code}`);
    }
    for (const p of e.pixels ?? []) {
      const img = await job.renderPage(p.page, { scale: 1, region: { x: p.x, y: p.y, width: 1, height: 1 } });
      assert.deepEqual([...img.pixels.subarray(0, 3)], p.rgb, `page ${p.page} pixel ${p.x},${p.y}`);
    }
    for (const g of e.gray ?? []) {
      const sc = 1 / 8;
      const img = await job.renderPage(g.page, { scale: sc, region: { x: Math.round(g.x * sc), y: Math.round(g.y * sc), width: 1, height: 1 } });
      const v = img.pixels[0];
      assert.ok(v >= g.min && v <= g.max, `page ${g.page} gray at ${g.x},${g.y} is ${v}`);
    }
    for (const k of e.ink ?? []) {
      const img = await job.renderPage(k.page, { scale: 1, region: { x: k.x, y: k.y, width: k.width, height: k.height } });
      let dark = 0;
      for (let i = 0; i < img.pixels.length; i += 4) if (img.pixels[i] < 128) dark++;
      assert.ok(dark >= k.min, `page ${k.page}: ${dark} dark dots in region, expected at least ${k.min}`);
    }
    if (e.encodings) {
      const enc = await job.encodings();
      for (const x of e.encodings) assertSubset(enc.find((c) => c.font === x.font), x, `encoding of ${x.font}: ${JSON.stringify(enc)}`);
    }
    for (const x of e.text ?? []) {
      const { text } = await job.pageText(x.page);
      for (const part of x.contains) assert.ok(text.includes(part), `page ${x.page} text lacks ${JSON.stringify(part)}: ${JSON.stringify(text)}`);
    }
    for (const x of e.search ?? []) {
      const r = await job.search(x.query);
      assert.equal(r.hits.length, x.hits, `hits of ${JSON.stringify(x.query)}`);
    }
    if (e.requested) {
      const req = job.fonts().requested;
      for (const r of e.requested) {
        const f = req.find((x) => x.typeface === r.typeface);
        assert.ok(f, `requested typeface ${r.typeface}: ${JSON.stringify(req.map((x) => x.typeface))}`);
        assert.equal(f.substitute.name, r.substitute);
        assert.deepEqual(f.pages, r.pages);
      }
    }
    await job.close();
  });
}
