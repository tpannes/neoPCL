/**
 * Regressions found by comparing version 1.0.2 with the HP manuals: spaces, orientation, macros,
 * configure image data, adaptive compression and two-character commands of PCL 5 (IG 4, 7, 13,
 * 14, 16), labels, merge control, line and fill attributes of HP-GL/2 (TRM ch. 19-23, Color TRM
 * ch. 7), paths, transparency and passthrough of PCL XL (XL20, XL30), and fonts, search and PJL.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { PjlState, pjlSettingsAt } from '../../src/lib/pjl/pjl.js';
import { TrueTypeFont } from '../../src/lib/fonts/truetype.js';
import { queryWords, searchPage } from '../../src/lib/text/search.js';
import { bytes, esc, pjl, macro, softFont, block, trueTypeSoftFont, assetFont, withData, cmd } from '../helpers/pcl-builder.js';
import { xlSession, XlWriter } from '../helpers/pxl-builder.js';

setFontLoader((file) => readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)));

/** No top margin, cursor one inch in (300, 300 units = 600, 600 dots). */
const SETUP = [esc('E'), esc('&l0E'), esc('*p300x300Y')];
/** Left edge of the logical page in dots. */
const LEFT = 142;
/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
const LIBERATION = assetFont('LiberationSans-Regular.ttf');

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
 * A PCL 5 job with the setup before and a form feed after the given parts.
 * @param {...(string|Uint8Array)} parts Job parts.
 * @returns {Uint8Array} Bytes.
 */
const pcl = (...parts) => bytes(...SETUP, ...parts, '\f', esc('E'));

/**
 * Marks of page 1 of a PCL 5 job.
 * @param {...(string|Uint8Array)} parts Job parts.
 * @returns {Promise<object[]>} Marks.
 */
const marks = (...parts) => inspect(pcl(...parts), async (j) => (await j.displayList(1)).marks);

/**
 * Text of page 1 of a PCL 5 job.
 * @param {...(string|Uint8Array)} parts Job parts.
 * @returns {Promise<string>} Text.
 */
const text = (...parts) => inspect(pcl(...parts), async (j) => (await j.pageText(1)).text);

/**
 * Color of a pixel of page 1.
 * @param {Uint8Array} data Job.
 * @param {number} x Dot.
 * @param {number} y Dot.
 * @returns {Promise<number[]>} [r, g, b].
 */
const pixel = (data, x, y) => inspect(data, async (j) => {
  const { pixels } = await j.renderPage(1, { dpi: 600, region: { x, y, width: 1, height: 1 } });
  return [...pixels.slice(0, 3)];
});

/**
 * A PCL 5 job with one HP-GL/2 block on a page of its own.
 * @param {string} gl HP-GL/2 commands.
 * @returns {Uint8Array} Bytes.
 */
const hpgl = (gl) => bytes(esc('E'), esc('&l0E'), esc('%0B'), gl, esc('%0A'), '\f', esc('E'));

/**
 * Marks of an HP-GL/2 block.
 * @param {string} gl HP-GL/2 commands.
 * @returns {Promise<object[]>} Marks.
 */
const glMarks = (gl) => inspect(hpgl(gl), async (j) => (await j.displayList(1)).marks);

/**
 * Size of a path mark in plotter units, rounded.
 * @param {object} m Mark.
 * @returns {number[]} [width, height].
 */
const plotterSize = (m) => [m.bounds[2] - m.bounds[0], m.bounds[3] - m.bounds[1]].map((v) => Math.round((v * 1016) / 600));

/**
 * Marks of page 1 of a PCL XL job with one page.
 * @param {(w: object) => void} draw Writes the page content.
 * @param {object} [o] Options of xlSession().
 * @returns {Promise<object[]>} Marks.
 */
const xlMarks = (draw, o) => inspect(xlSession((w) => {
  w.beginPage();
  draw(w);
  w.endPage();
}, o), async (j) => (await j.displayList(1)).marks);

/**
 * Corner of a mark.
 * @param {object} m Mark.
 * @returns {number[]} [left, top], rounded.
 */
const corner = (m) => (m.bounds ? [m.bounds[0], m.bounds[1]] : [m.x, m.y]).map(Math.round);

/**
 * Configure Image Data, short form.
 * @param {...number} a Color space, pixel encoding, bits per index, bits per primary.
 * @returns {string} Command.
 */
const cid = (...a) => esc('*v6W') + String.fromCharCode(...a);

// ------------------------------------------------------------------ PCL 5

