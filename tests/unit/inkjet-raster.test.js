/**
 * Inkjet raster as HP inkjet drivers and CUPS rastertopclx send it: the KCMY Simple Color palette
 * (IG 14-13), PCL3GUI jobs read as PCL 5, and Configure Raster Data format 2 (IG 15).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { detectLanguage } from '../../src/lib/detect.js';
import { decodeCrd } from '../../src/lib/raster/crd.js';
import { bytes, cmd, esc, pjl, withData, UEL, job } from '../helpers/pcl-builder.js';

const u8 = (...b) => Uint8Array.from(b);

/**
 * Counts the non-white colors of a rendered page.
 * @param {{pixels: Uint8ClampedArray}} r Rendered page.
 * @returns {Map<string, number>} Pixels per color "r,g,b".
 */
function inks(r) {
  const m = new Map();
  for (let i = 0; i < r.pixels.length; i += 4) {
    const k = `${r.pixels[i]},${r.pixels[i + 1]},${r.pixels[i + 2]}`;
    if (k !== '255,255,255') m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

/**
 * CRD format 2 data: format, number of components, then h, v and levels per component.
 * @param {number[][]} comps [h, v, levels] per component.
 * @returns {Uint8Array} Data.
 */
const crd = (comps) => u8(2, comps.length, ...comps.flatMap(([h, v, l]) => [h >> 8, h & 255, v >> 8, v & 255, l >> 8, l & 255]));

const plane = (b) => withData('*b', 'V', b);
const last = (b) => withData('*b', 'W', b);

test('Simple Color −4 is the 16-entry KCMY palette: plane 1 black, planes 2 to 4 CMY (IG 14-13)', async () => {
  // four rows of 8 pixels at 600 dpi: K only, C only, M + Y, K + C
  const rows = [[0xff, 0, 0, 0], [0, 0xff, 0, 0], [0, 0, 0xff, 0xff], [0xff, 0xff, 0, 0]];
  const bytesJob = job(
    cmd('*t', 600, 'R'), cmd('*r', -4, 'U'), cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*r', 1, 'A'),
    rows.map(([k, c, m, y]) => [plane(u8(k)), plane(u8(c)), plane(u8(m)), last(u8(y))]),
    esc('*rC'), '\f',
  );
  const j = await openJob(fromBytes(bytesJob, 'kcmy.pcl'));
  assert.deepEqual(j.diagnostics().filter((d) => d.code !== 'fontSubstituted').map((d) => d.code), []);
  const m = inks(await j.renderPage(1, { scale: 1 }));
  assert.deepEqual([...m.keys()].sort(), ['0,0,0', '0,255,255', '255,0,0'], `colors ${[...m]}`);
  assert.equal(m.get('0,0,0'), 16, 'black wins over cyan');
  assert.equal(m.get('0,255,255'), 8);
  assert.equal(m.get('255,0,0'), 8, 'magenta + yellow = red');
  await j.close();
});

test('a PCL3GUI job is read as PCL 5 and reported once', async () => {
  const b = bytes(UEL, pjl('ENTER LANGUAGE=PCL3GUI'), esc('E'), cmd('*t', 300, 'R'), cmd('*r', 8, 'S'), cmd('*r', 1, 'A'), last(u8(0xff)), cmd('*r', 0, 'B'), '\f', esc('E'), UEL);
  assert.equal(detectLanguage(b).language, 'pcl5');
  const j = await openJob(fromBytes(b, 'gui.pcl'));
  assert.equal(j.pages().length, 1);
  assert.deepEqual(j.diagnostics().map((d) => [d.code, d.severity]), [['pclDialect', 'info']]);
  assert.ok(inks(await j.renderPage(1, { scale: 1 })).get('0,0,0') > 0);
  await j.close();
});

test('CRD format 2: components at their own resolution and levels, black first (IG 15)', async () => {
  // K at 600 × 600 ppi with 2 levels (two rows per strip); C, M, Y at 300 ppi with 4 levels (two
  // planes each, least significant first); 8 source pixels of 300 ppi = 16 output pixels
  const strip = [
    plane(u8(0xff, 0x00)), plane(u8(0x00, 0x00)), // K rows 1 and 2
    plane(u8(0xff)), plane(u8(0xff)), // C level 3
    plane(u8(0x0f)), plane(u8(0x00)), // M level 1 on pixels 4 to 7
    plane(u8(0x00)), last(u8(0x00)), // Y level 0
  ];
  const b = job(
    withData('*g', 'W', crd([[600, 600, 2], [300, 300, 4], [300, 300, 4], [300, 300, 4]])),
    cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*r', 1, 'A'), strip, esc('*rC'), '\f',
  );
  const j = await openJob(fromBytes(b, 'crd.pcl'));
  assert.deepEqual(j.diagnostics().filter((d) => d.code !== 'fontSubstituted').map((d) => d.code), []);
  const m = inks(await j.renderPage(1, { scale: 1 }));
  assert.equal(m.get('0,0,0'), 8, 'first 600 ppi black row, pixels 0 to 7');
  assert.equal(m.get('0,255,255'), 8, 'second row, pixels 0 to 7: cyan only');
  assert.equal(m.get('0,170,255'), 16, 'pixels 8 to 15 of both rows: cyan and a third of magenta');
  assert.equal(m.size, 3);
  // the inspector decodes the components
  // rows: UEL, @PJL JOB, @PJL ENTER, Esc E, then the CRD command
  const detail = await j.commandDetail(4);
  assert.equal(detail.view.key, '*gW');
  assert.ok(JSON.stringify(detail).includes('600 × 600 ppi, 2 levels'), JSON.stringify(detail));
  await j.close();
});

test('CRD: other formats are reported, invalid data is rejected, Simple Color and Esc*g0W end it', async () => {
  assert.equal(decodeCrd(u8(3, 0, 0)).format, 3);
  assert.match(decodeCrd(crd([[300, 300, 2], [200, 300, 2], [300, 300, 2]])).error, /multiples/);
  assert.match(decodeCrd(u8(2, 2, 0, 1, 0, 1, 0, 2, 0, 1, 0, 1, 0, 2)).error, /2 components/);
  assert.equal(decodeCrd(crd([[300, 300, 3]])).crd.comps[0].planes, 2);
  const one = (pre) => job(pre, cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*r', 1, 'A'), last(u8(0xff)), esc('*rC'), '\f');
  const cmy = withData('*g', 'W', crd([[300, 300, 2], [300, 300, 2], [300, 300, 2]]));
  for (const [name, pre, color] of [
    ['CMY strip with only the cyan plane sent', [cmy], '0,255,255'],
    ['Simple Color after CRD', [cmy, cmd('*r', 1, 'U')], '0,0,0'],
    ['Esc*g0W after CRD', [cmy, cmd('*g', 0, 'W')], '0,0,0'],
  ]) {
    const j = await openJob(fromBytes(one(pre), 'c.pcl'));
    assert.deepEqual([...inks(await j.renderPage(1, { scale: 1 })).keys()], [color], name);
    await j.close();
  }
  const j = await openJob(fromBytes(one([withData('*g', 'W', u8(6, 31, 0, 1, 1, 44, 1, 44, 10, 1, 32, 1))]), 'f6.pcl'));
  assert.deepEqual(j.diagnostics().filter((d) => d.code !== 'fontSubstituted').map((d) => d.code), ['unsupportedValue']);
  await j.close();
});
