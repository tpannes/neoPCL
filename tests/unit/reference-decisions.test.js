/**
 * Behavior the manuals describe in one place only or leave open: the directions of PCL XL angles
 * and shears (XL20 pp. 94, 96, 141), raster presentation mode 3 and the clipping of raster images
 * (TRM 15-8 to 15-11, IG 13), the environment of overlay macros (TRM 12-4, 12-5), the UEL as a PJL
 * reset condition (PJL TRM p. 6-9), direct data by plane (Color TRM 2-11), and pen numbers and
 * closing lines of HP-GL/2 (TRM 21-36, 22-30).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { PjlState } from '../../src/lib/pjl/pjl.js';
import { bytes, esc, pjl, UEL, macro, withData } from '../helpers/pcl-builder.js';
import { xlSession } from '../helpers/pxl-builder.js';

setFontLoader((file) => readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)));

/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
/** The rows of a raster image of 16 × 4 pixels, all black. */
const IMAGE = Array.from({ length: 4 }, () => withData('*b', 'W', Uint8Array.of(255, 255)));
/** Raster resolution of 300 ppi; it has to come before the image. */
const PPI = esc('*t300R');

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
 * Marks of page 1 of a PCL 5 job on Letter paper.
 * @param {...(string|Uint8Array)} parts Job parts.
 * @returns {Promise<object[]>} Marks.
 */
const marks = (...parts) => inspect(bytes(esc('E'), esc('&l2A'), ...parts, '\f', esc('E')), async (j) => (await j.displayList(1)).marks);

/**
 * Marks of page 1 of an HP-GL/2 drawing.
 * @param {string} data Instructions.
 * @returns {Promise<object[]>} Marks.
 */
const glMarks = (data) => marks(esc('%0B'), data, esc('%0A'));

/**
 * Box of a mark in dots.
 * @param {object} m Mark.
 * @returns {number[]} [x0, y0, x1, y1] of a path, else [x, y, width, height].
 */
const boxOf = (m) => (m.bounds ? [...m.bounds] : [m.x, m.y, m.w ?? m.width, m.h ?? m.height]).map(Math.round);

/**
 * Place of a raster mark: its first corner in dots and its quarter turns on the sheet.
 * @param {object} m Mark.
 * @returns {number[]} [x, y, turns].
 */
const placeOf = (m) => [Math.round(m.x), Math.round(m.y), m.q];

// ------------------------------------------------------------------ PCL XL

test('XL: a positive page angle turns counterclockwise (XL20 p. 141)', async () => {
  const box = (angle) => inspect(xlSession((w) => w.beginPage().source('pen', null).source('brush', 0)
    .attr('PageOrigin', 'sint16_xy', [2000, 2000]).op('SetPageOrigin').attr('PageAngle', 'sint16', angle).op('SetPageRotation')
    .rect([0, 0, 400, 100]).endPage()), async (j) => boxOf((await j.displayList(1)).marks[0]));
  assert.deepEqual(await box(0), [2000, 2000, 2400, 2100]);
  // x runs up the page, y to the right
  assert.deepEqual(await box(90), [2000, 1600, 2100, 2000]);
  assert.deepEqual(await box(-90), [1900, 2000, 2000, 2400]);
  assert.deepEqual(await box(180), [1600, 1900, 2000, 2000]);
});

test('XL: the clip of the index follows a turned page', async () => {
  // the clip lies above the origin once the page is turned by 90 degrees; the rectangle is outside
  const pages = (rect) => inspect(xlSession((w) => w.beginPage().source('pen', null).source('brush', 0)
    .attr('PageOrigin', 'sint16_xy', [2000, 2000]).op('SetPageOrigin').attr('PageAngle', 'sint16', 90).op('SetPageRotation')
    .attr('BoundingBox', 'sint16_box', [0, 0, 400, 100]).attr('ClipRegion', 'ubyte', 'eInterior').op('SetClipRectangle')
    .op('SetPageDefaultCTM').rect(rect).endPage()), async (j) => j.blankPages([1]));
  assert.deepEqual(await pages([2010, 1700, 2050, 1800]), []);
  assert.deepEqual(await pages([1910, 2100, 1950, 2200]), [1]);
});

