/**
 * PCL XL registry coverage (constitution Principle I): every operator, attribute and data type
 * names its place in the references, and every operator is exercised by at least one
 * `pclxl-*.fixture.js`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OPERATORS, ATTRIBUTES, DATA_TYPES, XL_ID_BASE } from '../../src/lib/pclxl/registry.js';
import { buildIndex } from '../../src/lib/pcl/index-builder.js';
import { fromBytes } from '../../src/lib/io/byte-source.js';
import { KIND } from '../../src/lib/pcl/command-index.js';
import { loadFixtures } from './fixtures.js';

/**
 * Operators not yet covered by a fixture, with the reason. Emptied in the Polish phase (T067).
 */
const SKIP = new Map([
  ['BeginStream', 'fixture follows with user-defined streams story'],
  ['ReadStream', 'fixture follows with user-defined streams story'],
  ['EndStream', 'fixture follows with user-defined streams story'],
  ['ExecStream', 'fixture follows with user-defined streams story'],
  ['RemoveStream', 'fixture follows with user-defined streams story'],
  ['PassThrough', 'fixture follows with PCL passthrough story'],
]);

test('every operator, attribute and data type has a spec reference', () => {
  for (const map of [OPERATORS, ATTRIBUTES, DATA_TYPES]) {
    const missing = [...map.values()].filter((e) => !e.spec || !/^XL(20|21|30) /.test(e.spec)).map((e) => e.name);
    assert.deepEqual(missing, []);
  }
});

test('every operator is used by a PCL XL fixture', async () => {
  const used = new Set();
  for (const fx of (await loadFixtures()).filter((f) => f.name.startsWith('pclxl-'))) {
    const ix = await buildIndex(fromBytes(fx.bytes));
    const c = ix.commands;
    for (let r = 0; r < c.length; r++) if (c.kind[r] === KIND.xlop) used.add(c.registryId[r] - XL_ID_BASE);
  }
  const missing = [...OPERATORS.values()].filter((op) => !used.has(op.tag) && !SKIP.has(op.name)).map((op) => op.name);
  assert.deepEqual(missing, [], `not covered: ${missing.join(' ')}`);
});
