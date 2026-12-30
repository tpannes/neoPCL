/**
 * Regressions found by comparing version 2.0.0-beta.7 with the HP manuals: patterns, turned images
 * and clipped areas in small views, hit tests, colors of colorimetric palettes, IDs of printer
 * fonts, label fonts, pens, patterns, the space and the floating cursor (IG 5, 7, 8, 10, 12, 14,
 * 16, TRM 23, Color TRM 2, 7), custom paper and the cursor in PCL XL (XL20, XL30), and the
 * comparison, the command list and the connection to the worker.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { renderMarks } from '../../src/lib/render/rasterizer.js';
import { hitTest } from '../../src/lib/render/hit-test.js';
import { ClipRegion } from '../../src/lib/render/clip-region.js';
import { comparePageFacts } from '../../src/lib/compare/text-compare.js';
import { bytes, esc, withData, trueTypeSoftFont, softFont, block, assetFont, UEL, pjl } from '../helpers/pcl-builder.js';
import { xlJob, xlSession, XlWriter } from '../helpers/pxl-builder.js';

setFontLoader((file) => readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)));

/** Letter paper: one inch is 600 dots. */
const LETTER = [esc('E'), esc('&l2A')];
/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
/** Proportional printer font (Arial). */
const ARIAL = esc('(s1p12v0s0b4148T');
const LIBERATION = assetFont('LiberationSans-Regular.ttf');
/** HP-GL/2 instructions between entering and leaving HP-GL/2. */
const gl = (text) => esc('%0B') + text + esc('%0A');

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
 * Marks of every page of a PCL 5 job on Letter paper, and the codes of its diagnostics.
 * @param {...(string|Uint8Array|Array)} parts Job parts.
 * @returns {Promise<{pages: object[][], codes: string[]}>} Marks by page and codes.
 */
const run = (...parts) => inspect(bytes(LETTER, ...parts), async (j) => ({
  pages: await Promise.all(j.pages().map((p) => j.displayList(p.number).then((d) => d.marks))), codes: j.diagnostics().map((d) => d.code),
}));

/** Marks of page 1. */
const marksOf = async (...parts) => (await run(...parts)).pages[0] ?? [];
/** Colors of the marks of page 1. */
const colorsOf = async (...parts) => (await marksOf(...parts)).map((m) => m.paint.color);

// ------------------------------------------------------------------ small views

/** Black paint as PCL starts with it. */
const BLACK = { rop: 252, color: [0, 0, 0], density: 1, st: true, pt: true };
/** Opaque pattern of 2 × 2 dots whose left column is white. */
const COLUMNS = { ...BLACK, pt: false, density: 0.5, image: { width: 2, height: 2, stride: 1, bits: Uint8Array.of(0x40, 0x40) }, ref: [0, 0], dots: 1, axes: [1, 0, 0, 1] };

/**
 * Average color of a drawn area.
 * @param {{pixels: Uint8ClampedArray, width: number, height: number}} img Image.
 * @returns {number[]} [r, g, b].
 */
function averageOf({ pixels, width, height }) {
  const sum = [0, 0, 0];
  for (let i = 0; i < pixels.length; i++) if ((i & 3) < 3) sum[i & 3] += pixels[i];
  return sum.map((v) => v / (width * height));
}