test('XL: characters turn counterclockwise and lean to the right (XL20 pp. 94, 96)', async () => {
  const text = (code, set) => inspect(xlSession((w) => {
    w.beginPage().source('brush', 0).attr('FontName', 'ubyte_array', 'Arial           ').attr('CharSize', 'uint16', 600).attr('SymbolSet', 'uint16', 629).op('SetFont');
    set?.(w);
    w.attr('Point', 'sint16_xy', [2000, 2000]).op('SetCursor').attr('TextData', 'ubyte_array', code).op('Text').endPage();
  }), async (j) => (await j.displayList(1)).marks[0]);
  const angle = (v) => (w) => w.attr('CharAngle', 'sint16', v).op('SetCharAngle');
  const shear = (x, y) => (w) => w.attr('CharShear', 'real32_xy', [x, y]).op('SetCharShear');
  // the L stands on the baseline; turned by 90 degrees it reaches up from the point and to its left
  const turned = boxOf(await text('L', angle(90)));
  assert.ok(turned[2] <= 2001 && turned[3] <= 2000 && turned[0] < 1700, `${turned}`);
  const back = boxOf(await text('L', angle(-90)));
  assert.ok(back[0] >= 1999 && back[1] >= 2000 && back[2] > 2300, `${back}`);
  // horizontal shear: the top moves to the right, the baseline stays (synthetic italics)
  const upright = boxOf(await text('I'));
  const italic = boxOf(await text('I', shear(0.5, 0)));
  assert.ok(Math.abs(italic[0] - upright[0]) <= 1 && italic[2] > upright[2] + 150, `${upright} / ${italic}`);
  // vertical shear: the right side moves up
  const lifted = boxOf(await text('L', shear(0, 0.5)));
  const flat = boxOf(await text('L'));
  assert.ok(lifted[1] < flat[1] && lifted[3] < flat[3], `${flat} / ${lifted}`);
});

// ------------------------------------------------------------------ PCL 5 raster graphics

test('PCL 5: raster graphics print along the width of the sheet by default (TRM 15-8)', async () => {
  for (const o of [0, 1, 2, 3]) {
    const at = async (mode) => placeOf((await marks(PPI, esc(`&l${o}O`), esc('*p300x300Y'), mode, esc('*r1A'), ...IMAGE, esc('*rB')))[0]);
    const byDefault = await at('');
    assert.deepEqual(byDefault, await at(esc('*r3F')), `orientation ${o}`);
    const [x, y, turns] = await at(esc('*r0F'));
    // the image starts at the cursor in both modes, its rows run along the width of the sheet
    assert.deepEqual(byDefault, [x, y, turns & 2], `orientation ${o}`);
    assert.equal(turns, o);
    // values other than 0 and 3 are ignored
    assert.deepEqual(await at(esc('*r1F')), byDefault);
  }
  // the print direction turns the logical page too
  const [m] = await marks(PPI, esc('&a90P'), esc('*p300x300Y'), esc('*r1A'), ...IMAGE, esc('*rB'));
  assert.equal(m.q, 0);
});

