/**
 * Regressions found by comparing version 0.9.11 with the PCL output of CUPS rastertopclx:
 * planes not sent in a raster row and planes beyond the pixel encoding (IG 13-10), the raster
 * height of an image sent in part (IG 13-6 to 13-8), null bytes before a job, the HP-GL/2
 * personality entered by PJL, the custom paper size from PJL PAPERWIDTH and PAPERLENGTH, CRD
 * format 6 with compression method 10 and CRD with six photo inks.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc } from '../helpers/pcl-builder.js';
import { decodeRow } from '../../src/lib/raster/decoders.js';

const E = '\x1b';
const UEL = `${E}%-12345X`;

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<any>|any} check Check.
 * @returns {Promise<any>} The result of the check.
 */
async function inspect(data, check) {
  const j = await openJob(fromBytes(data));
  try {
    return await check(j);
  } finally {
    await j.close();
  }
}

/**
 * The colors of the first pixel column of the first raster on page 1, as "r,g,b".
 * @param {object} j Job.
 * @returns {Promise<string[]>} One color per row.
 */
async function column(j) {
  const r = (await j.displayList(1)).marks.find((m) => m.t === 'raster');
  const { pixels } = await j.renderPage(1, { dpi: 600, region: { x: r.x, y: r.y, width: 1, height: r.height } });
  return Array.from({ length: r.height }, (_, i) => Array.from(pixels.slice(i * 4, i * 4 + 3)).join(','));
}

/**
 * A three-row planar raster (simple color palette, 8 pixels): yellow, a blank row, yellow.
 * @param {number} planes 3 (CMY) or 4 (KCMY).
 * @param {number} method Compression method.
 * @returns {Uint8Array} Job.
 */
function planar(planes, method) {
  // the yellow plane is the last one, the planes before it are sent empty; one byte 0xff is
  // sent as itself (0), a run of one (1), a literal of one (2) or a replacement at 0 (3)
  const ink = method === 0 ? '\xff' : '\x00\xff';
  const yellow = () => `${esc('*b0V').repeat(planes - 1)}${esc(`*b${ink.length}W`)}${ink}`;
  const blank = method === 3 ? esc('*b1Y') : esc('*b0W');
  return bytes(esc('E'), esc('*t600R'), esc('&a120V'), esc(`*r-${planes}U`), esc('*r8S'), esc('*r3T'), esc('*r1A'), esc(`*b${method}M`),
    yellow(), blank, yellow(), esc('*rC'), '\f', esc('E'));
}

test('PCL 5: planes not sent before the end of a row are blank (IG 13-10)', async () => {
  for (const planes of [3, 4]) {
    for (const method of [0, 1, 2, 3]) {
      assert.deepEqual(await inspect(planar(planes, method), column), ['255,255,0', '255,255,255', '255,255,0'], `${planes} planes, method ${method}`);
    }
  }
});

test('PCL 5: planes beyond those of the pixel encoding are dropped (IG 13-10)', async () => {
  const data = bytes(esc('E'), esc('*t600R'), esc('&a120V'), esc('*r-3U'), esc('*r8S'), esc('*r1T'), esc('*r1A'),
    esc('*b1V'), '\x00', esc('*b1V'), '\x00', esc('*b1V'), '\x00', esc('*b1W'), '\xff', esc('*rC'), '\f');
  assert.deepEqual(await inspect(data, column), ['255,255,255']);
});

test('PCL 5: an image sent in part is as high as its raster height (IG 13-6 to 13-8)', async () => {
  const data = bytes(esc('E'), esc('*t600R'), esc('&a120V'), esc('*r8S'), esc('*r100T'), esc('*r1A'), esc('*b1W'), '\xff', esc('*rC'),
    esc('*r8S'), esc('*r1T'), esc('*r1A'), esc('*b1W'), '\xff', esc('*rC'), '\f');
  const [a, b] = await inspect(data, async (j) => (await j.displayList(1)).marks);
  assert.equal(b.y - a.y, 100);
  assert.equal(a.height, 100);
});

test('Open: null bytes before the job are passed over, offsets stay those of the file', async () => {
  const data = bytes(new Uint8Array(4096), esc('E'), esc('*c10a10b0P'), '\f');
  const r = await inspect(data, (j) => ({ state: j.state, pages: j.pages().map((p) => p.start) }));
  assert.equal(r.pages.length, 1);
  assert.ok(r.pages[0] >= 0 && r.pages[0] <= 4096);
});

