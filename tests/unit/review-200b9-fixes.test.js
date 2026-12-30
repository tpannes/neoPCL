/**
 * Regressions found by comparing version 2.0.0-beta.9 with the HP manuals: overlay macros (TRM 12,
 * IG 18, Color TRM 3), raster images (IG 13), margins and the end of lines and pages (IG 7),
 * pattern registration (IG 14), fonts by ID and downloaded characters (IG 10, 11), HP-GL/2 lines,
 * windows and labels (TRM 17, 19, 22, 23), and PJL environments (PJL TRM 2, 4).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openJob, fromBytes, setFontLoader } from '../../src/lib/index.js';
import { TrueTypeFont } from '../../src/lib/fonts/truetype.js';
import { scoreText } from '../../src/lib/text/encoding.js';
import { bytes, esc, macro, withData, pjl, UEL, trueTypeSoftFont, sfntTables, glyfData, assetFont } from '../helpers/pcl-builder.js';

setFontLoader((file) => readFile(new URL(`../../assets/fonts/${file}`, import.meta.url)));

/** Letter paper: one inch is 600 dots. */
const LETTER = [esc('E'), esc('&l2A')];
/** Rectangle of 60 × 60 dots at the cursor. */
const RECT = esc('*c30a30b0P');
/** Rectangle in the foreground color. */
const COLORED = (n) => esc(`*v${n}S`) + RECT;
const at = (x, y) => esc(`*p${x}x${y}Y`);
const LIBERATION = assetFont('LiberationSans-Regular.ttf');
/** Glyph indexes in Liberation Sans. */
const GID = { A: 36, B: 37 };
/** HP-GL/2 instructions between entering and leaving HP-GL/2. */
const gl = (text) => esc('%0B') + text + esc('%0A');
/** A macro that runs as the overlay of the pages that follow. */
const overlay = (...body) => [macro(7, ...body), esc('&f7y4X')];
/** A raster row of 8 dots. */
const ROW = withData('*b', 'W', Uint8Array.of(255));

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
 * Marks of every page of a job, and the codes of its diagnostics without font substitutions.
 * @param {...(string|Uint8Array|Array)} parts Job parts.
 * @returns {Promise<{pages: object[][], codes: string[]}>} Marks by page and codes.
 */
const run = (...parts) => inspect(bytes(...parts), async (j) => ({
  pages: await Promise.all(j.pages().map((p) => j.displayList(p.number).then((d) => d.marks))),
  codes: j.diagnostics().map((d) => d.code).filter((c) => c !== 'fontSubstituted'),
}));

/** Marks of page 1 of a job on Letter paper. */
const marksOf = async (...parts) => (await run(LETTER, ...parts)).pages[0] ?? [];
/** Number of rectangles on every page. */
const rects = ({ pages }) => pages.map((marks) => marks.filter((m) => m.t === 'rect').length);
const round = (list) => list.map(Math.round);

// ------------------------------------------------------------------ overlay macros

test('page format commands in an overlay macro do not eject the page (IG 18-6)', async () => {
  for (const [name, body] of [
    ['paper source', [RECT, esc('&l0H'), at(300, 300), RECT]],
    ['called macro that turns the page', [RECT, esc('&f8y3X'), at(300, 300), RECT]],
  ]) {
    const r = await run(LETTER, macro(8, esc('&l1O')), overlay(...body), 'P1\f', 'P2\f', esc('E'));
    assert.deepEqual(rects(r), [2, 2], name);
  }
});

test('Esc E in an overlay macro leaves the resources of the job (IG 18-6, TRM 12-7)', async () => {
  // in the definition ESC is the second byte of a character (text parsing method 31), so the
  // reset does not end it; it is there when the macro runs with one byte per character
  const r = await run(LETTER, macro(8, RECT), esc('&t31P'), overlay(`\x81${esc('E')}`), esc('&t0P'), 'P1\f', esc('&f8y3X'), 'P2\f');
  assert.deepEqual(rects(r), [0, 1]);
  assert.deepEqual(r.codes, []);
});

test('an overlay macro with HP-GL/2 leaves the HP-GL/2 data that ejected the page', async () => {
  const { pages } = await run(UEL, pjl('ENTER LANGUAGE=HPGL2'), esc('%0A'), overlay(gl('SP1;PA500,500;PD1500,500;')), esc('%0B'),
    'IN;SP1;PA100,100;PD200,200;PG;PA300,300;PD400,400;PG;', UEL);
  assert.deepEqual(pages.map((marks) => marks.length), [2, 2]);
});

test('macros called by an overlay macro count their own levels', async () => {
  const r = await run(LETTER, macro(10, RECT), macro(2, 'P1\f'), macro(1, esc('&f2y3X')), overlay(esc('&f10y3X')), esc('&f1y3X'), esc('E'));
  assert.deepEqual([rects(r), r.codes], [[1], []]);
});