test('a small view shows the pattern dots a mark covers, not the average of the pattern', () => {
  const page = { width: 24, height: 24 };
  const texels = { width: 2, height: 1, rgb: Uint8Array.of(255, 0, 0, 0, 0, 255) };
  const colored = { ...BLACK, image: { colored: true }, texels, ref: [0, 0], axes: [1, 0, 0, 1] };
  const g = { left: 0, top: 0, width: 8, height: 8, stride: 1, bits: new Uint8Array(8).fill(0xaa) };
  const cases = {
    'rectangle over a white column': { t: 'rect', x: 4, y: 0, w: 1, h: 24, q: 0, paint: COLUMNS },
    'rectangle over a red column': { t: 'rect', x: 4, y: 0, w: 1, h: 24, q: 0, paint: colored },
    'letter over the white columns': { t: 'glyph', g, f: 1, x: 0, y: 0, q: 0, paint: COLUMNS },
    'letter over the black columns': { t: 'glyph', g, f: 1, x: 1, y: 0, q: 0, paint: COLUMNS },
    'image of two colors': { t: 'raster', kind: 'rgb', data: Uint8Array.of(255, 255, 255, 0, 0, 0), stride: 6, width: 2, height: 1, fx: 1, fy: 24, x: 2, y: 0, q: 0, paint: { ...COLUMNS, rop: 252 } },
  };
  for (const [name, mark] of Object.entries(cases)) {
    const dots = averageOf(renderMarks([mark], page, { scale: 1 }));
    for (const scale of [1 / 2, 1 / 3, 1 / 4]) {
      averageOf(renderMarks([mark], page, { scale })).forEach((v, c) => assert.ok(Math.abs(v - dots[c]) < 1, `${name}, ${scale}: ${v} and ${dots[c]}`));
    }
  }
});

test('a page that only prints the white parts of a pattern is blank', async () => {
  const page = (x) => xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('pen', null).source('brush', 0);
    w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 2).attr('SourceHeight', 'uint16', 1)
      .attr('DestinationSize', 'uint16_xy', [6, 6]).attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'ePagePattern').op('BeginRastPattern')
      .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadRastPattern')
      .data([255, 0, 0, 0]).op('EndRastPattern');
    w.attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([x, 60, x + 3, 120]).endPage();
  });
  assert.deepEqual(await inspect(page(60), (j) => j.blankPages([1])), [1]);
  assert.deepEqual(await inspect(page(63), (j) => j.blankPages([1])), []);
  // the average color of a pattern too fine for the view does not count either
  const pattern = withData('*c7g', 'W', Uint8Array.of(20, 0, 1, 0, 0, 2, 0, 2, 2, 88, 2, 88, 0x40, 0x40));
  const pcl = (x) => bytes(LETTER, esc('&u600D'), esc('*v1O'), pattern, esc(`*p${x}x600Y`), esc('*c1a60b7g4P'));
  const blank = await Promise.all([600, 601].map((x) => inspect(pcl(x), (j) => j.blankPages([1]))));
  assert.deepEqual(blank.map((p) => p.length).sort(), [0, 1]);
});

test('an area cut by a clip path is cut only where it is drawn', () => {
  const page = { width: 1200, height: 1600 };
  const region = new ClipRegion([{ polys: [[10, 10, 1190, 20, 1180, 1590, 20, 1580]], rule: 'nonzero', exterior: false }]);
  const marks = [{ t: 'rect', x: 0, y: 0, w: 1200, h: 1600, q: 0, paint: BLACK, region }];
  // small areas over it that share output pixels, so that their surroundings are drawn in dots
  for (let i = 0; i < 100; i++) marks.push({ t: 'rect', x: 101 + (i % 50) * 21, y: 101 + (i % 50) * 27 + (i > 49 ? 1 : 0), w: 3, h: 3, q: 0, paint: { ...BLACK, color: [255, 0, 0] } });
  let calls = 0;
  const spansAt = region.spansAt.bind(region);
  region.spansAt = (y) => {
    calls++;
    return spansAt(y);
  };
  renderMarks(marks, page, { scale: 0.25 });
  assert.ok(calls < 4 * page.height, `${calls} scan lines`);
});

test('a transparent pattern lets only the white of an image print, in every view (IG 16-5)', () => {
  const page = { width: 8, height: 8 };
  const paint = { ...BLACK, rop: 204, density: 0, st: false };
  const image = { t: 'image', kind: 'rgb', data: Uint8Array.of(255, 255, 255, 0, 0, 0), stride: 6, width: 2, height: 1, matrix: [1, 0, 0, 8, 2, 0], bounds: [2, 0, 4, 8], paint };
  const marks = [{ t: 'rect', x: 0, y: 0, w: 8, h: 8, q: 0, paint: BLACK }, image];
  for (const clip of [undefined, [0, 0, 8, 8], [0, 0, 3, 8]]) {
    const list = [marks[0], { ...image, clip }];
    const dots = averageOf(renderMarks(list, page, { scale: 1 }))[0];
    assert.equal(dots, 255 / 8);
    for (const scale of [1 / 2, 1 / 4]) assert.ok(Math.abs(averageOf(renderMarks(list, page, { scale }))[0] - dots) < 1, `${clip}, ${scale}`);
  }
});

