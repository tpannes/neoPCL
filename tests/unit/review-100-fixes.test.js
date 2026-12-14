/**
 * Regressions found by comparing version 1.0.0 with cups-filters, PCLParaphernalia and the HP
 * manuals: pages that start inside a combined or strict 2-byte command (IG 5-17, 18.7), palettes
 * of direct encodings, the foreground color and the palette control ID (Color TRM 2-11, 3-8,
 * 3-18), transparent print with downloaded symbol sets (IG 12-8), associated macro IDs
 * (Comparison Guide 2-79), raster scaling, cursor, margin and locked commands (IG 13-3 to 13-13)
 * and the rows CUPS leaves out (rastertopclx.c).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc } from '../helpers/pcl-builder.js';

/** No top margin, cursor one inch in (300, 300 units = 600, 600 dots). */
const SETUP = [esc('E'), esc('&l0E'), esc('*p300x300Y')];
/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');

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
 * Marks of page 1 of a job with the setup before and a form feed after the given parts.
 * @param {...string} parts Job parts.
 * @returns {Promise<object[]>} Marks.
 */
const marks = (...parts) => inspect(bytes(...SETUP, ...parts, '\f', esc('E')), async (j) => (await j.displayList(1)).marks);

/**
 * Text of every page of a job.
 * @param {...string} parts Job parts after the setup.
 * @returns {Promise<string[]>} Texts.
 */
const pages = (...parts) => inspect(bytes(...SETUP, ...parts, '\f', esc('E')), (j) => Promise.all(j.pages().map(async (_, i) => (await j.pageText(i + 1)).text)));

/**
 * Color of a pixel just inside a mark of page 1.
 * @param {number} dx Dots right of the mark's corner.
 * @param {number} dy Dots below it.
 * @param {...string} parts Job parts.
 * @returns {Promise<number[]>} [r, g, b].
 */
const pixel = (dx, dy, ...parts) => inspect(bytes(...SETUP, ...parts, '\f', esc('E')), async (j) => {
  const [m] = (await j.displayList(1)).marks;
  const { pixels } = await j.renderPage(1, { dpi: 600, region: { x: m.x + dx, y: m.y + dy, width: 1, height: 1 } });
  return [...pixels.slice(0, 3)];
});

/**
 * Configure Image Data, short form, device RGB.
 * @param {number} encoding Pixel encoding.
 * @param {number} bits Bits per index.
 * @returns {string} Command.
 */
const cid = (encoding, bits) => esc('*v6W') + String.fromCharCode(0, encoding, bits, ...(encoding === 2 ? [1, 1, 1] : [8, 8, 8]));

/**
 * Text as 2-byte characters.
 * @param {string} t Text.
 * @returns {string} Bytes.
 */
const wide = (t) => [...t].map((c) => `\x00${c}`).join('');

test('PCL 5: a page that starts inside a combined command reads it on (IG 18.7)', async () => {
  for (const run of ['&f7y2X', '&f7y3X', '&f7Y\x1b&f2X']) {
    assert.deepEqual(await pages(esc('&f7y0X'), 'AAA\fBBB\fCCC', esc('&f1X'), esc(run)), ['AAA', 'BBB', 'CCC'], run);
  }
  assert.deepEqual(await pages('ONE', esc('&l0e26A'), 'TWO'), ['ONE', 'TWO']);
  assert.deepEqual(await pages('ONE', esc('&l0e1O'), 'TWO'), ['ONE', 'TWO']);
  // the eject of a paper source command comes after it: the parts that follow go on
  assert.deepEqual(await pages('ONE', esc('&l0h1X'), 'TWO'), ['ONE', 'TWO']);
});

test('PCL 5: strict 2-byte commands keep their null byte across a page end (IG 5-17)', async () => {
  const wrap = [esc('&l2A'), esc('(18N'), esc('(s0p10h12v0s0b3T'), esc('&a2M'), esc('&s0C'), esc('&l1F')];
  for (const n of [3, 4, 9]) {
    const t = 'ABCDEFGHI'.slice(0, n);
    assert.deepEqual(await pages(...wrap, esc('&t2P'), `\x00${esc(`&p${n * 2}X`)}`, wide(t), `\x00${esc('&t0P')}`), t.match(/.{1,3}/g));
  }
  assert.deepEqual(await pages(esc('&t2P'), wide('ONE'), `\x00${esc('&l26A')}`, wide('TWO'), `\x00${esc('&t0P')}`), ['ONE', 'TWO']);
  // a reset and a UEL end the page the same way
  assert.deepEqual(await pages(esc('&t2P'), wide('ONE'), `\x00${esc('E')}`, 'TWO'), ['ONE', 'TWO']);
  assert.deepEqual(await pages(esc('&t2P'), wide('ONE'), `\x00${esc('%-12345X')}`, esc('E'), 'TWO'), ['ONE', 'TWO']);
});

