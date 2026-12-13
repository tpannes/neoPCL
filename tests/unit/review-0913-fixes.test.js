/**
 * Regressions found by comparing version 0.9.13 with cups-filters and PCLParaphernalia: string
 * macro IDs named like object properties (IG A-2), the checks of a downloaded symbol set
 * (IG 12-6 to 12-8), malformed UTF-8 text and display functions mode with characters of more
 * than one byte (IG 5-11, 5-17), the blank rows, seed row and vertical resolution of CRD
 * format 6 (CUPS rastertopclx), its compression method in the inspector and a raster image
 * with a height but no row sent (IG 13-6 to 13-8).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc } from '../helpers/pcl-builder.js';

/** No top margin, cursor one inch in (300, 300 units = 600, 600 dots). */
const SETUP = [esc('E'), esc('&l0E'), esc('*p300x300Y')];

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
 * Marks of page 1.
 * @param {Uint8Array} data Job bytes.
 * @returns {Promise<object[]>} Marks.
 */
const marks = (data) => inspect(data, async (j) => (await j.displayList(1)).marks);

/**
 * Text of page 1.
 * @param {Uint8Array} data Job bytes.
 * @returns {Promise<string>} Text.
 */
const text = (data) => inspect(data, async (j) => (await j.pageText(1)).text);

/**
 * CRD format 6 (24-bit RGB, method 10) with horizontal and vertical resolution.
 * @param {number} h Horizontal resolution.
 * @param {number} v Vertical resolution.
 * @returns {string[]} The command and its data.
 */
const crd6 = (h, v) => [esc('*g12W'), String.fromCharCode(6, 31, 0, 1, h >> 8, h & 255, v >> 8, v & 255, 10, 1, 32, 1)];
/** One red pixel in method 10 (a literal pixel, 15-bit value). */
const RED = [esc('*b4W'), '\x00\x7f\x80\x00'];

test('PCL 5: string macro IDs may be any name, "constructor" and "__proto__" too (IG A-2)', async () => {
  for (const name of ['constructor', '__proto__', 'toString', '7']) {
    const id = `\x04${name}`;
    const data = bytes(...SETUP, esc(`&n${id.length}W`), id, esc('&f0X'), esc('*c30a30b0P'), esc('&f1X'),
      esc('&f7Y'), esc('&n2W'), '\x05X', esc(`&n${id.length}W`), id, esc('&f3X'), '\f', esc('E'));
    assert.equal((await marks(data))[0].w, 60, name);
  }
  // a numeric ID associated with a name calls the macro of that name, not the other way round
  const alias = bytes(...SETUP, esc('&n2W'), '\x04Q', esc('&f0X'), esc('*c90a30b0P'), esc('&f1X'), esc('&f7Y'), esc('&n2W'), '\x05Q', esc('&f3X'), '\f');
  assert.equal((await marks(alias))[0].w, 180);
});

test('PCL 5: an invalid symbol set definition is ignored (IG 12-6 to 12-8)', async () => {
  const header = (designator, type, first, last) => String.fromCharCode(0, 18, designator >> 8, designator & 255, 3, type, first >> 8, first & 255, last >> 8, last & 255, 0, 0, 0, 0, 0, 0, 0, 0);
  const job = (h) => bytes(...SETUP, esc('*c3189R'), esc('(f20W'), h, '\x00\x5a', esc('(99U'), 'A', '\f', esc('E'));
  assert.equal(await text(job(header(3189, 1, 65, 65))), 'Z');
  // another designator, type 9, a code above 255
  for (const h of [header(3221, 1, 65, 65), header(3189, 9, 65, 65), header(3189, 1, 256, 256)]) {
    assert.equal(await text(job(h)), 'A');
  }
  const diag = await inspect(job(header(3221, 1, 65, 65)), (j) => j.diagnostics().map((d) => d.code));
  assert.ok(diag.includes('invalidData'));
  // type 0 prints codes 32 to 127 only
  const seven = bytes(...SETUP, esc('*c3189R'), esc('(f20W'), header(3189, 0, 200, 200), '\x00\x5a', esc('(99U'), '\xc8', '\f');
  assert.equal(await text(seven), '');
});