test('an overlay macro that deletes all palettes deletes palette 0 of the job (Color TRM 3-8)', async () => {
  const palettes = [withData('*v', 'W', Uint8Array.of(0, 1, 1, 8, 8, 8)), esc('*v255a0b0c1I'), esc('&p3i6C'), esc('&p3S'), esc('*v0a0b255c1I')];
  const colors = async (body) => (await run(LETTER, palettes, overlay(body), COLORED(1), '\f', esc('&p0S'), COLORED(1), '\f')).pages[1].filter((m) => m.t === 'rect').map((m) => m.paint.color)[0];
  assert.deepEqual(await colors(RECT), [255, 0, 0]);
  assert.deepEqual(await colors(esc('&p3S') + esc('&p0S') + RECT), [255, 0, 0]);
  assert.deepEqual(await colors(esc('&p0C')), [0, 0, 255]);
});

test('an overlay macro starts with screened lines and the transparency of the page (TRM table 3-2)', async () => {
  const [, line, fill] = (await marksOf(overlay(gl('PA0,0;PD900,0;PU;FT10,50;RR500,500;')), gl('IN;SP1;PA0,0;PD10,0;PU;SV1,25;TR0;'), '\f'));
  assert.deepEqual([line.paint.density, line.paint.pt, fill.paint.pt], [0.25, false, false]);
});

test('an overlay macro has the window and scaling points of the page as after RO0 (TRM 19-35)', async () => {
  const page = 'IN;SP1;RO90;IP1000,1000,3000,2000;IW1000,1000,3000,2000;';
  const draw = 'SC0,100,0,100;PA0,0;RA100,100;';
  const [a] = await marksOf(overlay(gl(draw)), gl(page), 'A\f').then((marks) => marks.filter((m) => m.t === 'path'));
  const [b] = await marksOf(gl(`${page}RO0;${draw}`), 'A\f').then((marks) => marks.filter((m) => m.t === 'path'));
  assert.ok(a && b);
  assert.deepEqual([round(a.bounds), a.clip && round(a.clip)], [round(b.bounds), b.clip && round(b.clip)]);
});

// ------------------------------------------------------------------ raster images

test('a raster offset below the page makes no rows (IG 13)', async () => {
  const r = await run(LETTER, esc('*t300R'), esc('*r16S'), esc('*r1A'), ROW, esc('*b200000Y'), ROW, esc('*rB'), '\f');
  for (const m of r.pages[0]) assert.ok(m.height < 6000, `${m.height} rows`);
});

test('an image without width or height neither marks the page nor moves the cursor (IG 13-8)', async () => {
  for (const size of ['*r0S', '*r0T']) {
    assert.equal((await run(LETTER, esc(size), esc('*r1A'), ROW, esc('*rC'), esc('E'))).pages.length, 0, size);
  }
});

test('the 50 dot margin of images belongs to landscape pages, whatever the print direction (IG 13)', async () => {
  const width = async (...page) => (await marksOf(...page, at(600, 600), esc('*t300R'), esc('*r0A'), ROW, esc('*rB'), '\f'))[0].width;
  for (const page of [[], [esc('&l1O')]]) {
    const widths = [];
    for (const angle of [0, 180]) widths.push(await width(...page, esc(`&a${angle}P`)));
    assert.equal(widths[0], widths[1]);
  }
  const origin = async (orientation, angle) => {
    const [m] = await marksOf(esc(`&l${orientation}O`), esc(`&a${angle}P`), at(600, 600), esc('*t300R'), esc('*r0A'), ROW, esc('*rB'), '\f');
    return round([m.x, m.y]);
  };
  // the image starts at the edge of the logical page: 1/4 inch on portrait, 1/5 inch on landscape
  // pages, with 50 dots more only there
  assert.deepEqual(await origin(0, 90), [150, 5400]);
  assert.deepEqual(await origin(0, 270), [4950, 1200]);
  assert.deepEqual(await origin(1, 90), [5000, 5280]);
  assert.deepEqual(await origin(1, 270), [100, 1320]);
});

// ------------------------------------------------------------------ pages, lines and patterns

test('a logical page defined within a page ejects it first', async () => {
  const page = new Uint8Array(10);
  const v = new DataView(page.buffer);
  v.setUint8(4, 1);
  v.setUint16(6, 7000);
  v.setUint16(8, 5000);
  const { pages } = await run(LETTER, 'Page1', withData('&a', 'W', page), 'Page2\f');
  assert.deepEqual(pages.map((marks) => marks.length), [5, 5]);
});

test('text that starts right of the right margin does not wrap there (IG 7-19)', async () => {
  const [a] = await marksOf(esc('&s0C'), esc('&a10M'), esc('&a20C'), 'A\f');
  assert.deepEqual(round([a.x, a.y]), [1350, 375]);
});