test('PCL 5: the bits per index set the palette size in direct encodings too (Color TRM 2-11)', async () => {
  for (const mode of [0, 1, 2, 3]) {
    const bits = mode === 1 ? 4 : 3; // 3 is no size for data indexed by pixel (IG 14-16)
    assert.deepEqual(await pixel(1, 1, cid(mode, bits), esc('*v2S'), RECT), [0, 255, 0], `encoding ${mode}`);
    assert.deepEqual(await pixel(1, 1, cid(mode, bits), esc(`*v0a0b${mode === 2 ? 1 : 255}c2I`), esc('*v2S'), RECT), [0, 0, 255], `encoding ${mode}, programmed`);
  }
});

test('PCL 5: the foreground color stays when the palette changes (Color TRM 3-18)', async () => {
  const red = esc('*r3U') + esc('*v1S');
  for (const change of [cid(0, 3), esc('*r-3U'), esc('*r1U'), esc('&p0C'), esc('*p0P') + cid(0, 3) + esc('*p1P')]) {
    assert.deepEqual(await pixel(1, 1, red, change, RECT), [255, 0, 0]);
  }
  // a reset returns to black
  assert.deepEqual(await pixel(1, 1, red, esc('E'), RECT), [0, 0, 0]);
});

test('PCL 5: a palette control ID out of range is ignored (Color TRM 3-8)', async () => {
  for (const id of [32768, -1]) {
    assert.deepEqual(await pixel(1, 1, esc('*r3U'), esc('&p44I'), esc(`&p${id}I`), esc('&p6C'), esc('*r-3U'), esc('&p44S'), esc('*v1S'), RECT), [255, 0, 0]);
  }
});

test('PCL 5: transparent print data prints every code a downloaded symbol set maps (IG 12-8)', async () => {
  const set = (type, code) => esc('*c3189R') + esc('(f20W') + String.fromCharCode(0, 18, 12, 117, 3, type, 0, code, 0, code, 0, 0, 0, 0, 0, 0, 0, 1, 0, 90) + esc('(99U');
  for (const [type, code] of [[0, 200], [1, 130], [2, 13], [2, 27]]) {
    assert.deepEqual(await pages(set(type, code), esc('&p1X'), String.fromCharCode(code)), ['Z'], `type ${type}, code ${code}`);
  }
  // as ordinary text such a code does not print
  assert.deepEqual(await pages(set(0, 200), '\xc8'), ['']);
  assert.deepEqual(await pages(set(0, 65), 'A'), ['Z']);
});

test('PCL 5: a macro ID associated with a string ID runs the macro of that name (Comparison Guide 2-79)', async () => {
  const name = `${esc('&n2W')}\x04X`;
  const def = (w) => esc('&f0X') + esc(`*c${w}a30b0P`) + esc('&f1X');
  const assoc = `${esc('&f7Y')}${esc('&n2W')}\x05X`;
  const widths = async (...parts) => (await marks(...parts)).map((m) => m.w);
  for (const how of [2, 3]) assert.deepEqual(await widths(name, def(30), assoc, esc(`&f7y${how}X`)), [60]);
  assert.deepEqual(await widths(name, def(30), assoc, esc('&f4X')), [60], 'overlay');
  // not the other way round, and a numeric macro is not hidden by a name without a macro
  assert.deepEqual(await widths(esc('&f7Y'), def(30), assoc, name, esc('&f3X')), []);
  assert.deepEqual(await widths(esc('&f7Y'), def(30), assoc, esc('&f3X')), [60]);
  // operation 21 removes the second name only
  const gone = `${assoc}${esc('&n1W')}\x15`;
  assert.deepEqual(await widths(name, def(30), gone, esc('&f3X')), []);
  assert.deepEqual(await widths(name, def(30), gone, name, esc('&f3X')), [60]);
  // a new macro under the associated ID takes it over
  assert.deepEqual(await widths(name, def(30), assoc, def(90), esc('&f3X')), [180]);
});

