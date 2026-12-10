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
  // format 6 (24-bit RGB of CUPS rastertopclx) is drawn; another layout of it is reported
  const j = await openJob(fromBytes(one([withData('*g', 'W', u8(6, 31, 0, 1, 1, 44, 1, 44, 10, 1, 32, 1))]), 'f6.pcl'));
  assert.deepEqual(j.diagnostics().filter((d) => d.code !== 'fontSubstituted').map((d) => d.code), []);
  assert.equal(decodeCrd(u8(6, 31, 0, 3, 1, 44, 1, 44, 10, 1, 32, 1)).format, 6);
  await j.close();
});

/**
 * Colors of a one-pixel column through the first raster of page 1, at 600 dpi.
 * @param {Uint8Array} data Job.
 * @param {number} n Pixels.
 * @returns {Promise<{column: string[], raster: object, marks: object[]}>} Column and marks.
 */
async function column(data, n) {
  const j = await openJob(fromBytes(data, 'col.pcl'));
  const { marks } = await j.displayList(1);
  const raster = marks.find((m) => m.t === 'raster');
  const { pixels } = await j.renderPage(1, { dpi: 600, region: { x: raster.x, y: raster.y, width: 1, height: n } });
  const out = [];
  for (let i = 0; i < pixels.length; i += 4) out.push([...pixels.slice(i, i + 3)].join(','));
  await j.close();
  return { column: out, raster, marks };
}