test('PCL 5: margin, row direction and cursor of presentation mode 3 in landscape (TRM 15-8, 15-9)', async () => {
  const run = (...parts) => marks(PPI, esc('&l1O'), esc('&l0E'), esc('*p300x400Y'), ...parts);
  const rectAt = async (x, y) => boxOf((await run(esc(`*p${x}x${y}Y`), RECT))[0]);
  // at the cursor: a row runs along +Y, the next one lies towards -X
  const [image, after] = await run(esc('*r1A'), ...IMAGE, esc('*rB'), RECT);
  const [corner] = await run(RECT);
  assert.deepEqual([Math.round(image.x), Math.round(image.y)], [boxOf(corner)[0], boxOf(corner)[1] + 60]);
  assert.deepEqual(boxOf(after), await rectAt(300 - 4, 400));
  // at the default margin: 50 dots from the top of the logical page, also for an implicit start
  for (const start of [esc('*r0A'), '']) {
    const [m, next] = await run(start, ...IMAGE, esc('*rB'), RECT);
    assert.deepEqual([Math.round(m.x), Math.round(m.y)], [(await rectAt(300, 50))[0], (await rectAt(300, 50))[1] + 60]);
    assert.deepEqual(boxOf(next), await rectAt(300 - 4, 50));
  }
  // mode 0 keeps the left edge and moves down
  const [flat, below] = await run(esc('*r0F'), esc('*r0A'), ...IMAGE, esc('*rB'), RECT);
  assert.equal(flat.q, 1);
  assert.deepEqual(boxOf(below), await rectAt(0, 404));
});

test('PCL 5: raster images are clipped to the logical page (TRM 15-11, IG 13-8)', async () => {
  // four rows from two dots inside the left edge of a landscape page: two of them are outside
  const data = (x) => bytes(esc('E'), PPI, esc('&l2A'), esc('&l1O'), esc(`*p${x}x300Y`), esc('*r1A'), ...IMAGE, esc('*rB'), '\f');
  const ink = (d) => inspect(d, async (j) => {
    const img = await j.renderPage(1, { dpi: 600 });
    let n = 0;
    for (let i = 0; i < img.pixels.length; i += 4) if (img.pixels[i] < 128) n++;
    return n;
  });
  assert.equal(await ink(data(300)), 32 * 8);
  assert.equal(await ink(data(2)), 32 * 4);
  // an image scaled beyond the right edge ends there; one inside the page has no clip
  const scaled = (width) => marks(esc('*p300x300Y'), esc('*v6W'), Uint8Array.of(0, 1, 1, 8, 8, 8), esc('*r16s4T'), esc(`*t${width}h144V`), esc('*r3A'), ...IMAGE, esc('*rB'));
  assert.equal((await scaled(1440))[0].clip, undefined);
  // Letter: 5100 dots wide, the logical page ends 150 dots before
  assert.equal(Math.round((await scaled(7200))[0].clip[2]), 4950);
});

// ------------------------------------------------------------------ PCL 5 macros and color

test('PCL 5: an overlay macro runs in an environment of its own (TRM 12-4, 12-5)', async () => {
  const run = (setup, ...body) => marks(macro(7, ...body), setup, esc('&f7y4X'));
  // colors, units, print direction, patterns and margins of the page do not reach the macro
  const page = [esc('*r3U'), esc('*v1S'), esc('&u600D'), esc('*c15G'), esc('*v2T'), esc('&a10L')];
  const [plain] = await run('', esc('*p300x300Y'), RECT);
  const [own] = await run(bytes(...page), esc('*p300x300Y'), RECT);
  assert.deepEqual(boxOf(own), boxOf(plain));
  assert.deepEqual([own.paint.color, own.paint.density], [[0, 0, 0], 1]);
  const [turned] = await run(esc('&a90P'), esc('*p300x300Y'), RECT);
  assert.deepEqual(boxOf(turned), boxOf(plain));
  // the page format and the cursor are those of the page
  const [landscape] = await run(esc('&l1O'), esc('*p300x300Y'), RECT);
  assert.deepEqual(boxOf(landscape), boxOf((await marks(esc('&l1O'), esc('*p300x300Y'), RECT))[0]));
  for (const dir of [0, 90]) {
    const place = [esc(`&a${dir}P`), esc('*p600x900Y'), esc('*c0P')];
    const [atCursor] = await run(bytes(...place), esc('*c1a1b0P'));
    const [there] = await marks(esc(`&a${dir}P`), esc('*p600x900Y'), esc('*c1a1b0P'));
    assert.ok(Math.abs(atCursor.x - there.x) <= 2 && Math.abs(atCursor.y - there.y) <= 2, `${dir}°`);
  }
});