test('Esc&k#W and Esc&d#W have no data (IG 4-6)', async () => {
  assert.equal(await text(esc('&k2W'), 'Hello'), 'Hello');
  assert.equal(await text(esc('&d3W'), 'Hello'), 'Hello');
});

test('Esc&k#H sets the width of the space of proportional fonts (IG 7-14)', async () => {
  const font = esc('(s1p12v0s0b4101T');
  const distance = async (...parts) => {
    const m = await marks(font, ...parts, 'A B', RECT);
    const g = m.filter((q) => q.t === 'glyph');
    return Math.round(g[1].x - g[0].x);
  };
  const [normal, ten, twenty] = [await distance(), await distance(esc('&k10H')), await distance(esc('&k20H'))];
  assert.equal(twenty - ten, 50);
  assert.notEqual(normal, twenty);
  // a downloaded space keeps its width
  const soft = softFont(3, {}, { 32: { ...block(4, 1), deltaX: 30 * 4 }, 65: { ...block(10, 10), deltaX: 40 * 4 } });
  const own = async (...parts) => corner((await marks(soft, esc('(3X'), ...parts, 'A A', RECT)).at(-1))[0];
  assert.equal(await own(esc('&k40H')), await own());
});

test('the white pattern is transparent unless the pattern is opaque (IG 16-5, 16-10)', async () => {
  const under = [esc('*c300a300b0P'), esc('*v1T')];
  const at = [LEFT + 610, 610];
  const paint = async (...parts) => pixel(pcl(...under, ...parts, esc('*c60a60b5P')), ...at);
  assert.deepEqual(await paint(), [0, 0, 0]);
  assert.deepEqual(await paint(esc('*v1O')), [255, 255, 255]);
  // an erase rectangle stays opaque
  assert.deepEqual(await pixel(pcl(esc('*c300a300b0P'), esc('*c60a60b1P')), ...at), [255, 255, 255]);
});

test('the current orientation again changes nothing; another one defaults VMI and HMI (IG 7-11)', async () => {
  const pages = (...parts) => inspect(pcl(...parts), (j) => j.pages().length);
  assert.equal(await pages(RECT, esc('&l0O'), RECT), 1);
  assert.equal(await pages(RECT, esc('&l1O'), RECT), 2);
  const lines = async (...parts) => {
    const m = await marks(...parts, '\r', RECT, '\n\r', RECT);
    const [a, b] = [corner(m.at(-2)), corner(m.at(-1))];
    return Math.hypot(b[0] - a[0], b[1] - a[1]); // landscape lines follow along X
  };
  assert.equal(await lines(esc('&l24C'), esc('&l0O')), 300);
  assert.equal(await lines(esc('&l24C'), esc('&l1O')), 100);
  // a line spacing of 0 does not make the text length infinite
  assert.equal(await pages(esc('&l0C'), esc('&l1O'), 'A\nB'), 1);
});

test('a called macro that turns the print direction leaves the cursor at its place (IG 7-12)', async () => {
  const turn = macro(5, esc('&a90P'));
  const call = esc('&f5y3X');
  const plain = corner((await marks(RECT)).at(-1));
  assert.deepEqual(corner((await marks(turn, call, RECT)).at(-1)), plain);
  // the cursor stack too
  const stacked = await marks(turn, esc('&f0S'), call, esc('*p900x900Y'), esc('&f1S'), RECT);
  assert.deepEqual(corner(stacked.at(-1)), plain);
});

test('Configure Image Data: combinations and bits per primary (IG 14-16, 14-19)', async () => {
  const red = [esc('*v7a0b0c1I'), esc('*v1S'), RECT];
  const at = [LEFT + 610, 610];
  assert.deepEqual(await pixel(pcl(cid(0, 1, 4, 3, 3, 3), ...red), ...at), [255, 0, 0]);
  // invalid combinations change nothing: the palette stays black and white
  assert.deepEqual(await pixel(pcl(cid(0, 1, 3, 3, 3, 3), ...red), ...at), [0, 0, 0]);
  assert.deepEqual(await pixel(pcl(cid(3, 2, 3, 1, 1, 1), ...red), ...at), [0, 0, 0]);
  // more than 15 bits per primary are 15
  const wide = [esc('*v32767a0b0c1I'), esc('*v1S'), RECT];
  assert.deepEqual(await pixel(pcl(cid(0, 1, 4, 32, 32, 32), ...wide), ...at), [255, 0, 0]);
});