test('PCL 5: the source width of a scaled image does not depend on the resolution (IG 13-3, 13-6)', async () => {
  const image = (res) => [cid(1, 1), esc(`*t${res}R`), esc('*r0f800s1T'), esc('*t720h720V'), esc('*r3A'), esc('*b100W'), '\0'.repeat(99), '\xff', esc('*rC')];
  for (const res of [75, 600]) {
    const [r] = await marks(...image(res));
    assert.deepEqual([r.width, r.data.at(-1)], [800, 255]);
    assert.deepEqual(await pixel(597, 0, ...image(res)), [0, 0, 0]);
  }
});

test('PCL 5: the cursor ends below the raster area (IG 13-3, 13-7)', async () => {
  const below = async (...parts) => (await marks(esc('*t600R'), ...parts, esc('*rC'), RECT)).find((m) => m.t === 'rect').y;
  const row = `${esc('*b1W')}\xff`;
  assert.equal(await below(cid(1, 1), esc('*t600R'), esc('*r0f8s1T'), esc('*t720h720V'), esc('*r3A'), row), 1200);
  assert.equal(await below(esc('*r0f8s1T'), esc('*r1A'), row, row), 601, 'rows past the height');
  assert.equal(await below(esc('*r0f8s0T'), esc('*r1A'), row), 600, 'height 0');
  // a Y offset moves the cursor out of the raster area too
  assert.equal(await below(esc('*r0f8s1T'), esc('*r1A'), row, esc('*b4Y')), 605);
  // a huge height neither takes the memory nor the time of its rows
  const [r] = await marks(esc('*t600R'), esc('*r0f8s4000000000T'), esc('*r1A'), row, esc('*rC'));
  assert.ok(r.height < 70000);
});

test('PCL 5: Esc*rB and an implicit end keep the left raster margin, Esc*rC resets it (IG 13-4, 13-6)', async () => {
  const row = `${esc('*b1W')}\xff`;
  const start = esc('*t600R') + esc('*r0f8s1T') + esc('*r1A');
  const shift = async (end) => {
    const rs = (await marks(start, row, end, row, esc('*rC'))).filter((m) => m.t === 'raster');
    return rs[1].x - rs[0].x;
  };
  assert.equal(await shift(esc('*r0B')), 0);
  assert.equal(await shift(RECT), 0);
  assert.equal(await shift(esc('*rC')), -600);
  // a row transfer leaves the cursor at the left raster margin
  const ms = await marks(esc('*t600R'), esc('*r0f8s1t0A'), row, esc('*rC'), RECT);
  assert.equal(ms[1].x, ms[0].x);
});

test('PCL 5: commands locked out of raster mode do not split the image (IG 13-4)', async () => {
  const row = `${esc('*b1W')}\xff`;
  for (const locked of ['*r16S', '*r9T', '*t300R', '*r1A', '*r3U', '*v0S', '*p0P', '&p0C']) {
    const ms = await marks(esc('*t600R'), esc('*r0f8s2T'), esc('*r1A'), row, esc(locked), row, esc('*rC'));
    assert.deepEqual(ms.map((m) => [m.width, m.height, m.data.at(-1)]), [[8, 2, 255]], locked);
  }
  // the data of a locked command is not printed
  const ms = await marks(esc('*t600R'), esc('*r0f8s2T'), esc('*r1A'), row, cid(0, 3), row, esc('*rC'));
  assert.equal(ms.length, 1);
});

test('PCL 5: rows CUPS leaves out are black with method 3 and white with method 10 (rastertopclx)', async () => {
  const crd = (v, m) => `${esc('*g12W')}${String.fromCharCode(6, 31, 0, 1, 2, 88, v >> 8, v & 255, m, 1, 32, 1)}`;
  const red = `${esc('*b4W')}\x40\xff\x00\x00`;
  for (const rest of [[esc('*b1Y'), red], []]) {
    assert.deepEqual(await pixel(0, 1, crd(600, 3), esc('*r0f1s3t1A'), esc('*b3M'), red, ...rest, esc('*rC')), [0, 0, 0]);
  }
  assert.deepEqual(await pixel(0, 1, crd(600, 10), esc('*r0f1s3t1A'), esc('*b10M'), `${esc('*b4W')}\x00\x7f\x80\x00`, esc('*rC')), [255, 255, 255]);
  // Simple Color ends the configuration, its row height included
  const [r] = await marks(crd(300, 3), esc('*r1U'), esc('*t600R'), esc('*r0f8s2t1A'), esc('*b0M'), `${esc('*b1W')}\xff`, esc('*rC'));
  assert.deepEqual([r.fy, r.data.at(-1)], [1, 0]);
});