// ------------------------------------------------------------------ hit tests

test('the inside of a frame drawn with a thick pen is not the frame', async () => {
  const data = xlSession((w) => w.beginPage().colorSpace('eGray').source('brush', null).source('pen', 0).attr('PenWidth', 'uint16', 40).op('SetPenWidth').rect([100, 100, 300, 300]).endPage());
  await inspect(data, async (j) => {
    for (const x of [82, 100, 118]) assert.ok(await j.hitTest(1, x, 200), `${x}`);
    for (const x of [77, 123, 130, 200]) assert.equal(await j.hitTest(1, x, 200), null, `${x}`);
  });
});

test('the dots of a turned image are the ones that are drawn', () => {
  const k = Math.SQRT1_2 * 2;
  const image = { t: 'image', kind: 'bits', data: new Uint8Array(20).fill(255), stride: 2, width: 10, height: 10, matrix: [k, k, -k, k, 20, 3], bounds: [20 - 10 * k, 3, 20 + 10 * k, 3 + 20 * k], paint: BLACK, row: 1, callRow: -1 };
  const { pixels, width, height } = renderMarks([image], { width: 40, height: 40 }, { scale: 1 });
  let black = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const drawn = pixels[(y * width + x) * 4] === 0;
      if (drawn) black++;
      assert.equal(hitTest([image], x, y) !== null, drawn, `${x}, ${y}`);
    }
  }
  assert.ok(black > 100);
});

// ------------------------------------------------------------------ colors, pens and patterns

/** Short Configure Image Data for a color space with 8 bits per index. */
const cid = (space, bits = 8) => withData('*v', 'W', Uint8Array.of(space, 1, 8, bits, bits, bits));

test('the range of the pens leaves a colorimetric palette as it is (Color TRM 2-6, 7-18)', async () => {
  const gray = [esc('*v100a100b100c2I'), esc('*v2S'), RECT];
  assert.deepEqual(await colorsOf(cid(2), gl('CR0,100,0,100,0,100;'), gray), [[100, 100, 100]]);
  const LINE = 'SP1;PA0,0;PD1000,0;';
  for (const bits of [8, 4]) {
    assert.deepEqual(await colorsOf(cid(2, bits), gl(`PC1,0,255,0;${LINE}`)), [[0, 255, 0]]);
    assert.deepEqual(await colorsOf(cid(2, bits), gl(`CR0,100,0,100,0,50;PC1,100,0,25;${LINE}`)), [[255, 0, 128]]);
  }
});

test('PC without all three primaries is ignored (Color TRM 7-14)', async () => {
  const LINE = 'SP1;PA0,0;PD1000,0;';
  for (const wrong of ['PC1,255;', 'PC1,255,0;']) {
    const { pages, codes } = await run(gl(`IN;PC1,0,255,0;${wrong}${LINE}`));
    assert.deepEqual(pages[0].map((m) => m.paint.color), [[0, 255, 0]], wrong);
    assert.ok(codes.includes('hpglUnsupported'));
  }
  assert.deepEqual(await colorsOf(gl(`IN;PC1,0,255,0;PC1;${LINE}`)), [[0, 0, 0]]);
});

test('the colors of a pattern wrap around the pens of an HP-GL/2 palette (IG 14-41, 16-19)', async () => {
  const pattern = withData('*c7g', 'W', Uint8Array.of(1, 0, 8, 0, 0, 1, 0, 2, 8, 9));
  const pixels = async (...before) => Array.from((await marksOf(before, pattern, esc('*c30a30b7g4P')))[0].paint.texels.rgb);
  assert.deepEqual(await pixels(esc('*r3U'), gl('IN;')), [0, 0, 0, 255, 0, 0]);
  assert.deepEqual(await pixels(esc('*r3U')), [0, 0, 0, 255, 0, 0]);
  // the same pattern under both palettes on one page
  const both = await marksOf(pattern, esc('*r3U'), esc('*c30a30b7g4P'), gl('IN;'), esc('*c30a30b7g4P'));
  assert.equal(both.length, 2);
});