test('the seed row is zeroed before and after a block of adaptive compression (IG 13-11)', async () => {
  const image = (...rows) => marks(esc('*t300R'), esc('*r8S'), esc('*r1A'), ...rows, esc('*rC'));
  const seed = withData('*b', 'W', Uint8Array.of(0xff));
  const repeat = withData('*b', 'W', Uint8Array.of(5, 0, 1));
  const [a] = await image(esc('*b0M'), seed, esc('*b5M'), repeat);
  assert.deepEqual([a.data[0], a.data[a.stride]], [0xff, 0]);
  const [b] = await image(esc('*b5M'), withData('*b', 'W', Uint8Array.of(0, 0, 1, 0xff)), esc('*b3M'), withData('*b', 'W', new Uint8Array(0)));
  assert.deepEqual([b.data[0], b.data[b.stride]], [0xff, 0]);
});

test('Esc= feeds half a line and ejects the page at its end; it ends raster mode (TRM 6-13, IG 13-4)', async () => {
  const pages = await inspect(bytes(esc('E'), 'A', esc('=').repeat(300), 'B', esc('E')), (j) => j.pages().length);
  assert.equal(pages, 3);
  const row = withData('*b', 'W', Uint8Array.of(0xff));
  const m = await marks(esc('*t300R'), esc('*r8S'), esc('*r1A'), row, esc('='), row, esc('*rC'));
  assert.equal(m.filter((q) => q.t === 'raster').length, 2);
});

// ------------------------------------------------------------------ HP-GL/2

/**
 * Bounds of the last mark of an HP-GL/2 block in plotter units, with the pen at (4000, 4000).
 * @param {string} gl HP-GL/2 commands.
 * @returns {Promise<number[]>} [left, bottom, right, top] relative to (4000, 4000).
 */
async function label(gl) {
  const start = 'IN;SP1;PA4000,4000;';
  const [x, y] = corner((await glMarks(`${start}PW0;PD4001,4000;`))[0]);
  const { bounds: b } = (await glMarks(start + gl)).at(-1);
  return [b[0] - x, y - b[3], b[2] - x, y - b[1]].map((v) => Math.round((v * 1016) / 600));
}

test('label origins refer to the sides of the label in every text path (TRM 23-62, fig. 23-33)', async () => {
  const near = (v, target, what) => assert.ok(Math.abs(v - target) <= 12, `${what}: ${v}`);
  for (const dv of [0, 1, 2, 3]) {
    for (const [lo, side, target] of [[1, 1, 0], [3, 3, 0], [7, 1, 0], [9, 3, 0]]) {
      near((await label(`DV${dv};LO${lo};LBHHH\x03;`))[side], target, `DV${dv} LO${lo}`);
    }
    const middle = await label(`DV${dv};LO5;LBHHH\x03;`);
    near(middle[1] + middle[3], 0, `DV${dv} LO5`);
    assert.ok((await label(`DV${dv};LO1;LBHHH\x03;`))[0] >= 0, `DV${dv} LO1: right of the pen`);
    assert.ok((await label(`DV${dv};LO9;LBHHH\x03;`))[2] <= 0, `DV${dv} LO9: left of the pen`);
  }
});

test('LO 21 is the origin of PCL text; origins out of range are ignored (TRM 23-62)', async () => {
  const one = await label('LBHHH\x03;');
  assert.deepEqual(await label('LO21;LBHHH\x03;'), one);
  for (const lo of [0, 10, 20, 22, -1]) assert.deepEqual(await label(`LO${lo};LBHHH\x03;`), one, `LO${lo}`);
});

test('the pen moves on after a label only where labels concatenate (TRM 23-65)', async () => {
  const dot = 'PW0;PD;PU;';
  for (const [dv, los] of [[0, [1, 2, 3, 11, 12, 13, 21]], [1, [3, 6, 9, 13, 16, 19]], [2, [7, 8, 9, 17, 18, 19]], [3, [1, 4, 7, 11, 14, 17, 21]]]) {
    for (const lo of [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21]) {
      const [x, y] = await label(`DV${dv};LO${lo};LBHH\x03;${dot}`);
      const moved = Math.abs(x) + Math.abs(y) > 20;
      assert.equal(moved, los.includes(lo), `DV${dv} LO${lo}`);
      // along the text path only
      if (moved) assert.ok(Math.abs(dv % 2 ? x : y) <= 2, `DV${dv} LO${lo}: ${x}, ${y}`);
    }
  }
});