test('PCL 5: a malformed UTF-8 sequence ends before the byte that is no continuation byte (IG 5-17)', async () => {
  const job = (...t) => bytes(...SETUP, esc('(18N'), esc('&t83P'), ...t, '\f', esc('E'));
  assert.equal(await text(job('A\xc3B', esc('&t0P'))), 'AB');
  assert.equal(await text(job('A\xc3', esc('&t0P'), 'B')), 'AB');
  assert.equal(await text(job('A\xe2\x82B', esc('&t0P'))), 'AB');
  // a complete sequence across text that is fed in parts is still one character
  assert.equal(await text(job('A\xe2\x82\xacB', esc('&t0P'))), 'A€B');
});

test('PCL 5: display functions mode finds CR and Esc Z at character boundaries only (IG 5-11, 5-17)', async () => {
  // strict 2-byte parsing: U+010D holds the byte 0x0D; the mode ends with 0x00 0x1B 0x5A
  const m = await marks(bytes(...SETUP, esc('(18N'), esc('&t2P'), '\x00\x1bY\x00A\x01\x0d\x00B\x00\x1bZ\x00', esc('&t0P'), '\f', esc('E')));
  const glyphs = m.filter((x) => x.t === 'glyph');
  assert.ok(glyphs.length >= 2);
  assert.equal(glyphs.at(-1).y, glyphs[0].y);
  // a CR sent as 0x00 0x0D starts a new line
  const cr = await marks(bytes(...SETUP, esc('(18N'), esc('&t2P'), '\x00\x1bY\x00A\x00\x0d\x00B\x00\x1bZ\x00', esc('&t0P'), '\f'));
  const g = cr.filter((x) => x.t === 'glyph');
  assert.ok(g[1].y > g[0].y);
});

test('Raster: CRD format 6 rows left out are white and method 10 keeps the last row as seed (rastertopclx)', async () => {
  const rows = (...cmds) => marks(bytes(...SETUP, ...crd6(600, 600), esc('*r1S'), esc('*r3T'), esc('*r1A'), ...RED, ...cmds, esc('*rC'), '\f'));
  assert.deepEqual([...(await rows(esc('*b1Y'), esc('*b0W')))[0].data], [255, 0, 0, 255, 255, 255, 255, 0, 0]);
  assert.deepEqual([...(await rows())[0].data], [255, 0, 0, 255, 255, 255, 255, 255, 255]);
});

test('Raster: CRD format 6 rows have its vertical resolution; the inspector shows its method', async () => {
  const data = bytes(...SETUP, ...crd6(600, 300), esc('*r1S'), esc('*r3T'), esc('*r1A'), ...RED, esc('*b0W'), esc('*b0W'), esc('*rC'), esc('*c30a30b0P'), '\f', esc('E'));
  const m = await marks(data);
  assert.deepEqual([m[0].fx, m[0].fy, m[0].height, m[1].y], [1, 2, 3, 606]);
  const methods = await inspect(data, async (j) => {
    const out = [];
    for (let i = 0; i < j.commandCount(); i++) {
      const d = await j.commandDetail(i);
      if (d.view.key === '*bW') out.push(d.fields.find((f) => f.name === 'Compression method')?.value);
    }
    return out;
  });
  assert.deepEqual(methods, Array(3).fill('10 (Near-lossless RGB (CUPS))'));
});

test('Raster: an image with a raster height but no row sent moves the cursor below it (IG 13-6 to 13-8)', async () => {
  const m = await marks(bytes(...SETUP, esc('*t600R'), esc('*r8S'), esc('*r100T'), esc('*r1A'), esc('*rC'), esc('*c30a30b0P'), '\f', esc('E')));
  assert.deepEqual(m.map((x) => [x.t, x.y]), [['rect', 700]]);
  // without a raster height the cursor stays
  const free = await marks(bytes(...SETUP, esc('*t600R'), esc('*r8S'), esc('*r1A'), esc('*rC'), esc('*c30a30b0P'), '\f', esc('E')));
  assert.equal(free[0].y, 600);
});