test('a pattern with resolutions of its own has one for each direction (IG 16-18)', async () => {
  const pattern = (x, y) => withData('*c7g', 'W', Uint8Array.of(20, 0, 1, 0, 0, 1, 0, 8, x >> 8, x & 255, y >> 8, y & 255, 0xf0));
  const axes = async (x, y) => (await marksOf(pattern(x, y), esc('*c30a30b7g4P')))[0].paint.axes.map((v) => Math.round(v * 1000) / 1000 || 0);
  assert.deepEqual(await axes(300, 600), [2, 0, 0, 1]);
  assert.deepEqual(await axes(600, 600), [1, 0, 0, 1]);
});

test('a negative rectangle size is ignored (IG 16-22)', async () => {
  for (const wrong of ['*c-10A', '*c-10B', '*c-10H', '*c-10V']) {
    const [m] = await marksOf(esc('*c30a30B'), esc(wrong), esc('*c0P'));
    assert.deepEqual([m?.w, m?.h], [60, 60], wrong);
  }
  assert.deepEqual(await marksOf(esc('*c30a30B'), esc('*c0A'), esc('*c0P')), []);
});

// ------------------------------------------------------------------ fonts and the cursor

test('an ID taken away from a printer font can be assigned to it again (IG 10-39)', async () => {
  const again = [esc('*c10d6F'), esc('(10X'), 'A'];
  const own = softFont(10, { spacing: 1 }, { 65: block(20, 20) });
  for (const [name, gone] of Object.entries({ deleted: esc('*c10d2F'), 'all deleted': esc('*c0F'), 'temporary ones deleted': esc('*c1F'), 'given to a soft font': own })) {
    const { pages, codes } = await run(ARIAL, esc('*c10d6F'), esc('(10X'), gone, again);
    assert.equal(codes.includes('missingFontId'), false, name);
    assert.deepEqual(pages[0].map((m) => m.fontId), [-1], name);
  }
});

/**
 * Downloads symbol set 0Q (17) with one character.
 * @param {string} c Character code 0x41 stands for.
 * @returns {Uint8Array} Command.
 */
const symbolSet = (c) => {
  const d = new Uint8Array(18 + 2);
  new DataView(d.buffer).setUint16(0, 18);
  d.set([0, 17, 3, 0, 0, 0x41, 0, 0x41], 2);
  d.set([0, 0, 0, 0, 0, 0, 0, 1], 10);
  d.set([0, c.charCodeAt(0)], 18);
  return bytes(esc('*c17R'), withData('(f', 'W', d));
};

test('labels use the symbol set that is downloaded when they are drawn (IG 12-6)', async () => {
  const label = (x) => gl(`IN;SP1;PA${x},1000;SD1,17,2,1,4,20,7,4148;LBA\x03`);
  const shape = ({ bounds, polys }) => [Math.round(bounds[2] - bounds[0]), polys.length];
  const [a1, a2] = (await marksOf(symbolSet('A'), label(1000), label(3000))).map(shape);
  const [b1, z] = (await marksOf(symbolSet('A'), label(1000), symbolSet('I'), label(3000))).map(shape);
  assert.deepEqual(a2, a1);
  assert.deepEqual(b1, a1);
  assert.deepEqual(z, (await marksOf(symbolSet('I'), label(3000))).map(shape)[0]);
  assert.notDeepEqual(z, a1);
});