test('MC shares the logical operation with PCL; IN resets it, DF does not (Color TRM 7-6)', async () => {
  const draw = 'PA1000,1000;RA1500,1500;';
  const rop = async (gl) => (await glMarks(`IN;SP1;${gl}${draw}`)).at(-1).paint.rop;
  assert.equal(await rop('MC1;'), 168);
  assert.equal(await rop('MC1,90;'), 90);
  assert.equal(await rop('MC1,90;MC;'), 252);
  assert.equal(await rop('MC1,90;MC0;'), 252);
  assert.equal(await rop('MC1,90;MC2;'), 90);
  assert.equal(await rop('MC1,90;DF;'), 90);
  assert.equal(await rop('MC1,90;IN;SP1;'), 252);
  const m = await marks(esc('%0B'), 'MC1,90;', esc('%0A'), RECT);
  assert.equal(m[0].paint.rop, 90);
  const p = await marks(esc('*l90O'), esc('%0B'), `SP1;${draw}`, esc('%0A'));
  assert.equal(p[0].paint.rop, 90);
});

test('PE ignores the eighth bit of flags and of seven-bit data (TRM 20-35)', async () => {
  const enc = (s, high) => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) | (high ? 0x80 : 0))).join('');
  const plain = (await glMarks('IN;SP1;PA1000,1000;PE7<=CkCk__;'))[0];
  const high = (await glMarks(`IN;SP1;PA1000,1000;PE${enc('7', true)}${enc('<=CkCk__', true)};`))[0];
  assert.deepEqual(high?.bounds, plain?.bounds);
  assert.ok(plain);
});

test('FI keeps the alternate font in use, SO and SI take the size of AD and SD (TRM 23-54, 23-8)', async () => {
  const fonts = 'SD1,21,2,1,4,12,7,4148;AD1,21,2,1,4,36,7,4148;';
  const high = async (gl) => { const b = await label(fonts + gl); return b[3] - b[1]; };
  assert.equal(await high('SA;FI;LBH\x03;'), await high('SA;LBH\x03;'));
  assert.equal(await high('SA;FI5;LBH\x03;'), await high('SA;LBH\x03;'));
  assert.equal(await high('SI2,3;LB\x0eH\x03;'), await high('SA;LBH\x03;'));
  assert.equal(await high('SI2,3;LB\x0fH\x03;'), await high('LBH\x03;'));
});

test('CF 1 and 3 draw the edges of label characters (TRM 23-20)', async () => {
  const big = 'SD1,21,2,1,4,200,7,4148;';
  // the stem of an H: filled with mode 0, empty inside with mode 1
  const inside = async (gl) => {
    const data = hpgl(`IN;SP1;${big}PA2000,2000;${gl}LBH\x03;`);
    const b = await inspect(data, async (j) => (await j.displayList(1)).marks.at(-1).bounds);
    return (await pixel(data, Math.round(b[0] + 0.11 * (b[2] - b[0])), Math.round((b[1] + b[3]) / 2) - 100))[0];
  };
  assert.equal(await inside(''), 0);
  assert.equal(await inside('CF1,1;'), 255);
  assert.equal(await inside('CF3,1;'), 0);
  const count = async (gl) => (await glMarks(`IN;SP1;${big}PA2000,2000;${gl}LBH\x03;`)).length;
  assert.deepEqual([await count('CF0;'), await count('CF1;'), await count('CF2,1;'), await count('CF3;'), await count('CF0,1;')], [1, 1, 1, 2, 2]);
});

test('hatching uses the line type and SV, its density the user units (TRM 22-11, 22-39)', async () => {
  const fill = async (gl) => (await glMarks(`IN;SP1;${gl}PA1000,1000;RR2000,2000;`))[0];
  const solid = await fill('FT3,200,0;');
  const dashed = await fill('FT3,200,0;LT2,1;');
  assert.ok(dashed.polys.length > 3 * solid.polys.length);
  assert.equal((await fill('FT3,200,0;SV1,30;')).paint.density, 0.3);
  const text = async (gl) => (await glMarks(`IN;SP1;${gl}CF2;SD4,40;LBH\x03;`))[0].paint.density;
  const plu = await text('FT3,400,45;');
  const user = await text('IP0,0,1000,1000;SC0,10,0,10;FT3,4,45;');
  assert.ok(plu < 0.2 && Math.abs(plu - user) < 0.01, `${plu} ${user}`);
});