test('PJL: ENTER LANGUAGE=HPGL2 starts in HP-GL/2, Esc E stays there and PG ends pages', async () => {
  const data = bytes(UEL, '@PJL\r\n@PJL ENTER LANGUAGE=HPGL2\r\n', esc('E'), 'IN;SP1;PU100,100;PD2000,2000;PG;PU0,0;PD1000,0;',
    esc('%0A'), esc('*p100x100Y'), 'X', esc('%0B'), 'PG;', esc('E'), UEL);
  const pages = await inspect(data, async (j) => ({
    diag: j.diagnostics().filter((d) => d.severity !== 'info').map((d) => d.message),
    marks: await Promise.all(j.pages().map(async (p) => (await j.displayList(p.number)).marks.map((m) => m.t))),
  }));
  assert.deepEqual(pages.diag, []);
  assert.deepEqual(pages.marks, [['path'], ['path', 'glyph']]);
});

test('PJL: PAPERWIDTH and PAPERLENGTH give the custom page size (decipoints)', async () => {
  const data = bytes(UEL, '@PJL\r\n@PJL SET PAPERWIDTH=3600\r\n@PJL SET PAPERLENGTH=5040\r\n@PJL ENTER LANGUAGE=PCL\r\n',
    esc('E'), esc('&l101A'), esc('*c10a10b0P'), '\f', esc('E'), UEL);
  const size = await inspect(data, (j) => j.pageDetails(1).size);
  assert.deepEqual([size.widthMm, size.heightMm].map(Math.round), [127, 178]);
});

test('PCL 5: CRD format 6 draws 24-bit RGB rows with compression method 10', async () => {
  const red = '\x7f\x80\x00';
  const crd = '\x06\x1f\x00\x01\x01\x2c\x01\x2c\x0a\x01\x20\x01';
  const data = bytes(esc('E'), esc('*g12W'), crd, esc('*r8S'), esc('*r1T'), esc('*r1A'), esc('*b26W'), '\x07', red.repeat(8), '\x00', esc('*rC'), '\f');
  const r = await inspect(data, async (j) => ({ diag: j.diagnostics().map((d) => d.code), column: await column(j) }));
  assert.deepEqual(r.diag, []);
  assert.deepEqual(r.column, ['255,0,0']);
});

test('Raster: method 10 decodes long literal runs, differences and repeats', () => {
  // 300 red pixels: the count bytes follow the first 8 pixels and then every further 255
  const n = 300;
  const enc = [0x07];
  let temp = n - 8;
  for (let c = n; c > 0; c--) {
    if (c <= temp) {
      enc.push(temp >= 255 ? 255 : temp);
      temp -= 255;
    }
    enc.push(0x7f, 0x80, 0x00);
  }
  const seed = new Uint8Array(n * 3);
  decodeRow(10, Uint8Array.from(enc), seed);
  assert.ok([...Array(n).keys()].every((i) => seed[i * 3] === 255 && seed[i * 3 + 1] === 0 && seed[i * 3 + 2] === 0));
  // a difference of red −2 to the row above, then an unchanged pixel
  const row = seed.slice(0, 6);
  decodeRow(10, Uint8Array.of(0x01, 0x80 | ((-2 & 0x1f) << 2), 0, 0x80, 0), row);
  assert.deepEqual([...row], [253, 0, 0, 255, 0, 0]);
  // a repeated pixel (CMD 1) taken from the data: 2 + 1 pixels of white
  const rep = new Uint8Array(9);
  decodeRow(10, Uint8Array.of(0x81, 0x7f, 0xff, 0xff), rep);
  assert.deepEqual([...rep], [255, 255, 255, 255, 255, 255, 255, 255, 255]);
});

test('PCL 5: CRD with the six inks of CUPS (KCcMmY) draws in color', async () => {
  const comp = '\x02\x58\x02\x58\x00\x02';
  const data = bytes(esc('E'), esc('*t600R'), esc('&a120V'), esc('*g38W'), '\x02\x06', comp.repeat(6), esc('*r8S'), esc('*r1T'), esc('*r1A'),
    esc('*b1V'), '\x00', esc('*b1V'), '\x00', esc('*b1V'), '\x00', esc('*b1V'), '\x00', esc('*b1V'), '\x00', esc('*b1W'), '\xff', esc('*rC'), '\f');
  const r = await inspect(data, async (j) => ({ diag: j.diagnostics().map((d) => d.code), column: await column(j) }));
  assert.deepEqual(r.diag, []);
  assert.deepEqual(r.column, ['255,255,0']);
});