test('PCL 5: the page after an overlay macro goes on in its old environment', async () => {
  const data = bytes(esc('E'), esc('&l2A'), macro(7, esc('*r-3U'), esc('*v2S'), esc('&u300D'), esc('*p10x10Y'), RECT),
    esc('*r3U'), esc('*v1S'), esc('&u600D'), esc('&f7y4X'), esc('*p300x300Y'), RECT, '\f', esc('*p300x300Y'), RECT, '\f', esc('E'));
  await inspect(data, async (j) => {
    const [first, second] = [(await j.displayList(1)).marks, (await j.displayList(2)).marks];
    assert.equal(first.length, 2);
    assert.deepEqual(second.map((m) => [boxOf(m), m.paint.color]), first.map((m) => [boxOf(m), m.paint.color]));
    assert.deepEqual(first[0].paint.color, [255, 0, 0]);
  });
});

test('PCL 5: palettes of the page can be selected in an overlay macro and stay as they were', async () => {
  // palette 0 becomes RGB, palette 3 is a copy of it with a blue pen 1 and is active at the page end
  const setup = [esc('*v6W'), Uint8Array.of(0, 0, 3, 8, 8, 8), esc('&p3i6C'), esc('&p3S'), esc('*v0a0b255c1I')];
  const data = bytes(esc('E'), esc('&l2A'), macro(7, esc('*v1S'), RECT, esc('&p3S'), esc('*v1S'), RECT), ...setup, esc('&f7y4X'),
    esc('*c0P'), '\f', esc('*v1S'), RECT, esc('&p0S'), esc('*v1S'), RECT, esc('&f5X'), '\f', esc('E'));
  await inspect(data, async (j) => {
    const colors = async (n) => (await j.displayList(n)).marks.map((m) => m.paint.color);
    // the default palette first (black), then palette 3
    assert.deepEqual((await colors(1)).slice(-2), [[0, 0, 0], [0, 0, 255]]);
    // after the overlay the page has palette 3 again, and palette 0 is still the RGB one
    assert.deepEqual(await colors(2), [[0, 0, 255], [255, 0, 0]]);
  });
});

test('PCL 5: HP-GL/2 in an overlay macro keeps the pen position and the line attributes (TRM table 12-2)', async () => {
  const line = 'PD;PR1000,0;';
  const run = (setup) => marks(macro(7, esc('%0B'), line, esc('%0A')), esc('%0B'), setup, esc('%0A'), esc('&f7y4X'));
  const [m] = await run('IN;SP1;PW2;PA2000,3000;');
  const [same] = await glMarks(`IN;SP1;PW2;PA2000,3000;${line}`);
  assert.deepEqual(boxOf(m), boxOf(same));
  // scaling and rotation are off, and the pen stays where it was
  const [scaled] = await run('IN;SP1;PW2;PA2000,3000;SC0,1,0,1;');
  assert.deepEqual(boxOf(scaled), boxOf(same));
  const [turned] = await run('IN;SP1;PW2;PA2000,3000;RO90;');
  assert.deepEqual(boxOf(turned), boxOf(same));
});

test('PCL 5: direct data by plane has 1 bit per primary, others are ignored (Color TRM 2-11)', async () => {
  const cid = (bits) => bytes(esc('*v6W'), Uint8Array.of(0, 2, 3, bits, bits, bits));
  const color = (bits) => inspect(bytes(esc('E'), cid(bits), esc('*v255a0b0c1I'), esc('*v1S'), RECT, '\f'), async (j) => ({
    kinds: j.diagnostics().filter((d) => d.severity !== 'info').length,
    color: (await j.displayList(1)).marks[0].paint.color,
  }));
  assert.equal((await color(1)).kinds, 0);
  const bad = await color(4);
  assert.ok(bad.kinds > 0);
  // the black and white palette stays: its colors cannot be changed
  assert.deepEqual(bad.color, [0, 0, 0]);
});

// ------------------------------------------------------------------ HP-GL/2