test('FI selects a printer font by the ID assigned to it (TRM 23-54)', async () => {
  const label = (font) => gl(`IN;SP1;PA1000,1000;${font}LBHello\x03`);
  const shapes = (m) => m.map((q) => q.bounds.map(Math.round));
  const { pages, codes } = await run(ARIAL, esc('*c10d6F'), label('SD4,18;FI10;SS;'));
  assert.equal(codes.includes('hpglUnsupported'), false);
  assert.deepEqual(shapes(pages[0]), shapes(await marksOf(label('SD2,1,4,18,7,4148;'))));
  assert.notDeepEqual(shapes(pages[0]), shapes(await marksOf(label('SD4,18;'))));
  assert.ok((await run(ARIAL, label('FI11;'))).codes.includes('hpglUnsupported'));
});

test('the HMI follows the space when it is downloaded or deleted (IG 7-14)', async () => {
  // glyphs of Liberation Sans: 36 is A, 58 is W, wider than a space
  const font = (chars) => trueTypeSoftFont(10, LIBERATION, { chars });
  const all = font({ 0x20: 58, 0x41: 36 });
  const without = font({ 0x41: 36 });
  const space = font({ 0x20: 58 }).subarray(font({}).length);
  const at = async (...parts) => (await marksOf(...parts, esc('&a0C'), esc('&a+4C'), RECT)).at(-1).x;
  const late = await at(without, esc('(10X'), esc('&a0C'), esc('&a+1C'), space);
  assert.equal(late, await at(all, esc('(10X')));
  assert.notEqual(late, await at(without, esc('(10X')));
  assert.equal(await at(all, esc('(10X'), esc('&a+1C'), esc('*c32e3F')), await at(without, esc('(10X')));
  // an HMI that Esc&k#H set stays
  assert.equal(await at(without, esc('(10X'), esc('&k12H'), space), await at(without, esc('(10X'), esc('&k12H')));
});

test('a code that prints nothing leaves the cursor floating (IG 5-18, 8-6)', async () => {
  const y = async (...parts) => (await marksOf(...parts, esc('&l0E'), RECT)).at(-1).y;
  const floating = await y();
  assert.equal(await y(Uint8Array.of(1)), floating);
  assert.notEqual(await y('A'), floating);
  assert.notEqual(await y(' '), floating);
});

// ------------------------------------------------------------------ PCL XL

/** PJL lines for a paper of 127 × 178 mm. */
const CUSTOM = ['SET PAPER=CUSTOM', 'SET PAPERWIDTH=3600', 'SET PAPERLENGTH=5040'];

/**
 * A PCL XL job with one page on the paper PJL sets.
 * @param {string} orientation Orientation.
 * @param {(w: XlWriter) => void} draw Page content.
 * @returns {Uint8Array} Job.
 */
const customPage = (orientation, draw) => {
  const w = new XlWriter();
  w.beginSession().openDataSource().attr('Orientation', 'ubyte', orientation).op('BeginPage');
  draw(w);
  w.endPage().op('CloseDataSource').op('EndSession');
  return xlJob(w, { pjlLines: CUSTOM });
};

test('PCL data in a PCL XL page has the custom paper PJL set (XL30 §2.2.2)', async () => {
  const whole = customPage('ePortraitOrientation', (w) => w.op('PassThrough').data(`Hello${esc('E')}${RECT}`));
  await inspect(whole, async (j) => {
    const pages = await Promise.all(j.pages().map((p) => j.displayList(p.number)));
    assert.deepEqual(pages.map((d) => [d.width, d.height]), [[3000, 4200], [3000, 4200]]);
  });
  const landscape = customPage('eLandscapeOrientation', (w) => {
    w.colorSpace('eGray').source('pen', null).source('brush', 0).rect([100, 100, 200, 200]);
    w.op('NewPath').op('PassThrough').data(RECT);
  });
  await inspect(landscape, async (j) => {
    const { width, height, marks } = await j.displayList(1);
    assert.deepEqual([width, height].sort(), [3000, 4200]);
    const m = marks.at(-1);
    assert.ok(m.x >= 0 && m.x + m.w <= width && m.y >= 0 && m.y + m.h <= height, `${m.x}, ${m.y} on ${width} × ${height}`);
  });
});