test('closed lines join at their start; full wedges have no extra point (TRM 22-17, 21-27)', async () => {
  const square = 'PW2;PA2000,2000;PD3000,2000,3000,3000,2000,3000,2000,2000;';
  const [m] = await glMarks(`IN;SP1;${square}`);
  // the corner of the mitred join is black
  const left = Math.round(m.bounds[0]) + 2;
  const bottom = Math.round(m.bounds[3]) - 3;
  assert.equal((await pixel(hpgl(`IN;SP1;${square}`), left, bottom))[0], 0);
  for (const a of [0, 73, 211]) {
    const [w] = await glMarks(`IN;SP1;PW1;PA4000,4000;EW1000,${a},360;`);
    const [c] = await glMarks('IN;SP1;PW1;PA4000,4000;CI1000;');
    w.bounds.forEach((v, i) => assert.ok(Math.abs(v - c.bounds[i]) < 3, `EW1000,${a},360`));
  }
});

test('AT with the intermediate point outside draws two lines to the window (TRM 20-17)', async () => {
  const line = (x) => pixel(hpgl('IN;SP1;PW1;PA2000,3000;PD;AT4000,3000,3000,3000;'), ...x);
  const [m] = await glMarks('IN;SP1;PW1;PA2000,3000;PD3000,3000;');
  const y = Math.round((m.bounds[1] + m.bounds[3]) / 2);
  const mid = Math.round((m.bounds[0] + m.bounds[2]) / 2);
  assert.equal((await line([mid, y]))[0], 255);
  assert.equal((await line([Math.round(m.bounds[0]) - 200, y]))[0], 0);
  assert.equal((await line([Math.round(m.bounds[2]) + 200, y]))[0], 0);
});

test('a curve right after PM1 starts at the pen (TRM 20-20)', async () => {
  const size = async (sub) => {
    const ms = await glMarks(`IN;SP1;PW0;PA1000,1000;PM0;PD1100,1000,1100,1100;PM1;${sub}PM2;EP;`);
    return plotterSize(ms.at(-1));
  };
  // two chords of a half circle from (1000, 1000), where PM1 closed the subpolygon, to (3000, 1000)
  const [w] = await size('PD;AA2000,1000,-180,90;');
  assert.ok(Math.abs(w - 2000) <= 4, `${w}`);
});

test('HP-GL/2 instructions with parameters out of range are ignored (TRM ch. 19, 22, 23)', async () => {
  const same = async (start, bad, end) => assert.deepEqual(
    (await glMarks(`IN;SP1;${start}${bad}${end}`)).map((m) => [m.bounds, m.polys.length, m.paint.color]),
    (await glMarks(`IN;SP1;${start}${end}`)).map((m) => [m.bounds, m.polys.length, m.paint.color]), bad,
  );
  const line = 'PA1000,1000;PD4000,1000,4000,3000;';
  for (const ul of ['UL0,50,50;', 'UL9,50,50;', 'UL2,50,-50;', 'UL2,0,0;']) await same('', ul, `LT2;${line}`);
  for (const bad of ['WU2;', 'LA1,99;', 'LA2,99;']) await same('PW3;LA1,4,2,4;', bad, line);
  await same('', 'CP5;', 'PA1000,1000;CP0,0;LBH\x03;');
  await same('PA1000,1000;', 'CP5;', 'LBH\x03;');
  await same('', 'SC0,10,0,10,3;', line);
  await same('NP8;', 'NP1;', `SP3;${line}`);
  await same('NP8;', 'CR0,0,0,0,0,0;PC3,255,0,0;', `PC3,255,0,0;SP3;${line}`);
  // an ignored instruction does not move the carriage return point
  await same('PA1000,1000;LBAB\x03;', 'DI0,0;DV9;RO45;', 'LB\rH\x03;');
});

test('without a join the line ends overlap (TRM 22-18)', async () => {
  // the outer corner of two thick lines: covered by square ends, open between butt ends
  const corners = async (la) => {
    const data = hpgl(`IN;SP1;PW10;LA${la};PA1000,1000;PD2000,1000,2000,2000;`);
    const b = await inspect(data, async (j) => (await j.displayList(1)).marks[0].bounds);
    return (await pixel(data, Math.round(b[2]) - 10, Math.round(b[3]) - 10))[0];
  };
  assert.equal(await corners('1,2,2,6'), 0);
  assert.equal(await corners('1,1,2,6'), 255);
});

// ------------------------------------------------------------------ PCL XL

/**
 * A PCL XL job with one page.
 * @param {(w: object) => void} draw Writes the page content.
 * @returns {Uint8Array} Bytes.
 */
