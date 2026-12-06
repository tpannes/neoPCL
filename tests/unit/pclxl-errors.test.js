/**
 * Defective PCL XL jobs (User Story 5; FR-060–FR-063; SC-004): every job opens without a crash,
 * reports the expected diagnostic with its PCL XL error name and byte offset, and draws the rest
 * of the page.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { cases } from '../fixtures/defects/pclxl-errors.fixture.js';

for (const c of cases) {
  test(`${c.name}: ${c.description}`, async () => {
    const job = await openJob(fromBytes(c.bytes, `${c.name}.pxl`));
    const e = c.expect;
    if (e.pages !== undefined) assert.equal(job.summary().pageCount, e.pages, 'pages');
    // drawing diagnostics are merged into the log when a page is drawn
    for (let p = 1; p <= job.summary().pageCount; p++) await job.displayList(p);
    const all = job.diagnostics({});
    for (const d of e.diagnostics) {
      const found = all.filter((x) => x.code === d.code && (!d.message || d.message.test(x.message)));
      assert.ok(found.length > 0, `${d.code} ${d.message ?? ''}: ${JSON.stringify(all.map((x) => [x.code, x.offset, x.message]))}`);
      if (d.count !== undefined) assert.equal(found.length, d.count, `${d.code} ${d.message}: reported ${found.length} times`);
      if (d.severity) assert.ok(found.every((x) => x.severity === d.severity), `${d.code} severity`);
      if (d.at !== undefined) assert.ok(found.some((x) => x.offset === d.at), `${d.code} at ${d.at}: ${JSON.stringify(found.map((x) => x.offset))}`);
    }
    for (const code of e.absent ?? []) assert.equal(all.filter((x) => x.code === code).length, 0, `no ${code}`);
    for (const k of e.ink ?? []) {
      const img = await job.renderPage(k.page, { scale: 1, region: { x: k.x, y: k.y, width: k.width, height: k.height } });
      let dark = 0;
      for (let i = 0; i < img.pixels.length; i += 4) if (img.pixels[i] < 128) dark++;
      assert.ok(dark >= k.min, `page ${k.page}: ${dark} dark dots in region, expected at least ${k.min}`);
    }
    await job.close();
  });
}