test('SetPathToClip gives a page without a cursor none (XL20 p. 118)', async () => {
  const TWO = `${RECT}\f${RECT}`;
  const page = (copy) => xlSession((w) => {
    w.beginPage().colorSpace('eGray').source('brush', 0);
    w.attr('FontName', 'ubyte_array', 'Courier         ').attr('CharSize', 'uint16', 100).attr('SymbolSet', 'uint16', 629).op('SetFont').op('NewPath');
    if (copy) w.op('SetPathToClip');
    w.attr('TextData', 'ubyte_array', 'Hello').attr('XSpacingData', 'ubyte_array', Array(5).fill(60)).op('Text').op('PassThrough').data(TWO).endPage();
  });
  for (const copy of [false, true]) {
    await inspect(page(copy), async (j) => {
      assert.ok(j.diagnostics().some((d) => /CurrentCursorUndefined/.test(d.message)), `copy ${copy}`);
      assert.equal(j.pages().length, 2);
    });
  }
});

// ------------------------------------------------------------------ comparison, job and worker client

test('papers of nearly the same size look as far apart as they are', () => {
  const page = (...mm) => ({ size: { name: 'Custom', exactMm: mm }, orientation: 0, duplex: 0, copies: 1 });
  const paper = (a, b) => comparePageFacts(page(210, a), page(210, b)).filter((f) => f.key === 'paper').map((f) => [f.left, f.right]);
  assert.deepEqual(paper(297.4975, 297.5), []);
  assert.deepEqual(paper(297.49, 297.51), [['Custom (210.00 × 297.49 mm)', 'Custom (210.00 × 297.51 mm)']]);
  assert.deepEqual(paper(297.4, 297.6), [['Custom (210.0 × 297.4 mm)', 'Custom (210.0 × 297.6 mm)']]);
  assert.deepEqual(paper(297, 279.4), [['Custom (210 × 297 mm)', 'Custom (210 × 279 mm)']]);
});

test('the commands of a page are listed anew when a user font moves the page breaks', async () => {
  const text = `${'WWWWWWWWWWWWWWWWWWWW '.repeat(200)}\r\n`;
  const data = bytes(UEL, pjl('ENTER LANGUAGE=PCL'), LETTER, esc('&s0C'), esc('(s1p12v0s0b4101T'), text, RECT, RECT, esc('E'), UEL);
  await inspect(data, async (j) => {
    const before = j.findCommands({ page: 1 }).rows;
    const pages = j.pages().length;
    const r = await j.setUserFonts([{ typeface: 4101, bytes: assetFont('LiberationMono-Regular.ttf'), fileName: 'wide.ttf' }]);
    assert.equal(r.pagesChanged, true);
    assert.notEqual(j.pages().length, pages);
    const last = j.pages().length;
    assert.deepEqual(j.findCommands({ page: last }).rows.length > 0, true);
    const fresh = await openJob(fromBytes(data), { userFonts: [{ typeface: 4101, bytes: assetFont('LiberationMono-Regular.ttf'), fileName: 'wide.ttf' }] });
    assert.deepEqual(j.findCommands({ page: 1 }).rows, fresh.findCommands({ page: 1 }).rows);
    assert.ok(before.length);
    await fresh.close();
  });
});

test('requests to a worker whose script did not load fail, also without an error text', async () => {
  const handlers = {};
  const real = globalThis.Worker;
  globalThis.Worker = class {
    /** Notes a handler. */
    addEventListener(type, handler) {
      handlers[type] = handler;
    }

    /** Takes a message no one answers. */
    postMessage() {}
  };
  try {
    const { WorkerClient } = await import('../../src/viewer/worker-client.js');
    const client = new WorkerClient('none.js');
    const open = client.call('open');
    handlers.error({ message: '' });
    await assert.rejects(open, { name: 'WorkerError', message: 'worker error' });
    const later = await Promise.race([client.call('open').catch((e) => e.name), new Promise((resolve) => setTimeout(resolve, 50, 'no answer'))]);
    assert.equal(later, 'WorkerError');
  } finally {
    globalThis.Worker = real;
  }
});