const xlPage = (draw) => xlSession((w) => {
  w.beginPage();
  draw(w);
  w.endPage();
});

/**
 * Writes a closed figure into the current path.
 * @param {object} w Writer.
 * @param {string} op Path operator.
 * @param {number[]} box Bounding box.
 * @returns {object} Writer.
 */
function figure(w, op, box) {
  w.attr('BoundingBox', 'uint16_box', box);
  if (op.startsWith('Round')) w.attr('EllipseDimension', 'uint16_xy', [40, 40]);
  if (/^(Chord|Pie)/.test(op)) w.attr('StartPoint', 'uint16_xy', [box[2], box[1]]).attr('EndPoint', 'uint16_xy', [box[0], box[3]]);
  return w.op(op);
}

test('closed figures of a path turn counter-clockwise: one inside another stays filled (XL20 §6.8)', async () => {
  for (const outer of ['RectanglePath', 'RoundRectanglePath', 'EllipsePath']) {
    for (const inner of ['RectanglePath', 'RoundRectanglePath', 'EllipsePath']) {
      const data = xlPage((w) => {
        w.op('NewPath');
        figure(w, outer, [600, 600, 1400, 1400]);
        figure(w, inner, [900, 900, 1100, 1100]).op('PaintPath');
      });
      assert.deepEqual(await pixel(data, 1000, 1000), [0, 0, 0], `${inner} in ${outer}`);
    }
  }
});

test('chords and pies leave the cursor at the upper left corner of their box (XL20 pp. 158, 170)', async () => {
  for (const op of ['ChordPath', 'PiePath']) {
    const line = await xlMarks((w) => {
      w.op('NewPath');
      figure(w, op, [600, 600, 1000, 1000]);
      w.attr('EndPoint', 'sint16_xy', [0, -300]).op('LineRelPath').op('PaintPath');
    });
    assert.ok(Math.min(...line.map((m) => m.bounds[1])) < 310, op);
  }
});

test('transparent paint leaves out a solid white brush (XL20 p. 126)', async () => {
  const draw = (mode) => xlPage((w) => {
    w.source('pen', null).source('brush', [255, 0, 0]).rect([600, 600, 900, 900]);
    w.attr('TxMode', 'ubyte', mode).op('SetPatternTxMode').source('brush', [255, 255, 255]).rect([700, 700, 800, 800]);
  });
  assert.deepEqual(await pixel(draw('eTransparent'), 750, 750), [255, 0, 0]);
  assert.deepEqual(await pixel(draw('eOpaque'), 750, 750), [255, 255, 255]);
});

test('PCLSelectFont also selects the font of later PassThrough data (XL30 §2.3)', async () => {
  const select = (w, points) => w.attr('PCLSelectFont', 'ubyte_array', [...bytes(esc('(8U'), esc(`(s1p${points}v0s0b4101T`))]).op('SetFont');
  const width = async (draw, page = 1) => inspect(xlSession(draw), async (j) => {
    const g = (await j.displayList(page)).marks.filter((m) => m.t === 'glyph');
    return Math.round(g[1].x - g[0].x);
  });
  const one = (points) => width((w) => {
    select(w.beginPage(), points).op('PassThrough').data('HH').endPage();
  });
  assert.ok(Math.abs(await one(48) - 2 * await one(24)) <= 1);
  // and on the session's next page
  const next = (points) => width((w) => {
    select(w.beginPage(), points).endPage();
    w.beginPage().op('PassThrough').data('HH').endPage();
  }, 2);
  assert.equal(await next(48), await one(48));
});

test('passthrough data has margins of 1/6 inch at the top and at the bottom (XL30 §2.2.2)', async () => {
  const pages = (lines) => inspect(xlPage((w) => w.op('PassThrough').data('A\r\n'.repeat(lines - 1) + 'A')), (j) => j.pages().length);
  const lines = 68; // A4, 6 lines per inch
  assert.equal(await pages(lines), 1);
  assert.equal(await pages(lines + 1), 2);
});

test('passthrough without a PCL XL cursor starts at the top of the text area again (XL30 §2.2.2)', async () => {
  const ms = await xlMarks((w) => {
    w.op('PassThrough').data(esc('*p900x900Y') + RECT).op('NewPath').op('PassThrough').data(RECT);
    w.attr('Point', 'sint16_xy', [1200, 1300]).op('SetCursor').op('PassThrough').data(RECT);
  });
  const first = (await xlMarks((w) => w.op('PassThrough').data(RECT)))[0];
  assert.deepEqual(corner(ms[1]), corner(first));
  assert.deepEqual(corner(ms[2]), [1200, 1300]);
});

