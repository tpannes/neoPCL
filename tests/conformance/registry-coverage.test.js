/**
 * Registry coverage: every command the registry knows names its place in the reference, and the
 * fixtures exercise the commands the viewer depends on most.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REGISTRY } from '../../src/lib/pcl/registry/index.js';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { loadFixtures } from './fixtures.js';

test('every registry entry has a spec reference', () => {
  const missing = REGISTRY.filter((e) => !e.spec || !/\S/.test(e.spec)).map((e) => e.key);
  assert.deepEqual(missing, []);
});

test('registry keys are unique', () => {
  const seen = new Set();
  for (const e of REGISTRY) {
    assert.ok(!seen.has(e.key), `duplicate ${e.key}`);
    seen.add(e.key);
  }
});

/** Commands that must appear in at least one fixture. */
const CORE = ['E', '&lA', '&lS', '*pX', '*pY', '(X', '*cD', '*cE', ')sW', '(sW', '*tR', '*rA', '*bM', '*bW',
  '*rC', '*cA', '*cB', '*cP', '*cG', '&fY', '&fX', '*rU', '*vS', '%B', '%A'];

test('core commands are exercised by fixtures', async () => {
  const used = new Set();
  for (const fx of await loadFixtures()) {
    const job = await openJob(fromBytes(fx.bytes));
    for (const r of job.findCommands({}).rows) {
      const id = job.ix.commands.registryId[r];
      if (REGISTRY[id]) used.add(REGISTRY[id].key);
    }
  }
  const missing = CORE.filter((k) => !used.has(k));
  assert.deepEqual(missing, [], `not covered: ${missing.join(' ')}`);
});