const cmy300 = withData('*g', 'W', crd([[300, 300, 2], [300, 300, 2], [300, 300, 2]]));
const start = [cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*r', 1, 'A')];
const W = '255,255,255';
const CYAN = '0,255,255';
const YELLOW = '255,255,0';

test('CRD rows skipped by a Y offset carry no ink (IG 13-9, 15-2)', async () => {
  const { column: c } = await column(job(cmy300, start, esc('*b1Y'), plane(u8(0xff)), plane(u8(0)), last(u8(0)), esc('*rC'), '\f'), 4);
  assert.deepEqual(c, [W, W, CYAN, CYAN]);
});

test('a Y offset completes a CRD strip sent in part with zeros (IG 15-2)', async () => {
  const yellow = [plane(u8(0)), plane(u8(0)), last(u8(0xff))];
  for (const [y, rows] of [[1, 3], [0, 2]]) {
    const { column: c, marks } = await column(job(cmy300, start, plane(u8(0xff)), esc(`*b${y}Y`), yellow, esc('*rC'), esc('*c10a10b0P'), '\f'), 2 * rows);
    const expected = y ? [CYAN, CYAN, W, W, YELLOW, YELLOW] : [CYAN, CYAN, YELLOW, YELLOW];
    assert.deepEqual(c, expected, `Esc*b${y}Y`);
    assert.equal(marks.find((m) => m.t === 'raster').height, rows);
    // the cursor is below all strips: rows × 2 dots after the raster start (300 dots at 300 dpi = 600 device dots)
    if (y) assert.equal(Math.round(marks.find((m) => m.t !== 'raster').y - marks.find((m) => m.t === 'raster').y), rows * 2);
  }
});

test('Esc*g0W returns to one-bit monochrome raster, whatever palette was active (IG 15-2)', async () => {
  for (const pre of [[], [cmd('*r', -3, 'U')]]) {
    const { column: c, raster } = await column(job(pre, cmy300, cmd('*g', 0, 'W'), start, last(u8(0xff)), esc('*rC'), '\f'), 2);
    assert.deepEqual(c, ['0,0,0', '0,0,0'], `${pre.length ? 'after CMY' : 'plain'}`);
    assert.equal(raster.fx, 8, '75 ppi');
  }
});

test('scaling to a destination width keeps the shape of rectangular CRD source pixels (IG 13-22)', async () => {
  const mono = withData('*g', 'W', crd([[600, 300, 2]]));
  const { raster: plain } = await column(job(mono, start, last(u8(0xff)), esc('*rC'), '\f'), 1);
  assert.deepEqual([plain.width, plain.height, plain.fx, plain.fy], [8, 1, 1, 2]);
  const { raster: wide } = await column(job(mono, cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*t', 600, 'H'), cmd('*r', 3, 'A'), last(u8(0xff)), esc('*rC'), '\f'), 1);
  assert.deepEqual([wide.width * wide.fx, wide.height * wide.fy], [500, 125]);
  const { raster: tall } = await column(job(mono, cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*t', 300, 'V'), cmd('*r', 3, 'A'), last(u8(0xff)), esc('*rC'), '\f'), 1);
  assert.deepEqual([tall.width * tall.fx, tall.height * tall.fy], [1000, 250]);
});

test('device CMY gives the same colors in the short and the long CID form (Color TRM 2-17)', async () => {
  const short8 = [1, 3, 0, 8, 8, 8];
  const short1 = [1, 2, 0, 1, 1, 1];
  const refs = (max) => [0, 0, 0, 0, 0, 0, 0, max, 0, max, 0, max];
  for (const [form, cid, rows] of [
    ['short, by pixel', short8, [last(u8(255, 0, 0))]],
    ['long, by pixel', [...short8, ...refs(255)], [last(u8(255, 0, 0))]],
    ['short, by plane', short1, [plane(u8(0x80)), plane(u8(0)), last(u8(0))]],
    ['long, by plane', [...short1, ...refs(1)], [plane(u8(0x80)), plane(u8(0)), last(u8(0))]],
  ]) {
    const { column: c } = await column(job(withData('*v', 'W', Uint8Array.from(cid)), cmd('*t', 600, 'R'), cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 1, 'S'), cmd('*r', 1, 'A'), rows, esc('*rC'), '\f'), 1);
    assert.deepEqual(c, [CYAN], form);
  }
});

test('every row of an adaptive block moves the cursor while searching too (IG 13-19)', async () => {
  const boxes = [];
  for (const rows of [
    [cmd('*b', 5, 'M'), withData('*b', 'W', u8(0, 0, 1, 0xff, 5, 0, 39))],
    Array.from({ length: 40 }, () => withData('*b', 'W', u8(0xff))),
  ]) {
    const j = await openJob(fromBytes(job(cmd('*t', 600, 'R'), cmd('*p', 300, 'x', 900, 'Y'), cmd('*r', 8, 'S'), cmd('*r', 1, 'A'), rows, esc('*rC'), 'HELLO', '\f'), 'a.pcl'));
    boxes.push((await j.search('hello')).hits[0].bounds);
    await j.close();
  }
  assert.deepEqual(boxes[0], boxes[1]);
});

test('a CRD strip sent in part is completed when the raster resolution changes (IG 15-2)', async () => {
  const { column: c } = await column(job(cmy300, start, plane(u8(0xff)), cmd('*t', 300, 'R'), plane(u8(0)), last(u8(0)), esc('*rC'), '\f'), 4);
  assert.deepEqual(c, [CYAN, CYAN, W, W]);
});

test('CRD: the sign of the value field is ignored; a cut-off block is logged (IG 15-2)', async () => {
  const mono = crd([[300, 300, 2]]);
  const signed = await column(job(bytes(`\x1b*g-${mono.length}W`, mono), start, last(u8(0xff)), esc('*rC'), '\f'), 1);
  const plain = await column(job(withData('*g', 'W', mono), start, last(u8(0xff)), esc('*rC'), '\f'), 1);
  assert.deepEqual(signed.marks.map((m) => m.t), ['raster']);
  assert.deepEqual([signed.raster.width, signed.raster.fx], [plain.raster.width, plain.raster.fx]);
  const j = await openJob(fromBytes(bytes(esc('E'), `\x1b*g${mono.length + 1}W`, mono), 'cut.pcl'));
  assert.ok(j.diagnostics().some((d) => d.code === 'truncated'), 'cut-off CRD');
  await j.close();
});

test('scaled raster without destination sizes fills the page isotropically (IG 13-22)', async () => {
  const mono = withData('*g', 'W', crd([[600, 300, 2]]));
  const j = await openJob(fromBytes(job(mono, cmd('*p', 300, 'x', 300, 'Y'), cmd('*r', 8, 'S'), cmd('*r', 1, 'T'), cmd('*r', 3, 'A'), last(u8(0xff)), esc('*rC'), '\f'), 's.pcl'));
  const dl = await j.displayList(1);
  const r = dl.marks.find((m) => m.t === 'raster');
  const w = r.width * r.fx;
  const h = r.height * r.fy;
  assert.equal(w / h, 4, 'shape of 8 × 1 source pixels of 600 × 300 ppi');
  assert.ok(r.x + w <= dl.width + 1 && w > dl.width / 2, `width ${w} of ${dl.width}`);
  await j.close();
});