test('HP-GL/2: PW with a pen that is not in the palette is ignored (TRM 22-30)', async () => {
  const width = async (setup) => {
    const [x0, y0, x1, y1] = boxOf((await glMarks(`IN;${setup}PA1000,1000;PD3000,1000;`))[0]);
    return Math.min(x1 - x0, y1 - y0);
  };
  const usual = await width('SP1;');
  assert.ok(await width('PW2,1;SP1;') > usual);
  // two pens: number 2 is not there, although SP2 selects pen 1
  assert.equal(await width('PW2,2;SP2;'), usual);
  assert.equal(await width('PW2,2;NP8;SP2;'), usual);
  assert.equal(await width('PW2,-1;SP1;'), usual);
  assert.ok(await width('NP8;PW2,2;SP2;') > usual);
});

test('HP-GL/2: EP draws the closing line if the pen is down at PM1 or PM2 (TRM 21-36)', async () => {
  // the pen is up on the way to (3000,3000): only the closing line reaches x 1000
  const width = async (end) => {
    const [x0, , x1] = boxOf((await glMarks(`IN;SP1;PW0;PA1000,1000;PM0;PU3000,3000;PD3000,1000;${end}EP;`)).at(-1));
    return x1 - x0;
  };
  assert.ok(await width('PM2;') > 1000);
  assert.ok(await width('PU;PM2;') < 10);
  assert.ok(await width('PU;PM1;PM2;') < 10);
  assert.ok(await width('PU;PD;PM1;PM2;') > 1000);
});

// ------------------------------------------------------------------ PJL

test('PJL: a UEL outside of JOB and EOJ loads the user defaults (PJL TRM p. 6-9)', async () => {
  const PCL = pjl('ENTER LANGUAGE=PCL');
  const page = [esc('E'), RECT, '\f', esc('E')];
  const read = (...parts) => inspect(bytes(...parts), (j) => j.pages().map((p) => [p.widthDots, j.pageDetails(p.number).resolution.pjl]));
  const set = [pjl('SET PAPER=A5'), pjl('SET RESOLUTION=300')];
  const [[a4]] = await read(...page);
  const [[a5]] = await read(UEL, ...set, PCL, ...page);
  assert.notEqual(a4, a5);
  // the values of SET hold up to the UEL
  assert.deepEqual(await read(UEL, ...set, PCL, ...page, UEL, PCL, ...page), [[a5, 300], [a4, null]]);
  assert.deepEqual(await read(UEL, ...set, UEL, ...page), [[a4, null]]);
  assert.deepEqual(await read(UEL, ...set, PCL, ...page, UEL, ...page), [[a5, 300], [a4, null]]);
  // DEFAULT values stay
  assert.deepEqual(await read(UEL, pjl('DEFAULT PAPER=A5'), pjl('DEFAULT RESOLUTION=300'), UEL, PCL, ...page), [[a5, 300]]);
  // inside JOB and EOJ the UEL only resets the language, also in a nested job (PJL TRM p. 5-7)
  assert.deepEqual(await read(UEL, pjl('JOB'), ...set, UEL, PCL, ...page, UEL, PCL, ...page), [[a5, 300], [a5, 300]]);
  assert.deepEqual(await read(UEL, pjl('JOB'), UEL, pjl('JOB'), pjl('EOJ'), ...set, UEL, PCL, ...page), [[a5, 300]]);
  assert.deepEqual(await read(UEL, pjl('JOB'), ...set, PCL, ...page, UEL, pjl('EOJ'), ...set, UEL, PCL, ...page), [[a5, 300], [a4, null]]);
});

test('PJL: the settings of a job stay those of its data after the closing UEL', () => {
  const s = new PjlState();
  s.uel();
  s.add('@PJL SET COPIES=3', 9);
  s.add('@PJL ENTER LANGUAGE=PCL', 30);
  s.uel();
  assert.equal(s.settings.copies, 3);
  s.begin(100);
  assert.equal(s.settings.copies, 3);
  assert.equal(s.entries.at(-1).settings.copies, null);
});