test('a page shorter than its margins has the lines below the top margin (IG 7-21)', async () => {
  const paper = [esc('E'), esc('&f2000i648J'), esc('&l101A')];
  assert.equal((await run(paper, 'A\nB\f')).pages.length, 1);
});

test('patterns start at the registration point set last (IG 14)', async () => {
  const marks = await marksOf(esc('*c1G'), esc('*v3T'), esc('*c30a30b5P'), esc('&l720U'), esc('*c30a30b5P'), '\f');
  assert.equal(marks[1].paint.ref[0] - marks[0].paint.ref[0], 600);
});

test('each of two macros defined one after the other is a block of the command list', async () => {
  await inspect(bytes(LETTER, macro(1, RECT), macro(2, RECT), esc('&f1y3X'), '\f'), (j) => {
    const blocks = JSON.stringify(j.outline()).match(/"type":"macro"/g);
    assert.equal(blocks.length, 2);
  });
});

// ------------------------------------------------------------------ fonts

test('an unknown font ID changes neither the font nor the column width (IG 10)', async () => {
  const xs = async (...select) => (await marksOf(esc('&k24H'), ...select, 'AA\f')).map((m) => Math.round(m.x));
  assert.deepEqual(await xs(esc('(99X')), await xs());
});

test('a TrueType soft font prints only characters that are downloaded then (IG 11)', async () => {
  for (const format of [15, 16]) {
    const font = (chars) => trueTypeSoftFont(4, LIBERATION, { format, chars, tables: ['cmap'] });
    const one = await run(LETTER, font({ 65: GID.A }), esc('(4X'), 'A', esc('*c4d65e3F'), 'A\f');
    assert.equal(one.pages[0].length, 1, `deleted, format ${format}`);
    const all = font({ 65: GID.A, 66: GID.B });
    const first = font({ 65: GID.A });
    // the character B of the whole font, sent on the second page
    const { pages } = await run(LETTER, first, esc('(4X'), 'B\f', esc('*c4D'), all.subarray(first.length), 'B\f');
    assert.deepEqual(pages.map((marks) => marks.length), [0, 1], `later, format ${format}`);
  }
});

test('the offset of a glyph part is scaled with it where the font says so (OpenType, glyf)', () => {
  const tables = sfntTables(LIBERATION);
  const part = (flags) => {
    const g = new Uint8Array(10 + 10);
    const v = new DataView(g.buffer);
    v.setInt16(0, -1);
    // ARG_1_AND_2_ARE_WORDS, ARGS_ARE_XY_VALUES, WE_HAVE_A_SCALE: half size, moved by 400, 200
    [0x0001 | 0x0002 | 0x0008 | flags, GID.A, 400, 200, 0x2000].forEach((x, i) => v.setUint16(10 + 2 * i, x));
    return g;
  };
  const corner = (flags) => {
    const font = new TrueTypeFont(new Map(['head', 'hhea', 'hmtx', 'maxp'].map((k) => [k, tables.get(k)])),
      { glyphData: (gid) => (gid === 1 ? part(flags) : glyfData(tables, gid)) });
    const points = font.outline(1);
    return [Math.min(...points.flatMap((k) => k.x)), Math.min(...points.flatMap((k) => k.y))];
  };
  const [x, y] = corner(0);
  assert.deepEqual(corner(0x0800), [x - 200, y - 100]);
  assert.deepEqual(corner(0x1800), [x, y]);
});

test('codes above 255 are in no code page', () => {
  assert.equal(scoreText([0x4141, 0x4242], 'windows-1252'), -2);
});

// ------------------------------------------------------------------ HP-GL/2

/** Outlines of the last mark of an HP-GL/2 drawing. */
const lastOf = async (text) => (await marksOf(gl(`IN;SP1;${text}`), '\f')).at(-1);

test('HP-GL/2 shapes do not use up the line pattern (TRM 22-23)', async () => {
  const line = 'PA1000,1000;PD3000,1000;PU;';
  const plain = await lastOf(`LT2,20,1;${line}`);
  for (const shape of ['CI300;', 'EA1300,1300;', 'EW300,0,90;', 'PM0;PD1500,1000;PU;PD1500,1500;PM2;EP;']) {
    const after = await lastOf(`LT2,20,1;PA1000,1000;${shape}${line}`);
    assert.deepEqual(round(after.bounds), round(plain.bounds), shape);
    assert.equal(after.polys.length, plain.polys.length, shape);
  }
});

test('an HP-GL/2 line that goes on where the last one ended carries on the line pattern (TRM 22-22 to 22-24)', async () => {
  const start = async (between) => Math.round((await lastOf(`LT2,20,1;PA1000,1000;PD1500,1000;PU;${between}PD3000,1000;PU;`)).bounds[0]);
  const anew = await start('LT2,20,1;');
  assert.notEqual(await start(''), anew);
  assert.equal(await start('PW0.35;'), anew);
});

