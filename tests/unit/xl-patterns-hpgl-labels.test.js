/**
 * PCL XL raster patterns drawn as dot images (XL20 §7.6, p. 87) and HP-GL/2 label text paths
 * (DV, TRM 23-46), bitmap font limits (SB, TRM 23-67) and fill and line types outside their
 * ranges (FT, LT; TRM 17-10, 22-9, 22-22).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJob, fromBytes } from '../../src/lib/index.js';
import { bytes, esc } from '../helpers/pcl-builder.js';
import { xlSession } from '../helpers/pxl-builder.js';

/**
 * Opens a job, runs a check and closes the job.
 * @param {Uint8Array} data Job bytes.
 * @param {(j: object) => Promise<void>|void} check Check.
 * @returns {Promise<void>} Done.
 */
async function inspect(data, check) {
  const j = await openJob(fromBytes(data));
  try {
    await check(j);
  } finally {
    await j.close();
  }
}

/**
 * A page filling a square with a 2 × 1 pattern of black and white pixels, each 10 units wide.
 * @param {number[]|null} origin PatternOrigin, or null for the default.
 * @returns {Uint8Array} Job.
 */
function checkerJob(origin) {
  return xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null);
    w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 2)
      .attr('SourceHeight', 'uint16', 1).attr('DestinationSize', 'uint16_xy', [20, 10])
      .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
      .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadRastPattern')
      .data([0, 255, 0, 0]).op('EndRastPattern');
    if (origin) w.attr('PatternOrigin', 'sint16_xy', origin);
    w.attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([500, 500, 580, 580]).endPage();
  });
}

/**
 * One row of a 600 dpi render as '#' (dark) and '.' (light).
 * @param {object} j Job.
 * @param {number} x Left.
 * @param {number} y Row.
 * @param {number} width Width.
 * @returns {Promise<string>} Row.
 */
async function row(j, x, y, width) {
  const px = (await j.renderPage(1, { dpi: 600, region: { x, y, width, height: 1 } })).pixels;
  let s = '';
  for (let i = 0; i < px.length; i += 4) s += px[i] < 128 ? '#' : '.';
  return s;
}

test('an XL raster pattern is tiled with its pixels from PatternOrigin and its average shows when zoomed out', async () => {
  await inspect(checkerJob(null), async (j) => {
    assert.equal(await row(j, 500, 520, 40), `${'#'.repeat(10)}${'.'.repeat(10)}`.repeat(2));
    // at 50 dpi one output pixel (12 dots) is larger than a pattern pixel (10 dots): the average
    // shows; at 75 dpi (8 dots) the pattern pixels stay
    const far = (await j.renderPage(1, { dpi: 50, region: { x: 43, y: 43, width: 1, height: 1 } })).pixels;
    assert.equal(far[0], 128);
    const near = (await j.renderPage(1, { dpi: 75, region: { x: 64, y: 66, width: 1, height: 1 } })).pixels;
    assert.equal(near[0], 255);
    assert.deepEqual(j.diagnostics(), []);
  });
  await inspect(checkerJob([10, 0]), async (j) => {
    assert.equal(await row(j, 500, 520, 40), `${'.'.repeat(10)}${'#'.repeat(10)}`.repeat(2));
  });
});

/**
 * Display list bounds of an HP-GL/2 label at PA3000,3000 and the pen position after it (a dot).
 * @param {string} gl HP-GL/2 instructions before and including LB.
 * @returns {Promise<{label: number[]|null, pen: number[], diagnostics: string[]}>} Bounds [x0, y0, x1, y1].
 */