test('dashes keep the units of the moment they were set on both axes (XL20 p. 111)', async () => {
  const dash = (w) => w.attr('LineDashStyle', 'uint16_array', [40, 40]).op('SetLineDash');
  const scale = (w, x, y) => w.attr('PageScale', 'real32_xy', [x, y]).op('SetPageScale');
  const line = (w, to) => w.op('NewPath').attr('Point', 'sint16_xy', [100, 100]).op('SetCursor').attr('EndPoint', 'sint16_xy', to).op('LinePath').op('PaintPath');
  // first dash of a line across and down the page, in dots
  const first = async (prepare) => {
    const out = [];
    for (const to of [[700, 100], [100, 700]]) {
      const [m] = await xlMarks((w) => {
        w.source('brush', null).attr('PenWidth', 'uint16', 2).op('SetPenWidth');
        prepare(w);
        line(w, to);
      });
      const p = m.polys[0];
      const k = to[0] > to[1] ? 0 : 1;
      const v = p.filter((_, i) => i % 2 === k);
      out.push(Math.round(Math.max(...v) - Math.min(...v)));
    }
    return out;
  };
  assert.deepEqual(await first((w) => scale(dash(w), 4, 1)), [40, 40]);
  assert.deepEqual(await first((w) => dash(scale(w, 4, 1))), [160, 40]);
});

test('a temporary pattern ends at PopGS inside a stream too (XL20 p. 185)', async () => {
  const pattern = (w) => w.attr('ColorMapping', 'ubyte', 'eDirectPixel').attr('ColorDepth', 'ubyte', 'e8Bit').attr('SourceWidth', 'uint16', 4).attr('SourceHeight', 'uint16', 1)
    .attr('PatternDefineID', 'sint16', 1).attr('PatternPersistence', 'ubyte', 'eTempPattern').op('BeginRastPattern')
    .attr('StartLine', 'uint16', 0).attr('BlockHeight', 'uint16', 1).attr('CompressMode', 'ubyte', 'eNoCompression').op('ReadRastPattern')
    .data([128, 128, 128, 128]).op('EndRastPattern');
  const run = (pop) => inspect(xlSession((w) => {
    const body = new XlWriter();
    if (pop) body.op('PopGS');
    body.attr('PatternSelectID', 'sint16', 1).op('SetBrushSource').rect([600, 600, 700, 700]);
    const name = [...'S1'].map((c) => c.charCodeAt(0));
    w.attr('StreamName', 'ubyte_array', name).op('BeginStream');
    w.attr('StreamDataLength', 'uint32', body.bytes().length).op('ReadStream').data(body.bytes()).op('EndStream');
    w.beginPage().colorSpace('eGray').op('PushGS');
    pattern(w).attr('StreamName', 'ubyte_array', name).op('ExecStream').endPage();
  }), async (j) => (await j.displayList(1)).marks[0].paint);
  assert.ok((await run(false)).texels);
  assert.ok(!(await run(true)).texels);
});

// ------------------------------------------------------------------ fonts, text, PJL and job

test('display functions print CR and Esc Z whatever the text parsing method (IG 5-11)', async () => {
  // glyphs for the control codes: a downloaded font with the PC-8 symbol set
  const glyphs = Object.fromEntries([0x0d, 0x1b, 0x5a, 0x41].map((c, i) => [c, block(10 + i, 20)]));
  const widths = async (parsing) => (await marks(softFont(1, { symbolSet: 341, fontType: 2 }, glyphs), esc('(1X'), esc(`&t${parsing}P`),
    // strict 2-byte parsing: commands follow a null byte (IG 5-17)
    ...[esc('Y'), '\r', esc('Z'), esc('&t0P')].map((c) => (parsing === 2 ? `\0${c}` : c))))
    .filter((m) => m.t === 'glyph').map((m) => m.g.width);
  const single = await widths(0);
  assert.equal(single.length, 3);
  for (const parsing of [2, 21]) assert.deepEqual(await widths(parsing), single, `&t${parsing}P`);
});