test('incomplete IW, SI, SR and AC are ignored and reported (TRM 19-29, 22-6, 23-74, 23-76)', async () => {
  for (const [op, full, part, draw] of [
    ['IW', 'IW1000,1000,2000,2000;', 'IW500,500;', 'PA0,1500;PD4000,1500;'],
    ['SI', 'SI1,1;', 'SI2;', 'PA1000,1000;LBA\x03'],
    ['SR', 'SR5,5;', 'SR2;', 'PA1000,1000;LBA\x03'],
    ['AC', 'AC100,300;', 'AC50;', 'FT3,500,0;PA1000,1000;RR2000,2000;'],
  ]) {
    const [a, b] = [await lastOf(full + draw), await lastOf(full + part + draw)];
    assert.deepEqual([round(b.bounds), b.clip, b.polys?.[0]], [round(a.bounds), a.clip, a.polys?.[0]], op);
    assert.ok((await run(LETTER, gl(`IN;SP1;${full}${part}`), '\f')).codes.includes('hpglUnsupported'), op);
  }
});

test('integers of HP-GL/2 are rounded (TRM 17-10)', async () => {
  const width = async (text) => {
    const { bounds: [, y0, , y1] } = await lastOf(`${text}PA1000,1000;PD2000,1000;`);
    return Math.round(y1 - y0);
  };
  const plain = await width('SP1;');
  // −0.6 is pen −1, which there is not
  assert.equal(await width('PW2,-0.6;SP0;'), await width('SP0;'));
  assert.equal(await width('PW2,0.6;SP1;'), 47);
  assert.ok(plain < 47);
});

test('a soft font with ID 0 in HP-GL/2 labels is no stick font (TRM 23-54, 23-62)', async () => {
  const label = async (id) => (await marksOf(trueTypeSoftFont(id, LIBERATION, { chars: { 65: GID.A } }), gl(`IN;SP1;FI${id};SS;CF1,1;LO11;PA1000,1000;LBA\x03`), '\f')).at(-1);
  const [zero, one] = [await label(0), await label(1)];
  assert.deepEqual([round(zero.bounds), zero.polys.length], [round(one.bounds), one.polys.length]);
});

// ------------------------------------------------------------------ PJL

/** Page size, orientation and copies of page 1, and its text. */
const facts = (...parts) => inspect(bytes(...parts), async (j) => {
  const [p] = j.pages();
  return [p.pageSize, p.orientation, p.copies, (await j.pageText(1)).text];
});

test('PJL settings hold for print data without ENTER LANGUAGE and without reset', async () => {
  assert.deepEqual(await facts(UEL, pjl('SET PAPER=A5'), pjl('SET ORIENTATION=LANDSCAPE'), pjl('SET COPIES=3'), 'Hello\f'), [25, 1, 3, 'Hello']);
});

test('PJL lines at the start of a job need no UEL', async () => {
  assert.deepEqual(await facts(pjl('SET PAPER=A5'), pjl('ENTER LANGUAGE=PCL'), 'Hello\f'), [25, 0, 1, 'Hello']);
});

test('ENTER LANGUAGE takes a language in quotation marks', async () => {
  const { pages } = await run(UEL, pjl('ENTER LANGUAGE="HPGL2"'), 'IN;SP1;PA1000,1000;PD2000,1000;PG;', UEL);
  assert.deepEqual(pages.map((marks) => marks.map((m) => m.t)), [['path']]);
});

test('PJL settings end with the reset of their environment (PJL TRM 4)', async () => {
  await inspect(bytes(UEL, pjl('SET RESOLUTION=300'), pjl('ENTER LANGUAGE=PCL'), esc('E'), 'A\f', UEL, '\f'), (j) => {
    assert.deepEqual([1, 2].map((n) => j.pageDetails(n).resolution.pjl), [300, null]);
  });
  await inspect(bytes(UEL, pjl('SET COPIES=3'), pjl('ENTER LANGUAGE=PCL'), 'A\f', UEL, pjl('SET COPIES=2'), UEL, esc('E')), (j) => {
    assert.equal(j.summary().settings.copies, 3);
  });
});

test('COPIES and QTY below 1 are ignored (PJL TRM 2-9)', async () => {
  for (const name of ['COPIES', 'QTY']) {
    await inspect(bytes(UEL, pjl('SET COPIES=2'), pjl(`SET ${name}=-5`), pjl('ENTER LANGUAGE=PCL'), 'A\f', UEL), (j) => {
      assert.deepEqual([j.summary().settings.copies, j.pages()[0].copies], [2, 2], name);
    });
  }
});