async function label(gl) {
  let out;
  await inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;PA3000,3000;${gl}PD;PR0,0;`, esc('%0A'), '\f'), async (j) => {
    const marks = (await j.displayList(1)).marks;
    const boxes = marks.map((m) => m.bounds);
    const p = boxes.pop();
    const l = boxes[0] ?? null;
    out = { label: l, pen: [(p[0] + p[2]) / 2, (p[1] + p[3]) / 2], diagnostics: j.diagnostics().map((d) => d.message) };
  });
  return out;
}

test('HP-GL/2 DV: labels run right, down, left or up from the pen and line feeds turn with them (TRM 23-46)', async () => {
  const start = await label('');
  const [px, py] = start.pen;
  const right = await label('DV0;LBHHH\x03;');
  // label origins at the start of the path, with which labels go on after each other (TRM 23-65)
  const down = await label('DV1;LO3;LBHHH\x03;');
  const left = await label('DV2;LO7;LBHHH\x03;');
  const up = await label('DV3;LBHHH\x03;');
  const w = (b) => b[2] - b[0];
  const h = (b) => b[3] - b[1];
  assert.ok(w(right.label) > 2 * h(right.label) && right.label[0] >= px && right.pen[0] > right.label[2]);
  assert.ok(h(down.label) > 2 * w(down.label) && down.label[1] >= py - 5 && down.pen[1] > down.label[3]);
  assert.ok(w(left.label) > 2 * h(left.label) && left.label[2] <= px && left.pen[0] < left.label[0]);
  assert.ok(h(up.label) > 2 * w(up.label) && up.label[3] <= py + 5 && up.pen[1] < up.label[1]);
  // a line feed on a downward path starts the next column left of it, reversed right of it
  const normal = await label('DV1;LBH\nH\x03;');
  const reversed = await label('DV1,1;LBH\nH\x03;');
  assert.ok(normal.label[0] < px - 20 && normal.label[2] < right.label[2]);
  assert.ok(reversed.label[0] >= px && reversed.label[2] > down.label[2] + 30);
});

test('HP-GL/2 DV outside its range is ignored and reported', async () => {
  const r = await label('DV1;DV7;LBHHH\x03;');
  assert.ok(r.label[3] - r.label[1] > 2 * (r.label[2] - r.label[0]), 'the downward path stays');
  assert.ok(r.diagnostics.some((m) => m.includes('DV7')));
});

test('HP-GL/2 SB1: labels keep the limits of bitmap fonts, no slant and orthogonal directions (TRM 23-67)', async () => {
  const plain = await label('LBH\x03;');
  const slanted = await label('SL1;LBH\x03;');
  const bitmap = await label('SB1;SL1;LBH\x03;');
  const scalable = await label('SB1;SB0;SL1;LBH\x03;');
  assert.ok(slanted.label[2] > plain.label[2] + 20);
  assert.deepEqual(bitmap.label, plain.label);
  assert.deepEqual(scalable.label, slanted.label);
  const tilted = await label('DI1,0.2;LBHH\x03;');
  const snapped = await label('SB1;DI1,0.2;LBHH\x03;');
  assert.ok(tilted.pen[1] < tilted.label[3] - 10, 'the tilted label climbs');
  assert.ok(Math.abs(snapped.pen[1] - plain.pen[1]) < 1, 'the snapped label stays horizontal');
});

/**
 * Dark pixels of the square drawn by an HP-GL/2 fill or line at 600 dpi.
 * @param {string} gl Instructions.
 * @param {{x: number, y: number, width: number, height: number}} region Region.
 * @returns {Promise<{ink: number, diagnostics: string[]}>} Count and messages.
 */
async function ink(gl, region) {
  let out;
  await inspect(bytes(esc('E'), esc('%0B'), `IN;SP1;${gl}`, esc('%0A'), '\f'), async (j) => {
    const px = (await j.renderPage(1, { dpi: 600, region })).pixels;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] < 128) n++;
    out = { ink: n, diagnostics: j.diagnostics().map((d) => d.message) };
  });
  return out;
}

test('HP-GL/2 FT and LT outside their ranges are ignored: the fill and line types stay (TRM 22-9, 22-22)', async () => {
  const box = { x: 1920, y: 4710, width: 220, height: 220 };
  const fillAt = 'PA3000,3000;';
  const solid = await ink(`FT1;${fillAt}RR400,400;`, box);
  const hatched = await ink(`FT3,50,45;${fillAt}RR400,400;`, box);
  const kept = await ink(`FT3,50,45;FT99;${fillAt}RR400,400;`, box);
  assert.ok(hatched.ink < solid.ink / 2);
  assert.equal(kept.ink, hatched.ink);
  assert.ok(kept.diagnostics.some((m) => m.includes('FT99')));
  const line = { x: 1900, y: 4900, width: 2400, height: 80 };
  const dashed = await ink('LT2,4;PA3000,3000;PD7000,3000;', line);
  const keptLine = await ink('LT2,4;LT12;PA3000,3000;PD7000,3000;', line);
  const solidLine = await ink('PA3000,3000;PD7000,3000;', line);
  assert.ok(dashed.ink < solidLine.ink * 0.8);
  assert.equal(keptLine.ink, dashed.ink);
  assert.ok(keptLine.diagnostics.some((m) => m.includes('LT12')));
});