test('the preview of a TrueType character shows it as that download defined it (FR-052)', async () => {
  const f = TrueTypeFont.fromFile(LIBERATION);
  const [wide, narrow] = ['W', 'I'].map((c) => f.glyphIndex(c.charCodeAt(0)));
  const font = trueTypeSoftFont(4, LIBERATION, { chars: { 65: wide } });
  const other = trueTypeSoftFont(4, LIBERATION, { chars: { 65: narrow } });
  // the second download sends another outline for the same glyph index
  const again = other.slice(Buffer.from(other).indexOf(Buffer.from(bytes(cmd('*c', 65, 'E')))));
  const head = Buffer.from(again).indexOf(Buffer.from([15, 0, 2, 15]));
  again[head + 6] = wide >> 8;
  again[head + 7] = wide & 255;
  await inspect(pcl(font, esc('(4X'), 'A', '\f', again, 'A'), async (j) => {
    const { rows } = await j.findCommands({ name: '(s' });
    const w = [];
    for (const r of rows) {
      const { preview } = await j.commandDetail(r);
      if (preview) w.push(preview.width);
    }
    assert.equal(w.length, 2);
    assert.ok(w[0] > 2 * w[1], `${w}`);
  });
});

test('print data without ENTER LANGUAGE gives the job its PJL settings', () => {
  const s = new PjlState();
  s.add('@PJL ENTER LANGUAGE=PCL', 0);
  s.add('@PJL SET COPIES=3', 50);
  s.begin(80);
  assert.equal(pjlSettingsAt(s, 90).copies, 3);
  assert.equal(s.settings.copies, 3);
});

test('a page text read before does not hide a font with an unknown symbol set (FR-071)', async () => {
  const glyphs = Object.fromEntries([0xc1, 0xc2, 0xc3].map((c) => [c, block(10, 20)]));
  const data = pcl(softFont(1, { name: 'SAME' }, glyphs), softFont(2, { name: 'SAME', symbolSet: 1000 * 32 + 26 }, glyphs),
    esc('(1X'), '\xc1', '\f', esc('(2X'), '\xc1\xc2\xc3');
  const choice = await inspect(data, async (j) => {
    await j.pageText(1);
    return j.encodings();
  });
  assert.ok(choice.find((c) => c.font === 'SAME').codePage);
});

test('a longer CJK query is marked as a whole (FR-070)', () => {
  const hits = (text, query) => searchPage(1, { text, runs: [{ text, start: 0, boxes: Array.from(text, (_, i) => [i, 0, i + 1, 1]) }] }, queryWords(query))
    .map((h) => [h.start, h.end]);
  assert.deepEqual(hits('の日本語と日本語日本語', '日本語'), [[1, 4], [5, 8], [8, 11]]);
  assert.deepEqual(hits('ああああ', 'ああ').length, 3);
});

test('user fonts the storage has no room for stay for the session (FR-042)', async () => {
  const stored = new Map([['1:', { key: '1:', typeface: 1, bold: false, italic: false }]]);
  let full = true;
  const request = (result) => ({ result });
  const later = (fn) => setTimeout(fn, 0);
  // the parts of IndexedDB the font store uses; writing fails with an abort, as with a used up quota
  globalThis.indexedDB = {
    open() {
      const req = request({
        close() {},
        transaction(_, mode) {
          const tx = { error: new Error('quota') };
          const write = (fn) => {
            later(() => {
              if (full && mode === 'readwrite') return tx.onabort();
              fn();
              return tx.oncomplete();
            });
          };
          tx.objectStore = () => ({
            getAll: () => {
              write(() => {});
              return request([...stored.values()]);
            },
            put: (r) => {
              write(() => stored.set(r.key, r));
              return request(r.key);
            },
            delete: (k) => {
              write(() => stored.delete(k));
              return request(undefined);
            },
          });
          return tx;
        },
      });
      later(() => req.onsuccess());
      return req;
    },
  };
  try {
    const { putUserFont, listUserFonts, removeUserFontOf } = await import('../../src/viewer/font-store.js');
    const keys = async () => (await listUserFonts()).map((r) => r.key).sort();
    await putUserFont({ typeface: 2, bold: false, italic: false, fileName: 'a.ttf', bytes: new ArrayBuffer(0), source: 'file' });
    assert.deepEqual(await keys(), ['1:', '2:']);
    await removeUserFontOf(1, false, false);
    assert.deepEqual(await keys(), ['2:']);
    full = false;
    await putUserFont({ typeface: 1, bold: false, italic: false, fileName: 'b.ttf', bytes: new ArrayBuffer(0), source: 'file' });
    await removeUserFontOf(2, false, false);
    assert.deepEqual(await keys(), ['1:']);
    assert.deepEqual([...stored.keys()], ['1:']);
  } finally {
    delete globalThis.indexedDB;
  }
});
