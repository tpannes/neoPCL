/**
 * Tracing between page and commands (FR-053): hit testing finds the command that drew a mark —
 * a glyph, a raster image, a rectangle, or a command inside a macro (with the call) — and
 * marksOf finds the marks of a command.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { BY_KEY } from '../../src/lib/pcl/registry/index.js';
import { job, cmd, softFont, block, macro, rasterRows } from '../helpers/pcl-builder.js';

// A4: logical page starts 142 dots from the left, cursor y 0 = top margin (300 dots at 600 dpi)
const data = job(
  softFont(5, { format: 0 }, { 66: { ...block(10, 20), deltaX: 48 } }),
  macro(7, cmd('*p', 0, 'x', 0, 'Y'), cmd('*c', 60, 'a', 60, 'b', 0, 'P')),
  cmd('&f', 7, 'y', 3, 'X'),
  cmd('(', 5, 'X'), cmd('*p', 300, 'x', 600, 'Y'), 'B',
  cmd('*p', 600, 'x', 600, 'Y'), cmd('*c', 30, 'a', 30, 'b', 0, 'P'),
  cmd('*t', 300, 'R'), cmd('*r', 16, 'S'), cmd('*p', 900, 'x', 900, 'Y'), cmd('*r', 1, 'A'),
  rasterRows([Uint8Array.of(0xff, 0xff), Uint8Array.of(0xff, 0xff)]), '\x1b*rC',
  '\f',
);

const rows = (j, key, value) => j.findCommands({}).rows.filter((r) => j.ix.commands.registryId[r] === BY_KEY.get(key).id
  && (value === undefined || j.ix.commands.value[r] === value));

test('a click on a glyph, a rectangle and a raster image finds its command', async () => {
  const j = await openJob(fromBytes(data));
  const text = j.findCommands({ group: 'text' }).rows.find((r) => j.ix.commands.kind[r] === 3);
  // glyph: baseline at 300 + 1200 dots, x = 142 + 600; image 20 dots @300 dpi = 40 device dots high
  const g = await j.hitTest(1, 142 + 600 + 5, 300 + 1200 - 10);
  assert.equal(g.commandRow, text);
  assert.equal(g.macroCallRow, null);
  const rect = await j.hitTest(1, 142 + 1200 + 10, 300 + 1200 + 10);
  assert.equal(rect.commandRow, rows(j, '*cP')[1]);
  const raster = await j.hitTest(1, 142 + 1800 + 4, 300 + 1800 + 2);
  assert.equal(raster.commandRow, rows(j, '*rA', 1)[0]);
  assert.equal(await j.hitTest(1, 5, 5), null);
});

test('marks drawn from a macro report the body command and the call', async () => {
  const j = await openJob(fromBytes(data));
  const hit = await j.hitTest(1, 142 + 50, 300 + 50);
  const body = rows(j, '*cP')[0];
  const call = rows(j, '&fX', 3)[0];
  assert.equal(hit.commandRow, body);
  assert.equal(hit.macroCallRow, call);
  // marksOf works for the body command (on the page that runs the macro) and for the call
  const ofBody = await j.marksOf(body);
  assert.equal(ofBody.page, 1);
  assert.deepEqual(ofBody.bounds, [hit.bounds]);
  const ofCall = await j.marksOf(call);
  assert.deepEqual(ofCall.bounds, [hit.bounds]);
});

test('marksOf a raster row finds the whole image', async () => {
  const j = await openJob(fromBytes(data));
  const res = await j.marksOf(rows(j, '*bW')[1]);
  assert.equal(res.page, 1);
  assert.equal(res.bounds.length, 1);
  const [x0, y0, x1, y1] = res.bounds[0];
  assert.deepEqual([x1 - x0, y1 - y0], [32, 4]);
  assert.equal((await j.marksOf(rows(j, '<FF>')[0])).bounds.length, 0);
});
