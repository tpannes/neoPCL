/**
 * Local tests with real print jobs. The jobs contain personal data and are never committed: they
 * are read from samples/ (or the folder named by PCL_SAMPLES) and the tests are skipped when the
 * folder is absent.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openJob, fromNodeFile } from '../../src/lib/index.js';

const DIR = process.env.PCL_SAMPLES ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'samples');
/**
 * Known facts of the samples: `expect.json` in the samples folder maps a file name prefix to
 * `{pages, fonts}`. It stays local with the samples, since the file names come from the test
 * system.
 */
const EXPECT = existsSync(join(DIR, 'expect.json')) ? JSON.parse(readFileSync(join(DIR, 'expect.json'), 'utf8')) : {};

const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => /\.(pcl|prn)$/i.test(f)) : [];

if (files.length === 0) {
  test('local samples', { skip: `no samples in ${DIR}` }, () => {});
}

for (const f of files) {
  test(`sample ${f}`, async () => {
    const job = await openJob(await fromNodeFile(join(DIR, f)), { name: f });
    const s = job.summary();
    assert.equal(s.state, 'ready');
    const exp = Object.entries(EXPECT).find(([k]) => f.startsWith(k))?.[1];
    if (exp) {
      assert.equal(s.pageCount, exp.pages, 'page count');
      assert.equal(s.fontCount, exp.fonts, 'font count');
    }
    assert.equal(job.diagnostics({ severity: ['error'] }).length, 0, 'no errors');
    for (let n = 1; n <= s.pageCount; n++) {
      const img = await job.renderPage(n, { dpi: 30 });
      assert.ok(img.width > 0 && img.height > 0);
    }
    await job.close();
  });
}
